import { Theme } from "@radix-ui/themes";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NEEDS_ANSWER_TEXT, NO_QUESTION_TEXT } from "@/lib/host-inbox";
import { inboxConversationPath, sessionExpiredPath } from "@/lib/routes";
import { fakeSupabase, ok, type FakeResult } from "@/testing/fake-supabase";

const TENANT = { id: "00000000-0000-0000-0000-00000000000a", name: "Tenant A", plan: "pro" };
const WAITING = "00000000-0000-0000-0004-00000000000a";
const HANDLED = "00000000-0000-0000-0004-00000000000b";
const FOREIGN = "00000000-0000-0000-0004-0000000000ff";

const MESSAGE = {
  id: "m1",
  role: "guest",
  content: "Is there a crib?",
  created_at: "2026-12-20T10:00:00Z",
  client_message_id: null,
  reply_to_message_id: null,
  to_host: false,
};

function conversation(id: string, questions: unknown[]) {
  return {
    id,
    tenant_id: TENANT.id,
    property_unit_id: "00000000-0000-0000-0002-00000000000a",
    created_at: "2026-12-10T10:00:00Z",
    property_unit: { name: "Sea View Apartment" },
    message: [MESSAGE],
    unanswered_question: questions,
  };
}

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/app/dashboard/inbox/actions", () => ({
  answerQuestionAction: vi.fn(),
  dismissQuestionAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/headers", async () => {
  const { CURRENT_PATH_HEADER } = await import("@/lib/routes");
  return {
    headers: async () =>
      new Headers({
        [CURRENT_PATH_HEADER]: "/dashboard/inbox/00000000-0000-0000-0004-00000000000a",
      }),
  };
});

const { default: InboxConversationPage } =
  await import("@/app/dashboard/inbox/[conversationId]/page");

async function render(
  conversationId: string,
  {
    user = { id: "user" },
    tenants = [TENANT],
    message = ok([MESSAGE]),
  }: { user?: { id: string } | null; tenants?: unknown[]; message?: FakeResult } = {},
) {
  const { client, calls } = fakeSupabase((call) => {
    if (call.table === "tenant") return ok(tenants);
    if (call.table === "conversation") {
      return ok([
        conversation(HANDLED, []),
        conversation(WAITING, [
          {
            id: "q1",
            message_id: "m1",
            question: "Crib available?",
            created_at: "2026-12-20T10:00:00Z",
          },
        ]),
      ]);
    }
    if (call.table === "message") return message;
    throw new Error(`unexpected table ${call.table}`);
  }, user);
  state.client = client;
  const page = await InboxConversationPage({ params: Promise.resolve({ conversationId }) });
  // The answer form's Select needs the Theme of the root layout.
  const html = renderToStaticMarkup(createElement(Theme, null, page));
  return { html, calls };
}

describe("/dashboard/inbox/[conversationId]", () => {
  it("shows the list, the thread and the answer form of a waiting question", async () => {
    const { html, calls } = await render(WAITING);
    const active = html.match(/<a [^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(active).toHaveLength(1);
    expect(active[0]).toContain(`href="${inboxConversationPath(WAITING)}"`);
    expect(html).toContain(`href="${inboxConversationPath(HANDLED)}"`);
    expect(html).toContain('data-role="guest"');
    expect(html).toContain("Send answer");
    expect(html).toContain("Dismiss");
    expect(html).not.toContain(NO_QUESTION_TEXT);
    // Once on the list row, once on the waiting message.
    expect(html.split(NEEDS_ANSWER_TEXT)).toHaveLength(3);
    // The form is prefilled with the guest's own words.
    expect(html).toMatch(/<input[^>]*value="Is there a crib\?"/);
    expect(calls.map((call) => call.table)).toEqual(["tenant", "conversation", "message"]);
    expect(calls[2].filters).toEqual([["conversation_id", WAITING]]);
  });

  it("is read-only without an open question", async () => {
    const { html } = await render(HANDLED);
    expect(html).toContain(NO_QUESTION_TEXT);
    expect(html).toContain("Is there a crib?");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Send answer");
  });

  it("is a 404 for a bad id and for a conversation outside the list", async () => {
    await expect(render("nope")).rejects.toThrow("NOT_FOUND");
    await expect(render(FOREIGN)).rejects.toThrow("NOT_FOUND");
  });

  it("sends a visitor to login and back here, and a non-member to the host home", async () => {
    await expect(render(WAITING, { user: null })).rejects.toThrow(
      `REDIRECT:/login?next=${inboxConversationPath(WAITING)}`,
    );
    await expect(render(WAITING, { tenants: [] })).rejects.toThrow("REDIRECT:/host/start");
  });

  it("signs the user out when the messages hit an auth error", async () => {
    await expect(
      render(WAITING, {
        message: { data: null, error: { code: "PGRST301", message: "JWT expired" } },
      }),
    ).rejects.toThrow(`REDIRECT:${sessionExpiredPath(inboxConversationPath(WAITING))}`);
  });
});
