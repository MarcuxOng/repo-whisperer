import { describe, expect, it } from "vitest";
import { parseChunk, parseSseEvents } from "../src/llm.js";

describe("parseSseEvents", () => {
  it("splits complete events and keeps the remainder", () => {
    const buf = 'data: {"a":1}\n\ndata: {"b":2}\n\ndata: {"c":';
    const { events, rest } = parseSseEvents(buf);
    expect(events).toEqual(['{"a":1}', '{"b":2}']);
    expect(rest).toBe('data: {"c":');
  });

  it("returns nothing for an incomplete buffer", () => {
    const { events, rest } = parseSseEvents("data: {");
    expect(events).toEqual([]);
    expect(rest).toBe("data: {");
  });
});

describe("parseChunk", () => {
  it("extracts delta content", () => {
    const parsed = parseChunk('{"choices":[{"delta":{"content":"hi"}}]}');
    expect(parsed?.content).toBe("hi");
  });

  it("captures usage", () => {
    const parsed = parseChunk(
      '{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"cost":0.001}}',
    );
    expect(parsed?.usage?.prompt_tokens).toBe(10);
    expect(parsed?.usage?.cost).toBe(0.001);
  });

  it("returns null on [DONE] and garbage", () => {
    expect(parseChunk("[DONE]")).toBeNull();
    expect(parseChunk(": keepalive")).toBeNull();
  });
});
