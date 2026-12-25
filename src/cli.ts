#!/usr/bin/env node
// repo-whisperer — ask an LLM a question about this repo.
// Orchestration only: the modules do the work.

// Version is injected at build time by tsup's `define` (tsup.config.ts);
// the declare keeps tsc --noEmit happy when type-checking the source.
declare const __VERSION__: string;

import { createInterface } from "node:readline/promises";
import { existsSync } from "node:fs";
import { stdin, stdout, stderr } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { Writable } from "node:stream";
import path from "node:path";
import chalk from "chalk";
import { Command } from "commander";
import { findRoot, listFiles } from "./collect.js";
import { buildBundle, estimateTokens } from "./bundle.js";
import { freeRequestBody, RelayError, streamChat, streamFreeChat, type StreamResult } from "./llm.js";
import { verifyCitations } from "./verify.js";
import { globalEnvPath, looksLikeApiKey, readGlobalApiKey, saveGlobalApiKey } from "./keys.js";
import { deleteToken, freeConfig, githubLogin, readToken, saveToken, type FreeConfig } from "./free.js";
import { DEFAULT_MODEL, FREE_MAX_BYTES, FREE_MAX_QUESTION_CHARS, FREE_PROMPTS, SYSTEM_PROMPT } from "./shared.js";

// Before loadDotenv(), so a repo's own .env can't redirect the relay.
const FREE = freeConfig(process.env);

// Load .env from the current directory (not the project root — this runs
// inside the user's target repo, so honor what's right here). Real env vars
// win: loadEnvFile does not overwrite existing ones. Node >=20.12.
function loadDotenv(): void {
  const here = path.join(process.cwd(), ".env");
  if (!existsSync(here)) return;
  try {
    process.loadEnvFile(here);
  } catch {
    // malformed .env — let the missing-key error surface naturally
  }
}
loadDotenv();

const DEFAULT_BUDGET = 600_000;
const DEFAULT_PRICE_PER_M = 0.075; // USD per 1M input tokens

interface Opts {
  include: string[];
  exclude: string[];
  dryRun: boolean;
  maxTokens: string;
  yes: boolean;
  free: boolean;
}

/** How this run pays for the model: the user's own key, or a free prompt. */
type Access = { kind: "key"; apiKey: string } | { kind: "free"; config: FreeConfig };

const isInteractive = (): boolean => Boolean(stdin.isTTY && stdout.isTTY);

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = (await rl.question(question)).trim();
  rl.close();
  return answer;
}

async function confirm(question: string): Promise<boolean> {
  return /^y(es)?$/i.test(await ask(question));
}

/** Like ask(), but what the user types or pastes is not shown. */
async function askHidden(question: string): Promise<string> {
  stdout.write(question);
  const silent = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: stdin, output: silent, terminal: true });
  const answer = (await rl.question("")).trim();
  rl.close();
  stdout.write("\n");
  return answer;
}

/** Decide who pays, asking when there's no key. Null means stop (already explained). */
async function chooseAccess(wantFree: boolean): Promise<Access | null> {
  if (wantFree) {
    if (FREE) return { kind: "free", config: FREE };
    stderr.write(chalk.red("Free prompts aren't available in this version. Use your own OpenRouter key.\n"));
    return null;
  }

  // Key precedence: real env > cwd .env (loaded above) > ~/.repo-whisperer.env.
  const existing = process.env.OPENROUTER_API_KEY || readGlobalApiKey();
  if (existing) return { kind: "key", apiKey: existing };

  if (!isInteractive()) {
    stderr.write(
      chalk.red(
        "OPENROUTER_API_KEY is not set. Get a key at https://openrouter.ai/keys\n" +
          "Set it as an env var, in a .env in this folder, or in " +
          `${globalEnvPath()}:\n` +
          "  OPENROUTER_API_KEY=sk-or-...\n" +
          (FREE ? `Or pass --free to use one of ${FREE_PROMPTS} free prompts (GitHub sign-in).\n` : ""),
      ),
    );
    return null;
  }

  if (FREE) {
    stdout.write(
      "No OpenRouter key found. How do you want to run this?\n" +
        "  1) Use my own OpenRouter key\n" +
        `  2) Use a free prompt (${FREE_PROMPTS} per person, GitHub sign-in)\n`,
    );
    const choice = await ask("Choose 1 or 2: ");
    if (choice === "2") return { kind: "free", config: FREE };
    if (choice !== "1") {
      stderr.write(chalk.dim("aborted.\n"));
      return null;
    }
  }

  stdout.write("Get a key at https://openrouter.ai/keys\n");
  const apiKey = await askHidden("Paste your OpenRouter key (hidden): ");
  if (!looksLikeApiKey(apiKey)) {
    stderr.write(chalk.red("That doesn't look like an OpenRouter key (sk-or-...).\n"));
    return null;
  }
  if (await confirm(`Save it to ${globalEnvPath()} for next time? [y/N] `)) saveGlobalApiKey(apiKey);
  return { kind: "key", apiKey };
}

async function signIn(config: FreeConfig): Promise<string> {
  if (!isInteractive()) throw new Error("Free prompts need a GitHub sign-in. Run once in a terminal first.");
  const token = await githubLogin(config.clientId, {
    fetch,
    now: Date.now,
    sleep: (ms) => sleep(ms),
    show: (url, code) =>
      stderr.write(`Sign in with GitHub (public profile only): open ${chalk.cyan(url)} and enter ${chalk.bold(code)}\n`),
  });
  saveToken(token);
  return token;
}

/** Run one free prompt, signing in when needed and once more if the sign-in expired. */
async function runFree(config: FreeConfig, body: string): Promise<StreamResult> {
  const send = async (token: string): Promise<StreamResult> => {
    const result = await streamFreeChat({
      relayUrl: config.relayUrl,
      token,
      body,
      onToken: (t) => stdout.write(t),
    });
    if (result.remaining !== null) {
      stderr.write(chalk.dim(`\nfree prompts left: ${result.remaining} of ${FREE_PROMPTS}`));
    }
    return result;
  };

  const saved = readToken();
  if (!saved) return send(await signIn(config));
  try {
    return await send(saved);
  } catch (err) {
    if (!(err instanceof RelayError) || err.code !== "bad_token") throw err;
    deleteToken();
    return send(await signIn(config));
  }
}

function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

async function run(question: string, opts: Opts): Promise<number> {
  const root = await findRoot(process.cwd());
  const budget = Number(opts.maxTokens) || DEFAULT_BUDGET;

  stderr.write(chalk.dim(`root: ${root}\n`));
  const { files, skipped } = await listFiles(root, opts.include, opts.exclude);

  if (files.length === 0) {
    stderr.write(chalk.red("No files to send. Check --include/--exclude filters.\n"));
    return 1;
  }

  if (opts.dryRun) {
    stdout.write(`${files.length} files, ${skipped.length} skipped:\n`);
    for (const f of files) {
      const t = estimateTokens(f.content);
      stdout.write(`  ${fmtInt(t).padStart(8)}  ${f.path}\n`);
    }
    if (skipped.length > 0) {
      stdout.write(`\nskipped:\n`);
      for (const s of skipped) {
        stdout.write(`  ${s.reason.padEnd(22)} ${s.path}\n`);
      }
    }
    const bundle = buildBundle(files);
    stdout.write(`\nestimated total: ${fmtInt(estimateTokens(bundle))} tokens\n`);
    return 0;
  }

  const access = await chooseAccess(opts.free);
  if (!access) return 1;
  // Free prompts always use the default model; the relay picks it.
  const model = (access.kind === "key" && process.env.WHISPER_MODEL) || DEFAULT_MODEL;

  const bundle = buildBundle(files);
  const estTokens = estimateTokens(bundle + "\n\n" + question);

  if (estTokens > budget) {
    const largest = [...files]
      .sort((a, b) => estimateTokens(b.content) - estimateTokens(a.content))
      .slice(0, 5)
      .map((f) => `${f.path} ${fmtInt(estimateTokens(f.content))}`)
      .join(", ");
    stderr.write(
      chalk.red(
        `Bundle is ${fmtInt(estTokens)} tokens, over the ${fmtInt(budget)} budget.\n` +
          `Trim with --include/--exclude (largest: ${largest}), or raise --max-tokens.\n`,
      ),
    );
    return 1;
  }

  const freeBody = access.kind === "free" ? freeRequestBody(bundle, question) : "";
  if (Buffer.byteLength(freeBody) > FREE_MAX_BYTES || (freeBody && question.length > FREE_MAX_QUESTION_CHARS)) {
    stderr.write(
      chalk.red(
        `Too large for a free prompt (${fmtInt(Buffer.byteLength(freeBody))} of ${fmtInt(FREE_MAX_BYTES)} bytes; ` +
          `questions up to ${fmtInt(FREE_MAX_QUESTION_CHARS)} characters).\n` +
          "Narrow it with --include/--exclude, or use your own OpenRouter key.\n",
      ),
    );
    return 1;
  }

  const pricePerM = Number(process.env.WHISPER_INPUT_PRICE) || DEFAULT_PRICE_PER_M;
  const estCost = (estTokens / 1_000_000) * pricePerM;

  if (!opts.yes) {
    const ok = await confirm(
      access.kind === "free"
        ? `Send about ${fmtInt(estTokens)} tokens to ${model} as a free prompt? ` +
            "Your code passes through the repo-whisperer relay and OpenRouter. [y/N] "
        : `Send about ${fmtInt(estTokens)} tokens (~$${estCost.toFixed(4)}) to ${model}? [y/N] `,
    );
    if (!ok) {
      stderr.write(chalk.dim("aborted.\n"));
      return 1;
    }
  }

  stderr.write(chalk.dim(`sending ${fmtInt(estTokens)} tokens to ${model}...\n`));
  let result: StreamResult;
  try {
    result =
      access.kind === "free"
        ? await runFree(access.config, freeBody)
        : await streamChat({
            apiKey: access.apiKey,
            model,
            system: SYSTEM_PROMPT,
            bundle,
            question,
            onToken: (t) => stdout.write(t),
          });
  } catch (err) {
    stderr.write(`\n${chalk.red(err instanceof Error ? err.message : String(err))}\n`);
    return 1;
  }
  stdout.write("\n");

  const usage = result.usage;
  if (usage && usage.prompt_tokens != null) {
    const cost = usage.cost != null ? `$${usage.cost.toFixed(4)}` : "cost unknown";
    stderr.write(
      chalk.dim(
        `usage: ${fmtInt(usage.prompt_tokens)} in / ${fmtInt(usage.completion_tokens ?? 0)} out tokens, ${cost} (per API)\n`,
      ),
    );
  } else {
    stderr.write(
      chalk.dim(`usage not reported by API; estimate was ${fmtInt(estTokens)} tokens\n`),
    );
  }

  const { missing } = verifyCitations(result.answer, files.map((f) => f.path));
  for (const m of missing) {
    stderr.write(chalk.yellow(`⚠ cited path not in bundle: ${m}\n`));
  }

  return 0;
}

const program = new Command();
program
  .name("whisper")
  .description("Ask a question about this repo; get a cited answer.")
  .version(__VERSION__, "-V, --version", "print the version and exit")
  .argument("<question>", "the question to ask")
  .option("--include <glob>", "only include files matching glob (repeatable)", (v: string, prev: string[]) => [...prev, v], [])
  .option("--exclude <glob>", "exclude files matching glob (repeatable)", (v: string, prev: string[]) => [...prev, v], [])
  .option("--dry-run", "show file list and token estimate, no API call", false)
  .option("--max-tokens <n>", "token budget", "600000")
  .option("--yes", "skip the send confirmation", false)
  .option("--free", `use a free prompt (${FREE_PROMPTS} per person, GitHub sign-in)`, false)
  .action(async (question: string, opts: Opts) => {
    process.exitCode = await run(question, opts);
  });

await program.parseAsync(process.argv);
