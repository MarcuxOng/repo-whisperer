# Free-prompt relay

A Cloudflare Worker that lets people without an OpenRouter key try `whisper`
on the maintainer's key: 5 prompts per GitHub account, in total. The key stays
on the server; it is never in the npm package. Not published to npm.

## What protects the key

| Threat | Guardrail |
|---|---|
| Extracting the key | It exists only as a Worker secret, never in a response |
| Editing the CLI to skip limits | Every limit is enforced here, none in the CLI |
| Resetting the count | Counted per GitHub account, checked with GitHub each time |
| Throwaway accounts | Account must be 30+ days old; daily cap covers the rest |
| Parallel requests racing the limit | One at a time per account, counted atomically |
| Using it as a general LLM proxy | Fixed model, system prompt and output size |
| Huge or expensive requests | 400 KB body cap, 4,000 output tokens, price ceiling |
| Many accounts at once | Shared daily cap, reserved at worst-case cost up front |
| Everything above failing | Credit limit on the OpenRouter key itself (step 2) |

The model provider is restricted to ones that don't collect prompts. The relay
stores only GitHub user ids with a count, and daily spend. It logs no code,
questions, answers or tokens.

Free prompts must stay free: OpenRouter's terms prohibit reselling API access.

## Deploy

1. **GitHub OAuth app** (github.com → Settings → Developer settings → OAuth
   Apps → New). Any homepage and callback URL works. Tick **Enable Device
   Flow**. Copy the client ID and generate a client secret.
2. **A separate OpenRouter key** just for this, with a **credit limit** that
   resets daily (e.g. $1). Don't reuse your personal key.
3. Put the client ID in `GITHUB_CLIENT_ID` in `wrangler.jsonc`, then from this
   folder:

   ```bash
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put OPENROUTER_API_KEY
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```

   Until both secrets are set, the relay refuses everyone.
4. Try it before releasing. Use the URL that `deploy` printed:

   ```bash
   WHISPER_RELAY_URL=https://... WHISPER_GITHUB_CLIENT_ID=... node dist/cli.js 'question' --free
   ```

5. Set `RELAY_URL` and `GITHUB_CLIENT_ID` in `src/free.ts` (both are public
   values) and release. Until then the CLI hides the free option.

## Operate

- **Turn it off:** set `FREE_ENABLED` to `"false"` and deploy.
- **Ban someone:** add their numeric GitHub id to `BLOCKED_GITHUB_IDS`.
- **Change the budget:** `DAILY_CAP_USD`, plus the limit on the OpenRouter key.
- **CPU limit errors on large repos:** the Workers free plan allows 10 ms of
  CPU per request. Lower `FREE_MAX_BYTES` in `src/shared.ts` or upgrade.
