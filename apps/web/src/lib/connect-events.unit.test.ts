import { describe, expect, it } from "vitest";
import { connectLinkEventId, connectRefreshEventId } from "@/lib/connect-events";

const TENANT = "00000000-0000-0000-0000-00000000000a";

describe("connect event ids", () => {
  it("gives one link event per tenant and account", () => {
    expect(connectLinkEventId(TENANT, "acct_1")).toBe(`connect-link-${TENANT}-acct_1`);
  });

  it("buckets refreshes by UTC minute", () => {
    const a = connectRefreshEventId(TENANT, new Date("2026-12-18T09:05:01.000Z"));
    const b = connectRefreshEventId(TENANT, new Date("2026-12-18T09:05:59.999Z"));
    const c = connectRefreshEventId(TENANT, new Date("2026-12-18T09:06:00.000Z"));
    expect(a).toBe(`connect-refresh-${TENANT}-202612180905`);
    expect(b).toBe(a);
    expect(c).toBe(`connect-refresh-${TENANT}-202612180906`);
  });
});
