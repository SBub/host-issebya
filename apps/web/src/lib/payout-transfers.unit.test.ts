import { describe, expect, it } from "vitest";
import { loadRecentTransfers, parseRecentTransfers } from "@/lib/payout-transfers";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const A = "00000000-0000-0000-000b-0000000000a1";
const TENANT = "00000000-0000-0000-0000-00000000000a";

function transferRow(patch: Record<string, unknown> = {}) {
  return {
    id: A,
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    transfer_amount_cents: 36002,
    currency: "EUR",
    transferred_at: "2027-01-07T09:17:00+00:00",
    property_unit: { name: "Unit A" },
    ...patch,
  };
}

describe("parseRecentTransfers", () => {
  it("keeps well-formed rows and drops malformed ones", () => {
    expect(
      parseRecentTransfers([
        transferRow(),
        transferRow({ transfer_amount_cents: null }),
        transferRow({ transferred_at: null }),
        transferRow({ property_unit: null }),
        null,
      ]),
    ).toEqual([
      {
        booking_id: A,
        unit_name: "Unit A",
        start_date: "2027-01-05",
        end_date: "2027-01-07",
        transfer_amount_cents: 36002,
        currency: "EUR",
        transferred_at: "2027-01-07T09:17:00+00:00",
      },
    ]);
    expect(parseRecentTransfers(null)).toEqual([]);
  });
});

describe("loadRecentTransfers", () => {
  it("reads the transferred bookings of the one tenant", async () => {
    const fake = fakeSupabase(() => ok([transferRow()]));
    const result = await loadRecentTransfers(fake.client, TENANT);
    expect(result).toEqual({ rows: [expect.objectContaining({ booking_id: A })] });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      table: "booking",
      op: "select",
      filters: [
        ["tenant_id", TENANT],
        ["transfer_status", "transferred"],
      ],
    });
    expect(fake.calls[0]?.columns).toContain("property_unit!booking_unit_fkey(name)");
  });

  it("returns a failed load instead of throwing", async () => {
    const fake = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    await expect(loadRecentTransfers(fake.client, TENANT)).resolves.toMatchObject({
      failed: { error: { message: "boom" } },
    });
  });
});
