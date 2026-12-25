// Check that file paths the model cited actually exist in the bundle.
// Models invent paths; a citation you can't trace to a file is not to be
// trusted (see INFO.md Risks).

const BACKTICKED = /`([^`\n]+?)`/g;
const BARE_PATH = /\b[\w.\-/]+\.[A-Za-z0-9]{1,8}\b/g;

/** Path-like strings that are clearly not file citations. */
const NOISE = new Set([
  "e.g", "i.e", "etc",
]);

// Home paths and bare env filenames in prose. BARE_PATH starts at a word
// character, so it would otherwise report "~/.foo.env" as "foo.env".
const PROSE_NOISE = /~\/[\w.\-/]+|(?<![\w.\-/])\.env(?:\.[\w-]+)*/g;

const VERSION_OR_NUMBER = /^v?\d+(?:\.\d+)+(?:-[\w.]+)?$/i;
const ENV_FILE = /^\.env(?:\.[\w-]+)*$/i;
const MODEL_ID = /^([\w.-]+)\/([\w.-]+)(?::[a-z]+)?$/i;
const FILE_EXTENSION = /\.[a-z][a-z0-9]{0,7}$/i;

/**
 * Names that look like paths but aren't repo citations: home paths, bare env
 * filenames, version numbers/decimals, and model ids (`vendor/name-4.5`). Only consulted for strings
 * that matched no bundled file. Kept narrow, since anything matched here is
 * an invented path we'd fail to report: a model id needs a hyphen and a digit,
 * no file extension, and a vendor that isn't a directory in the bundle.
 */
function isNonCitation(s: string, dirNames: Set<string>): boolean {
  if (s.startsWith("~/") || ENV_FILE.test(s) || VERSION_OR_NUMBER.test(s)) return true;
  const [, vendor, name] = MODEL_ID.exec(s) ?? [];
  if (!vendor || !name) return false;
  return (
    name.includes("-") &&
    /\d/.test(name) &&
    !FILE_EXTENSION.test(name) &&
    !dirNames.has(vendor.toLowerCase())
  );
}

/** Every folder containing a bundled file: "a/b/c.ts" gives "a" and "a/b". */
function parentDirs(paths: Iterable<string>): Set<string> {
  const dirs = new Set<string>();
  for (const p of paths) {
    for (let i = p.indexOf("/"); i !== -1; i = p.indexOf("/", i + 1)) dirs.add(p.slice(0, i));
  }
  return dirs;
}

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
  // Backticked paths are already collected whole; rescanning them would add
  // fragments. Other spans (e.g. commands) can still contain bare paths.
  const prose = answer
    .replace(BACKTICKED, (span, inner: string) => (looksLikePath(inner) ? " " : span))
    .replace(PROSE_NOISE, " ");
  for (const m of prose.matchAll(BARE_PATH)) add(m[0] ?? "");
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
 * references (`src/cli.ts:120`) are stripped before matching. Unmatched
 * strings that aren't repo citations (see isNonCitation) are dropped.
 */
export function verifyCitations(
  answer: string,
  knownPaths: string[],
): { cited: string[]; missing: string[] } {
  const knownLower = new Set(knownPaths.map((p) => p.toLowerCase()));
  const knownDirs = parentDirs(knownLower);
  const dirNames = new Set([...knownDirs].flatMap((d) => d.split("/")));
  const cited: string[] = [];
  const missing: string[] = [];

  for (const raw of extractCitedPaths(answer)) {
    const candidate = stripLineRef(raw);
    if (!candidate || !looksLikePath(candidate)) continue;
    const c = candidate.toLowerCase();
    let ok = knownLower.has(c) || knownDirs.has(c.replace(/^\.\//, "").replace(/\/$/, ""));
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
    } else if (!isNonCitation(candidate, dirNames)) {
      if (!missing.includes(candidate)) missing.push(candidate);
    }
  }
  return { cited, missing };
}
