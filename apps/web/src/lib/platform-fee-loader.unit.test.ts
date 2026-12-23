import { describe, expect, it } from "vitest";
import { loadPlatformFeeBps } from "@/lib/platform-fee-loader";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

describe("loadPlatformFeeBps", () => {
  it("returns the database's rate", async () => {
    const { client, calls } = fakeSupabase(() => ok(1234));
    expect(await loadPlatformFeeBps(client)).toBe(1234);
    expect(calls.map((call) => call.table)).toEqual(["rpc:platform_fee_bps"]);
  });

  it("throws on a database error", async () => {
    const { client } = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    await expect(loadPlatformFeeBps(client)).rejects.toThrow(
      "Could not load the platform fee: boom",
    );
  });

  it.each([null, "1000", 10.5, -1, 10001])("throws on the malformed value %s", async (value) => {
    const { client } = fakeSupabase(() => ok(value));
    await expect(loadPlatformFeeBps(client)).rejects.toThrow("unexpected value");
  });
});
