import { describe, expect, it } from "vitest";
import {
  bookingStatusText,
  guestNamesById,
  hasOpenConflict,
  loadHostBookings,
  parseGuestTrips,
  parseHostBookings,
  payoutText,
  sortForHost,
  withGuestNames,
  type HostBookingRow,
} from "@/lib/booking-lists";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const A = "00000000-0000-0000-000b-0000000000a1";
const B = "00000000-0000-0000-000b-0000000000a2";

function hostRow(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    status: "confirmed",
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    property_unit: { name: "Unit A" },
    ...patch,
  };
}

function tripRow(patch: Record<string, unknown> = {}) {
  return {
    booking_id: A,
    unit_name: "Unit A",
    status: "hold",
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    nights: 2,
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    hold_expires_at: null,
    payment_status: null,
    created_at: "2026-12-18T10:00:00Z",
    ...patch,
  };
}

const NOW = new Date("2026-12-18T10:00:00.000Z");

describe("bookingStatusText", () => {
  it("names every status in plain words", () => {
    expect(bookingStatusText("hold", null, NOW)).toBe("Waiting for payment");
    expect(bookingStatusText("confirmed", null, NOW)).toBe("Confirmed");
    expect(bookingStatusText("expired", null, NOW)).toBe("Expired");
    expect(bookingStatusText("cancelled", null, NOW)).toBe("Cancelled");
  });

  it("shows a hold past its time as Expired, like the trip page", () => {
    expect(bookingStatusText("hold", "2026-12-18T09:59:59.000Z", NOW)).toBe("Expired");
    expect(bookingStatusText("hold", "2026-12-18T10:00:00.000Z", NOW)).toBe("Expired");
    expect(bookingStatusText("hold", "2026-12-18T10:00:01.000Z", NOW)).toBe("Waiting for payment");
    expect(bookingStatusText("confirmed", "2026-12-18T09:00:00.000Z", NOW)).toBe("Confirmed");
  });
});

describe("parseHostBookings", () => {
  it("keeps well-formed rows with the unit name and drops malformed ones", () => {
    const rows = parseHostBookings([
      hostRow(A),
      hostRow(B, { total_cents: "40002" }),
      hostRow(B, { property_unit: null }),
      null,
    ]);
    expect(rows).toEqual([
      {
        id: A,
        status: "confirmed",
        start_date: "2027-01-05",
        end_date: "2027-01-07",
        guests_count: 2,
        total_cents: 40002,
        currency: "EUR",
        hold_expires_at: null,
        unit_name: "Unit A",
        guest_name: "Guest",
        transfer_status: "none",
        transfer_amount_cents: null,
        transferred_at: null,
        transfer_last_error: null,
        payment_status: null,
        has_conflict: false,
      },
    ]);
    expect(parseHostBookings(null)).toEqual([]);
  });

  it("reads the transfer fields and the embedded payment as an object or an array", () => {
    const transfer = {
      transfer_status: "transferred",
      transfer_amount_cents: 36002,
      transferred_at: "2027-01-07T09:17:00+00:00",
      transfer_last_error: null,
    };
    const [asObject, asArray, empty] = parseHostBookings([
      hostRow(A, { ...transfer, payment: { status: "paid" } }),
      hostRow(B, { ...transfer, payment: [{ status: "refunded" }] }),
      hostRow(B, { payment: [] }),
    ]);
    expect(asObject).toMatchObject({ ...transfer, payment_status: "paid" });
    expect(asArray).toMatchObject({ payment_status: "refunded" });
    expect(empty).toMatchObject({ transfer_status: "none", payment_status: null });
  });

  it("keeps hold_expires_at", () => {
    const [row] = parseHostBookings([
      hostRow(A, { status: "hold", hold_expires_at: "2026-12-18T10:30:00+00:00" }),
    ]);
    expect(row?.hold_expires_at).toBe("2026-12-18T10:30:00+00:00");
  });

  it("merges guest names by booking id, Guest for a missing name", () => {
    const rows = parseHostBookings([hostRow(A), hostRow(B)]);
    const names = guestNamesById([
      { booking_id: A, guest_name: "Ana" },
      { booking_id: B, guest_name: null },
    ]);
    expect(withGuestNames(rows, names).map((row) => [row.id, row.guest_name])).toEqual([
      [A, "Ana"],
      [B, "Guest"],
    ]);
  });
});

function payoutRow(patch: Partial<HostBookingRow> = {}): HostBookingRow {
  return {
    id: A,
    status: "confirmed",
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    hold_expires_at: null,
    unit_name: "Unit A",
    guest_name: "Ana",
    transfer_status: "none",
    transfer_amount_cents: null,
    transferred_at: null,
    transfer_last_error: null,
    payment_status: "paid",
    has_conflict: false,
    ...patch,
  };
}

describe("payoutText", () => {
  it("shows the UTC date and the amount of a sent transfer", () => {
    expect(
      payoutText(
        payoutRow({
          transfer_status: "transferred",
          transfer_amount_cents: 36002,
          transferred_at: "2027-01-07T23:30:00-02:00",
        }),
      ),
    ).toBe("Sent Fri, 8 Jan 2027, €360.02");
  });

  it("says a refunded booking is not paid out", () => {
    expect(payoutText(payoutRow({ payment_status: "refund_pending" }))).toBe(
      "Not paid out (refunded)",
    );
    expect(payoutText(payoutRow({ status: "cancelled", payment_status: "refunded" }))).toBe(
      "Not paid out (refunded)",
    );
  });

  it("says a cancelled booking is not paid out, paid or not", () => {
    expect(payoutText(payoutRow({ status: "cancelled" }))).toBe("Not paid out");
    expect(payoutText(payoutRow({ status: "cancelled", payment_status: null }))).toBe(
      "Not paid out",
    );
  });

  it("says a skipped booking has nothing to pay out", () => {
    expect(payoutText(payoutRow({ transfer_status: "skipped" }))).toBe("Nothing to pay out");
    expect(
      payoutText(
        payoutRow({ transfer_status: "skipped", transfer_last_error: "Nothing to pay out." }),
      ),
    ).toBe("Nothing to pay out");
  });

  it("names a payout skipped for a refund or a dispute made in Stripe", () => {
    expect(
      payoutText(
        payoutRow({ transfer_status: "skipped", transfer_last_error: "refunded_outside_app" }),
      ),
    ).toBe("Not paid out (refunded)");
    expect(
      payoutText(payoutRow({ transfer_status: "skipped", transfer_last_error: "disputed" })),
    ).toBe("Not paid out (disputed)");
  });

  it("says a payout that failed for good is being looked into, not After check-out", () => {
    expect(
      payoutText(payoutRow({ transfer_status: "failed", transfer_last_error: "Stripe error" })),
    ).toBe("Payout problem, we are looking into it");
  });

  it("asks for the Stripe setup after a blocked transfer", () => {
    expect(payoutText(payoutRow({ transfer_last_error: "account not ready" }))).toBe(
      "Waiting for your Stripe setup",
    );
  });

  it("pays a confirmed booking after check-out", () => {
    expect(payoutText(payoutRow())).toBe("After check-out");
    expect(payoutText(payoutRow({ transfer_status: "pending" }))).toBe("After check-out");
    expect(
      payoutText(payoutRow({ transfer_status: "pending", transfer_last_error: "timeout" })),
    ).toBe("After check-out");
  });

  it("shows nothing for a hold or an expired booking", () => {
    expect(payoutText(payoutRow({ status: "hold", payment_status: "open" }))).toBe("");
    expect(payoutText(payoutRow({ status: "expired", payment_status: "expired" }))).toBe("");
  });
});

describe("parseGuestTrips", () => {
  it("keeps well-formed rows and drops malformed ones", () => {
    expect(
      parseGuestTrips([tripRow(), tripRow({ unit_name: null }), tripRow({ nights: "2" })]),
    ).toEqual([tripRow()]);
    expect(parseGuestTrips(undefined)).toEqual([]);
  });
});

describe("hasOpenConflict", () => {
  const paymentConflict = { type: "conflict", data: { reason: "payment_mismatch" } };

  it("shows an open iCal conflict whatever the status", () => {
    expect(hasOpenConflict("confirmed", [{ resolved_at: null }], [])).toBe(true);
    expect(hasOpenConflict("cancelled", { resolved_at: null }, [])).toBe(true);
    expect(hasOpenConflict("confirmed", [{ resolved_at: "2027-01-01T00:00:00Z" }], [])).toBe(false);
  });

  it("shows a payment conflict event only while the booking is confirmed", () => {
    expect(hasOpenConflict("confirmed", [], [paymentConflict])).toBe(true);
    expect(hasOpenConflict("cancelled", [], [paymentConflict])).toBe(false);
    expect(hasOpenConflict("expired", [], [paymentConflict])).toBe(false);
  });

  it("ignores iCal conflict events and other event types", () => {
    expect(
      hasOpenConflict("confirmed", [], [{ type: "conflict", data: { source: "airbnb" } }]),
    ).toBe(false);
    expect(hasOpenConflict("confirmed", [], [{ type: "paid", data: { reason: "x" } }])).toBe(false);
    expect(hasOpenConflict("confirmed", null, null)).toBe(false);
  });
});

describe("loadHostBookings", () => {
  it("asks for the names of the loaded bookings only", async () => {
    const fake = fakeSupabase((call) => {
      if (call.table === "booking") return ok([hostRow(A)]);
      if (call.table === "rpc:booking_guest_names") {
        return ok([{ booking_id: A, guest_name: "Ana" }]);
      }
      if (call.table === "booking_event") return ok([]);
      throw new Error(`unexpected ${call.table}`);
    });
    const result = await loadHostBookings(fake.client);
    expect(result).toEqual({
      rows: [expect.objectContaining({ id: A, guest_name: "Ana", has_conflict: false })],
    });
    expect(fake.calls[1]?.payload).toEqual({ booking_ids: [A] });
    expect(fake.calls[0]?.columns).toContain("transfer_status");
    expect(fake.calls[0]?.columns).toContain("payment!payment_booking_fkey(status)");
  });

  it("flags an open iCal conflict and a confirmed booking's payment conflict event only", async () => {
    const C = "00000000-0000-0000-000b-0000000000a3";
    const D = "00000000-0000-0000-000b-0000000000a4";
    const fake = fakeSupabase((call) => {
      if (call.table === "booking") {
        return ok([
          hostRow(A, { booking_conflict: [{ resolved_at: null }] }),
          hostRow(B, { booking_conflict: [{ resolved_at: "2027-01-01T00:00:00Z" }] }),
          hostRow(C, { booking_conflict: [] }),
          hostRow(D, { status: "cancelled", booking_conflict: [] }),
        ]);
      }
      if (call.table === "rpc:booking_guest_names") return ok([]);
      if (call.table === "booking_event") {
        return ok([
          { booking_id: C, type: "conflict", data: { reason: "payment_mismatch" } },
          { booking_id: B, type: "conflict", data: { source: "airbnb" } },
          { booking_id: D, type: "conflict", data: { reason: "booking_cancelled" } },
        ]);
      }
      throw new Error(`unexpected ${call.table}`);
    });
    const result = await loadHostBookings(fake.client);
    expect("rows" in result && result.rows.map((row) => [row.id, row.has_conflict])).toEqual([
      [A, true],
      [B, false],
      [C, true],
      [D, false],
    ]);
    const events = fake.calls.find((call) => call.table === "booking_event");
    expect(events?.filters).toEqual([
      ["type", "conflict"],
      ["booking_id", [A, B, C, D]],
    ]);
    expect(fake.calls[0]?.columns).toContain(
      "booking_conflict!booking_conflict_booking_fkey(resolved_at)",
    );
  });

  it("does not call booking_guest_names without bookings", async () => {
    const fake = fakeSupabase(() => ok([]));
    await expect(loadHostBookings(fake.client)).resolves.toEqual({ rows: [] });
    expect(fake.calls.map((call) => call.table)).toEqual(["booking"]);
  });

  it("returns a failed load instead of throwing", async () => {
    const fake = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    await expect(loadHostBookings(fake.client)).resolves.toMatchObject({
      failed: { error: { message: "boom" } },
    });
  });
});

describe("sortForHost", () => {
  const row = (start_date: string, end_date: string) => ({ start_date, end_date });
  it("puts stays not over yet first, the closest on top, then past stays, most recent first", () => {
    const rows = [
      row("2026-01-05", "2026-01-07"),
      row("2027-03-10", "2027-03-13"),
      row("2026-12-20", "2026-12-23"),
      row("2026-11-01", "2026-11-03"),
      row("2027-01-02", "2027-01-04"),
    ];
    expect(sortForHost(rows, "2026-12-21").map((r) => r.start_date)).toEqual([
      "2026-12-20",
      "2027-01-02",
      "2027-03-10",
      "2026-11-01",
      "2026-01-05",
    ]);
  });
});
