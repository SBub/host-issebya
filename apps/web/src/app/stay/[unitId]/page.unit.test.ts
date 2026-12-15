import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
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
};

const state = vi.hoisted(() => ({
  current: { chatAvailable: true, tables: {} } as {
    chatAvailable: boolean;
    tables: Record<string, unknown>;
    noTimes?: boolean;
    unitName?: string;
  },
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
const SEND_BUTTON = '<button type="submit">Send</button>';

describe("/stay/[unitId]", () => {
  it("shows the public unit fields and no secret", async () => {
    const html = await render({ chatAvailable: false, tables: {} });
    expect(html).toContain("A bright flat by the sea.");
    expect(html).toContain("Apartment, Up to 4 guests");
    expect(html).toContain("€120.50 per night");
    expect(html).toContain("Check-in from 15:00");
    expect(html).toContain("Check-out until 11:00");
    expect(html).toContain("<li>Wi-Fi</li>");
    expect(html).toContain("No smoking.");
    expect(html.toLowerCase()).not.toContain("ical");
    expect(html.toLowerCase()).not.toContain("token");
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
    expect(html).toContain(SEND_BUTTON);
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
    expect(html).not.toContain(SEND_BUTTON);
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
    expect(html).toContain("<strong>Tenant A (host)</strong>: Yes, there is a crib.");
    expect(html).toContain('data-role="host"');
    expect(html).toContain("<strong>You</strong>: Hello A");
    expect(state.hostNameCalls).toEqual([{ conversation_id: CONVERSATION.id }]);
  });
});
