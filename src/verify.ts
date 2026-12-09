// Check that file paths the model cited actually exist in the bundle.
// Models invent paths; a citation you can't trace to a file is not to be
// trusted (see INFO.md Risks).

const BACKTICKED = /`([^`\n]+?)`/g;
const BARE_PATH = /\b[\w.\-/]+\.[A-Za-z0-9]{1,8}\b/g;

/** Path-like strings that are clearly not file citations. */
const NOISE = new Set([
  "e.g", "i.e", "etc",
]);

function looksLikePath(s: string): boolean {
  if (s.length < 4 || s.length > 256) return false;
  if (NOISE.has(s.toLowerCase())) return false;
  if (/\s/.test(s)) return false;
  // must contain a dot (extension) or a slash (directory)
  return s.includes("/") || /\.[A-Za-z0-9]{1,8}$/.test(s);
}

/**
 * Candidate paths cited in the answer: backticked strings first, then
 * bare path-like tokens. Deduplicated, order preserved.
 */
export function extractCitedPaths(answer: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (s: string): void => {
    if (!looksLikePath(s)) return;
    if (seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  for (const m of answer.matchAll(BACKTICKED)) add(m[1] ?? "");
  for (const m of answer.matchAll(BARE_PATH)) add(m[0] ?? "");
  return out;
}

/**
 * Strip a trailing line reference from a cited path: `src/cli.ts:120-144`,
 * `src/cli.ts:12`, `src/cli.ts#L37` all normalize to `src/cli.ts`. Models
 * habitually cite "path:lines" because the bundle shows numbered lines.
 */
export function stripLineRef(p: string): string {
  return p.replace(/[:#]L?\d+(?:[-–]L?\d+)?$/, "");
}

/**
 * Verify citations against the set of bundled file paths. Matching is
 * case-insensitive and suffix-tolerant: the model may cite `src/cli.ts`
 * when the bundle listed `repo-whisperer/src/cli.ts`. Trailing line
 * references (`src/cli.ts:120`) are stripped before matching.
 */
export function verifyCitations(
  answer: string,
  knownPaths: string[],
): { cited: string[]; missing: string[] } {
  const knownLower = new Set(knownPaths.map((p) => p.toLowerCase()));
  const cited: string[] = [];
  const missing: string[] = [];

  for (const raw of extractCitedPaths(answer)) {
    const candidate = stripLineRef(raw);
    if (!candidate || !looksLikePath(candidate)) continue;
    const c = candidate.toLowerCase();
    let ok = knownLower.has(c);
    if (!ok) {
      // suffix-tolerant: the model may cite a longer path than the bundle
      // used, so a known path must be the tail of the candidate.
      for (const k of knownLower) {
        if (c.endsWith("/" + k)) {
          ok = true;
          break;
        }
      }
    }
    if (ok) {
      if (!cited.includes(candidate)) cited.push(candidate);
    } else {
      if (!missing.includes(candidate)) missing.push(candidate);
    }
  }
  return { cited, missing };
}
