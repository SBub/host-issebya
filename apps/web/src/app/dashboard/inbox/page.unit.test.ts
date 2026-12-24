import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CHATS_EMPTY_TEXT } from "@/lib/guest-chats";
import { NEEDS_ANSWER_TEXT } from "@/lib/host-inbox";
import { inboxPath, sessionExpiredPath } from "@/lib/routes";
import { fakeSupabase, ok, type FakeResult } from "@/testing/fake-supabase";

const TENANTS = [
  { id: "00000000-0000-0000-0000-00000000000a", name: "Tenant A", plan: "pro" },
  { id: "00000000-0000-0000-0000-00000000000b", name: "Tenant B", plan: "free" },
];
const WAITING = "00000000-0000-0000-0004-00000000000a";
const NEWEST = "00000000-0000-0000-0004-00000000000b";

const CONVERSATIONS = [
  {
    id: NEWEST,
    tenant_id: TENANTS[1].id,
    property_unit_id: "00000000-0000-0000-0002-00000000000b",
    created_at: "2026-12-15T10:00:00Z",
    property_unit: { name: "Loft" },
    message: [{ role: "assistant", content: "Yes.", created_at: "2026-12-24T10:00:00Z" }],
    unanswered_question: [],
  },
  {
    id: WAITING,
    tenant_id: TENANTS[0].id,
    property_unit_id: "00000000-0000-0000-0002-00000000000a",
    created_at: "2026-12-10T10:00:00Z",
    property_unit: { name: "Sea View Apartment" },
    message: [{ role: "guest", content: "A crib?", created_at: "2026-12-20T10:00:00Z" }],
    unanswered_question: [
      { id: "q1", message_id: "m1", question: "A crib?", created_at: "2026-12-20T10:00:00Z" },
    ],
  },
];

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("next/headers", async () => {
  const { CURRENT_PATH_HEADER } = await import("@/lib/routes");
  return { headers: async () => new Headers({ [CURRENT_PATH_HEADER]: "/dashboard/inbox" }) };
});

const { default: InboxPage } = await import("@/app/dashboard/inbox/page");

async function render({
  user = { id: "user" },
  tenants = TENANTS,
  conversation = ok(CONVERSATIONS),
}: {
  user?: { id: string } | null;
  tenants?: unknown[];
  conversation?: FakeResult;
} = {}) {
  const { client, calls } = fakeSupabase((call) => {
    if (call.table === "tenant") return ok(tenants);
    if (call.table === "conversation") return conversation;
    throw new Error(`unexpected table ${call.table}`);
  }, user);
  state.client = client;
  return { html: renderToStaticMarkup(await InboxPage()), calls };
}

describe("/dashboard/inbox", () => {
  it("lists the waiting conversation first, with its badge and links to the inbox", async () => {
    const { html } = await render();
    expect(html).toMatch(/<h1[^>]*>Inbox<\/h1>/);
    expect(html.match(/href="[^"]*"/g)).toEqual([
      `href="/dashboard/inbox/${WAITING}"`,
      `href="/dashboard/inbox/${NEWEST}"`,
    ]);
    expect(html.split(NEEDS_ANSWER_TEXT)).toHaveLength(2);
    expect(html.indexOf(NEEDS_ANSWER_TEXT)).toBeLessThan(html.indexOf("Loft"));
    expect(html).toContain("Guest: A crib?");
    expect(html).toContain("Tenant A");
    expect(html).toContain("Select a conversation.");
  });

  it("reads one conversation query, limited to the caller's tenants, and nothing per row", async () => {
    const { calls } = await render();
    expect(calls.map((call) => call.table)).toEqual(["tenant", "conversation"]);
    expect(calls[1].filters).toEqual([
      ["tenant_id", TENANTS.map((tenant) => tenant.id)],
      ["unanswered_question.status", "open"],
    ]);
  });

  it("does not name the tenant of a host with one", async () => {
    const { html } = await render({ tenants: [TENANTS[0]] });
    expect(html).not.toContain("Tenant A");
  });

  it("shows the empty state without conversations", async () => {
    const { html } = await render({ conversation: ok([]) });
    expect(html).toContain("No conversations yet.");
    expect(html).toContain(CHATS_EMPTY_TEXT);
  });

  it("sends a visitor to login and a login without a membership to the host home", async () => {
    await expect(render({ user: null })).rejects.toThrow(`REDIRECT:/login?next=${inboxPath}`);
    await expect(render({ tenants: [] })).rejects.toThrow("REDIRECT:/host/start");
  });

  it("signs the user out on an auth error and throws on any other", async () => {
    await expect(
      render({
        conversation: { data: null, error: { code: "PGRST301", message: "JWT expired" } },
      }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath("/dashboard/inbox")}`);
    await expect(
      render({ conversation: { data: null, error: { message: "boom" } } }),
    ).rejects.toThrow("Could not load the inbox: boom");
  });
});
