import { describe, expect, it } from "vitest";
import path from "node:path";
import { findRoot, listFiles } from "../src/collect.js";

const FIXTURE = path.resolve(__dirname, "fixtures", "mini-repo");

describe("findRoot", () => {
  it("falls back to cwd when not a git repo", async () => {
    // A path with no git parent. Use a fresh temp dir.
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const tmp = mkdtempSync(path.join(tmpdir(), "rw-root-"));
    expect(await findRoot(tmp)).toBe(tmp);
  });
});

describe("listFiles filtering", () => {
  it("collects text files and skips secrets/locks/binary/oversized", async () => {
    const { files, skipped } = await listFiles(FIXTURE, [], []);

    const paths = files.map((f) => f.path);
    expect(paths).toContain("src/a.ts");
    expect(paths).toContain("src/nested/b.ts");
    expect(paths).toContain("README.md");
    // .env.example is documentation, not a secret — allowed through.
    expect(paths).toContain(".env.example");

    const skippedMap = new Map(skipped.map((s) => [s.path, s.reason]));
    expect(skippedMap.get(".env")).toBe("secret");
    expect(skippedMap.get("package-lock.json")).toBe("lock file");
    expect(skippedMap.get("img.png")).toBe("binary");
    expect(skippedMap.get("big.txt")).toBe("over 200KB");
    expect(skippedMap.get("binary.dat")).toBe("binary"); // null-byte sniff
  });

  it("--include narrows the set", async () => {
    const { files, skipped } = await listFiles(FIXTURE, ["src/**"], []);
    const paths = files.map((f) => f.path);
    expect(paths).toContain("src/a.ts");
    expect(paths).toContain("src/nested/b.ts");
    expect(paths).not.toContain("README.md");
    expect(skipped.some((s) => s.path === "README.md")).toBe(true);
  });

  it("--exclude removes matches", async () => {
    const { files } = await listFiles(FIXTURE, [], ["src/**"]);
    const paths = files.map((f) => f.path);
    expect(paths).not.toContain("src/a.ts");
    expect(paths).toContain("README.md");
  });
});
