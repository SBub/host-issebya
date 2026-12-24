import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingPath } from "@/lib/routes";
import { fakeSupabase, ok, type FakeCall } from "@/testing/fake-supabase";

const BOOKING_ID = "00000000-0000-0000-000b-0000000000b1";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ refresh: () => undefined }),
}));

const { default: BookingPage } = await import("@/app/dashboard/bookings/[bookingId]/page");

function bookingRow(patch: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    status: "confirmed",
    start_date: "2027-02-05",
    end_date: "2027-02-10",
    guests_count: 2,
    total_cents: 40002,
    currency: "EUR",
    transfer_status: "none",
    property_unit: { name: "Unit A" },
    payment: { status: "paid" },
    ...patch,
  };
}

const OPEN_CONFLICT = {
  id: "00000000-0000-0000-000f-0000000000f1",
  start_date: "2027-02-08",
  end_date: "2027-02-12",
  resolved_at: null,
  resolution: null,
  ical_feed: { source: "airbnb" },
};

function use({
  user = { id: "user" } as { id: string } | null,
  tenants = [{ id: "00000000-0000-0000-0000-00000000000a", name: "Tenant A", plan: "pro" }],
  booking = bookingRow() as unknown,
  events = [] as unknown[],
  conflicts = [] as unknown[],
} = {}): FakeCall[] {
  const fake = fakeSupabase((call) => {
    if (call.table === "tenant") return ok(tenants);
    if (call.table === "booking") return ok(booking);
    if (call.table === "booking_event") return ok(events);
    if (call.table === "booking_conflict") return ok(conflicts);
    if (call.table === "rpc:booking_guest_names") {
      return ok([{ booking_id: BOOKING_ID, guest_name: "Ana" }]);
    }
    throw new Error(`unexpected ${call.table}`);
  }, user);
  state.client = fake.client;
  return fake.calls;
}

async function render(id = BOOKING_ID): Promise<string> {
  return renderToStaticMarkup(await BookingPage({ params: Promise.resolve({ bookingId: id }) }));
}

describe("/dashboard/bookings/[bookingId]", () => {
  beforeEach(() => {
    process.env.BOOKINGS_ENABLED = "true";
  });

  afterEach(() => {
    delete process.env.BOOKINGS_ENABLED;
  });

  it("is a 404 for a malformed id, without a database call", async () => {
    const calls = use();
    await expect(render("nope")).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual([]);
  });

  it("sends a visitor without a session to login", async () => {
    use({ user: null });
    await expect(render()).rejects.toThrow(
      `REDIRECT:/login?next=${encodeURIComponent(bookingPath(BOOKING_ID))}`,
    );
  });

  it("sends a login without a membership away, never reading the booking", async () => {
    const calls = use({ tenants: [] });
    await expect(render()).rejects.toThrow("REDIRECT:/host/start");
    expect(calls.some((call) => call.table === "booking")).toBe(false);
  });

  it("is a 404 when RLS returns no booking", async () => {
    use({ booking: null });
    await expect(render()).rejects.toThrow("NOT_FOUND");
  });

  it("offers cancel and keep for an open conflict", async () => {
    use({
      conflicts: [OPEN_CONFLICT],
      events: [
        { id: 1, type: "paid", data: {}, created_at: "2027-01-01T10:00:00Z" },
        {
          id: 2,
          type: "conflict",
          data: { source: "airbnb" },
          created_at: "2027-01-02T10:00:00Z",
        },
      ],
    });
    const html = await render();
    expect(html).toContain("Open conflicts");
    expect(html).toContain("Airbnb shows Mon, 8 Feb 2027 to Fri, 12 Feb 2027");
    expect(html).toContain("Cancel and refund Ana");
    expect(html).toContain("Keep this booking (I will cancel on Airbnb)");
    // No history list: the event lines are not on the page.
    expect(html).not.toContain("Possible double booking: Airbnb blocks some of these nights");
    expect(html.match(/Cancel and refund Ana/g)).toHaveLength(1);
  });

  it("offers a cancel without conflicts too", async () => {
    use();
    const html = await render();
    expect(html).not.toContain("Open conflicts");
    expect(html).toContain("Cancel and refund Ana");
  });

  it("tells the host to contact support for a paid out booking", async () => {
    use({ booking: bookingRow({ transfer_status: "pending" }), conflicts: [OPEN_CONFLICT] });
    const html = await render();
    expect(html).toContain(
      "This booking was already paid out to you. To cancel it, contact support.",
    );
    expect(html).not.toContain("Cancel and refund");
    expect(html).toContain("Keep this booking");
  });

  it("shows payment conflict notices", async () => {
    use({
      events: [
        {
          id: 3,
          type: "conflict",
          data: { reason: "payment_mismatch" },
          created_at: "2027-01-02T10:00:00Z",
        },
      ],
    });
    const html = await render();
    expect(html).toContain("Payment notices");
    expect(html).toContain("A payment did not match this booking. It is being refunded in full.");
  });

  it("says a cancelled booking's refund is being processed", async () => {
    use({ booking: bookingRow({ status: "cancelled", payment: { status: "refund_pending" } }) });
    const html = await render();
    expect(html).toContain("Cancelled. The refund is being processed.");
    expect(html).not.toContain("Cancel and refund");
  });

  it("says a cancelled booking's payment is disputed once the refund was not made", async () => {
    use({
      booking: bookingRow({ status: "cancelled", payment: { status: "refund_pending" } }),
      events: [
        {
          id: 1,
          type: "payment_failed",
          data: { reason: "refund_failed", cause: "disputed" },
          created_at: "2027-01-02T10:00:00Z",
        },
      ],
    });
    const html = await render();
    expect(html).toContain(
      "Cancelled. This booking&#x27;s payment is disputed in Stripe. Handle it in the Stripe dashboard.",
    );
    expect(html).not.toContain("No refund was made.");
    expect(html).not.toContain("being processed");
  });

  it("says a cancelled booking's refund failed after every retry", async () => {
    use({
      booking: bookingRow({ status: "cancelled", payment: { status: "refund_pending" } }),
      events: [
        {
          id: 1,
          type: "payment_failed",
          data: { reason: "refund_failed" },
          created_at: "2027-01-02T10:00:00Z",
        },
      ],
    });
    const html = await render();
    expect(html).toContain("Cancelled. The refund failed. A manual refund is needed.");
    expect(html).not.toContain("being processed");
  });
});
