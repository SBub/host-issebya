import { describe, expect, it } from "vitest";
import { isWordChar, nameWords, normalize } from "./index";

describe("normalize", () => {
  it("lower cases and strips diacritics", () => {
    expect(normalize("Código")).toBe("codigo");
  });
});

describe("isWordChar", () => {
  it("is true for letters and digits", () => {
    expect(isWordChar("a")).toBe(true);
    expect(isWordChar("7")).toBe(true);
    expect(isWordChar("ç")).toBe(true);
  });

  it("is false for spaces, punctuation and nothing", () => {
    expect(isWordChar(" ")).toBe(false);
    expect(isWordChar("-")).toBe(false);
    expect(isWordChar(undefined)).toBe(false);
  });
});

describe("nameWords", () => {
  it("splits a name into normalized words", () => {
    expect(nameWords("Sea View 2-B")).toEqual(["sea", "view", "2", "b"]);
  });

  it("is empty for a blank name", () => {
    expect(nameWords("  ")).toEqual([]);
  });
});
