import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/safe-next";

const FALLBACK = "/dashboard";

describe("safeNextPath", () => {
  it.each(["/dashboard", "/stay/00000000-0000-0000-0002-00000000000a", "/stay/x?chat=1", "/a#b"])(
    "accepts the same-site path %s",
    (value) => {
      expect(safeNextPath(value, FALLBACK)).toBe(value);
    },
  );

  it.each([
    null,
    undefined,
    "",
    "dashboard",
    "https://other.site",
    "http://other.site/stay",
    "//other.site",
    "//other.site/stay",
    "/\\other.site",
    "\\\\other.site",
    "javascript:alert(1)",
    "/\t/other.site",
    "/ /other.site",
    "\n/stay",
    "/\n/other.site",
    "/..//evil.com",
    "/.//evil.com",
    "/a/..//evil.com",
    "/..//evil.com/path?x=1",
    "/./\\evil.com",
  ])("falls back for %j", (value) => {
    expect(safeNextPath(value, FALLBACK)).toBe(FALLBACK);
  });

  it("keeps encoded slashes as a path on this site", () => {
    const result = safeNextPath("/%2F%2Fevil.com", FALLBACK);
    expect(result.startsWith("/")).toBe(true);
    expect(result.startsWith("//")).toBe(false);
    expect(new URL(result, "http://this.site").origin).toBe("http://this.site");
  });

  it("keeps an encoded backslash as a path on this site", () => {
    const result = safeNextPath("/%5Cother.site", FALLBACK);
    expect(result.startsWith("/")).toBe(true);
    expect(result.startsWith("//")).toBe(false);
    expect(new URL(result, "http://this.site").origin).toBe("http://this.site");
  });
});
