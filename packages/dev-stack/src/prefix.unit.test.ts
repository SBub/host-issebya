import { describe, expect, it } from "vitest";

import { colorPrefix, createLinePrefixer } from "./prefix";

function collect() {
  const lines: string[] = [];
  return { lines, prefixer: createLinePrefixer("[web]", (line) => lines.push(line)) };
}

describe("createLinePrefixer", () => {
  it("writes only whole lines when a chunk splits a line", () => {
    const { lines, prefixer } = collect();
    prefixer.push("hel");
    expect(lines).toEqual([]);
    prefixer.push("lo\nwor");
    expect(lines).toEqual(["[web] hello"]);
    prefixer.push("ld\n");
    expect(lines).toEqual(["[web] hello", "[web] world"]);
  });

  it("splits several lines in one chunk, including CRLF", () => {
    const { lines, prefixer } = collect();
    prefixer.push("a\r\nb\nc\n");
    expect(lines).toEqual(["[web] a", "[web] b", "[web] c"]);
  });

  it("flush writes the trailing partial line once", () => {
    const { lines, prefixer } = collect();
    prefixer.push("done\npartial");
    prefixer.flush();
    prefixer.flush();
    expect(lines).toEqual(["[web] done", "[web] partial"]);
  });

  it("flush writes nothing when no partial line is buffered", () => {
    const { lines, prefixer } = collect();
    prefixer.push("x\n");
    prefixer.flush();
    expect(lines).toEqual(["[web] x"]);
  });
});

describe("colorPrefix", () => {
  it("pads names to the same width", () => {
    // Strip ANSI codes in case the test runner's output supports color.
    const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
    expect(strip(colorPrefix("web", "cyan", 8))).toBe("[web]     ");
    expect(strip(colorPrefix("supabase", "green", 8))).toBe("[supabase]");
  });
});
