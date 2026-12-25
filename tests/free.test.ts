import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteToken, freeConfig, githubLogin, readToken, saveToken, tokenPath, type LoginDeps } from "../src/free.js";
import { globalEnvPath, looksLikeApiKey, readGlobalApiKey, saveGlobalApiKey } from "../src/keys.js";
import { isSecret } from "../src/rules.js";

const tempHome = (): string => mkdtempSync(path.join(os.tmpdir(), "rw-free-"));

describe("freeConfig", () => {
  const env = (url: string): NodeJS.ProcessEnv => ({ WHISPER_RELAY_URL: url, WHISPER_GITHUB_CLIENT_ID: "id" });

  it("accepts https and local addresses", () => {
    expect(freeConfig(env("https://relay.example/"))?.relayUrl).toBe("https://relay.example");
    expect(freeConfig(env("http://127.0.0.1:8787"))).not.toBeNull();
  });

  it("refuses to send code over plain http", () => {
    expect(freeConfig(env("http://relay.example"))).toBeNull();
    expect(freeConfig(env("http://localhost.evil.example"))).toBeNull();
  });
});

describe("githubLogin", () => {
  function login(polls: Record<string, unknown>[]): { result: Promise<string>; waits: number[]; bodies: string[] } {
    const waits: number[] = [];
    const bodies: string[] = [];
    let clock = 0;
    const replies = [{ device_code: "dc", user_code: "ABCD-1234", interval: 5, expires_in: 60 }, ...polls];
    const deps: LoginDeps = {
      fetch: (async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return Response.json(replies.shift() ?? { error: "authorization_pending" });
      }) as unknown as typeof fetch,
      now: () => clock,
      sleep: async (ms) => { waits.push(ms); clock += ms; },
      show: () => {},
    };
    return { result: githubLogin("id", deps), waits, bodies };
  }

  it("waits, backs off when told to, and returns the token", async () => {
    const { result, waits, bodies } = login([
      { error: "authorization_pending" },
      { error: "slow_down", interval: 10 },
      { access_token: "gho_ok" },
    ]);
    expect(await result).toBe("gho_ok");
    expect(waits).toEqual([5000, 5000, 10000]);
    expect(bodies[0]).not.toContain("scope");
  });

  it("stops on cancel and on timeout", async () => {
    await expect(login([{ error: "access_denied" }]).result).rejects.toThrow("cancelled");
    await expect(login([]).result).rejects.toThrow("timed out");
  });
});

describe("saved credentials", () => {
  it("round-trips and deletes the GitHub token", () => {
    const home = tempHome();
    saveToken("gho_x", home);
    expect(readToken(home)).toBe("gho_x");
    deleteToken(home);
    expect(readToken(home)).toBeUndefined();
  });

  it("saves a pasted key without losing existing lines", () => {
    const home = tempHome();
    writeFileSync(globalEnvPath(home), "# mine\nOPENROUTER_API_KEY=");
    saveGlobalApiKey("sk-or-v1-abcdef123456", home);
    expect(readGlobalApiKey(home)).toBe("sk-or-v1-abcdef123456");
    expect(readFileSync(globalEnvPath(home), "utf8")).toContain("# mine");
  });

  it("recognises OpenRouter keys", () => {
    expect(looksLikeApiKey("sk-or-v1-abcdef123456")).toBe(true);
    expect(looksLikeApiKey("sk-proj-abcdef123456")).toBe(false);
    expect(looksLikeApiKey("sk-or-v1-abc\nX=1234567890")).toBe(false);
  });

  it("never bundles our own credential files or named env files", () => {
    for (const f of [path.basename(tokenPath("/h")), ".repo-whisperer.env", "prod.env", "relay/.dev.vars"]) {
      expect(isSecret(f), f).toBe(true);
    }
    expect(isSecret(".env.example")).toBe(false);
  });
});
