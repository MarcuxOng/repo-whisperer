import { describe, expect, it } from "vitest";
import { extractCitedPaths, stripLineRef, verifyCitations } from "../src/verify.js";

describe("extractCitedPaths", () => {
  it("finds backticked and bare paths", () => {
    const answer = "See `src/auth/login.ts` and package.json for details.";
    const paths = extractCitedPaths(answer);
    expect(paths).toContain("src/auth/login.ts");
    expect(paths).toContain("package.json");
  });
});

describe("verifyCitations", () => {
  const known = ["src/auth/login.ts", "src/a.ts", "README.md"];

  it("flags invented paths", () => {
    const answer = "Handled in `src/auth/login.ts:12` and also `nope/ghost.ts`.";
    const { cited, missing } = verifyCitations(answer, known);
    expect(cited).toContain("src/auth/login.ts");
    expect(missing).toContain("nope/ghost.ts");
  });

  it("is suffix-tolerant", () => {
    const answer = "See `repo-whisperer/src/a.ts`.";
    const { cited, missing } = verifyCitations(answer, known);
    expect(cited).toContain("repo-whisperer/src/a.ts");
    expect(missing).not.toContain("repo-whisperer/src/a.ts");
  });

  it("is case-insensitive", () => {
    const answer = "`SRC/A.TS` has it.";
    const { missing } = verifyCitations(answer, known);
    expect(missing).toHaveLength(0);
  });

  it("strips trailing line references before matching", () => {
    const answer =
      "Root finding lives in `src/a.ts:37-45`, details in " +
      "`src/a.ts:57-71`, one line in `src/a.ts:120`, " +
      "anchor style in `src/auth/login.ts#L54`.";
    const { cited, missing } = verifyCitations(answer, known);
    expect(missing).toHaveLength(0);
    expect(cited).toContain("src/a.ts");
    expect(cited).toContain("src/auth/login.ts");
  });

  it("still flags invented paths that carry line refs", () => {
    const answer = "See `nope/ghost.ts:10-20`.";
    const { missing } = verifyCitations(answer, known);
    expect(missing).toContain("nope/ghost.ts");
  });

  it("does not strip colons that are part of a path", () => {
    expect(stripLineRef("weird:dir/file.ts")).toBe("weird:dir/file.ts");
  });
});

describe("verifyCitations noise", () => {
  const known = ["src/auth/login.ts", "src/a.ts", "README.md"];
  const missingIn = (answer: string, paths = known): string[] =>
    verifyCitations(answer, paths).missing;

  it.each([
    ["backticked model id", "Uses `z-ai/glm-5.3-flash` by default."],
    ["bare model id", "Uses z-ai/glm-5.3-flash by default."],
    ["model id with variant", "Try `meta-llama/llama-3.1-8b:free`."],
    ["bare-name env file", "Put the key in `.env` or `.env.local`."],
    ["env file in prose", "Copy .env.example to .env first."],
    ["backticked home path", "Falls back to `~/.repo-whisperer.env`."],
    ["home path in prose", "Falls back to ~/.repo-whisperer.env last."],
    ["version numbers", "Since v0.1.9 (or `1.2.3-beta.1`), needs 22.12.0."],
    ["decimals", "Costs $0.075 per million tokens."],
    ["bundled folders", "See `src/`, `src/auth` and `./src/auth/`."],
  ])("ignores %s", (_name, answer) => {
    expect(missingIn(answer)).toEqual([]);
  });

  it.each([
    ["src/fake.ts"],
    ["config/.env"],
    ["src/fake-v2"],
    ["auth/login-v2"],
    ["ghost/client-v2.ts"],
    ["ghost/handlers"],
    ["src/ghost/"],
    ["auth/"],
    ["v2.ts"],
    ["prod.env"],
  ])("still flags %s", (path) => {
    expect(missingIn(`See \`${path}\`.`)).toEqual([path]);
  });

  it("still flags invented paths in prose and inside backticked commands", () => {
    expect(missingIn("See src/fake.ts.")).toEqual(["src/fake.ts"]);
    expect(missingIn("Run `node dist/ghost.js`.")).toEqual(["dist/ghost.js"]);
  });

  it("counts a noise-looking name as cited when it is really bundled", () => {
    const { cited, missing } = verifyCitations("See `.env.example`.", [".env.example"]);
    expect(cited).toEqual([".env.example"]);
    expect(missing).toEqual([]);
  });
});
