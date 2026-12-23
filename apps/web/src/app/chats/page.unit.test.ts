import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CHATS_EMPTY_TEXT } from "@/lib/guest-chats";
import { sessionExpiredPath } from "@/lib/routes";
import { fakeSupabase, ok, type FakeCall, type FakeResult } from "@/testing/fake-supabase";

const GUEST = { id: "00000000-0000-0000-0003-0000000000d1" };
const UNIT_A = "00000000-0000-0000-0002-00000000000a";
const UNIT_B = "00000000-0000-0000-0002-00000000000b";
const OLDER = "00000000-0000-0000-0004-00000000000a";
const NEWER = "00000000-0000-0000-0004-00000000000b";

// NEWER was created last, but OLDER has the newest message: the list sorts by activity.
const CONVERSATIONS = [
  {
    id: NEWER,
    property_unit_id: UNIT_B,
    created_at: "2026-12-15T10:00:00Z",
    message: [{ role: "guest", content: "Is the pool open?", created_at: "2026-12-15T10:05:00Z" }],
  },
  {
    id: OLDER,
    property_unit_id: UNIT_A,
    created_at: "2026-12-10T10:00:00Z",
    message: [
      { role: "assistant", content: "Yes,\nuntil 8 pm.", created_at: "2026-12-20T15:02:00Z" },
    ],
  },
];

const UNITS: Record<string, { id: string; name: string; chat_available: boolean }> = {
  [UNIT_A]: { id: UNIT_A, name: "Sea View Apartment", chat_available: true },
  [UNIT_B]: { id: UNIT_B, name: "Garden Room", chat_available: true },
};

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));
vi.mock("next/headers", async () => {
  const { CURRENT_PATH_HEADER } = await import("@/lib/routes");
  return { headers: async () => new Headers({ [CURRENT_PATH_HEADER]: "/chats" }) };
});

const { default: ChatsPage } = await import("@/app/chats/page");

type Setup = {
  guest?: unknown;
  conversations?: unknown[];
  unitAnswer?: FakeResult & { status?: number };
  list?: string;
};

async function render({
  guest = GUEST,
  conversations = CONVERSATIONS,
  unitAnswer,
  list,
}: Setup = {}): Promise<{ html: string; calls: FakeCall[] }> {
  const { client, calls } = fakeSupabase((call) => {
    if (call.table === "guest") return ok(guest);
    if (call.table === "conversation") return ok(conversations);
    if (call.table === "rpc:get_public_unit") {
      if (unitAnswer) return unitAnswer;
      const unit = UNITS[(call.payload as { unit_id: string }).unit_id];
      return ok(unit ? [unit] : []);
    }
    throw new Error(`unexpected table ${call.table}`);
  });
  state.client = client;
  const html = renderToStaticMarkup(
    await ChatsPage({ searchParams: Promise.resolve(list ? { list } : {}) }),
  );
  return { html, calls };
}

describe("/chats", () => {
  it("redirects to the conversation with the newest last message", async () => {
    await expect(render()).rejects.toThrow(`REDIRECT:/chats/${OLDER}`);
  });

  it("shows the list without redirecting with ?list=1", async () => {
    const { html } = await render({ list: "1" });
    expect(html).toContain("Messages");
    expect(html).toContain("Sea View Apartment");
    expect(html).toContain("Garden Room");
    expect(html).toContain("Assistant: Yes, until 8 pm.");
    expect(html).toContain("You: Is the pool open?");
    expect(html).toContain("20 Dec");
    expect(html).toContain("15 Dec");
    expect(html).toContain(`href="/chats/${OLDER}"`);
    expect(html).toContain(`href="/chats/${NEWER}"`);
    expect(html.indexOf("Sea View Apartment")).toBeLessThan(html.indexOf("Garden Room"));
    expect(html).not.toContain('aria-current="page"');
  });

  it("reads the list in one conversation query with the last message embedded", async () => {
    const { calls } = await render({ list: "1" });
    const conversationCalls = calls.filter((call) => call.table === "conversation");
    expect(conversationCalls).toHaveLength(1);
    expect(conversationCalls[0].columns).toContain("message(");
    expect(conversationCalls[0].filters).toEqual([["guest_id", GUEST.id]]);
    expect(calls.filter((call) => call.table === "message")).toHaveLength(0);
    expect(calls.filter((call) => call.table === "rpc:get_public_unit")).toHaveLength(2);
  });

  it("shows the empty state without conversations, and does not redirect", async () => {
    const { html } = await render({ conversations: [] });
    expect(html).toContain(CHATS_EMPTY_TEXT);
    expect(html).toContain("No chats yet.");
  });

  it("shows the empty state without a guest profile", async () => {
    const { html, calls } = await render({ guest: null });
    expect(html).toContain(CHATS_EMPTY_TEXT);
    expect(calls.filter((call) => call.table === "conversation")).toHaveLength(0);
  });

  it("signs the user out when the unit lookup hits an auth error", async () => {
    await expect(
      render({
        unitAnswer: {
          data: null,
          error: { code: "PGRST301", message: "JWT expired" },
          status: 401,
        },
      }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath("/chats")}`);
  });
});
