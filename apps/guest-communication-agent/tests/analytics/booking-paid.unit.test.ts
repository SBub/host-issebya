import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingPaidEventId, type PaidBooking, sendBookingPaid } from "@/analytics/booking-paid";
import { uuidV5 } from "@/analytics/posthog";

// booking_paid (issue #270): one stable id per booking, no user id without consent, and no failure
// or delay of PostHog reaches the payment job.

vi.mock("@/lib/supabase", () => ({ createAdminClient: vi.fn() }));

const BOOKING = "00000000-0000-0000-000b-0000000000b1";
const UNIT = "00000000-0000-0000-0002-00000000000a";
const USER = "00000000-0000-0000-0000-0000000000d1";
const PAID_AT = "2026-12-01T10:00:00.000Z";

type Message = Record<string, unknown>;

function setup({
  consentedUserId = null,
  captureImmediate = async () => undefined,
}: {
  consentedUserId?: string | null;
  captureImmediate?: (message: Message) => Promise<void>;
} = {}) {
  const listeners: ((error: unknown) => void)[] = [];
  const captured = vi.fn(captureImmediate);
  const load = vi.fn(async (_id: string): Promise<PaidBooking> => ({
    unitId: UNIT,
    nights: 3,
    consentedUserId,
  }));
  const createClient = vi.fn((_key: string) => ({
    captureImmediate: captured,
    on: (_event: string, listener: (error: unknown) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    shutdown: async () => undefined,
  }));
  const warn = vi.fn();
  const send = () =>
    sendBookingPaid(
      { bookingId: BOOKING, paidAt: PAID_AT },
      { load, createClient, warn, limitMs: 50 },
    );
  return { send, load, createClient, captured, warn, listeners };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("bookingPaidEventId", () => {
  it("builds the UUIDv5 of the RFC 9562 example", () => {
    expect(uuidV5("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "www.example.com")).toBe(
      "2ed6657d-e927-568b-95e1-2665a8aea6a2",
    );
  });

  it("is stable per booking and differs between bookings", () => {
    expect(bookingPaidEventId(BOOKING)).toBe(bookingPaidEventId(BOOKING));
    expect(bookingPaidEventId(BOOKING)).not.toBe(bookingPaidEventId(USER));
    expect(bookingPaidEventId(BOOKING)).not.toContain(BOOKING);
  });
});

describe("sendBookingPaid", () => {
  it.each(["", "  "])("reads and sends nothing without a key (%j)", async (key) => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", key);
    const { send, load, createClient, warn } = setup();
    await send();
    expect(load).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("uses the internal user id with consent", async () => {
    const { send, captured, createClient } = setup({ consentedUserId: USER });
    await send();
    expect(createClient).toHaveBeenCalledWith("phc_test");
    expect(captured.mock.calls).toEqual([
      [
        {
          event: "booking_paid",
          distinctId: USER,
          properties: { unit_id: UNIT, nights: 3 },
          uuid: bookingPaidEventId(BOOKING),
          timestamp: new Date(PAID_AT),
        },
      ],
    ]);
  });

  it("is anonymous without consent: no user or booking id anywhere", async () => {
    const { send, captured } = setup();
    await send();
    const uuid = bookingPaidEventId(BOOKING);
    expect(captured.mock.calls).toEqual([
      [
        {
          event: "booking_paid",
          distinctId: uuid,
          properties: { unit_id: UNIT, nights: 3 },
          uuid,
          timestamp: new Date(PAID_AT),
          options: { process_person_profile: false },
        },
      ],
    ]);
    expect(JSON.stringify(captured.mock.calls)).not.toContain(USER);
    expect(JSON.stringify(captured.mock.calls)).not.toContain(BOOKING);
  });

  it("logs a rejected send with the booking id and error name only", async () => {
    const { send, warn } = setup({
      captureImmediate: async () => {
        throw new TypeError("secret detail");
      },
    });
    await expect(send()).resolves.toBeUndefined();
    expect(warn.mock.calls).toEqual([
      ["[analytics] booking_paid was not sent", { booking_id: BOOKING, error: "TypeError" }],
    ]);
  });

  it("logs a failure the client only reports as an error event", async () => {
    const context = setup();
    context.captured.mockImplementation(async () => {
      context.listeners.forEach((listener) => listener(new RangeError("http 500")));
    });
    await context.send();
    expect(context.warn).toHaveBeenCalledWith(expect.any(String), {
      booking_id: BOOKING,
      error: "RangeError",
    });
  });

  it("logs a failed database read and sends nothing", async () => {
    const { send, load, captured, warn } = setup();
    load.mockRejectedValueOnce(new Error("could not read the booking"));
    await expect(send()).resolves.toBeUndefined();
    expect(captured).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("gives up on a client that hangs", async () => {
    const { send, warn } = setup({ captureImmediate: () => new Promise(() => undefined) });
    await expect(send()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.any(String), {
      booking_id: BOOKING,
      error: "TimeoutError",
    });
  });
});
