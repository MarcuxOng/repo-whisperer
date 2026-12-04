// npm audit wrapper. `npm run` forwards the user's global npm config into
// child processes, and a global `allow-scripts` setting makes the nested
// `npm audit` fail with EALLOWSCRIPTS ("not allowed in project-scoped
// installs"). Stripping that env var before spawning makes the audit work
// the same locally and in CI.
import { spawnSync } from "node:child_process";

const env = { ...process.env };
delete env.npm_config_allow_scripts;

const res = spawnSync("npm", ["audit", "--audit-level=high"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env,
});

process.exit(res.status ?? 1);
