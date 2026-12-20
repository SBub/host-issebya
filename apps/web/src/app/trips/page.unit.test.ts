import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, ok, type FakeCall } from "@/testing/fake-supabase";

const HOLD_ID = "00000000-0000-0000-000b-0000000000a1";
const CONFIRMED_ID = "00000000-0000-0000-000b-0000000000a2";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

const { default: TripsPage } = await import("@/app/trips/page");

function trip(bookingId: string, status: string, unitName: string) {
  return {
    booking_id: bookingId,
    unit_name: unitName,
    status,
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    nights: 2,
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    hold_expires_at: null,
    payment_status: status === "confirmed" ? "paid" : "open",
    created_at: "2026-12-18T10:00:00Z",
  };
}

function use(
  rows: unknown[] = [trip(CONFIRMED_ID, "confirmed", "Sea View"), trip(HOLD_ID, "hold", "Unit A")],
  user: { id: string } | null = { id: "user" },
): FakeCall[] {
  const fake = fakeSupabase((call) => {
    if (call.table === "rpc:guest_trips") return ok(rows);
    throw new Error(`unexpected ${call.table}`);
  }, user);
  state.client = fake.client;
  return fake.calls;
}

async function render(): Promise<string> {
  return renderToStaticMarkup(await TripsPage());
}

describe("/trips", () => {
  beforeEach(() => {
    process.env.BOOKINGS_ENABLED = "true";
  });

  afterEach(() => {
    delete process.env.BOOKINGS_ENABLED;
  });

  it("is a 404 while the flag is off", async () => {
    delete process.env.BOOKINGS_ENABLED;
    const calls = use();
    await expect(render()).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual([]);
  });

  it("sends a visitor without a session to login", async () => {
    use([], null);
    await expect(render()).rejects.toThrow("REDIRECT:/login?next=/trips");
  });

  it("links each trip to its page with its status", async () => {
    use();
    const html = await render();
    expect(html).toMatch(/<h1[^>]*>My trips<\/h1>/);
    expect(html).toContain(`href="/trips/${CONFIRMED_ID}"`);
    expect(html).toContain(`href="/trips/${HOLD_ID}"`);
    expect(html).toContain("Sea View");
    expect(html).toContain("Confirmed");
    expect(html).toContain("Waiting for payment");
    expect(html).toContain("Tue, 5 Jan 2027 to Thu, 7 Jan 2027");
    expect(html).not.toMatch(/cs_|pi_|acct_/);
  });

  it("shows the empty state, also to a member without a guest row", async () => {
    use([]);
    expect(await render()).toContain("No trips yet.");
  });
});
