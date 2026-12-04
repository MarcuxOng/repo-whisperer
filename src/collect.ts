// Find the project root, list its files, and filter them.
//
// Git path: `git ls-files -z --cached --others --exclude-standard` — already
// respects .gitignore. Fallback: manual walk with the `ignore` package seeded
// from a root .gitignore. Both converge on the same filter pipeline.

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import ignore from "ignore";
import {
  ALWAYS_SKIP_DIRS,
  filterReason,
  mightBeText,
} from "./rules.js";

export interface FileEntry {
  /** Root-relative, forward slashes. */
  path: string;
  content: string;
}

export interface SkippedEntry {
  path: string;
  reason: string;
}

export interface CollectResult {
  files: FileEntry[];
  skipped: SkippedEntry[];
}

const MAX_DEPTH = 20;
const NULL_BYTE_SNIFF_BYTES = 8192;

/** Find the git root; fall back to cwd when not in a repo. */
export async function findRoot(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileP("git", ["rev-parse", "--show-toplevel"], cwd);
    const root = stdout.trim();
    return root || cwd;
  } catch {
    return cwd;
  }
}

function execFileP(cmd: string, args: string[], cwd: string): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve({ stdout });
    });
  });
}

/** List candidate paths before reading contents. */
async function listCandidates(root: string): Promise<string[]> {
  try {
    const { stdout } = await execFileP(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      root,
    );
    return stdout
      .split("\0")
      .map((p) => p.replace(/\\/g, "/"))
      .filter((p) => p.length > 0);
  } catch {
    return walk(root);
  }
}

/** Recursive walk fallback honoring a root .gitignore. */
async function walk(root: string): Promise<string[]> {
  const ig = ignore();
  try {
    const gi = await fs.readFile(path.join(root, ".gitignore"), "utf8");
    ig.add(gi);
  } catch {
    // no .gitignore — fine
  }

  const out: string[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = path.relative(root, path.join(dir, e.name)).replace(/\\/g, "/");
      if (e.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(e.name)) continue;
        if (ig.ignores(rel + "/")) continue;
        await visit(path.join(dir, e.name), depth + 1);
      } else if (e.isFile()) {
        if (ig.ignores(rel)) continue;
        out.push(rel);
      }
    }
  };
  await visit(root, 0);
  return out;
}

export async function listFiles(
  root: string,
  include: string[],
  exclude: string[],
): Promise<CollectResult> {
  const candidates = await listCandidates(root);

  // User globs: exclude wins over include; include narrows when present.
  const ig = ignore();
  for (const g of exclude) ig.add(g);
  if (include.length > 0) {
    const keep = ignore();
    for (const g of include) keep.add(g);
    // `ignore` has no negation, so filter through both manually below.
  }
  const includeIg = include.length > 0 ? ignore().add(include) : null;

  const files: FileEntry[] = [];
  const skipped: SkippedEntry[] = [];

  for (const rel of candidates) {
    if (ALWAYS_SKIP_DIRS.has(rel.split("/")[0] ?? "")) continue;
    if (exclude.length > 0 && ig.ignores(rel)) {
      skipped.push({ path: rel, reason: "excluded (--exclude)" });
      continue;
    }
    if (includeIg && !includeIg.ignores(rel)) {
      skipped.push({ path: rel, reason: "not matched by --include" });
      continue;
    }

    const abs = path.join(root, rel);
    let stat;
    try {
      stat = await fs.stat(abs);
    } catch {
      continue; // deleted between listing and read
    }
    if (!stat.isFile()) continue;

    const reason = filterReason(rel, stat.size);
    if (reason) {
      skipped.push({ path: rel, reason });
      continue;
    }

    let content: string;
    try {
      const buf = await fs.readFile(abs);
      if (!mightBeText(rel)) {
        skipped.push({ path: rel, reason: "binary" });
        continue;
      }
      if (buf.subarray(0, NULL_BYTE_SNIFF_BYTES).includes(0)) {
        skipped.push({ path: rel, reason: "binary" });
        continue;
      }
      content = buf.toString("utf8");
    } catch {
      skipped.push({ path: rel, reason: "unreadable" });
      continue;
    }

    files.push({ path: rel, content });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, skipped };
}
