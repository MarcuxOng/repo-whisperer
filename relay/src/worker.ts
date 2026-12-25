// Cloudflare wiring only; the logic lives in handler.ts and quota.ts.

import { DurableObject } from "cloudflare:workers";
import { handle, type Quota, type RelayConfig } from "./handler.js";
import { refund, reserve, settle, type Reservation, type ReserveResult } from "./quota.js";

interface Env extends RelayConfig {
  QUOTA: { getByName(name: string): Quota };
  RATE_LIMITER: { limit(opts: { key: string }): Promise<{ success: boolean }> };
}

export class QuotaStore extends DurableObject<Env> implements Quota {
  async reserve(req: Parameters<Quota["reserve"]>[0]): Promise<ReserveResult> {
    return reserve(this.ctx.storage.kv, req);
  }
  async settle(r: Reservation, actualMicros: number | null): Promise<void> {
    settle(this.ctx.storage.kv, r, actualMicros);
  }
  async refund(r: Reservation): Promise<void> {
    refund(this.ctx.storage.kv, r);
  }
}

export default {
  fetch(req: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    return handle(req, env, {
      fetch: (...args) => fetch(...args),
      now: () => Date.now(),
      // One object for everyone, so the daily spending cap is truly global.
      quota: env.QUOTA.getByName("global"),
      allow: async (key) => (await env.RATE_LIMITER.limit({ key })).success,
      waitUntil: (p) => ctx.waitUntil(p),
    });
  },
};
