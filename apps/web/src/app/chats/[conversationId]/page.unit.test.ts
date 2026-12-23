import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DELETED_UNIT_TEXT } from "@/lib/guest-chats";
import { sessionExpiredPath } from "@/lib/routes";
import { CHAT_OFF_TEXT } from "@/lib/stay-view";
import { fakeSupabase, ok, type FakeCall, type FakeResult } from "@/testing/fake-supabase";

const GUEST = { id: "00000000-0000-0000-0003-0000000000d1" };
const CONVERSATION_ID = "00000000-0000-0000-0004-0000000000dd";
const OTHER_CONVERSATION = "00000000-0000-0000-0004-0000000000ee";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const OTHER_UNIT = "00000000-0000-0000-0002-00000000000b";
const PATH = `/chats/${CONVERSATION_ID}`;
const JWT_EXPIRED: FakeResult = {
  data: null,
  error: { code: "PGRST301", message: "JWT expired" },
};
const MESSAGES = [
  {
    id: "m1",
    role: "guest",
    content: "Is the pool open?",
    created_at: "2026-12-14T10:00:00Z",
    client_message_id: "00000000-0000-0000-0007-00000000000a",
    reply_to_message_id: null,
    to_host: false,
  },
];
const HOST_REPLY = {
  id: "m2",
  role: "host",
  content: "Yes, there is a crib.",
  created_at: "2026-12-14T11:00:00Z",
  client_message_id: null,
  reply_to_message_id: "m1",
};

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/chats/actions", () => ({ sendMessage: vi.fn(), markMessagesRead: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("next/headers", async () => {
  const { CURRENT_PATH_HEADER } = await import("@/lib/routes");
  return {
    headers: async () =>
      new Headers({ [CURRENT_PATH_HEADER]: "/chats/00000000-0000-0000-0004-0000000000dd" }),
  };
});

const { default: ConversationPage } = await import("@/app/chats/[conversationId]/page");

type Setup = {
  unitId?: string | null;
  chatAvailable?: boolean;
  conversation?: FakeResult;
  message?: FakeResult;
};

async function render(setup: Setup, conversationId = CONVERSATION_ID) {
  const unitId = setup.unitId === undefined ? UNIT_ID : setup.unitId;
  const units: Record<string, { id: string; name: string; chat_available: boolean }> = {
    [UNIT_ID]: {
      id: UNIT_ID,
      name: "Sea View Apartment",
      chat_available: setup.chatAvailable ?? true,
    },
    [OTHER_UNIT]: { id: OTHER_UNIT, name: "Garden Room", chat_available: true },
  };
  const { client, calls } = fakeSupabase((call: FakeCall) => {
    if (call.table === "guest") return ok(GUEST);
    if (call.table === "conversation") {
      if (call.columns?.includes("message(")) {
        return ok([
          {
            id: CONVERSATION_ID,
            property_unit_id: unitId,
            created_at: "2026-12-14T09:00:00Z",
            message: [
              { role: "guest", content: "Is the pool open?", created_at: "2026-12-14T10:00:00Z" },
            ],
          },
          {
            id: OTHER_CONVERSATION,
            property_unit_id: OTHER_UNIT,
            created_at: "2026-12-12T09:00:00Z",
            message: [],
          },
        ]);
      }
      return setup.conversation ?? ok({ id: CONVERSATION_ID, property_unit_id: unitId });
    }
    if (call.table === "message") return setup.message ?? ok(MESSAGES);
    if (call.table === "rpc:get_public_unit") {
      const unit = units[(call.payload as { unit_id: string }).unit_id];
      return ok(unit ? [unit] : []);
    }
    throw new Error(`unexpected table ${call.table}`);
  });
  state.client = client;
  const html = renderToStaticMarkup(
    await ConversationPage({ params: Promise.resolve({ conversationId }) }),
  );
  return { html, calls };
}

describe("/chats/[conversationId]", () => {
  it("shows the list and a live unit's conversation with the message box", async () => {
    const { html, calls } = await render({});
    expect(html).toMatch(new RegExp(`href="/stay/${UNIT_ID}"[^>]*>.*Sea View Apartment`));
    expect(html).toContain('aria-label="Message"');
    expect(html).toContain("Is the pool open?");
    expect(html).toContain("Garden Room");
    expect(html).toContain(`href="/chats/${OTHER_CONVERSATION}"`);
    const activeLinks = html.match(/<a [^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(activeLinks).toHaveLength(1);
    expect(activeLinks[0]).toContain(`href="/chats/${CONVERSATION_ID}"`);
    expect(html).toContain('href="/chats?list=1"');
    expect(html).toContain('aria-label="Back to chats"');
    expect(html).not.toContain(CHAT_OFF_TEXT);
    expect(html).not.toContain("per night");
    expect(calls.some((call) => call.table === "rpc:conversation_host_name")).toBe(false);
    expect(
      calls.find((call) => call.table === "conversation" && !call.columns?.includes("message("))
        ?.filters,
    ).toEqual([
      ["id", CONVERSATION_ID],
      ["guest_id", GUEST.id],
    ]);
  });

  it("is read-only when the unit's chat is off", async () => {
    const { html } = await render({ chatAvailable: false });
    expect(html).not.toContain("<textarea");
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*>Send<\/button>/);
    expect(html).toContain(CHAT_OFF_TEXT);
    expect(html).toContain(`href="/stay/${UNIT_ID}"`);
  });

  it("shows a deleted unit's conversation read-only, without a stay link", async () => {
    const { html } = await render({ unitId: null });
    expect(html).toContain(DELETED_UNIT_TEXT);
    expect(html).not.toContain(`href="/stay/`);
    expect(html).not.toContain("<textarea");
    expect(html).toContain(CHAT_OFF_TEXT);
    expect(html).toContain("Is the pool open?");
  });

  it("labels a host message Host, never by the tenant name", async () => {
    const { html } = await render({ message: ok([...MESSAGES, HOST_REPLY]) });
    expect(html).toMatch(/<strong[^>]*>Host<\/strong>: Yes, there is a crib\./);
    expect(html).toContain('data-role="host"');
    expect(html).not.toContain("(host)");
    expect(html).not.toContain("Tenant A");
  });

  it("is a 404 for an unknown conversation or another guest's", async () => {
    await expect(render({ conversation: ok(null) })).rejects.toThrow("NOT_FOUND");
  });

  it("is a 404 for an invalid id", async () => {
    await expect(render({}, "nope")).rejects.toThrow("NOT_FOUND");
  });

  it("signs the user out when the conversation query hits an auth error", async () => {
    await expect(render({ conversation: JWT_EXPIRED })).rejects.toThrow(
      `REDIRECT:${sessionExpiredPath(PATH)}`,
    );
  });

  it("signs the user out when the message query hits an auth error", async () => {
    await expect(render({ message: JWT_EXPIRED })).rejects.toThrow(
      `REDIRECT:${sessionExpiredPath(PATH)}`,
    );
  });
});
