import { describe, expect, it } from "vitest";
import {
  BOOKING_NOT_CONFIRMED_TEXT,
  BOOKING_TRANSFERRED_TEXT,
  CANCEL_FORBIDDEN_TEXT,
  type BookingEventRow,
  canCancel,
  cancelErrorText,
  conflictText,
  eventText,
  isPaidOut,
  isRefundedOutsideApp,
  loadHostBooking,
  parseBookingConflicts,
  parseBookingEvents,
  paymentConflictText,
  REFUNDED_OUTSIDE_APP_TEXT,
  refundProblemText,
  sourceLabel,
} from "@/lib/booking-detail";
import type { HostBookingRow } from "@/lib/booking-lists";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const ID = "00000000-0000-0000-000b-0000000000b1";

function event(type: string, data: Record<string, unknown> = {}): BookingEventRow {
  return { id: 1, type, data, created_at: "2027-01-01T10:00:00Z" };
}

function row(patch: Partial<HostBookingRow> = {}): HostBookingRow {
  return {
    id: ID,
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

describe("booking detail texts", () => {
  it("labels sources", () => {
    expect(sourceLabel("airbnb")).toBe("Airbnb");
    expect(sourceLabel("booking")).toBe("Booking.com");
    expect(sourceLabel("vrbo")).toBe("VRBO");
    expect(sourceLabel("other")).toBe("Other calendar");
    expect(sourceLabel(null)).toBe("Other calendar");
  });

  it("names a refund that will not go through by itself", () => {
    expect(
      refundProblemText([
        event("cancelled", { by: "host" }),
        event("payment_failed", { reason: "refund_failed", cause: "disputed" }),
      ]),
    ).toBe(
      "Cancelled. This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard.",
    );
    expect(refundProblemText([event("payment_failed", { reason: "refund_failed" })])).toBe(
      "Cancelled. The refund failed. A manual refund is needed.",
    );
    expect(refundProblemText([event("payment_failed", { reason: "mismatch" })])).toBeNull();
    expect(refundProblemText([event("refund_requested")])).toBeNull();
  });

  it("writes one line per event type", () => {
    expect(eventText(event("hold_created"))).toBe("Hold created");
    expect(eventText(event("paid"))).toBe("Paid");
    expect(eventText(event("paid", { late: true }))).toBe("Paid after the hold ended");
    expect(eventText(event("cancelled", { by: "host" }))).toBe("Cancelled by the host");
    expect(eventText(event("cancelled"))).toBe("Cancelled");
    expect(eventText(event("refund_requested"))).toBe("Refund requested");
    expect(eventText(event("refunded"))).toBe("Refunded");
    expect(eventText(event("transferred"))).toBe("Paid out to you");
    expect(eventText(event("transfer_skipped", { reason: "disputed" }))).toBe(
      "Not paid out: refunded or disputed in Stripe",
    );
    expect(eventText(event("transfer_failed", { failures: 3 }))).toBe(
      "Payout problem, we are looking into it",
    );
    expect(eventText(event("expired"))).toBe("Hold expired");
    expect(eventText(event("payment_failed", { reason: "refund_failed" }))).toBe(
      "The refund failed. A manual refund is needed.",
    );
    expect(eventText(event("payment_failed", { reason: "refund_failed", cause: "disputed" }))).toBe(
      "The payment is disputed in Stripe. No refund was made.",
    );
    expect(eventText(event("conflict", { source: "airbnb" }))).toBe(
      "Possible double booking: Airbnb blocks some of these nights",
    );
    expect(eventText(event("conflict", { reason: "payment_mismatch" }))).toBe(
      "A payment did not match this booking. It is being refunded in full.",
    );
  });

  it("writes payment conflict notices only for events with a reason", () => {
    expect(paymentConflictText(event("conflict", { source: "airbnb" }))).toBeNull();
    expect(paymentConflictText(event("paid"))).toBeNull();
    expect(
      paymentConflictText(event("conflict", { reason: "blocked_date_overlap", late_hold: true })),
    ).toContain("Possible double booking");
    expect(paymentConflictText(event("conflict", { reason: "nights_taken" }))).toContain(
      "refunded in full",
    );
  });

  it("describes a conflict by source and dates", () => {
    expect(
      conflictText({
        id: "c",
        start_date: "2027-01-06",
        end_date: "2027-01-09",
        resolved_at: null,
        resolution: null,
        source: "vrbo",
      }),
    ).toBe("VRBO shows Wed, 6 Jan 2027 to Sat, 9 Jan 2027");
  });

  it("allows a cancel of a confirmed booking not paid out", () => {
    expect(canCancel(row())).toBe(true);
    expect(canCancel(row({ transfer_status: "skipped" }))).toBe(true);
    expect(canCancel(row({ transfer_status: "pending" }))).toBe(false);
    expect(canCancel(row({ transfer_status: "transferred" }))).toBe(false);
    expect(canCancel(row({ status: "cancelled" }))).toBe(false);
    expect(isPaidOut(row({ transfer_status: "pending" }))).toBe(true);
    expect(isPaidOut(row())).toBe(false);
  });

  it("never offers a cancel for a booking refunded or disputed in Stripe", () => {
    for (const reason of ["refunded_outside_app", "disputed"]) {
      const skipped = row({ transfer_status: "skipped", transfer_last_error: reason });
      expect(canCancel(skipped)).toBe(false);
      expect(isRefundedOutsideApp(skipped)).toBe(true);
    }
    for (const reason of [null, "Nothing to pay out."]) {
      const skipped = row({ transfer_status: "skipped", transfer_last_error: reason });
      expect(canCancel(skipped)).toBe(true);
      expect(isRefundedOutsideApp(skipped)).toBe(false);
    }
    expect(
      isRefundedOutsideApp(
        row({
          status: "cancelled",
          transfer_status: "skipped",
          transfer_last_error: "refunded_outside_app",
        }),
      ),
    ).toBe(false);
  });

  it("maps cancel errors", () => {
    expect(cancelErrorText({ code: "P0001", message: "booking_transferred" })).toBe(
      BOOKING_TRANSFERRED_TEXT,
    );
    expect(cancelErrorText({ code: "P0001", message: "refunded_outside_app" })).toBe(
      REFUNDED_OUTSIDE_APP_TEXT,
    );
    expect(cancelErrorText({ code: "P0001", message: "booking_not_confirmed" })).toBe(
      BOOKING_NOT_CONFIRMED_TEXT,
    );
    expect(cancelErrorText({ code: "42501", message: "not allowed" })).toBe(CANCEL_FORBIDDEN_TEXT);
    expect(cancelErrorText({ code: "XX000", message: "boom" })).toBe("Could not save: boom");
  });
});

describe("booking detail parsers", () => {
  it("drops malformed events and conflicts", () => {
    expect(
      parseBookingEvents([
        { id: 1, type: "paid", data: { late: true }, created_at: "t" },
        { id: "2", type: "paid", data: {}, created_at: "t" },
      ]),
    ).toEqual([{ id: 1, type: "paid", data: { late: true }, created_at: "t" }]);
    expect(
      parseBookingConflicts([
        {
          id: "c",
          start_date: "2027-01-06",
          end_date: "2027-01-09",
          resolved_at: null,
          resolution: null,
          ical_feed: { source: "airbnb", url: "https://secret" },
        },
        { id: "d" },
      ]),
    ).toEqual([
      {
        id: "c",
        start_date: "2027-01-06",
        end_date: "2027-01-09",
        resolved_at: null,
        resolution: null,
        source: "airbnb",
      },
    ]);
  });
});

describe("loadHostBooking", () => {
  it("returns notFound when RLS hides the booking", async () => {
    const fake = fakeSupabase(() => ok(null));
    await expect(loadHostBooking(fake.client, ID)).resolves.toEqual({ notFound: true });
    expect(fake.calls.map((call) => call.table)).toEqual(["booking"]);
  });

  it("loads the booking, its events, conflicts (never the feed URL) and the guest name", async () => {
    const fake = fakeSupabase((call) => {
      if (call.table === "booking") {
        return ok({
          id: ID,
          status: "confirmed",
          start_date: "2027-01-05",
          end_date: "2027-01-07",
          guests_count: 2,
          total_cents: 40002,
          currency: "EUR",
          property_unit: { name: "Unit A" },
          payment: { status: "paid" },
        });
      }
      if (call.table === "booking_event") return ok([event("paid")]);
      if (call.table === "booking_conflict") {
        return ok([
          {
            id: "c",
            start_date: "2027-01-06",
            end_date: "2027-01-09",
            resolved_at: null,
            resolution: null,
            ical_feed: { source: "airbnb" },
          },
        ]);
      }
      if (call.table === "rpc:booking_guest_names") {
        return ok([{ booking_id: ID, guest_name: "Ana" }]);
      }
      throw new Error(`unexpected ${call.table}`);
    });
    const result = await loadHostBooking(fake.client, ID);
    expect(result).toMatchObject({
      booking: { id: ID, guest_name: "Ana", has_conflict: true },
      events: [{ type: "paid" }],
      conflicts: [{ id: "c", source: "airbnb" }],
    });
    const conflictCall = fake.calls.find((call) => call.table === "booking_conflict");
    expect(conflictCall?.columns).toContain("ical_feed!booking_conflict_ical_feed_fkey(source)");
    expect(conflictCall?.columns).not.toContain("url");
  });

  it.each([
    ["confirmed", true],
    ["cancelled", false],
  ])(
    "a payment conflict event on a %s booking: badge %s, as on the list",
    async (status, badge) => {
      const fake = fakeSupabase((call) => {
        if (call.table === "booking") {
          return ok({
            id: ID,
            status,
            start_date: "2027-01-05",
            end_date: "2027-01-07",
            guests_count: 2,
            total_cents: 40002,
            currency: "EUR",
            property_unit: { name: "Unit A" },
            payment: { status: "refund_pending" },
          });
        }
        if (call.table === "booking_event") {
          return ok([event("conflict", { reason: "payment_mismatch" })]);
        }
        if (call.table === "booking_conflict") return ok([]);
        if (call.table === "rpc:booking_guest_names") return ok([]);
        throw new Error(`unexpected ${call.table}`);
      });
      await expect(loadHostBooking(fake.client, ID)).resolves.toMatchObject({
        booking: { has_conflict: badge },
      });
    },
  );

  it("returns a failed load instead of throwing", async () => {
    const fake = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    await expect(loadHostBooking(fake.client, ID)).resolves.toMatchObject({
      failed: { error: { message: "boom" } },
    });
  });
});
