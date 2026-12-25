// The few runtime types worker.ts needs, instead of a @cloudflare/workers-types
// dependency whose globals would clash with @types/node.
declare module "cloudflare:workers" {
  export class DurableObject<Env = unknown> {
    protected ctx: {
      storage: { kv: { get(key: string): unknown; put(key: string, value: unknown): void } };
    };
    protected env: Env;
    constructor(ctx: unknown, env: Env);
  }
}
