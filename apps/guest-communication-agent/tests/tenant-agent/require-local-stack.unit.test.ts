import { describe, expect, it } from "vitest";
import { requireReadyWhenFlagged } from "./require-local-stack";

type Stack = { ready: true; url: string } | { ready: false; reason: string };

const ready: Stack = { ready: true, url: "http://127.0.0.1:54531" };
const notReady: Stack = { ready: false, reason: "local Supabase is not running" };

describe("requireReadyWhenFlagged", () => {
  it("returns a ready stack with and without the flag", () => {
    expect(requireReadyWhenFlagged(ready, "test", {})).toBe(ready);
    expect(requireReadyWhenFlagged(ready, "test", { REQUIRE_LOCAL_STACK: "1" })).toBe(ready);
  });

  it("returns a not-ready stack when the flag is unset or 0", () => {
    expect(requireReadyWhenFlagged(notReady, "test", {})).toBe(notReady);
    expect(requireReadyWhenFlagged(notReady, "test", { REQUIRE_LOCAL_STACK: "0" })).toBe(notReady);
  });

  it("throws the reason when the flag is 1", () => {
    expect(() => requireReadyWhenFlagged(notReady, "test", { REQUIRE_LOCAL_STACK: "1" })).toThrow(
      "[test] REQUIRE_LOCAL_STACK=1 but local Supabase is not running",
    );
  });
});
