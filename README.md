# repo-whisperer

Ask a question about a codebase, get a cited answer.

```bash
whisper 'where is login handled?'
```

`repo-whisperer` collects your project's files into a single prompt, asks an
LLM (GLM 5.3 Flash via OpenRouter), and streams the answer with the file
paths and line numbers it used. No index, no embeddings — just the whole repo
in one context window.

## Install

```bash
npm i -g repo-whisperer
# or run without installing:
npx repo-whisperer 'your question'
```

Requires Node 22+.

### Check & update the installed version

```bash
whisper --version    # what's installed
npm view repo-whisperer version   # what's latest on npm

npm i -g repo-whisperer@latest    # update
```

(If the two versions differ, update; `npx` users always get the latest.)

## Setup

Run `whisper 'question'` in a terminal without a key and it asks for one,
offering to save it to `~/.repo-whisperer.env`. To set it up yourself, get a
key at [openrouter.ai/keys](https://openrouter.ai/keys), then set it
either as an environment variable:

```bash
export OPENROUTER_API_KEY=sk-or-...
```

or in a `.env` file in the folder you run the tool from:

```
OPENROUTER_API_KEY=sk-or-...
```

Real environment variables win over `.env` values, and the file is optional —
without one, only `--dry-run` works.

### Global fallback key

To use `whisper` in any repo without creating a `.env` everywhere, put your
key in `~/.repo-whisperer.env` (in your home directory, not the repo):

```
OPENROUTER_API_KEY=sk-or-...
```

Keys are looked up in this order (first match wins):

1. the `OPENROUTER_API_KEY` environment variable
2. `.env` in the folder you run the tool from
3. `~/.repo-whisperer.env`

The global file is per-user and never ships with the package; only
`OPENROUTER_API_KEY` is read from it — set `WHISPER_MODEL` /
`WHISPER_INPUT_PRICE` in the environment or a repo `.env`.

With your own key, requests go straight to OpenRouter on your account. A
typical question costs a fraction of a cent.

### Free prompts

Versions with free prompts enabled also offer 5 prompts per person without a
key. Choose that option when asked, or pass `--free`. How it differs:

- You sign in with GitHub so prompts can be counted. No permissions are
  requested, only your public profile, and the account must be 30+ days old.
- Your code passes through the maintainer's relay on its way to OpenRouter.
  The relay doesn't store or log it. With your own key it isn't involved.
- The model is fixed, repos are limited to about 100k tokens, and there is a
  daily limit shared by everyone.

Optional environment variables (from either source):

| Variable | Default | Purpose |
|---|---|---|
| `WHISPER_MODEL` | `z-ai/glm-5.3-flash` | Model to use |
| `WHISPER_INPUT_PRICE` | `0.075` | USD per 1M input tokens, for the pre-send cost estimate |

## Usage

```bash
whisper 'question'                          # ask once (asks y/n before sending)
whisper 'question' --include 'src/**' --exclude 'tests/**'
whisper 'question' --dry-run                # show files + token estimate, no API call
whisper 'question' --max-tokens 400000      # change the size limit
whisper 'question' --yes                    # skip the confirmation
whisper 'question' --free                   # use a free prompt, where available
```

## What it does

1. Finds your project root (git root, or the current folder).
2. Lists files via `git ls-files` (respects `.gitignore`), or walks the
   folder if not in a git repo.
3. Filters out secrets (`.env*`, `*.env`, `.pem`, key files, MCP configs), lock
   files, binaries, and anything over 200 KB.
4. Builds one prompt: a folder tree, then every file under a `=== path ===`
   header with numbered lines.
5. Estimates tokens (chars ÷ 4). Over the 600K budget → refuses and points
   at `--include`/`--exclude`.
6. Shows the estimated cost and asks y/n before sending.
7. Streams the answer, then shows real token counts and cost from the API.
8. Warns about any cited file path that isn't in the bundle.

**Secrets:** your code goes to a third-party provider. The tool skips
obvious secret files, but for work or private repos, check you're allowed
to send it.

## Development

```bash
npm install
npm test           # vitest
npm run lint       # eslint
npm run type-check # tsc --noEmit
npm run audit      # npm audit --audit-level=high
npm run build      # tsup → dist/cli.js
node dist/cli.js 'question' --dry-run
```

CI is split into two workflows: **push to main** runs lint, type-check and
audit as parallel jobs; **pull requests** run build and test.

Releases are automated: merge `dev` → `main` and a GitHub Actions workflow
bumps the version, tags `v*`, runs the gates, and publishes to npm with
provenance. Do not publish manually.

