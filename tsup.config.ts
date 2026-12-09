import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

// Read the version straight from package.json rather than trusting
// process.env.npm_package_version, which npm only sets for `npm run`/`npx`
// invocations — any other way of running tsup would silently bake a
// fallback version into dist/cli.js.
const pkg = JSON.parse(readFileSync("./package.json", "utf8")) as {
  version: string;
};

export default defineConfig({
  entry: ["src/cli.ts"],
  format: ["esm"],
  clean: true,
  // Inject the package version at build time (dist/cli.js only — the src
  // tree keeps a placeholder so tsc --noEmit stays honest).
  define: {
    __VERSION__: JSON.stringify(pkg.version),
  },
  // tsup preserves the source's shebang; no banner needed.
});
