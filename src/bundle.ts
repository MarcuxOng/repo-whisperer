// Build the prompt bundle: folder tree first, then each file under a
// `=== path ===` header with 6-wide numbered lines. Token estimate is
// chars/4 — rough but good enough for a cost guard.

import type { FileEntry } from "./collect.js";

/** ASCII tree of the bundled paths, directories pruned to those containing files. */
export function renderTree(paths: string[]): string {
  type Node = Map<string, Node>;
  const root: Node = new Map();
  for (const p of [...paths].sort()) {
    const parts = p.split("/");
    let node = root;
    for (const part of parts) {
      let child = node.get(part);
      if (!child) {
        child = new Map();
        node.set(part, child);
      }
      node = child;
    }
  }

  const lines: string[] = [];
  const render = (node: Node, prefix: string): void => {
    const names = [...node.keys()].sort((a, b) => a.localeCompare(b));
    names.forEach((name, i) => {
      const last = i === names.length - 1;
      const child = node.get(name)!;
      const connector = last ? "└── " : "├── ";
      // A node is a "file" when it is a leaf (empty map).
      const isFile = child.size === 0;
      lines.push(prefix + connector + name + (isFile ? "" : "/"));
      if (!isFile) render(child, prefix + (last ? "    " : "│   "));
    });
  };
  render(root, "");
  return lines.join("\n");
}

/** One file block: header line then numbered lines. */
export function renderFile(f: FileEntry): string {
  const header = `=== ${f.path} ===`;
  const body = f.content
    .split("\n")
    // strip a trailing newline artifact so line count matches the real file
    .filter((line, i, arr) => !(i === arr.length - 1 && line === ""))
    .map((line, i) => `${String(i + 1).padStart(6)}  ${line}`)
    .join("\n");
  return header + "\n" + body;
}

/** The full bundle text sent to the model (tree first, then files). */
export function buildBundle(files: FileEntry[]): string {
  const tree = renderTree(files.map((f) => f.path));
  return tree + "\n\n" + files.map(renderFile).join("\n\n");
}

/** Rough token estimate: chars / 4, rounded up. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
