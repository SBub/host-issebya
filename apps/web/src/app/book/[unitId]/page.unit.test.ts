import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOOKING_LINK_INVALID_TEXT,
  BOOKING_REASON_TEXT,
  NO_CANCELLATION_POLICY_TEXT,
} from "@/lib/bookings";
import { fakeSupabase, ok, type FakeCall, type FakeResult } from "@/testing/fake-supabase";

const UNIT = "00000000-0000-0000-0002-00000000000a";
const FEED = "00000000-0000-0000-0009-00000000000a";
const QUERY = { from: "2027-01-05", to: "2027-01-08", guests: "2" };

const state = vi.hoisted(() => ({ client: null as unknown }));
const send = vi.hoisted(() => vi.fn(async (_event: unknown) => ({})));

const captured = vi.hoisted(() => [] as unknown[]);
vi.mock("@/app/analytics/capture-on-mount", () => ({
  CaptureOnMount: (props: unknown) => {
    captured.push(props);
    return null;
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("inngest", () => ({
  Inngest: class {
    send = send;
  },
}));
vi.mock("@/app/book/[unitId]/actions", () => ({ payForStay: vi.fn() }));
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

const { default: BookPage } = await import("@/app/book/[unitId]/page");

const QUOTE = {
  nights: 3,
  nightly: [
    { date: "2027-01-05", price_cents: 10000, period: null },
    { date: "2027-01-06", price_cents: 15001, period: "Summer" },
    { date: "2027-01-07", price_cents: 15001, period: "Summer" },
  ],
  total_cents: 40002,
  currency: "EUR",
};

function page(patch: Record<string, unknown> = {}) {
  return {
    bookable: true,
    reason: null,
    quote: QUOTE,
    calendar_fresh: true,
    hold_minutes: 36,
    unit: {
      id: UNIT,
      name: "Unit A",
      property_name: "Property A",
      timezone: "Europe/Lisbon",
      cancellation_policy_text: "Free cancellation up to 7 days.",
      max_guests: 2,
    },
    ...patch,
  };
}

function use(bookingPage: FakeResult, refresh: FakeResult = ok([])): FakeCall[] {
  const fake = fakeSupabase((call) => {
    switch (call.table) {
      case "rpc:ensure_guest":
        return ok({ id: "guest" });
      case "rpc:request_booking_calendar_refresh":
        return refresh;
      case "rpc:booking_page":
        return bookingPage;
      default:
        throw new Error(`unexpected ${call.table}`);
    }
  });
  state.client = fake.client;
  return fake.calls;
}

async function render(query: Record<string, string> = QUERY, unitId = UNIT): Promise<string> {
  return renderToStaticMarkup(
    await BookPage({
      params: Promise.resolve({ unitId }),
      searchParams: Promise.resolve(query),
    }),
  );
}

describe("/book/[unitId]", () => {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  beforeEach(() => {
    process.env.BOOKINGS_ENABLED = "true";
    send.mockClear();
    errorSpy.mockClear();
  });

  afterEach(() => {
    delete process.env.BOOKINGS_ENABLED;
  });

  it.each([undefined, "false", "1"])("is a 404 with BOOKINGS_ENABLED=%s", async (flag) => {
    if (flag === undefined) delete process.env.BOOKINGS_ENABLED;
    else process.env.BOOKINGS_ENABLED = flag;
    const calls = use(ok(page()));
    await expect(render()).rejects.toThrow("NOT_FOUND");
    expect(calls).toEqual([]);
  });

  it("shows the nights, the total, the policy and Pay with a fresh request id", async () => {
    use(ok(page()));
    const html = await render();
    expect(html).toContain("Property A");
    expect(html).toContain(">Tue, 5 Jan 2027<");
    expect(html).toContain(">Fri, 8 Jan 2027<");
    expect(html).toContain("2 guests");
    expect(html).toContain(">Wed, 6 Jan 2027 (Summer)<");
    expect(html).toContain(">€150.01<");
    expect(html).toMatch(/>Total<\/span><span[^>]*>€400.02</);
    expect(html).toContain("Free cancellation up to 7 days.");
    expect(html).toContain("Pay €400.02");
    expect(html).toMatch(
      /name="client_request_id" value="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/,
    );
  });

  it("says when the host has no cancellation policy", async () => {
    use(ok(page({ unit: { ...page().unit, cancellation_policy_text: null } })));
    expect(await render()).toContain(NO_CANCELLATION_POLICY_TEXT);
  });

  it.each(Object.keys(BOOKING_REASON_TEXT))(
    "renders the sentence of %s and no Pay",
    async (reason) => {
      use(ok(page({ bookable: false, reason })));
      const html = await render();
      expect(html).toContain(BOOKING_REASON_TEXT[reason]?.replace(/'/g, "&#x27;"));
      expect(html).not.toContain("Pay €");
    },
  );

  it("links the guest's own hold of these dates instead of saying they are taken", async () => {
    const holdId = "00000000-0000-0000-000b-0000000000a1";
    use(ok(page({ bookable: false, reason: "unavailable", own_hold_id: holdId })));
    const html = await render();
    expect(html).toContain("You already hold these dates.");
    expect(html).toMatch(new RegExp(`<a[^>]*href="/trips/${holdId}"[^>]*>Go to your booking</a>`));
    expect(html).not.toContain(BOOKING_REASON_TEXT.unavailable);
    expect(html).not.toContain("Pay €");
  });

  it("says the guest already has dates on hold", async () => {
    use(ok(page({ bookable: false, reason: "too_many_holds" })));
    const html = await render();
    expect(html).toContain(
      "You already have dates on hold. Finish paying or wait until they are released.",
    );
    expect(html).not.toContain("Go to your booking");
  });

  it("sends each refreshed feed through the ical sync event, without breaking on a failure", async () => {
    send.mockRejectedValueOnce(new Error("inngest down"));
    use(
      ok(page()),
      ok([{ feed_id: FEED, source: "airbnb", slot: "20270101T100000000000", sync_version: 3 }]),
    );
    const html = await render();
    expect(html).toContain("Pay €400.02");
    expect(send).toHaveBeenCalledWith({
      id: `ical-${FEED}-20270101T100000000000`,
      name: "ical/feed.sync",
      data: { ical_feed_id: FEED, source: "airbnb", sync_version: 3 },
    });
  });

  it("ignores a failed refresh RPC", async () => {
    use(ok(page()), { data: null, error: { code: "XX000", message: "boom" } });
    expect(await render()).toContain("Pay €400.02");
  });

  it.each([
    ["a free stay", {}, true],
    ["a taken stay", { bookable: false, reason: "unavailable" }, false],
  ])("counts the opened page and the result of %s", async (_name, patch, available) => {
    captured.length = 0;
    use(ok(page(patch)));
    await render();
    expect(captured).toEqual([
      { event: "booking_page_opened", properties: { unit_id: UNIT } },
      { event: "availability_checked", properties: { unit_id: UNIT, available } },
    ]);
  });

  it("counts no check for the guest's own hold, and nothing for the host or a bad link", async () => {
    captured.length = 0;
    const holdId = "00000000-0000-0000-000b-0000000000a1";
    use(ok(page({ bookable: false, reason: "unavailable", own_hold_id: holdId })));
    await render();
    expect(captured).toEqual([{ event: "booking_page_opened", properties: { unit_id: UNIT } }]);

    captured.length = 0;
    use(ok(page({ bookable: false, reason: "own_unit" })));
    await render();
    await render({ from: "2027-01-05" });
    expect(captured).toEqual([]);
  });

  it("is a 404 for an unknown unit or a bad id", async () => {
    use({ data: null, error: { code: "42501", message: "not allowed" } });
    await expect(render()).rejects.toThrow("NOT_FOUND");
    await expect(render(QUERY, "not-a-uuid")).rejects.toThrow("NOT_FOUND");
  });

  it("says the link is not valid for a bad query, without any RPC", async () => {
    const calls = use(ok(page()));
    expect(await render({ from: "2027-01-05" })).toContain(BOOKING_LINK_INVALID_TEXT);
    expect(calls).toEqual([]);
  });
});
