// Flat config. Ignores build output and the fixture mini-repo (it contains
// deliberately bad files — fake secrets, binaries — that must never be
// "fixed" into validity).
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // .claude/skills is vendored reference material — never lint or reflow it.
    ignores: [
      "dist/**",
      "node_modules/**",
      "tests/fixtures/**",
      ".claude/**",
      "*.config.js",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Plain Node scripts (scripts/*.mjs): TS files get no-undef suppression
    // via typescript-eslint, but .mjs files need the globals declared.
    files: ["**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
      },
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
);
