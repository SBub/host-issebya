import { Theme } from "@radix-ui/themes";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_UNCONFIRMED_TEXT } from "@/lib/busy-calendar";
import { sessionExpiredPath } from "@/lib/routes";
import { CHAT_OFF_TEXT, OWN_PROPERTY_TEXT } from "@/lib/stay-view";

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

type Result = {
  data: unknown;
  error: { code?: string; message: string } | null;
  status?: number;
};
type Filters = Record<string, unknown>;
// A table answers its data, or a function of the eq filters that returns the whole result.
type Answer = unknown;
type Case = {
  chatAvailable: boolean;
  tables: Record<string, Answer>;
  noTimes?: boolean;
  unitName?: string;
  busyDays?: string[];
  syncedAt?: string | null;
  degraded?: boolean;
  degradedError?: Result;
  calendarError?: Result;
  timezone?: string;
  hasFeeds?: boolean;
  hasSeasonalPrices?: boolean;
  loggedOut?: boolean;
  description?: string;
  amenities?: string[];
  photos?: { id: string; storage_path: string; position: number; alt_text: string | null }[];
  photosError?: Result;
};

const state = vi.hoisted(() => ({
  current: { chatAvailable: true, tables: {} } as {
    chatAvailable: boolean;
    tables: Record<string, unknown>;
    noTimes?: boolean;
    unitName?: string;
    busyDays?: string[];
    syncedAt?: string | null;
    degraded?: boolean;
    degradedError?: {
      data: unknown;
      error: { code?: string; message: string } | null;
      status?: number;
    };
    timezone?: string;
    hasFeeds?: boolean;
    hasSeasonalPrices?: boolean;
    loggedOut?: boolean;
    description?: string;
    amenities?: string[];
    photos?: { id: string; storage_path: string; position: number; alt_text: string | null }[];
    photosError?: {
      data: unknown;
      error: { code?: string; message: string } | null;
      status?: number;
    };
    calendarError?: {
      data: unknown;
      error: { code?: string; message: string } | null;
      status?: number;
    };
  },
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  queried: [] as string[],
  filters: [] as { table: string; filters: Record<string, unknown> }[],
}));

// A chainable stand-in for a PostgREST query: eq() records its filter, and both maybeSingle() and
// awaiting the chain resolve to the table's answer for the current case.
function query(table: string) {
  const filters: Filters = {};
  state.filters.push({ table, filters });
  const result = (): Result => {
    const answer = state.current.tables[table];
    if (typeof answer === "function") return (answer as (filters: Filters) => Result)(filters);
    return { data: answer ?? null, error: null };
  };
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      filters[column] = value;
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => result(),
    then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject),
  };
  return chain;
}

const captured = vi.hoisted(() => [] as unknown[]);
vi.mock("@/app/analytics/capture-on-mount", () => ({
  CaptureOnMount: (props: unknown) => {
    captured.push(props);
    return null;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: { unit_id: string }) => {
      state.rpcCalls.push({ name, args });
      if (name === "public_busy_days") {
        return (
          state.current.calendarError ?? {
            data: (state.current.busyDays ?? []).map((day) => ({ day })),
            error: null,
          }
        );
      }
      if (name === "public_calendar_synced_at") {
        return { data: state.current.syncedAt ?? null, error: null };
      }
      if (name === "public_calendar_degraded") {
        return (
          state.current.degradedError ?? { data: state.current.degraded ?? false, error: null }
        );
      }
      if (name === "get_public_unit_photos") {
        return state.current.photosError ?? { data: state.current.photos ?? [], error: null };
      }
      if (name !== "get_public_unit") throw new Error(`unexpected rpc ${name}`);
      return {
        data: [
          {
            id: args.unit_id,
            name: state.current.unitName ?? "Unit A",
            property_id: "00000000-0000-0000-0001-00000000000a",
            property_name: "Property A",
            chat_available: state.current.chatAvailable,
            type: "apartment",
            description: state.current.description ?? "A bright flat by the sea.",
            max_guests: 4,
            nightly_price_cents: 12050,
            currency: "EUR",
            check_in_time: state.current.noTimes ? null : "15:00:00",
            check_out_time: state.current.noTimes ? null : "11:00:00",
            amenities: state.current.noTimes
              ? []
              : (state.current.amenities ?? ["Wi-Fi", "Kitchen"]),
            house_rules: "No smoking.",
            timezone: state.current.timezone ?? "Europe/Lisbon",
            has_calendar_feeds: state.current.hasFeeds ?? false,
            has_seasonal_prices: state.current.hasSeasonalPrices ?? false,
          },
        ],
        error: null,
      };
    },
    auth: {
      getUser: async () => ({
        data: {
          user: state.current.loggedOut ? null : { id: "00000000-0000-0000-0000-0000000000d1" },
        },
      }),
    },
    from: (table: string) => {
      state.queried.push(table);
      return query(table);
    },
  }),
}));

vi.mock("@/app/stay/[unitId]/actions", () => ({ startChat: vi.fn() }));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next/headers", async () => {
  const { CURRENT_PATH_HEADER } = await import("@/lib/routes");
  return {
    headers: async () => new Headers({ [CURRENT_PATH_HEADER]: `/stay/${UNIT_ID}` }),
  };
});

const { default: StayPage } = await import("@/app/stay/[unitId]/page");

async function render(testCase: Case, unitId = UNIT_ID): Promise<string> {
  state.current = testCase;
  state.queried = [];
  state.filters = [];
  state.rpcCalls = [];
  // The root layout's Theme, which the booking card's Radix Select needs.
  const page = await StayPage({ params: Promise.resolve({ unitId }) });
  return renderToStaticMarkup(createElement(Theme, null, page));
}

const GUEST = { id: "00000000-0000-0000-0003-0000000000d1" };
const CONVERSATION = { id: "00000000-0000-0000-0004-00000000000a" };
const MESSAGES = [
  {
    id: "m1",
    role: "guest",
    content: "Hello A",
    created_at: "2026-12-14T10:00:00Z",
    client_message_id: "00000000-0000-0000-0007-00000000000a",
  },
];

describe("/stay/[unitId]", () => {
  it("shows the public unit fields and no secret", async () => {
    const html = await render({ chatAvailable: false, tables: {} });
    expect(html).toContain("A bright flat by the sea.");
    expect(html).toContain(">Apartment<");
    expect(html).toContain(">Up to 4 guests<");
    expect(html).toContain("€120.50 per night");
    expect(html).not.toContain("from €120.50");
    expect(html).toContain(">from 15:00<");
    expect(html).toContain(">until 11:00<");
    expect(html).toContain("What this place offers");
    expect(html).toMatch(/<li[^>]*><svg[^>]*>.*?<\/svg><span[^>]*>Wi-Fi<\/span><\/li>/);
    expect(html).toMatch(/<li[^>]*><svg[^>]*>.*?<\/svg><span[^>]*>Kitchen<\/span><\/li>/);
    expect(html).toContain("No smoking.");
    expect(html.toLowerCase()).not.toContain("ical");
    expect(html.toLowerCase()).not.toContain("token");
  });

  it("says the price is a starting price when the unit has seasonal prices", async () => {
    const html = await render({ chatAvailable: false, tables: {}, hasSeasonalPrices: true });
    expect(html).toContain("from €120.50 per night");
  });

  it("omits empty times and amenities", async () => {
    const html = await render({ chatAvailable: false, tables: {}, noTimes: true });
    expect(html).not.toContain("Check-in");
    expect(html).not.toContain("Check-out");
    expect(html).not.toContain("What this place offers");
  });

  it("offers Chat with us to a guest who already has a conversation, and shows no thread", async () => {
    const html = await render({
      chatAvailable: true,
      tables: { guest: GUEST, conversation: CONVERSATION, message: MESSAGES },
    });
    expect(html).toContain("Chat with us");
    expect(html).not.toContain("Your conversation");
    expect(html).not.toContain("Hello A");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("data-role=");
    expect(html).not.toContain(CHAT_OFF_TEXT);
    expect(html).not.toContain(OWN_PROPERTY_TEXT);
    expect(state.queried).not.toContain("guest");
    expect(state.queried).not.toContain("conversation");
    expect(state.queried).not.toContain("message");
  });

  it("offers Chat with us to a logged-out visitor", async () => {
    const html = await render({ chatAvailable: true, tables: {}, loggedOut: true });
    expect(html).toContain("Chat with us");
    expect(state.queried).toEqual([]);
  });

  it("offers to start a chat when the guest has no conversation", async () => {
    const html = await render({ chatAvailable: true, tables: { guest: GUEST } });
    expect(html).toContain("Chat with us");
    expect(html).not.toContain("Your conversation");
  });

  it("shows no button and no chat-off note when chat is off", async () => {
    const html = await render({
      chatAvailable: false,
      tables: { guest: GUEST, conversation: CONVERSATION, message: MESSAGES },
    });
    expect(html).not.toContain("Hello A");
    expect(html).not.toContain("Your conversation");
    expect(html).not.toContain(CHAT_OFF_TEXT);
    expect(html).not.toContain("Chat with us");
    expect(html).not.toContain("<textarea");
    expect(state.queried).not.toContain("conversation");
    expect(state.queried).not.toContain("message");
  });

  it("tells a member of the unit's tenant it is their property", async () => {
    const html = await render({
      chatAvailable: true,
      tables: { property_unit: { id: UNIT_ID }, guest: GUEST, conversation: CONVERSATION },
    });
    expect(html).toContain(OWN_PROPERTY_TEXT);
    expect(html).not.toContain("Chat with us");
    expect(state.queried).not.toContain("guest");
    expect(state.queried).not.toContain("conversation");
    expect(state.queried).not.toContain("message");
  });

  const JWT_EXPIRED: Result = {
    data: null,
    error: { code: "PGRST301", message: "JWT expired" },
    status: 401,
  };

  describe("busy days calendar", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-16T09:00:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("asks public_busy_days for the unit and six months from today", async () => {
      await render({ chatAvailable: false, tables: {} });
      expect(state.rpcCalls).toContainEqual({
        name: "public_busy_days",
        args: { unit_id: UNIT_ID, from_date: "2026-12-16", to_date: "2027-06-01" },
      });
      expect(state.rpcCalls).toContainEqual({
        name: "public_calendar_synced_at",
        args: { unit_id: UNIT_ID },
      });
      expect(state.rpcCalls).toContainEqual({
        name: "public_calendar_degraded",
        args: { unit_id: UNIT_ID },
      });
    });

    it("marks busy days and shows when the calendar was last updated", async () => {
      const html = await render({
        chatAvailable: false,
        tables: {},
        busyDays: ["2027-01-10"],
        syncedAt: "2026-12-16T08:00:00+00:00",
      });
      expect(html).toContain(
        'data-busy="true" aria-label="2027-01-10 busy"><s style="color:var(--gray-9)">10</s>',
      );
      expect(html.match(/data-busy="true"/g)).toHaveLength(1);
      expect(html).toContain(">December 2026<");
      expect(html).toContain(">January 2027<");
      expect(html).not.toContain(">February 2027<");
      expect(html.match(/<table[\s>]/g)).toHaveLength(2);
      expect(html).toContain("Calendar last updated 16 Dec 2026, 08:00 UTC");
    });

    it("floats the Chat with us button after the page content", async () => {
      const html = await render({ chatAvailable: true, tables: { guest: GUEST } });
      expect(html.indexOf("Chat with us")).toBeGreaterThan(html.indexOf(">December 2026<"));
      expect(html).toContain("rt-r-position-fixed");
    });

    it("has no last updated line without a sync time", async () => {
      const html = await render({ chatAvailable: false, tables: {}, syncedAt: null });
      expect(html).toContain("Busy days are taken.");
      expect(html).not.toContain("Calendar last updated");
    });

    it("starts the calendar at today in the property's time zone", async () => {
      vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
      await render({ chatAvailable: false, tables: {}, timezone: "Pacific/Kiritimati" });
      expect(state.rpcCalls).toContainEqual({
        name: "public_busy_days",
        args: { unit_id: UNIT_ID, from_date: "2026-12-17", to_date: "2027-06-01" },
      });
    });

    it("says the calendar is not confirmed when a unit's feeds never synced", async () => {
      const html = await render({
        chatAvailable: false,
        tables: {},
        hasFeeds: true,
        syncedAt: null,
      });
      expect(html).toContain(CALENDAR_UNCONFIRMED_TEXT);
    });

    it("says the calendar is not confirmed for a recently synced but degraded unit", async () => {
      const html = await render({
        chatAvailable: false,
        tables: {},
        hasFeeds: true,
        syncedAt: "2026-12-16T08:00:00+00:00",
        degraded: true,
      });
      expect(html).toContain(CALENDAR_UNCONFIRMED_TEXT);
    });

    it("has no unconfirmed notice for a recent sync or a unit without feeds", async () => {
      expect(
        await render({
          chatAvailable: false,
          tables: {},
          hasFeeds: true,
          syncedAt: "2026-12-16T08:00:00+00:00",
        }),
      ).not.toContain(CALENDAR_UNCONFIRMED_TEXT);
      expect(
        await render({ chatAvailable: false, tables: {}, hasFeeds: false, syncedAt: null }),
      ).not.toContain(CALENDAR_UNCONFIRMED_TEXT);
    });

    it("sends a calendar auth error through failOnDbError", async () => {
      await expect(
        render({ chatAvailable: false, tables: {}, calendarError: JWT_EXPIRED }),
      ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(`/stay/${UNIT_ID}`)}`);
      await expect(
        render({
          chatAvailable: false,
          tables: {},
          calendarError: { data: null, error: { message: "boom" }, status: 500 },
        }),
      ).rejects.toThrow("Could not load the calendar: boom");
    });

    it("sends a degraded read error through failOnDbError", async () => {
      await expect(
        render({ chatAvailable: false, tables: {}, degradedError: JWT_EXPIRED }),
      ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(`/stay/${UNIT_ID}`)}`);
      await expect(
        render({
          chatAvailable: false,
          tables: {},
          degradedError: { data: null, error: { message: "boom" }, status: 500 },
        }),
      ).rejects.toThrow("Could not load the calendar: boom");
    });
  });

  it("clamps a long description behind Show more", async () => {
    const long = await render({
      chatAvailable: false,
      tables: {},
      description: "Line one\nLine two\nLine three\nLine four\nLine five",
    });
    expect(long).toContain("Show more");
    expect(long).toContain("Line five");
    expect(await render({ chatAvailable: false, tables: {} })).not.toContain("Show more");
  });

  it("previews ten of twelve amenities and offers the rest", async () => {
    const amenities = Array.from({ length: 12 }, (_, i) => `Amenity ${i + 1}`);
    const html = await render({ chatAvailable: false, tables: {}, amenities });
    expect(html).toContain("Show all 12 amenities");
    expect(html.match(/<li[\s>]/g)).toHaveLength(10);
    expect(html).not.toContain("Amenity 11");
  });

  describe("photo grid", () => {
    const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
    const photo = (n: number, alt: string | null = null) => ({
      id: `00000000-0000-0000-00f0-00000000000${n}`,
      storage_path: `${TENANT_ID}/${UNIT_ID}/00000000-0000-0000-00f0-00000000000${n}.jpg`,
      position: n - 1,
      alt_text: alt,
    });
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abc.supabase.co");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("shows the photos above the summary, the cover first", async () => {
      const html = await render({
        chatAvailable: false,
        tables: {},
        photos: [photo(1, "Terrace"), photo(2), photo(3)],
      });
      expect(state.rpcCalls).toContainEqual({
        name: "get_public_unit_photos",
        args: { unit_id: UNIT_ID },
      });
      expect(html).toContain('aria-label="Photos"');
      expect(html).toContain('alt="Terrace"');
      expect(html).toContain('alt="Unit A photo 2"');
      expect(html).toContain(
        encodeURIComponent(
          `https://abc.supabase.co/storage/v1/object/public/unit-photos/${photo(1).storage_path}`,
        ),
      );
      expect(html).toContain("Show all photos");
      expect(html.indexOf('aria-label="Photos"')).toBeLessThan(html.indexOf(">Up to 4 guests<"));
      expect(html.indexOf('alt="Terrace"')).toBeLessThan(html.indexOf('alt="Unit A photo 2"'));
    });

    it("shows no grid without photos", async () => {
      vi.unstubAllEnvs();
      const html = await render({ chatAvailable: false, tables: {} });
      expect(html).not.toContain('aria-label="Photos"');
      expect(html).not.toContain("Show all photos");
    });

    it("sends a photo read error through failOnDbError", async () => {
      await expect(
        render({ chatAvailable: false, tables: {}, photosError: JWT_EXPIRED }),
      ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(`/stay/${UNIT_ID}`)}`);
      await expect(
        render({
          chatAvailable: false,
          tables: {},
          photosError: { data: null, error: { message: "boom" }, status: 500 },
        }),
      ).rejects.toThrow("Could not load the photos: boom");
    });
  });

  describe("booking card", () => {
    beforeEach(() => {
      process.env.BOOKINGS_ENABLED = "true";
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-16T09:00:00Z"));
    });
    afterEach(() => {
      delete process.env.BOOKINGS_ENABLED;
      vi.useRealTimers();
    });

    it("shows the card and the floating Chat with us button", async () => {
      const html = await render({ chatAvailable: true, tables: { guest: GUEST } });
      expect(html).toContain("Check availability");
      expect(html).toContain(`action="/book/${UNIT_ID}"`);
      expect(html).toContain('aria-label="Choose dates"');
      const form = html.indexOf(`action="/book/${UNIT_ID}"`);
      expect(html.lastIndexOf("€120.50 per night", form)).toBeGreaterThan(
        html.indexOf(">Up to 4 guests<"),
      );
      expect(html.indexOf("Chat with us")).toBeGreaterThan(form);
    });

    it("shows no card while bookings are off", async () => {
      for (const value of [undefined, "false"]) {
        if (value === undefined) delete process.env.BOOKINGS_ENABLED;
        else process.env.BOOKINGS_ENABLED = value;
        const html = await render({ chatAvailable: true, tables: { guest: GUEST } });
        expect(html).not.toContain("Check availability");
        expect(html).not.toContain("/book/");
        expect(html).toContain("Chat with us");
      }
    });

    it("counts a view, except by a member of the unit's tenant", async () => {
      captured.length = 0;
      await render({ chatAvailable: true, tables: { property_unit: { id: UNIT_ID } } });
      expect(captured).toEqual([]);
      await render({ chatAvailable: true, tables: {}, loggedOut: true });
      expect(captured).toEqual([{ event: "unit_viewed", properties: { unit_id: UNIT_ID } }]);
    });

    it("shows no card on the host's own unit", async () => {
      const html = await render({
        chatAvailable: true,
        tables: { property_unit: { id: UNIT_ID } },
      });
      expect(html).not.toContain("Check availability");
      expect(html).toContain(OWN_PROPERTY_TEXT);
    });

    it("shows the card to a logged-out visitor", async () => {
      const html = await render({ chatAvailable: true, tables: {}, loggedOut: true });
      expect(html).toContain("Check availability");
    });
  });
});
