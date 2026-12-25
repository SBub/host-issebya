import { describe, expect, it } from "vitest";
import { assertCleanupAllowed, parseCleanupArgs } from "./e2e-cleanup-args";

describe("parseCleanupArgs", () => {
  it.each([
    ["0", 0],
    ["7", 7],
  ])("accepts %s days", (value, olderThanDays) => {
    expect(parseCleanupArgs(["--older-than-days", value])).toEqual({ olderThanDays });
  });

  it.each([
    [[]],
    [["--older-than-days"]],
    [["--older-than-days", "-1"]],
    [["--older-than-days", "1.5"]],
    [["--older-than-days", "week"]],
    [["--older-than-days", ""]],
    [["--days", "7"]],
    [["--older-than-days", "7", "--force"]],
  ])("refuses %j", (argv) => {
    expect(() => parseCleanupArgs(argv)).toThrow("usage:");
  });
});

describe("assertCleanupAllowed", () => {
  const HOSTED = "https://example.supabase.co";

  it.each(["http://127.0.0.1:54531", "http://localhost:54531"])("allows the local %s", (url) => {
    expect(() => assertCleanupAllowed(url, undefined)).not.toThrow();
  });

  it("allows a hosted project only with exactly staging", () => {
    expect(() => assertCleanupAllowed(HOSTED, "staging")).not.toThrow();
  });

  it.each([undefined, "", "1", "true", "Staging", "production"])(
    "refuses a hosted project with %j",
    (allow) => {
      expect(() => assertCleanupAllowed(HOSTED, allow)).toThrow("refusing");
    },
  );

  it("refuses a host that only looks local, and a bad URL", () => {
    expect(() => assertCleanupAllowed("https://localhost.example.com", undefined)).toThrow(
      "refusing",
    );
    expect(() => assertCleanupAllowed("not a url", "staging")).toThrow("refusing");
  });
});
