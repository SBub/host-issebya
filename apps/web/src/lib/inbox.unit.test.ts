import { describe, expect, it, vi } from "vitest";
import { answerQuestion, dismissQuestion, loadInboxQuestions } from "@/lib/inbox";
import type { AnswerValue } from "@/lib/inbox-form";
import { countOpenQuestions } from "@/lib/open-questions-subscription";
import { fakeSupabase, ok, type FakeResult } from "@/testing/fake-supabase";

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const QUESTION_ID = "00000000-0000-0000-0008-00000000000a";
const CLIENT_ID = "00000000-0000-0000-0009-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

const WITH_FAQ: AnswerValue = {
  answer: "Yes, in the closet.",
  clientMessageId: CLIENT_ID,
  saveToKb: true,
  faq: { title: "Is there a crib?", body: "Yes, in the closet.", unitId: UNIT_ID, secret: true },
};

describe("loadInboxQuestions", () => {
  it("calls the RPC without a tenant argument and returns the rows as given", async () => {
    const rows = [{ id: QUESTION_ID, question: "Is there a crib?", context: [] }];
    const { client, calls } = fakeSupabase(() => ok(rows));
    expect(await loadInboxQuestions(client)).toEqual(rows);
    expect(calls).toEqual([
      { table: "rpc:inbox_questions", op: "select", payload: undefined, filters: [] },
    ]);
  });

  it("throws on a database error", async () => {
    const { client } = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    await expect(loadInboxQuestions(client)).rejects.toThrow(/boom/);
  });
});

describe("countOpenQuestions", () => {
  it("counts open questions with a head count, no tenant filter", async () => {
    const { client, calls } = fakeSupabase(() => ({ data: null, error: null, count: 3 }));
    expect(await countOpenQuestions(client)).toBe(3);
    expect(calls[0]).toMatchObject({
      table: "unanswered_question",
      selectOptions: { count: "exact", head: true },
      filters: [["status", "open"]],
    });
  });

  it("returns null on an error", async () => {
    const { client } = fakeSupabase(() => ({ data: null, error: { message: "boom" } }));
    expect(await countOpenQuestions(client)).toBeNull();
  });
});

describe("answerQuestion", () => {
  function answerWith(result: FakeResult) {
    const { client, calls } = fakeSupabase(() => result);
    return { run: () => answerQuestion(client, QUESTION_ID, WITH_FAQ), calls };
  }

  it("sends the form values and maps an answer with a saved FAQ", async () => {
    const h = answerWith(
      ok({
        status: "answered",
        message_id: "m1",
        kb_document_id: "k1",
        kb_content_hash: "hash",
        kb_updated_at: "2026-12-15T10:00:00.123456+00:00",
      }),
    );
    expect(await h.run()).toEqual({
      status: "answered",
      kb: { id: "k1", contentHash: "hash", updatedAt: "2026-12-15T10:00:00.123456+00:00" },
    });
    expect(h.calls[0]).toMatchObject({
      table: "rpc:answer_unanswered_question",
      payload: {
        question_id: QUESTION_ID,
        answer: "Yes, in the closet.",
        client_message_id: CLIENT_ID,
        save_to_kb: true,
        faq_title: "Is there a crib?",
        faq_body: "Yes, in the closet.",
        faq_unit_id: UNIT_ID,
        faq_secret: true,
      },
    });
  });

  it("maps an answer without FAQ", async () => {
    const h = answerWith(
      ok({ status: "answered", message_id: "m1", kb_document_id: null, kb_content_hash: null }),
    );
    expect(await h.run()).toEqual({ status: "answered", kb: null });
  });

  it("maps already_answered, a 42501 and a check violation", async () => {
    expect(await answerWith(ok({ status: "already_answered" })).run()).toEqual({
      status: "already_answered",
    });
    expect(
      await answerWith({
        data: null,
        error: { code: "42501", message: "question not found" },
      }).run(),
    ).toEqual({ status: "not_found" });
    const check = { code: "23514", message: "violates check constraint" };
    expect(await answerWith({ data: null, error: check }).run()).toEqual({
      status: "error",
      error: check,
    });
  });

  it("signs the user out on an auth error", async () => {
    const h = answerWith({ data: null, error: { code: "PGRST301", message: "JWT expired" } });
    await expect(h.run()).rejects.toThrow(/REDIRECT:\/auth\/session-expired/);
  });
});

describe("dismissQuestion", () => {
  it("dismisses only an open question", async () => {
    const { client, calls } = fakeSupabase(() => ok([{ id: QUESTION_ID }]));
    expect(await dismissQuestion(client, QUESTION_ID)).toEqual({ status: "dismissed" });
    expect(calls[0]).toMatchObject({
      table: "unanswered_question",
      op: "update",
      payload: { status: "dismissed" },
      filters: [
        ["id", QUESTION_ID],
        ["status", "open"],
      ],
    });
  });

  it("reports a question a teammate closed first", async () => {
    const { client } = fakeSupabase(() => ok([]));
    expect(await dismissQuestion(client, QUESTION_ID)).toEqual({ status: "already_closed" });
  });
});
