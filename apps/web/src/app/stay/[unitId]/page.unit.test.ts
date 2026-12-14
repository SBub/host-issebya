import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CHAT_OFF_TEXT, OWN_PROPERTY_TEXT } from "@/lib/stay-view";

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

type Result = { data: unknown; error: null };
type Case = { chatAvailable: boolean; tables: Record<string, unknown>; noTimes?: boolean };

const state = vi.hoisted(() => ({
  current: { chatAvailable: true, tables: {} } as {
    chatAvailable: boolean;
    tables: Record<string, unknown>;
    noTimes?: boolean;
  },
  queried: [] as string[],
}));

// A chainable stand-in for a PostgREST query: every filter returns the chain, and both
// maybeSingle() and awaiting the chain resolve to the table's data for the current case.
function query(table: string) {
  const result = (): Result => ({ data: state.current.tables[table] ?? null, error: null });
  const chain = {
    select: () => chain,
    eq: () => chain,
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
    rpc: async (name: string) => {
      if (name !== "get_public_unit") throw new Error(`unexpected rpc ${name}`);
      return {
        data: [
          {
            id: UNIT_ID,
            name: "Unit A",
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
}));

const { default: StayPage } = await import("@/app/stay/[unitId]/page");

async function render(testCase: Case): Promise<string> {
  state.current = testCase;
  state.queried = [];
  return renderToStaticMarkup(await StayPage({ params: Promise.resolve({ unitId: UNIT_ID }) }));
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
});
