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
    calendarError?: {
      data: unknown;
      error: { code?: string; message: string } | null;
      status?: number;
    };
  },
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  queried: [] as string[],
  hostNameCalls: [] as unknown[],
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
      if (name === "conversation_host_name") {
        state.hostNameCalls.push(args);
        return { data: "Tenant A", error: null };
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
            description: "A bright flat by the sea.",
            max_guests: 4,
            nightly_price_cents: 12050,
            currency: "EUR",
            check_in_time: state.current.noTimes ? null : "15:00:00",
            check_out_time: state.current.noTimes ? null : "11:00:00",
            amenities: state.current.noTimes ? [] : ["Wi-Fi", "Kitchen"],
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
      getUser: async () => ({ data: { user: { id: "00000000-0000-0000-0000-0000000000d1" } } }),
    },
    from: (table: string) => {
      state.queried.push(table);
      return query(table);
    },
  }),
}));

vi.mock("@/app/stay/[unitId]/actions", () => ({ startChat: vi.fn(), sendMessage: vi.fn() }));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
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
  state.hostNameCalls = [];
  state.rpcCalls = [];
  return renderToStaticMarkup(await StayPage({ params: Promise.resolve({ unitId }) }));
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
const SEND_BUTTON = /<button[^>]*type="submit"[^>]*>Send<\/button>/;

describe("/stay/[unitId]", () => {
  it("shows the public unit fields and no secret", async () => {
    const html = await render({ chatAvailable: false, tables: {} });
    expect(html).toContain("A bright flat by the sea.");
    expect(html).toContain("Apartment, Up to 4 guests");
    expect(html).toContain("€120.50 per night");
    expect(html).not.toContain("from €120.50");
    expect(html).toContain("Check-in from 15:00");
    expect(html).toContain("Check-out until 11:00");
    expect(html).toMatch(/<li><span[^>]*>Wi-Fi<\/span><\/li>/);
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
    expect(html).not.toContain("Amenities");
  });

  it("shows the guest's thread when chat is available", async () => {
    const html = await render({
      chatAvailable: true,
      tables: { guest: GUEST, conversation: CONVERSATION, message: MESSAGES },
    });
    expect(html).toContain("Your conversation");
    expect(html).toContain("Hello A");
    expect(html).toContain("<textarea");
    expect(html).toMatch(SEND_BUTTON);
    expect(html).not.toContain("disabled");
    expect(html).not.toContain("Chat arrives in M1");
    expect(html).not.toContain(CHAT_OFF_TEXT);
    expect(html).not.toContain(OWN_PROPERTY_TEXT);
    expect(html).not.toContain("Chat with us");
  });

  it("offers to start a chat when the guest has no conversation", async () => {
    const html = await render({ chatAvailable: true, tables: { guest: GUEST } });
    expect(html).toContain("Chat with us");
    expect(html).not.toContain("Your conversation");
  });

  it("shows past messages read-only when chat is off", async () => {
    const html = await render({
      chatAvailable: false,
      tables: { guest: GUEST, conversation: CONVERSATION, message: MESSAGES },
    });
    expect(html).toContain("Hello A");
    expect(html).toContain(CHAT_OFF_TEXT);
    expect(html).not.toContain("<textarea");
    expect(html).not.toMatch(SEND_BUTTON);
    expect(html).not.toContain("Chat with us");
    expect(html).not.toContain(OWN_PROPERTY_TEXT);
    expect(state.queried).toContain("conversation");
    expect(state.queried).toContain("message");
  });

  it("shows no chat when chat is off and the guest has no conversation", async () => {
    const html = await render({ chatAvailable: false, tables: { guest: GUEST } });
    expect(html).not.toContain("Your conversation");
    expect(html).not.toContain(CHAT_OFF_TEXT);
    expect(html).not.toContain("Chat with us");
    expect(html).not.toContain("<textarea");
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

  it("shows each unit's own thread for two units of one property", async () => {
    const SEA_VIEW = "5eed0000-0000-4000-8000-000000000021";
    const GARDEN = "5eed0000-0000-4000-8000-000000000022";
    const threads: Record<string, { conversation: string; content: string }> = {
      [SEA_VIEW]: { conversation: "c-sea-view", content: "Hello Sea View" },
      [GARDEN]: { conversation: "c-garden", content: "Hello Garden" },
    };
    const tables = {
      guest: GUEST,
      conversation: (filters: Filters): Result => {
        const thread = threads[filters.property_unit_id as string];
        return { data: thread ? { id: thread.conversation } : null, error: null };
      },
      message: (filters: Filters): Result => {
        const thread = Object.values(threads).find(
          (candidate) => candidate.conversation === filters.conversation_id,
        );
        return {
          data: thread
            ? [{ ...MESSAGES[0], id: thread.conversation, content: thread.content }]
            : [],
          error: null,
        };
      },
    };

    const seaView = await render({ chatAvailable: true, tables, unitName: "Sea View" }, SEA_VIEW);
    expect(seaView).toContain("Hello Sea View");
    expect(seaView).not.toContain("Hello Garden");

    const garden = await render({ chatAvailable: true, tables, unitName: "Garden" }, GARDEN);
    expect(garden).toContain("Hello Garden");
    expect(garden).not.toContain("Hello Sea View");
    expect(state.filters.find((query) => query.table === "conversation")?.filters).toEqual({
      guest_id: GUEST.id,
      property_unit_id: GARDEN,
    });
  });

  const JWT_EXPIRED: Result = {
    data: null,
    error: { code: "PGRST301", message: "JWT expired" },
    status: 401,
  };

  it("signs the user out when the conversation query hits an auth error", async () => {
    await expect(
      render({ chatAvailable: true, tables: { guest: GUEST, conversation: () => JWT_EXPIRED } }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(`/stay/${UNIT_ID}`)}`);
  });

  it("signs the user out when the message query hits an auth error", async () => {
    await expect(
      render({
        chatAvailable: true,
        tables: { guest: GUEST, conversation: CONVERSATION, message: () => JWT_EXPIRED },
      }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(`/stay/${UNIT_ID}`)}`);
  });

  it("labels a host reply with the tenant name, apart from the assistant", async () => {
    const html = await render({
      chatAvailable: true,
      tables: {
        guest: GUEST,
        conversation: CONVERSATION,
        message: [
          ...MESSAGES,
          {
            id: "m2",
            role: "host",
            content: "Yes, there is a crib.",
            created_at: "2026-12-14T11:00:00Z",
            client_message_id: "00000000-0000-0000-0009-00000000000a",
            reply_to_message_id: "m1",
          },
        ],
      },
    });
    expect(html).toMatch(/<strong[^>]*>Tenant A \(host\)<\/strong>: Yes, there is a crib\./);
    expect(html).toContain('data-role="host"');
    expect(html).toMatch(/<strong[^>]*>You<\/strong>: Hello A/);
    expect(state.hostNameCalls).toEqual([{ conversation_id: CONVERSATION.id }]);
  });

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
        busyDays: ["2027-02-10"],
        syncedAt: "2026-12-16T08:00:00+00:00",
      });
      expect(html).toContain('data-busy="true" aria-label="2027-02-10 busy"><s>10</s>');
      expect(html.match(/data-busy="true"/g)).toHaveLength(1);
      expect(html).toContain("<caption>December 2026</caption>");
      expect(html).toContain("<caption>May 2027</caption>");
      expect(html.match(/<table[\s>]/g)).toHaveLength(6);
      expect(html).toContain("Calendar last updated 16 Dec 2026, 08:00 UTC");
    });

    it("shows the calendar below the chat", async () => {
      const html = await render({ chatAvailable: true, tables: { guest: GUEST } });
      expect(html.indexOf("Chat with us")).toBeLessThan(html.indexOf("<caption>December 2026"));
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
});
