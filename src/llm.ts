// Call OpenRouter (OpenAI-compatible) and stream the answer.
//
// Deliberately no SDK: one endpoint, trivial SSE format, ~60 lines.
// `usage: { include: true }` is OpenRouter's documented way to get a final
// usage-bearing chunk (includes `cost` in USD).

import { buildUserMessage } from "./shared.js";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
}

export interface StreamResult {
  answer: string;
  usage: Usage | null;
}

export interface StreamChatOptions {
  apiKey: string;
  model: string;
  system: string;
  bundle: string;
  question: string;
  onToken: (t: string) => void;
  signal?: AbortSignal;
}

/**
 * Pure SSE event splitter so the parsing logic is testable without network.
 * Given an accumulated buffer, returns the events it contains (as complete
 * `data:` payload strings) and the remainder still waiting for more input.
 */
export function parseSseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  let start = 0;
  while (true) {
    const idx = buffer.indexOf("\n\n", start);
    if (idx === -1) break;
    const block = buffer.slice(start, idx);
    start = idx + 2;
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) {
        events.push(line.slice(5).trimStart());
      }
    }
  }
  return { events, rest: buffer.slice(start) };
}

/** Parse one data payload; returns null for [DONE] or unparseable. */
export function parseChunk(payload: string): { content: string; usage: Usage | null } | null {
  if (payload === "[DONE]") return null;
  try {
    const chunk = JSON.parse(payload) as {
      choices?: { delta?: { content?: string | null } }[];
      usage?: Usage;
    };
    const content = chunk.choices?.[0]?.delta?.content ?? "";
    return { content, usage: chunk.usage ?? null };
  } catch {
    return null; // keep-alive comments etc.
  }
}

export async function streamChat(opts: StreamChatOptions): Promise<StreamResult> {
  const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
      // OpenRouter attribution headers (optional but recommended)
      "X-Title": "repo-whisperer",
    },
    body: JSON.stringify({
      model: opts.model,
      stream: true,
      usage: { include: true },
      messages: [
        { role: "system", content: opts.system },
        { role: "user", content: buildUserMessage(opts.bundle, opts.question) },
      ],
    }),
    signal: opts.signal,
  });

  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      // ignore
    }
    throw new Error(`OpenRouter ${res.status}: ${detail.slice(0, 500)}`);
  }
  return readAnswer(res, opts.onToken);
}

/** A refusal from the free-prompt relay; `code` is machine-readable. */
export class RelayError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** JSON body for the relay. Exported so the CLI can check its size up front. */
export function freeRequestBody(bundle: string, question: string): string {
  return JSON.stringify({ bundle, question });
}

/**
 * Ask through the maintainer's relay instead of OpenRouter. The relay picks
 * the model and prompt and enforces every limit (see relay/).
 */
export async function streamFreeChat(opts: {
  relayUrl: string;
  token: string;
  body: string;
  onToken: (t: string) => void;
}): Promise<StreamResult & { remaining: number | null }> {
  const res = await fetch(`${opts.relayUrl}/v1/ask`, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/json" },
    body: opts.body,
    redirect: "error", // never forward code or the token to another host
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
    throw new RelayError(err.code ?? "unknown", err.message ?? `Free prompt service failed (${res.status}).`);
  }
  const left = res.headers.get("X-Free-Remaining");
  const result = await readAnswer(res, opts.onToken);
  return { ...result, remaining: left === null ? null : Number(left) };
}

/** Stream an OpenAI-style SSE response to `onToken` and collect the result. */
async function readAnswer(res: Response, onToken: (t: string) => void): Promise<StreamResult> {
  if (!res.body) {
    throw new Error("The model returned no body");
  }

  const decoder = new TextDecoder();
  let answer = "";
  let usage: Usage | null = null;
  let buffer = "";

  for await (const bytes of res.body) {
    buffer += decoder.decode(bytes as Uint8Array, { stream: true });
    const { events, rest } = parseSseEvents(buffer);
    buffer = rest;
    for (const event of events) {
      const parsed = parseChunk(event);
      if (!parsed) continue;
      if (parsed.content) {
        answer += parsed.content;
        onToken(parsed.content);
      }
      if (parsed.usage) usage = parsed.usage;
    }
  }
  // flush the decoder; any tail bytes here would be an incomplete event,
  // which the protocol puts before the final "\n\n" — so nothing to parse.
  decoder.decode();

  return { answer, usage };
}
