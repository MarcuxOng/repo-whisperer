import { describe, expect, it } from "vitest";
import { globalEnvPath, readGlobalApiKey } from "../src/keys.js";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function tempHome(files: Record<string, string>): string {
  const home = mkdtempSync(path.join(os.tmpdir(), "rw-keys-"));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(home, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return home;
}

describe("globalEnvPath", () => {
  it("puts .repo-whisperer.env in the home dir", () => {
    expect(globalEnvPath("/home/u").replace(/\\/g, "/")).toBe("/home/u/.repo-whisperer.env");
  });
});

describe("readGlobalApiKey", () => {
  it("returns undefined when the file is missing", () => {
    expect(readGlobalApiKey(tempHome({}))).toBeUndefined();
  });

  it("reads a plain key=value line", () => {
    const home = tempHome({ ".repo-whisperer.env": "OPENROUTER_API_KEY=sk-or-123\n" });
    expect(readGlobalApiKey(home)).toBe("sk-or-123");
  });

  it("reads export KEY=value and quoted values", () => {
    const home = tempHome({
      ".repo-whisperer.env": 'export OPENROUTER_API_KEY="sk-or-abc"\n',
    });
    expect(readGlobalApiKey(home)).toBe("sk-or-abc");
  });

  it("ignores comments, other keys, and empty values", () => {
    const home = tempHome({
      ".repo-whisperer.env": [
        "# my openrouter key",
        "WHISPER_MODEL=z-ai/glm-5.3-flash",
        "OPENROUTER_API_KEY=",
        "OPENROUTER_API_KEY=sk-or-real",
      ].join("\n"),
    });
    expect(readGlobalApiKey(home)).toBe("sk-or-real");
  });

  it("tolerates CRLF line endings", () => {
    const home = tempHome({ ".repo-whisperer.env": "OPENROUTER_API_KEY=sk-or-crlf\r\n" });
    expect(readGlobalApiKey(home)).toBe("sk-or-crlf");
  });
});
