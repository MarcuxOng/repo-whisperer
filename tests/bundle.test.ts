import { describe, expect, it } from "vitest";
import { buildBundle, estimateTokens, renderFile, renderTree } from "../src/bundle.js";
import type { FileEntry } from "../src/collect.js";

describe("renderTree", () => {
  it("renders a sorted ASCII tree", () => {
    const tree = renderTree(["src/nested/b.ts", "src/a.ts", "README.md"]);
    const lines = tree.split("\n");
    // alphabetical: README.md sorts before src/
    expect(lines[0]).toContain("README.md");
    expect(tree).toContain("└── src/");
    expect(tree).toContain("    └── nested/");
    expect(tree).toContain("b.ts");
  });
});

describe("renderFile", () => {
  it("headers and numbers lines", () => {
    const f: FileEntry = { path: "src/a.ts", content: "one\ntwo\nthree\n" };
    const out = renderFile(f);
    expect(out.startsWith("=== src/a.ts ===\n")).toBe(true);
    expect(out).toContain("     1  one");
    expect(out).toContain("     2  two");
    expect(out).toContain("     3  three");
  });
});

describe("buildBundle", () => {
  it("tree comes first, then files", () => {
    const files: FileEntry[] = [
      { path: "src/a.ts", content: "x\n" },
      { path: "README.md", content: "hi\n" },
    ];
    const bundle = buildBundle(files);
    expect(bundle.indexOf("README.md")).toBeLessThan(bundle.indexOf("=== src/a.ts ==="));
    expect(bundle).toContain("=== src/a.ts ===");
  });
});

describe("estimateTokens", () => {
  it("is ceil(chars/4)", () => {
    expect(estimateTokens("abcd".repeat(100))).toBe(100);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("")).toBe(0);
  });
});
