import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingPath, bookingsPath } from "@/lib/routes";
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

const { default: BookingsPage } = await import("@/app/dashboard/bookings/page");

function booking(
  id: string,
  status: string,
  startDate: string,
  patch: Record<string, unknown> = {},
) {
  return {
    id,
    status,
    start_date: startDate,
    end_date: "2027-02-10",
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    property_unit: { name: "Unit A" },
    payment: { status: status === "hold" ? "open" : "paid" },
    ...patch,
  };
}

function use({
  user = { id: "user" } as { id: string } | null,
  tenants = [{ id: "00000000-0000-0000-0000-00000000000a", name: "Tenant A", plan: "pro" }],
  bookings = [
    booking(CONFIRMED_ID, "confirmed", "2027-02-05"),
    booking(HOLD_ID, "hold", "2027-01-05"),
  ] as unknown[],
} = {}): FakeCall[] {
  const fake = fakeSupabase((call) => {
    if (call.table === "tenant") return ok(tenants);
    if (call.table === "booking") return ok(bookings);
    if (call.table === "rpc:booking_guest_names") {
      return ok([
        { booking_id: CONFIRMED_ID, guest_name: "Ana" },
        { booking_id: HOLD_ID, guest_name: null },
      ]);
    }
    if (call.table === "booking_event") return ok([]);
    throw new Error(`unexpected ${call.table}`);
  }, user);
  state.client = fake.client;
  return fake.calls;
}

async function render(): Promise<string> {
  return renderToStaticMarkup(await BookingsPage());
}

describe("/dashboard/bookings", () => {
  beforeEach(() => {
    process.env.BOOKINGS_ENABLED = "true";
  });

  afterEach(() => {
    delete process.env.BOOKINGS_ENABLED;
  });

  it("is a 404 while the flag is off, without a database call", async () => {
    delete process.env.BOOKINGS_ENABLED;
    const calls = use();
    await expect(render()).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual([]);
  });

  it("sends a visitor without a session to login", async () => {
    use({ user: null });
    await expect(render()).rejects.toThrow(`REDIRECT:/login?next=${bookingsPath}`);
  });

  it("sends a login without a membership to List your property, never reading bookings", async () => {
    const calls = use({ tenants: [] });
    await expect(render()).rejects.toThrow("REDIRECT:/host/start");
    expect(calls.some((call) => call.table === "booking")).toBe(false);
  });

  it("lists the tenant's bookings with guest names and statuses", async () => {
    use();
    const html = await render();
    expect(html).toMatch(/<h1[^>]*>Bookings<\/h1>/);
    expect(html).toContain("Unit A");
    expect(html).toContain("Ana");
    expect(html).toContain("Guest");
    expect(html).toContain("Waiting for payment");
    expect(html).not.toContain("Confirmed");
    expect(html).not.toMatch(/<th[^>]*>Status<\/th>/);
    expect(html).toContain("Tue, 5 Jan 2027");
    expect(html).toContain("€400.02");
    expect(html).not.toMatch(/cs_|pi_|acct_/);
    expect(html).not.toContain("<form");
  });

  it("shows the Payout column with a sent transfer", async () => {
    use({
      bookings: [
        booking(CONFIRMED_ID, "confirmed", "2027-02-05", {
          transfer_status: "transferred",
          transfer_amount_cents: 36002,
          transferred_at: "2027-02-10T10:17:00+00:00",
        }),
        booking(HOLD_ID, "confirmed", "2027-03-05"),
      ],
    });
    const html = await render();
    expect(html).toMatch(/<th[^>]*scope="col"[^>]*>Payout<\/th>/);
    expect(html).toMatch(/<td[^>]*>Sent Wed, 10 Feb 2027, €360\.02<\/td>/);
    expect(html).toMatch(/<td[^>]*>After check-out<\/td>/);
  });

  it("says when there are no bookings", async () => {
    use({ bookings: [] });
    expect(await render()).toContain("No bookings yet.");
  });

  it("links each booking to its page and marks an open conflict", async () => {
    use({
      bookings: [
        booking(CONFIRMED_ID, "confirmed", "2027-02-05", {
          booking_conflict: [{ resolved_at: null }],
        }),
        booking(HOLD_ID, "hold", "2027-01-05"),
      ],
    });
    const html = await render();
    expect(html).toContain(`href="${bookingPath(CONFIRMED_ID)}"`);
    expect(html).toContain(`href="${bookingPath(HOLD_ID)}"`);
    expect(html.match(/Conflict/g)).toHaveLength(1);
  });
});
