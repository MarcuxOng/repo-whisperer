// Quota bookkeeping. Every function is synchronous on purpose: inside the
// Durable Object nothing can interleave with it, so parallel requests cannot
// race past a limit. Money is whole micro-dollars to avoid float drift.

import { FREE_PROMPTS } from "../../src/shared.js";

export interface KvStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

interface UserRecord {
  used: number;
  /** Epoch ms until which a request counts as running; 0 when idle. */
  busyUntil: number;
}

export interface Reservation {
  userId: number;
  day: string;
  reservedMicros: number;
}

export type ReserveResult =
  | { ok: true; remaining: number; reservation: Reservation }
  | { ok: false; reason: "quota_exhausted" | "busy" | "daily_cap" };

/** Frees the one-at-a-time slot if a request dies without settling. */
const BUSY_MS = 5 * 60_000;

function user(kv: KvStore, id: number): UserRecord {
  return (kv.get(`u:${id}`) as UserRecord | undefined) ?? { used: 0, busyUntil: 0 };
}

function spent(kv: KvStore, day: string): number {
  return (kv.get(`d:${day}`) as number | undefined) ?? 0;
}

/** Take one prompt and set aside its worst-case cost before any money is spent. */
export function reserve(
  kv: KvStore,
  req: { userId: number; worstMicros: number; capMicros: number; now: number },
): ReserveResult {
  const u = user(kv, req.userId);
  if (u.used >= FREE_PROMPTS) return { ok: false, reason: "quota_exhausted" };
  if (u.busyUntil > req.now) return { ok: false, reason: "busy" };
  const day = new Date(req.now).toISOString().slice(0, 10);
  const total = spent(kv, day) + req.worstMicros;
  if (total > req.capMicros) return { ok: false, reason: "daily_cap" };

  kv.put(`u:${req.userId}`, { used: u.used + 1, busyUntil: req.now + BUSY_MS });
  kv.put(`d:${day}`, total);
  return {
    ok: true,
    remaining: FREE_PROMPTS - u.used - 1,
    reservation: { userId: req.userId, day, reservedMicros: req.worstMicros },
  };
}

/**
 * Replace the reserved cost with the real one. With `actualMicros` null (cost
 * unknown, e.g. the client hung up) the worst case stays on the books.
 */
export function settle(kv: KvStore, r: Reservation, actualMicros: number | null): void {
  kv.put(`u:${r.userId}`, { ...user(kv, r.userId), busyUntil: 0 });
  if (actualMicros === null) return;
  kv.put(`d:${r.day}`, Math.max(0, spent(kv, r.day) - r.reservedMicros + actualMicros));
}

/** Upstream refused before answering: give the prompt and the money back. */
export function refund(kv: KvStore, r: Reservation): void {
  const u = user(kv, r.userId);
  kv.put(`u:${r.userId}`, { used: Math.max(0, u.used - 1), busyUntil: 0 });
  kv.put(`d:${r.day}`, Math.max(0, spent(kv, r.day) - r.reservedMicros));
}
