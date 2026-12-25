import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import {
  ALREADY_ANSWERED_TEXT,
  ANSWERED_SAVED_TEXT,
  ANSWERED_TEXT,
  QUESTION_NOT_FOUND_TEXT,
} from "@/lib/inbox-form";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const QUESTION_ID = "00000000-0000-0000-0008-00000000000a";
const CLIENT_ID = "00000000-0000-0000-0009-00000000000a";

const state = vi.hoisted(() => ({ client: null as unknown }));
const notifyKbChanged = vi.hoisted(() => vi.fn(async () => undefined));
const notifyGuestMessage = vi.hoisted(() => vi.fn(async () => undefined));
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/kb-events", () => ({ notifyKbChanged }));
vi.mock("@/lib/agent-events", () => ({ notifyGuestMessage }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { answerQuestionAction, dismissQuestionAction, sendHostMessageAction } =
  await import("@/app/dashboard/inbox/actions");

function use(handler: FakeHandler, user?: { id: string } | null): FakeCall[] {
  const fake = fakeSupabase(handler, user);
  state.client = fake.client;
  return fake.calls;
}

function answerForm(entries: Record<string, string> = {}): FormData {
  const data = new FormData();
  const all = {
    answer: "Yes, in the closet.",
    client_message_id: CLIENT_ID,
    save_to_kb: "on",
    faq_title: "Is there a crib?",
    faq_body: "Yes, in the closet.",
    faq_scope: "property",
    ...entries,
  };
  for (const [key, value] of Object.entries(all)) {
    data.set(key, value);
  }
  return data;
}

describe("answerQuestionAction", () => {
  beforeEach(() => {
    notifyKbChanged.mockClear();
    revalidatePath.mockClear();
  });

  it("sends one kb/changed with the saved FAQ's id, hash and updated_at", async () => {
    const calls = use(() =>
      ok({
        status: "answered",
        message_id: "m1",
        kb_document_id: "k1",
        kb_content_hash: "hash",
        kb_updated_at: "2026-12-15T10:00:00.123456+00:00",
      }),
    );
    const result = await answerQuestionAction(QUESTION_ID, INITIAL_FORM_STATE, answerForm());
    expect(result).toMatchObject({ status: "saved", message: ANSWERED_SAVED_TEXT });
    expect(notifyKbChanged).toHaveBeenCalledTimes(1);
    expect(notifyKbChanged).toHaveBeenCalledWith({
      id: "k1",
      contentHash: "hash",
      updatedAt: "2026-12-15T10:00:00.123456+00:00",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/inbox", "layout");
    expect(calls.map((call) => call.table)).toEqual(["rpc:answer_unanswered_question"]);
  });

  it("sends no event for an answer without FAQ", async () => {
    use(() => ok({ status: "answered", message_id: "m1", kb_document_id: null }));
    const result = await answerQuestionAction(
      QUESTION_ID,
      INITIAL_FORM_STATE,
      answerForm({ save_to_kb: "" }),
    );
    expect(result).toMatchObject({ status: "saved", message: ANSWERED_TEXT });
    expect(notifyKbChanged).not.toHaveBeenCalled();
  });

  it("tells the host when a teammate already answered, and sends nothing", async () => {
    use(() => ok({ status: "already_answered" }));
    const result = await answerQuestionAction(QUESTION_ID, INITIAL_FORM_STATE, answerForm());
    expect(result).toMatchObject({ status: "error", message: ALREADY_ANSWERED_TEXT });
    expect(notifyKbChanged).not.toHaveBeenCalled();
  });

  it("reports a question that is not the caller's", async () => {
    use(() => ({ data: null, error: { code: "42501", message: "question not found" } }));
    const result = await answerQuestionAction(QUESTION_ID, INITIAL_FORM_STATE, answerForm());
    expect(result).toMatchObject({ status: "not_found", message: QUESTION_NOT_FOUND_TEXT });
  });

  it("returns a parse error without a database call", async () => {
    const calls = use(() => ok(null));
    const result = await answerQuestionAction(
      QUESTION_ID,
      INITIAL_FORM_STATE,
      answerForm({ answer: " " }),
    );
    expect(result.status).toBe("error");
    expect(result.values?.faq_title).toBe("Is there a crib?");
    expect(calls).toHaveLength(0);
  });

  it("answers a bad id with notFound", async () => {
    use(() => ok(null));
    await expect(
      answerQuestionAction("not-a-uuid", INITIAL_FORM_STATE, answerForm()),
    ).rejects.toThrow("NOT_FOUND");
  });
});

describe("dismissQuestionAction", () => {
  it("dismisses only an open question and revalidates the inbox", async () => {
    revalidatePath.mockClear();
    const calls = use(() => ok([{ id: QUESTION_ID }]));
    await dismissQuestionAction(QUESTION_ID);
    expect(calls[0]).toMatchObject({
      table: "unanswered_question",
      op: "update",
      payload: { status: "dismissed" },
      filters: [
        ["id", QUESTION_ID],
        ["status", "open"],
      ],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/inbox", "layout");
  });

  it("answers a bad id with notFound", async () => {
    await expect(dismissQuestionAction("nope")).rejects.toThrow("NOT_FOUND");
  });
});

describe("sendHostMessageAction", () => {
  const CONVERSATION_ID = "00000000-0000-0000-0004-00000000000a";
  const HOST = { id: "host" };
  const send = () => sendHostMessageAction(CONVERSATION_ID, CLIENT_ID, " The pool is open. ");

  beforeEach(() => {
    notifyGuestMessage.mockClear();
    revalidatePath.mockClear();
  });

  it("stores the message, refreshes the inbox and never notifies the agent", async () => {
    const calls = use(
      () =>
        ok({
          id: "m1",
          created_at: "2026-12-24T10:00:00Z",
          to_host: false,
          tenant_id: "tenant",
          conversation_id: CONVERSATION_ID,
        }),
      HOST,
    );
    // Exactly these fields: no tenant id goes to the browser.
    expect(await send()).toEqual({
      status: "sent",
      id: "m1",
      createdAt: "2026-12-24T10:00:00Z",
      toHost: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      table: "rpc:send_host_message",
      payload: {
        conversation_id: CONVERSATION_ID,
        client_message_id: CLIENT_ID,
        content: "The pool is open.",
      },
    });
    expect(revalidatePath.mock.calls).toEqual([["/dashboard/inbox", "layout"]]);
    expect(notifyGuestMessage).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501", message: "conversation not found" }, { status: "refused" }],
    [
      { code: "PT429", message: "too many messages", details: "90" },
      { status: "limited", retryAfterSeconds: 90 },
    ],
  ])("returns the outcome of %o and refreshes nothing", async (error, expected) => {
    use(() => ({ data: null, error }), HOST);
    expect(await send()).toEqual(expected);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(notifyGuestMessage).not.toHaveBeenCalled();
  });

  it("refuses without a user and without a database call", async () => {
    const calls = use(() => ok(null), null);
    expect(await send()).toEqual({ status: "refused" });
    expect(calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
