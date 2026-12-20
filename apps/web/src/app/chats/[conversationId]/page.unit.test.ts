import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { sessionExpiredPath } from "@/lib/routes";
import { CHAT_OFF_TEXT } from "@/lib/stay-view";
import { fakeSupabase, ok, type FakeCall, type FakeResult } from "@/testing/fake-supabase";

const GUEST = { id: "00000000-0000-0000-0003-0000000000d1" };
const CONVERSATION_ID = "00000000-0000-0000-0004-0000000000dd";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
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
  },
];

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/app/stay/[unitId]/actions", () => ({ startChat: vi.fn(), sendMessage: vi.fn() }));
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

const { default: ConversationHistoryPage } = await import("@/app/chats/[conversationId]/page");

type Tables = { conversation?: FakeResult; message?: FakeResult };

async function render(tables: Tables, conversationId = CONVERSATION_ID) {
  const { client, calls } = fakeSupabase((call: FakeCall) => {
    if (call.table === "guest") return ok(GUEST);
    if (call.table === "rpc:conversation_host_name") return ok("Tenant A");
    const answer = tables[call.table as keyof Tables];
    if (answer) return answer;
    throw new Error(`unexpected table ${call.table}`);
  });
  state.client = client;
  const html = renderToStaticMarkup(
    await ConversationHistoryPage({ params: Promise.resolve({ conversationId }) }),
  );
  return { html, calls };
}

describe("/chats/[conversationId]", () => {
  it("shows a deleted unit's history read-only", async () => {
    const { html, calls } = await render({
      conversation: ok({ id: CONVERSATION_ID, property_unit_id: null }),
      message: ok(MESSAGES),
    });
    expect(html).toContain("Unit no longer listed");
    expect(html).toContain("Is the pool open?");
    expect(html).toContain(CHAT_OFF_TEXT);
    expect(calls.find((call) => call.table === "rpc:conversation_host_name")?.payload).toEqual({
      conversation_id: CONVERSATION_ID,
    });
    expect(html).not.toContain("<textarea");
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*>Send<\/button>/);
    expect(calls.find((call) => call.table === "conversation")?.filters).toEqual([
      ["id", CONVERSATION_ID],
      ["guest_id", GUEST.id],
    ]);
  });

  it("sends a conversation that still has a unit to its stay page", async () => {
    await expect(
      render({ conversation: ok({ id: CONVERSATION_ID, property_unit_id: UNIT_ID }) }),
    ).rejects.toThrow(`REDIRECT:/stay/${UNIT_ID}`);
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
    await expect(
      render({
        conversation: ok({ id: CONVERSATION_ID, property_unit_id: null }),
        message: JWT_EXPIRED,
      }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(PATH)}`);
  });
});
