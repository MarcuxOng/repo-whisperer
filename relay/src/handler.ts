// The free-prompt relay: holds the maintainer's OpenRouter key and decides who
// may use it. The client is untrusted. It sends only a bundle and a question;
// model, system prompt, output size and price ceiling are all fixed here, so
// this can't be used as a general-purpose LLM proxy.
//
// Never log request bodies, answers or tokens: this is other people's code.

import { parseChunk, parseSseEvents, OPENROUTER_BASE_URL } from "../../src/llm.js";
import {
  buildUserMessage,
  DEFAULT_MODEL,
  FREE_MAX_BYTES,
  FREE_MAX_QUESTION_CHARS,
  FREE_PROMPTS,
  SYSTEM_PROMPT,
} from "../../src/shared.js";
import type { Reservation, ReserveResult } from "./quota.js";

export interface RelayConfig {
  FREE_ENABLED?: string;
  DAILY_CAP_USD?: string;
  BLOCKED_GITHUB_IDS?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  OPENROUTER_API_KEY?: string;
}

export interface Quota {
  reserve(req: { userId: number; worstMicros: number; capMicros: number; now: number }): Promise<ReserveResult>;
  settle(r: Reservation, actualMicros: number | null): Promise<void>;
  refund(r: Reservation): Promise<void>;
}

export interface Deps {
  fetch: typeof fetch;
  now: () => number;
  quota: Quota;
  /** Approximate short-term rate limit; false means slow down. */
  allow: (key: string) => Promise<boolean>;
  waitUntil: (p: Promise<unknown>) => void;
}

const MIN_ACCOUNT_AGE_MS = 30 * 24 * 60 * 60_000;
const MAX_OUTPUT_TOKENS = 4_000;
// USD per 1M tokens, which is also micro-dollars per token. Sent to OpenRouter
// as a routing ceiling, so the worst-case cost below really is the worst case.
const MAX_PRICE = { prompt: 0.2, completion: 0.6 };

const MESSAGES = {
  not_found: "Not found.",
  disabled: "Free prompts are switched off right now. Use your own OpenRouter key instead.",
  slow_down: "Too many requests. Wait a minute and try again.",
  bad_token: "GitHub sign-in is missing or has expired.",
  account_too_new: "Free prompts need a GitHub account that is at least 30 days old.",
  blocked: "This account can't use free prompts.",
  too_large: "This repo is too large for a free prompt. Narrow it with --include/--exclude.",
  bad_request: "Malformed request.",
  quota_exhausted: `You've used all ${FREE_PROMPTS} free prompts. Use your own OpenRouter key to continue.`,
  busy: "You already have a free prompt running. Wait for it to finish.",
  daily_cap: "Free prompts have hit today's shared limit. Try again tomorrow or use your own key.",
  upstream: "The model provider failed. This prompt was not counted.",
  identity_down: "Couldn't reach GitHub to check your sign-in. Try again shortly.",
} as const;

type ErrorCode = keyof typeof MESSAGES;

function fail(status: number, code: ErrorCode): Response {
  return Response.json({ code, message: MESSAGES[code] }, { status });
}

/** Read the body, giving up as soon as it passes the cap (Content-Length can lie). */
async function readCapped(req: Request, max: number): Promise<{ text: string; bytes: number } | null> {
  if (!req.body) return { text: "", bytes: 0 };
  const decoder = new TextDecoder();
  const reader = req.body.getReader();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { text: text + decoder.decode(), bytes };
    bytes += value.byteLength;
    if (bytes > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * Resolve a token to a GitHub account. The first call proves the token was
 * issued to OUR OAuth app; accepting any valid GitHub token would let another
 * app's leaked tokens spend quota here.
 */
async function identify(
  token: string,
  clientId: string,
  clientSecret: string,
  fetcher: typeof fetch,
): Promise<{ id: number; createdAt: number } | null> {
  const common = { Accept: "application/vnd.github+json", "User-Agent": "repo-whisperer-relay" };
  const check = await fetcher(`https://api.github.com/applications/${clientId}/token`, {
    method: "POST",
    headers: { ...common, Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` },
    body: JSON.stringify({ access_token: token }),
  });
  if (check.status === 404 || check.status === 422) return null;
  if (!check.ok) throw new Error("github check failed");
  const grant = (await check.json()) as { app?: { client_id?: string }; user?: { id?: number } | null };
  if (grant.app?.client_id !== clientId || !Number.isSafeInteger(grant.user?.id)) return null;

  const res = await fetcher("https://api.github.com/user", {
    headers: { ...common, Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error("github user failed");
  const profile = (await res.json()) as { id?: number; created_at?: string };
  const createdAt = Date.parse(profile.created_at ?? "");
  if (profile.id !== grant.user?.id || profile.id === undefined || Number.isNaN(createdAt)) return null;
  return { id: profile.id, createdAt };
}

/** Copy the answer to the client, then record what it really cost. */
async function pump(
  upstream: ReadableStream<Uint8Array>,
  out: WritableStream<Uint8Array>,
  settle: (micros: number | null) => Promise<void>,
): Promise<void> {
  const reader = upstream.getReader();
  const writer = out.getWriter();
  const decoder = new TextDecoder();
  // Usage arrives in the last events. Keeping only the tail avoids parsing
  // every chunk, which matters for the Workers free plan's CPU limit.
  let tail = "";
  let micros: number | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      tail = (tail + decoder.decode(value, { stream: true })).slice(-8_192);
      await writer.write(value);
    }
    for (const event of parseSseEvents(tail + "\n\n").events) {
      const cost = parseChunk(event)?.usage?.cost;
      if (typeof cost === "number" && cost >= 0) micros = Math.ceil(cost * 1_000_000);
    }
    await writer.close();
  } catch {
    // Client hung up or upstream broke mid-answer. Stop paying for tokens.
    await reader.cancel().catch(() => {});
    await writer.abort().catch(() => {});
  } finally {
    await settle(micros);
  }
}

export async function handle(req: Request, config: RelayConfig, deps: Deps): Promise<Response> {
  if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/ask") return fail(404, "not_found");

  // Fail closed: switched off, or not fully configured, means nobody gets in.
  const { GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, OPENROUTER_API_KEY } = config;
  const capMicros = Math.floor(Number(config.DAILY_CAP_USD) * 1_000_000);
  if (
    config.FREE_ENABLED !== "true" ||
    !GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET || !OPENROUTER_API_KEY ||
    !(capMicros > 0)
  ) {
    return fail(503, "disabled");
  }

  if (!(await deps.allow(`ip:${req.headers.get("CF-Connecting-IP") ?? "unknown"}`))) return fail(429, "slow_down");
  if (Number(req.headers.get("Content-Length") ?? 0) > FREE_MAX_BYTES) return fail(413, "too_large");

  const token = /^Bearer (gh[ou]_[A-Za-z0-9_]{16,251})$/.exec(req.headers.get("Authorization") ?? "")?.[1];
  if (!token) return fail(401, "bad_token");
  let account;
  try {
    account = await identify(token, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, deps.fetch);
  } catch {
    return fail(502, "identity_down");
  }
  if (!account) return fail(401, "bad_token");
  const blocked = (config.BLOCKED_GITHUB_IDS ?? "").split(",").map((s) => s.trim());
  if (blocked.includes(String(account.id))) return fail(403, "blocked");
  if (deps.now() - account.createdAt < MIN_ACCOUNT_AGE_MS) return fail(403, "account_too_new");
  if (!(await deps.allow(`user:${account.id}`))) return fail(429, "slow_down");

  const body = await readCapped(req, FREE_MAX_BYTES);
  if (!body) return fail(413, "too_large");
  let input: { bundle?: unknown; question?: unknown } | null;
  try {
    input = JSON.parse(body.text) as typeof input;
  } catch {
    return fail(400, "bad_request");
  }
  const { bundle, question } = input ?? {};
  if (
    typeof bundle !== "string" || !bundle ||
    typeof question !== "string" || !question.trim() || question.length > FREE_MAX_QUESTION_CHARS
  ) {
    return fail(400, "bad_request");
  }

  // A token is at least one byte, so bytes bound the input token count.
  const worstMicros = Math.ceil(
    (body.bytes + SYSTEM_PROMPT.length + 1_000) * MAX_PRICE.prompt + MAX_OUTPUT_TOKENS * MAX_PRICE.completion,
  );
  const taken = await deps.quota.reserve({ userId: account.id, worstMicros, capMicros, now: deps.now() });
  if (!taken.ok) {
    const status = { quota_exhausted: 403, busy: 429, daily_cap: 503 }[taken.reason];
    return fail(status, taken.reason);
  }
  const { reservation } = taken;

  let upstream: Response;
  try {
    upstream = await deps.fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "X-Title": "repo-whisperer",
      },
      body: JSON.stringify({
        model: DEFAULT_MODEL,
        stream: true,
        usage: { include: true },
        max_tokens: MAX_OUTPUT_TOKENS,
        // Only providers that don't collect prompts: this is a stranger's code.
        provider: { max_price: MAX_PRICE, data_collection: "deny" },
        // Lets OpenRouter isolate abuse to one person instead of the account.
        user: `gh-${account.id}`,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: buildUserMessage(bundle, question) },
        ],
      }),
    });
  } catch {
    await deps.quota.refund(reservation);
    return fail(502, "upstream");
  }
  if (!upstream.ok || !upstream.body) {
    // Status only: the body could echo the prompt or account details.
    console.error(`openrouter status ${upstream.status}`);
    await upstream.body?.cancel();
    await deps.quota.refund(reservation);
    return fail(502, "upstream");
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  deps.waitUntil(
    pump(upstream.body as ReadableStream<Uint8Array>, writable, (m) => deps.quota.settle(reservation, m)),
  );
  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Free-Remaining": String(taken.remaining),
    },
  });
}
