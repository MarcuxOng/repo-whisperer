// Client side of the free prompts: where the relay is, and GitHub sign-in.
// Limits are NOT enforced here. Anything in this package can be edited by the
// person running it, so the relay is the only authority.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Public values, safe to ship. Empty until the relay is deployed, which keeps
// the free option hidden. See relay/README.md.
const RELAY_URL = "";
const GITHUB_CLIENT_ID = "";

export interface FreeConfig {
  relayUrl: string;
  clientId: string;
}

/**
 * Relay settings, or null when free prompts aren't available. Must be read
 * BEFORE the cwd .env is loaded: otherwise a hostile repo could ship a .env
 * that points WHISPER_RELAY_URL at its own server and collect code and tokens.
 */
export function freeConfig(env: NodeJS.ProcessEnv): FreeConfig | null {
  const relayUrl = (env.WHISPER_RELAY_URL || RELAY_URL).replace(/\/+$/, "");
  const clientId = env.WHISPER_GITHUB_CLIENT_ID || GITHUB_CLIENT_ID;
  if (!relayUrl || !clientId) return null;
  if (!/^https:\/\//.test(relayUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(relayUrl)) {
    return null;
  }
  return { relayUrl, clientId };
}

export function tokenPath(home: string = os.homedir()): string {
  return path.join(home, ".repo-whisperer-github-token");
}

export function readToken(home?: string): string | undefined {
  const file = tokenPath(home);
  if (!existsSync(file)) return undefined;
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

export function saveToken(token: string, home?: string): void {
  writeFileSync(tokenPath(home), token + "\n", { mode: 0o600 });
}

export function deleteToken(home?: string): void {
  rmSync(tokenPath(home), { force: true });
}

export interface LoginDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Show the user where to go and which code to enter. */
  show: (url: string, code: string) => void;
}

/**
 * GitHub OAuth device flow. No scopes are requested, so the token can only
 * read public profile data; it proves who is asking and nothing else.
 */
export async function githubLogin(clientId: string, deps: LoginDeps): Promise<string> {
  const post = async (url: string, body: Record<string, string>): Promise<Record<string, unknown>> => {
    const res = await deps.fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`GitHub sign-in failed (${res.status}).`);
    return (await res.json()) as Record<string, unknown>;
  };

  const start = await post("https://github.com/login/device/code", { client_id: clientId });
  if (typeof start.device_code !== "string" || typeof start.user_code !== "string") {
    throw new Error(`GitHub sign-in failed (${String(start.error ?? "unexpected response")}).`);
  }
  // Fixed URL rather than the one in the response: it is documented as constant.
  deps.show("https://github.com/login/device", start.user_code);

  let interval = Number(start.interval) || 5;
  const deadline = deps.now() + (Number(start.expires_in) || 900) * 1000;
  while (deps.now() < deadline) {
    await deps.sleep(interval * 1000);
    const poll = await post("https://github.com/login/oauth/access_token", {
      client_id: clientId,
      device_code: start.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (typeof poll.access_token === "string") return poll.access_token;
    if (poll.error === "authorization_pending") continue;
    if (poll.error === "slow_down") {
      interval = Number(poll.interval) || interval + 5;
      continue;
    }
    if (poll.error === "access_denied") throw new Error("GitHub sign-in was cancelled.");
    if (poll.error === "expired_token") break;
    throw new Error(`GitHub sign-in failed (${String(poll.error ?? "unexpected response")}).`);
  }
  throw new Error("GitHub sign-in timed out. Run the command again for a new code.");
}
