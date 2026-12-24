import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestBooking } from "@/lib/bookings";
import { fakeSupabase, ok, type FakeCall } from "@/testing/fake-supabase";

const BOOKING_ID = "00000000-0000-0000-000b-0000000000a1";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/trips/[bookingId]/actions", () => ({ payNow: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ refresh: () => {} }),
}));

const { default: TripPage } = await import("@/app/trips/[bookingId]/page");

const IN_TEN_MINUTES = new Date(Date.now() + 10 * 60_000).toISOString();

function booking(patch: Partial<GuestBooking> = {}): GuestBooking {
  return {
    booking_id: BOOKING_ID,
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    property_unit_id: "00000000-0000-0000-0002-00000000000a",
    unit_name: "Unit A",
    timezone: "Europe/Lisbon",
    status: "hold",
    start_date: "2027-01-05",
    end_date: "2027-01-08",
    nights: 3,
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    created_at: new Date().toISOString(),
    hold_expires_at: IN_TEN_MINUTES,
    payment_status: null,
    checkout_item_name: "Unit A, 3 nights, 2027-01-05 to 2027-01-08",
    checkout_customer_email: "guest-x@test.local",
    ...patch,
  };
}

function use(rows: GuestBooking[]): FakeCall[] {
  const fake = fakeSupabase((call) => {
    if (call.table === "rpc:guest_booking") return ok(rows);
    throw new Error(`unexpected ${call.table}`);
  });
  state.client = fake.client;
  return fake.calls;
}

async function render(checkout?: string, bookingId = BOOKING_ID): Promise<string> {
  return renderToStaticMarkup(
    await TripPage({
      params: Promise.resolve({ bookingId }),
      searchParams: Promise.resolve(checkout ? { checkout } : {}),
    }),
  );
}

describe("/trips/[bookingId]", () => {
  beforeEach(() => {
    process.env.BOOKINGS_ENABLED = "true";
  });

  afterEach(() => {
    delete process.env.BOOKINGS_ENABLED;
  });

  it("is a 404 while the flag is off", async () => {
    delete process.env.BOOKINGS_ENABLED;
    const calls = use([booking()]);
    await expect(render()).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual([]);
  });

  it("is a 404 for another guest, a host or a bad id", async () => {
    use([]);
    await expect(render()).rejects.toThrow("NOT_FOUND");
    await expect(render(undefined, "nope")).rejects.toThrow("NOT_FOUND");
  });

  it("waits for the payment after a success return", async () => {
    use([booking({ payment_status: "open" })]);
    const html = await render("success");
    expect(html).toContain("Waiting for payment confirmation");
    expect(html).not.toContain("Pay now");
  });

  it("shows the hold and Pay now after a cancelled return, with the time in the property's zone", async () => {
    use([booking({ payment_status: "open" })]);
    const html = await render("cancelled");
    const until = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Europe/Lisbon",
    }).format(new Date(IN_TEN_MINUTES));
    expect(html).toContain(`Your dates are held until ${until}`);
    expect(html).toContain("Pay now €400.02");
  });

  it("says the payment window has closed for a hold whose Checkout session ended", async () => {
    // Created 32 minutes ago: the session (33 minutes) has less than 45 seconds left; the hold
    // (36 minutes) still has 4 minutes.
    const releasedAt = new Date(Date.now() + 4 * 60_000).toISOString();
    use([
      booking({
        payment_status: "open",
        created_at: new Date(Date.now() - 32 * 60_000 - 30_000).toISOString(),
        hold_expires_at: releasedAt,
      }),
    ]);
    const html = await render("cancelled");
    const until = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Europe/Lisbon",
    }).format(new Date(releasedAt));
    expect(html).toContain(`Your payment window has closed. The dates are released at ${until}.`);
    expect(html).not.toContain("Pay now");
    expect(html).not.toContain("Your dates are held until");
  });

  it.each([
    ["confirmed", "Your booking is confirmed"],
    ["expired", "This hold has expired"],
    ["cancelled", "This booking was cancelled"],
  ])("shows %s", async (status, text) => {
    use([booking({ status, hold_expires_at: null })]);
    const html = await render();
    expect(html).toContain(text);
    expect(html).not.toContain("Pay now");
  });

  it("shows a paid booking as Confirmed with its stay and no Pay now", async () => {
    use([booking({ status: "confirmed", hold_expires_at: null, payment_status: "paid" })]);
    const html = await render("success");
    expect(html).toContain("Your booking is confirmed");
    expect(html).toContain(">Tue, 5 Jan 2027<");
    expect(html).toContain(">Fri, 8 Jan 2027<");
    expect(html).toContain("2 guests");
    expect(html).toMatch(/>Total<\/span><span[^>]*>€400.02</);
    expect(html).not.toContain("Pay now");
  });

  it("never renders a Stripe id", async () => {
    use([booking({ payment_status: "open" })]);
    const html = await render("success");
    expect(html).not.toMatch(/cs_|pi_|acct_/);
  });
});
