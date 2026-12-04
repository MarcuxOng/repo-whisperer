import { describe, expect, it } from "vitest";
import { extractCitedPaths, verifyCitations } from "../src/verify.js";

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
});
