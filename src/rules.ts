// Denylists and filter predicates. Pure data + one pure function so it is
// trivially testable. Order of checks matters: secrets are reported before
// size, so a 300KB .env says "secret", not "size".

/** Directories never worth sending, regardless of user intent. */
export const ALWAYS_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "out",
  ".next",
  ".cache",
  ".wrangler",
  "coverage",
  "target",
  ".idea",
  ".vscode",
  ".DS_Store",
]);

/** Extensions we treat as binary and never send. */
export const BINARY_EXTS = new Set([
  // images
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "icns", "svg", "tif",
  "tiff", "avif", "heic",
  // documents
  "pdf",
  // archives
  "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar", "war",
  // compiled / native
  "class", "exe", "dll", "so", "dylib", "bin", "wasm", "obj", "lib", "a",
  "o", "pdb", "pyd", "iso", "dmg", "pkg", "deb", "rpm", "apk",
  // media
  "mp3", "mp4", "m4a", "mov", "avi", "mkv", "flac", "ogg", "wav", "webm",
  // fonts
  "woff", "woff2", "ttf", "otf", "eot",
  // databases
  "sqlite", "db", "mdb",
]);

/** Lock files: exact basenames, never useful in a prompt. */
export const LOCK_FILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "poetry.lock",
  "uv.lock",
  "Cargo.lock",
  "go.sum",
  "composer.lock",
  "Gemfile.lock",
  "Pipfile.lock",
  "Podfile.lock",
  "packages.lock.json",
]);

/**
 * Secret patterns matched against the basename. Env example files are
 * deliberately allowed — they are documentation, not credentials.
 */
export const SECRET_PATTERNS: RegExp[] = [
  /^\.env$/i,
  /^\.env\..+$/i,
  /\.env$/i, // prod.env, and our own ~/.repo-whisperer.env
  /^\.repo-whisperer/i,
  /^\.dev\.vars/i,
  /^\.env\..*\.(example|sample)$/i, // kept out of the deny via allowlist below
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /\.keystore$/i,
  /^id_rsa/i,
  /^id_dsa/i,
  /^id_ecdsa/i,
  /^id_ed25519/i,
  /^credentials/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /^secrets?(\.|$)/i,
  /^service-account.*\.json$/i,
  /^auth\.json$/i,
  /\.tfstate$/i,
  /\.tfvars$/i,
];

/** Files whose content is credentials-by-construction (MCP servers etc). */
export const SECRET_NAMES = new Set([
  ".mcp.json",
  "mcp.json",
]);

/** Single file size cap. */
export const MAX_FILE_BYTES = 200 * 1024;

/** Extensions that are known-text; skip the null-byte sniff for them. */
const KNOWN_TEXT_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "md", "txt", "yml", "yaml",
  "toml", "ini", "cfg", "css", "scss", "html", "xml", "sh", "bash", "py",
  "rb", "go", "rs", "java", "kt", "c", "h", "cpp", "hpp", "cs", "php", "sql",
  "graphql", "vue", "svelte", "swift", "dart", "lock", "gitignore",
  "editorconfig", "env", "log", "csv", "example", "sample",
]);

/** Files that are always safe to read even without a known extension. */
const ALWAYS_TEXT_NAMES = new Set([
  "makefile", "dockerfile", "license", "licence", "readme", "changelog",
  "notice", "authors", "contributors",
]);

export function ext(name: string): string {
  const i = name.lastIndexOf(".");
  if (i <= 0) return "";
  return name.slice(i + 1).toLowerCase();
}

export function isSecret(path: string): boolean {
  const base = path.split("/").pop() ?? path;
  if (SECRET_NAMES.has(base.toLowerCase())) return true;
  // .env.example / .env.sample (and .env.foo.example) are documentation, not secrets.
  if (/^\.env(\.[^.]+)?\.(example|sample)$/i.test(base)) return false;
  return SECRET_PATTERNS.some((p) => p.test(base));
}

export function isLockFile(path: string): boolean {
  const base = path.split("/").pop() ?? path;
  return LOCK_FILES.has(base.toLowerCase());
}

export function isBinaryByExt(path: string): boolean {
  return BINARY_EXTS.has(ext(path.split("/").pop() ?? path));
}

export function mightBeText(path: string): boolean {
  const base = path.split("/").pop() ?? path;
  if (ALWAYS_TEXT_NAMES.has(base.toLowerCase().replace(/\..*$/, ""))) return true;
  const e = ext(base);
  if (e === "") return true; // unknown: needs the null-byte sniff
  return KNOWN_TEXT_EXTS.has(e);
}

/**
 * The single filter entry point. Returns a reason string when the file must
 * be skipped, or null when it passes.
 */
export function filterReason(path: string, sizeBytes: number): string | null {
  if (isSecret(path)) return "secret";
  if (isLockFile(path)) return "lock file";
  if (isBinaryByExt(path)) return "binary";
  if (sizeBytes > MAX_FILE_BYTES) return "over 200KB";
  return null;
}
