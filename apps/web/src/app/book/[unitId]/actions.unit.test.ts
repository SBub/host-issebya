import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingCheckoutParams } from "@/lib/booking-checkout";
import {
  BOOKING_REASON_TEXT,
  HOLD_TOO_OLD_TEXT,
  INITIAL_PAY_STATE,
  PAYMENT_START_FAILED_TEXT,
  type GuestBooking,
} from "@/lib/bookings";
import { BOOKING_OVERLAP_TEXT } from "@/lib/db-errors";
import { fakeSupabase, ok, type FakeCall, type FakeResult } from "@/testing/fake-supabase";

const UNIT = "00000000-0000-0000-0002-00000000000a";
const REQUEST = "00000000-0000-0000-000c-000000000001";
const BOOKING_ID = "00000000-0000-0000-000b-0000000000a1";
const SESSION_URL = "https://checkout.stripe.test/c/pay/cs_test_secret";
const BASE = "http://localhost:3011";

const state = vi.hoisted(() => ({ client: null as unknown }));
const create = vi.hoisted(() =>
  vi.fn(async (_params: unknown, _options: unknown) => ({
    id: "cs_test_1",
    url: "https://checkout.stripe.test/c/pay/cs_test_secret",
  })),
);

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/booking-stripe", () => ({
  bookingStripe: () => ({
    stripe: { checkout: { sessions: { create } } },
    baseUrl: "http://localhost:3011",
  }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { payForStay } = await import("@/app/book/[unitId]/actions");

function booking(createdAt: string, paymentStatus: string | null = null): GuestBooking {
  return {
    booking_id: BOOKING_ID,
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    property_unit_id: UNIT,
    unit_name: "Unit A",
    timezone: "Europe/Lisbon",
    status: "hold",
    start_date: "2027-01-05",
    end_date: "2027-01-08",
    nights: 3,
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    created_at: createdAt,
    hold_expires_at: new Date(Date.parse(createdAt) + 36 * 60_000).toISOString(),
    payment_status: paymentStatus,
    checkout_item_name: "Unit A, 3 nights, 2027-01-05 to 2027-01-08",
    checkout_customer_email: "guest@test.local",
  };
}

type Script = {
  hold?: FakeResult;
  row?: GuestBooking;
  record?: FakeResult;
  user?: { id: string; email?: string } | null;
};

function use(script: Script = {}): FakeCall[] {
  const now = new Date().toISOString();
  const row = script.row ?? booking(now);
  const fake = fakeSupabase(
    (call) => {
      switch (call.table) {
        case "rpc:ensure_guest":
          return ok({ id: "guest" });
        case "rpc:create_booking_hold":
          return (
            script.hold ??
            ok([
              {
                booking_id: BOOKING_ID,
                status: "hold",
                hold_expires_at: row.hold_expires_at,
                total_cents: row.total_cents,
                currency: row.currency,
                created: true,
                created_at: row.created_at,
              },
            ])
          );
        case "rpc:guest_booking":
          return ok([row]);
        case "rpc:record_booking_checkout":
          return script.record ?? ok(true);
        case "rpc:release_booking_hold":
          return ok(true);
        default:
          throw new Error(`unexpected ${call.table}`);
      }
    },
    script.user === undefined
      ? ({ id: "guest-user", email: "guest@test.local" } as { id: string })
      : script.user,
  );
  state.client = fake.client;
  return fake.calls;
}

function form(entries: Record<string, string> = {}): FormData {
  const data = new FormData();
  const all = { client_request_id: REQUEST, from: "2027-01-05", to: "2027-01-08", guests: "2" };
  for (const [key, value] of Object.entries({ ...all, ...entries })) {
    data.set(key, value);
  }
  return data;
}

function rpcNames(calls: FakeCall[]): string[] {
  return calls.map((c) => c.table);
}

describe("payForStay", () => {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

  beforeEach(() => {
    process.env.BOOKINGS_ENABLED = "true";
    create.mockClear();
    errorSpy.mockClear();
    logSpy.mockClear();
  });

  afterEach(() => {
    delete process.env.BOOKINGS_ENABLED;
    // The session URL is never logged.
    expect(JSON.stringify([errorSpy.mock.calls, logSpy.mock.calls])).not.toContain(SESSION_URL);
  });

  it("is a 404 while the flag is off", async () => {
    process.env.BOOKINGS_ENABLED = "1";
    use();
    await expect(payForStay(UNIT, INITIAL_PAY_STATE, form())).rejects.toThrow("NOT_FOUND");
  });

  it("holds, opens Checkout from the booking row, records it and redirects", async () => {
    const calls = use();
    await expect(payForStay(UNIT, INITIAL_PAY_STATE, form())).rejects.toThrow(
      `REDIRECT:${SESSION_URL}`,
    );
    expect(rpcNames(calls)).toEqual([
      "rpc:ensure_guest",
      "rpc:create_booking_hold",
      "rpc:guest_booking",
      "rpc:record_booking_checkout",
    ]);
    expect(calls[1]?.payload).toEqual({
      unit_id: UNIT,
      check_in: "2027-01-05",
      check_out: "2027-01-08",
      guests: 2,
      client_request_id: REQUEST,
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[1]).toEqual({ idempotencyKey: `booking-checkout-${BOOKING_ID}` });
    expect(calls[3]?.payload).toEqual({ booking_id: BOOKING_ID, checkout_session_id: "cs_test_1" });
  });

  it("builds the Stripe parameters exactly from guest_booking's row", async () => {
    const row = booking(new Date().toISOString());
    use({ row });
    await expect(payForStay(UNIT, INITIAL_PAY_STATE, form())).rejects.toThrow(/REDIRECT/);
    expect(create.mock.calls[0]?.[0]).toEqual(bookingCheckoutParams(row, BASE));
  });

  it("a double press with the same request id gets the same key and records again", async () => {
    const row = booking(new Date().toISOString());
    const calls = use({
      row,
      hold: ok([
        {
          booking_id: BOOKING_ID,
          status: "hold",
          hold_expires_at: row.hold_expires_at,
          total_cents: row.total_cents,
          currency: "EUR",
          created: false,
          created_at: row.created_at,
        },
      ]),
    });
    await expect(payForStay(UNIT, INITIAL_PAY_STATE, form())).rejects.toThrow(/REDIRECT/);
    expect(create.mock.calls[0]?.[1]).toEqual({ idempotencyKey: `booking-checkout-${BOOKING_ID}` });
    expect(rpcNames(calls)).toContain("rpc:record_booking_checkout");
  });

  it("says someone else took the nights on booking_no_overlap", async () => {
    use({
      hold: {
        data: null,
        error: {
          code: "23P01",
          message: 'conflicting key value violates exclusion constraint "booking_no_overlap"',
        },
      },
    });
    const result = await payForStay(UNIT, INITIAL_PAY_STATE, form());
    expect(result.message).toBe(BOOKING_OVERLAP_TEXT);
    expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.requestId).not.toBe(REQUEST);
    expect(create).not.toHaveBeenCalled();
  });

  it.each(Object.keys(BOOKING_REASON_TEXT))("says the sentence of %s", async (code) => {
    use({ hold: { data: null, error: { code: "P0001", message: code } } });
    const result = await payForStay(UNIT, INITIAL_PAY_STATE, form());
    expect(result.message).toBe(BOOKING_REASON_TEXT[code]);
  });

  it("says the generic sentence for any other error", async () => {
    use({ hold: { data: null, error: { code: "XX000", message: "boom" } } });
    const result = await payForStay(UNIT, INITIAL_PAY_STATE, form());
    expect(result.message).toBe(PAYMENT_START_FAILED_TEXT);
  });

  it("releases a hold created 91 seconds ago without a payment and never calls Stripe", async () => {
    const calls = use({ row: booking(new Date(Date.now() - 91_000).toISOString()) });
    const result = await payForStay(UNIT, INITIAL_PAY_STATE, form());
    expect(result.message).toBe(HOLD_TOO_OLD_TEXT);
    expect(result.requestId).not.toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(rpcNames(calls)).toContain("rpc:release_booking_hold");
  });

  it("releases the fresh hold when Stripe fails", async () => {
    const calls = use();
    create.mockRejectedValueOnce(Object.assign(new Error("down"), { type: "StripeAPIError" }));
    const result = await payForStay(UNIT, INITIAL_PAY_STATE, form());
    expect(result.message).toBe(PAYMENT_START_FAILED_TEXT);
    expect(rpcNames(calls)).toEqual([
      "rpc:ensure_guest",
      "rpc:create_booking_hold",
      "rpc:guest_booking",
      "rpc:release_booking_hold",
    ]);
    expect(errorSpy.mock.calls[0]?.[1]).toEqual({
      booking_id: BOOKING_ID,
      error: "StripeAPIError",
    });
  });

  it("keeps the hold when recording the session fails", async () => {
    const calls = use({ record: { data: null, error: { code: "XX000", message: "boom" } } });
    const result = await payForStay(UNIT, INITIAL_PAY_STATE, form());
    expect(result).toMatchObject({ message: PAYMENT_START_FAILED_TEXT, requestId: null });
    expect(rpcNames(calls)).not.toContain("rpc:release_booking_hold");
  });

  it("refuses a malformed request id or stay without any RPC", async () => {
    const bad: Record<string, string>[] = [
      { client_request_id: "x" },
      { guests: "0" },
      { from: "nope" },
    ];
    for (const entries of bad) {
      const calls = use();
      const result = await payForStay(UNIT, INITIAL_PAY_STATE, form(entries));
      expect(result.message).toMatch(/reload/);
      expect(calls).toEqual([]);
    }
  });

  it("sends a visitor without a session to login and back to the booking page", async () => {
    use({ user: null });
    await expect(payForStay(UNIT, INITIAL_PAY_STATE, form())).rejects.toThrow(
      `REDIRECT:/login?next=${encodeURIComponent(
        `/book/${UNIT}?from=2027-01-05&to=2027-01-08&guests=2`,
      )}`,
    );
  });
});
