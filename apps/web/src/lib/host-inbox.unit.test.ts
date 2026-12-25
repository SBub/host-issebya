import { describe, expect, it } from "vitest";
import type { MessageRow } from "@/lib/chat-thread";
import {
  inboxConversations,
  NEEDS_ANSWER_TEXT,
  waitingMessageId,
  type HostInboxConversation,
  type InboxQuestion,
} from "@/lib/host-inbox";

const ONE_TENANT = new Map([["t1", "Tenant A"]]);

function question(id: string, createdAt: string): InboxQuestion {
  return { id, message_id: `m-${id}`, question: `Question ${id}`, created_at: createdAt };
}

function conversation(
  id: string,
  lastAt: string,
  questions: InboxQuestion[] = [],
  overrides: Partial<HostInboxConversation> = {},
): HostInboxConversation {
  return {
    id,
    tenant_id: "t1",
    property_unit_id: "u1",
    created_at: "2026-12-01T10:00:00Z",
    property_unit: { name: "Sea View" },
    message: [{ role: "guest", content: "Hi", created_at: lastAt }],
    unanswered_question: questions,
    ...overrides,
  };
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

describe("inboxConversations", () => {
  it("puts waiting conversations first, the longest wait on top, then the newest message", () => {
    const rows = inboxConversations(
      [
        conversation("newest", "2026-12-24T10:00:00Z"),
        conversation("waits-less", "2026-12-23T10:00:00Z", [
          question("q2", "2026-12-23T10:00:00Z"),
        ]),
        conversation("older", "2026-12-20T10:00:00Z"),
        conversation("waits-most", "2026-12-22T10:00:00Z", [
          question("q1", "2026-12-22T10:00:00Z"),
        ]),
      ],
      ONE_TENANT,
    );
    expect(ids(rows)).toEqual(["waits-most", "waits-less", "newest", "older"]);
    expect(rows.map((row) => row.badge)).toEqual([
      NEEDS_ANSWER_TEXT,
      NEEDS_ANSWER_TEXT,
      undefined,
      undefined,
    ]);
  });

  it("orders by the oldest of several open questions and lists them oldest first", () => {
    const rows = inboxConversations(
      [
        conversation("one", "2026-12-22T10:00:00Z", [question("q1", "2026-12-21T10:00:00Z")]),
        conversation("two", "2026-12-23T10:00:00Z", [
          question("q3", "2026-12-23T10:00:00Z"),
          question("q2", "2026-12-20T10:00:00Z"),
        ]),
      ],
      ONE_TENANT,
    );
    expect(ids(rows)).toEqual(["two", "one"]);
    expect(ids(rows[0].questions)).toEqual(["q2", "q3"]);
  });

  it("breaks ties by id, waiting or not", () => {
    const at = "2026-12-22T10:00:00Z";
    const rows = inboxConversations(
      [
        conversation("d", at),
        conversation("c", at),
        conversation("b", at, [question("q1", at)]),
        conversation("a", at, [question("q2", at)]),
      ],
      ONE_TENANT,
    );
    expect(ids(rows)).toEqual(["a", "b", "c", "d"]);
  });

  it("previews the last message as the host sees it", () => {
    const message = [
      { role: "host", content: "Yes,\n**it is**", created_at: "2026-12-22T10:00:00Z" },
    ];
    const [row] = inboxConversations([conversation("c", "", [], { message })], ONE_TENANT);
    expect(row).toMatchObject({
      name: "Sea View",
      letter: "S",
      lastAt: "2026-12-22T10:00:00Z",
      preview: "You: Yes, it is",
      unit: { id: "u1", name: "Sea View" },
    });
  });

  it("falls back to the creation time without messages, and names a deleted unit", () => {
    const [row] = inboxConversations(
      [
        conversation("c", "", [], {
          message: [],
          property_unit_id: null,
          property_unit: null,
          unanswered_question: null,
        }),
      ],
      ONE_TENANT,
    );
    expect(row).toMatchObject({
      name: "Deleted unit",
      unit: null,
      lastAt: "2026-12-01T10:00:00Z",
      preview: "No messages yet.",
      questions: [],
    });
  });

  it("names the tenant only when the host has several", () => {
    const rows = [conversation("c", "2026-12-22T10:00:00Z")];
    expect(inboxConversations(rows, ONE_TENANT)[0].caption).toBeUndefined();
    const two = new Map([...ONE_TENANT, ["t2", "Tenant B"]]);
    expect(inboxConversations(rows, two)[0].caption).toBe("Tenant A");
  });
});

describe("waitingMessageId", () => {
  function message(id: string, role: string, toHost = false): MessageRow {
    return {
      id,
      role,
      content: id,
      created_at: "2026-12-22T10:00:00Z",
      client_message_id: null,
      reply_to_message_id: null,
      to_host: toHost,
    };
  }

  it("is the question's own message for an agent question, whatever follows", () => {
    const messages = [message("m1", "guest"), message("m2", "assistant"), message("m3", "guest")];
    expect(waitingMessageId(messages, { message_id: "m1" })).toBe("m1");
  });

  it("is the newest attached message of a direct item", () => {
    const messages = [
      message("m1", "guest", true),
      message("m2", "host"),
      message("m3", "guest", true),
    ];
    expect(waitingMessageId(messages.slice(0, 1), { message_id: "m1" })).toBe("m1");
    expect(
      waitingMessageId([...messages, message("m4", "guest", true)], { message_id: "m3" }),
    ).toBe("m4");
  });

  it("ignores messages sent to the host before the question, and a message not loaded", () => {
    const messages = [message("m1", "guest", true), message("m2", "guest")];
    expect(waitingMessageId(messages, { message_id: "m2" })).toBe("m2");
    expect(waitingMessageId(messages, { message_id: "gone" })).toBe("gone");
  });
});
