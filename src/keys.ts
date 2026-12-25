// Global API-key fallback, so `whisper` works in repos without a cwd `.env`.
//
// Precedence (highest wins):
//   1. real environment variable OPENROUTER_API_KEY
//   2. .env in the current directory (loaded in cli.ts via process.loadEnvFile,
//      which never overwrites already-set vars)
//   3. ~/.repo-whisperer.env  ← this module
//
// The global file holds ONLY the user's own key; it never ships with the
// package. We read just the OPENROUTER_API_KEY line from it (rather than
// process.loadEnvFile) so the cwd .env stays the sole authority for the
// optional WHISPER_MODEL / WHISPER_INPUT_PRICE settings.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Where the global fallback file lives for a given home directory. */
export function globalEnvPath(home: string = os.homedir()): string {
  return path.join(home, ".repo-whisperer.env");
}

/** Loose shape check, to catch pasting the wrong thing. */
export function looksLikeApiKey(s: string): boolean {
  return /^sk-or-[\w-]{10,}$/.test(s);
}

/**
 * Save the user's own key to the global file. Appends, so other lines in an
 * existing file survive; only called when the file has no usable key yet.
 */
export function saveGlobalApiKey(key: string, home: string = os.homedir()): void {
  const file = globalEnvPath(home);
  const prefix = existsSync(file) ? "\n" : "";
  appendFileSync(file, `${prefix}OPENROUTER_API_KEY=${key}\n`, { mode: 0o600 });
}

/**
 * Read OPENROUTER_API_KEY out of the global fallback file.
 * Returns undefined if the file is missing, unreadable, or has no key line.
 * Accepts `KEY=value`, `export KEY=value`, and single/double-quoted values;
 * ignores blank lines and `#` comments; first matching line wins.
 */
export function readGlobalApiKey(home: string = os.homedir()): string | undefined {
  const file = globalEnvPath(home);
  if (!existsSync(file)) return undefined;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined; // unreadable — fall through to the missing-key error
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?OPENROUTER_API_KEY\s*=\s*(.*?)\s*$/);
    const raw = m?.[1];
    if (raw == null || raw === "") continue;
    const value = raw.replace(/^["']|["']$/g, "");
    if (value === "") continue;
    return value;
  }
  return undefined;
}
