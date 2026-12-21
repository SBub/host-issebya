import { describe, expect, it, vi } from "vitest";
import {
  deliver,
  initialThread,
  newClientMessageId,
  replyIndicator,
  senderLabel,
  SLOW_REPLY_AFTER_MS,
  STATUS_TEXT,
  threadReducer,
  type MessageRow,
  type ThreadMessage,
} from "@/lib/chat-thread";
import type { SendMessageResult } from "@/lib/guest-messages";
import { isUuid } from "@/lib/uuid";

const ID_A = "00000000-0000-0000-0008-00000000000a";

const HELLO: MessageRow = {
  id: "m1",
  role: "guest",
  content: "Hello",
  created_at: "2026-12-14T10:00:00Z",
  client_message_id: "00000000-0000-0000-0008-000000000000",
  reply_to_message_id: null,
};

function queued(state: ThreadMessage[], clientMessageId: string, content: string) {
  return threadReducer(state, { type: "queued", clientMessageId, content });
}

describe("threadReducer", () => {
  it("starts with the loaded rows, all sent", () => {
    const state = initialThread([HELLO]);
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ id: "m1", status: "sent", content: "Hello" });
  });

  it("shows a queued message as sending, then as sent with the server id", () => {
    let state = queued(initialThread([HELLO]), ID_A, "Hi there");
    expect(state[1]).toMatchObject({ status: "sending", clientMessageId: ID_A, id: null });
    expect(STATUS_TEXT[state[1].status]).toBe("Sending...");

    state = threadReducer(state, {
      type: "sent",
      clientMessageId: ID_A,
      id: "m2",
      createdAt: "2026-12-14T10:01:00Z",
    });
    expect(state[1]).toMatchObject({ status: "sent", id: "m2", clientMessageId: ID_A });
    expect(STATUS_TEXT[state[1].status]).toBeNull();
  });

  it("marks a failed message not sent, and a retry keeps its client id", () => {
    let state = queued([], ID_A, "Hi");
    state = threadReducer(state, { type: "failed", clientMessageId: ID_A });
    expect(state[0].status).toBe("failed");
    expect(STATUS_TEXT.failed).toBe("Not sent.");

    state = threadReducer(state, { type: "retry", clientMessageId: ID_A });
    expect(state[0]).toMatchObject({ status: "sending", clientMessageId: ID_A, key: ID_A });
  });

  it("marks a refused message with the chat-off text", () => {
    const state = threadReducer(queued([], ID_A, "Hi"), { type: "refused", clientMessageId: ID_A });
    expect(state[0].status).toBe("refused");
    expect(STATUS_TEXT.refused).toBe("Not sent: chat is not available for this unit right now.");
  });

  it("inserts a Realtime row for an unknown id in created_at order", () => {
    let state = initialThread([HELLO]);
    state = threadReducer(state, {
      type: "received",
      row: { ...HELLO, id: "m0", content: "Earlier", created_at: "2026-12-14T09:00:00Z" },
    });
    expect(state.map((message) => message.id)).toEqual(["m0", "m1"]);
  });

  it("keeps unsent messages after the sent ones", () => {
    let state = queued(initialThread([HELLO]), ID_A, "Pending");
    state = threadReducer(state, {
      type: "received",
      row: {
        ...HELLO,
        id: "m9",
        role: "assistant",
        client_message_id: null,
        created_at: "2026-12-14T11:00:00Z",
      },
    });
    expect(state.map((message) => message.id)).toEqual(["m1", "m9", null]);
  });

  it("ignores the same Realtime row twice", () => {
    let state = initialThread([HELLO]);
    state = threadReducer(state, { type: "received", row: HELLO });
    expect(state).toHaveLength(1);
  });

  it("merges the Realtime echo of the own pending message, then the action result", () => {
    let state = queued([], ID_A, "Hi");
    const echo: MessageRow = {
      id: "m2",
      role: "guest",
      content: "Hi",
      created_at: "2026-12-14T10:01:00Z",
      client_message_id: ID_A,
      reply_to_message_id: null,
    };
    state = threadReducer(state, { type: "received", row: echo });
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ id: "m2", status: "sent" });

    state = threadReducer(state, {
      type: "sent",
      clientMessageId: ID_A,
      id: "m2",
      createdAt: echo.created_at,
    });
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ id: "m2", status: "sent" });
  });

  it("drops the pending entry when the result names an id the thread already holds", () => {
    let state = queued([], ID_A, "Hi");
    state = threadReducer(state, {
      type: "received",
      row: { ...HELLO, id: "m2", client_message_id: null },
    });
    state = threadReducer(state, {
      type: "sent",
      clientMessageId: ID_A,
      id: "m2",
      createdAt: HELLO.created_at,
    });
    expect(state.filter((message) => message.id === "m2")).toHaveLength(1);
    expect(state).toHaveLength(1);
  });
});

describe("deliver", () => {
  it("maps a sent result to the sent action", async () => {
    const send = vi.fn(async (): Promise<SendMessageResult> => ({
      status: "sent",
      id: "m2",
      createdAt: "t",
    }));
    expect(await deliver({ clientMessageId: ID_A, content: "Hi" }, send)).toEqual({
      type: "sent",
      clientMessageId: ID_A,
      id: "m2",
      createdAt: "t",
    });
    expect(send).toHaveBeenCalledWith(ID_A, "Hi");
  });

  it("maps a refused result to the refused action", async () => {
    const send = async (): Promise<SendMessageResult> => ({ status: "refused" });
    expect(await deliver({ clientMessageId: ID_A, content: "Hi" }, send)).toEqual({
      type: "refused",
      clientMessageId: ID_A,
    });
  });

  it("maps a rejected send to failed, and the retry sends the same client id", async () => {
    const send = vi
      .fn<(clientMessageId: string, content: string) => Promise<SendMessageResult>>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ status: "sent", id: "m2", createdAt: "t" });

    let state = queued([], ID_A, "Hi");
    state = threadReducer(state, await deliver(state[0], send));
    expect(state[0].status).toBe("failed");

    state = threadReducer(state, { type: "retry", clientMessageId: ID_A });
    state = threadReducer(state, await deliver(state[0], send));
    expect(state[0]).toMatchObject({ status: "sent", id: "m2" });

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe(ID_A);
    expect(send.mock.calls[1][0]).toBe(ID_A);
  });

  it("gives two queued messages two different client ids", () => {
    const first = newClientMessageId();
    const second = newClientMessageId();
    expect(isUuid(first)).toBe(true);
    expect(second).not.toBe(first);

    let state = queued([], first, "One");
    state = queued(state, second, "Two");
    expect(state.map((message) => message.clientMessageId)).toEqual([first, second]);
  });
});

describe("replyIndicator", () => {
  const T0 = Date.UTC(2026, 11, 14, 10, 0, 0);

  function reply(id: string, replyTo: string, createdAt: string): MessageRow {
    return {
      id,
      role: "assistant",
      content: "Check-in is at 15:00.",
      created_at: createdAt,
      client_message_id: null,
      reply_to_message_id: replyTo,
    };
  }

  function sentGuest(state: ThreadMessage[], clientMessageId: string, id: string, at: string) {
    return threadReducer(queued(state, clientMessageId, "Question"), {
      type: "sent",
      clientMessageId,
      id,
      createdAt: at,
    });
  }

  it("shows nothing after a page load, before any Send", () => {
    expect(replyIndicator(initialThread([HELLO]), null, T0)).toBeNull();
  });

  it("types from Send, while sending and once sent", () => {
    const sending = queued(initialThread([HELLO]), ID_A, "Check-in?");
    expect(replyIndicator(sending, T0, T0)).toBe("typing");
    const sent = threadReducer(sending, {
      type: "sent",
      clientMessageId: ID_A,
      id: "m2",
      createdAt: "2026-12-14T10:00:01Z",
    });
    expect(replyIndicator(sent, T0, T0 + 1000)).toBe("typing");
  });

  it("keeps typing when a reply to an older guest message arrives", () => {
    let state = sentGuest(initialThread([HELLO]), ID_A, "m2", "2026-12-14T10:00:01Z");
    state = threadReducer(state, {
      type: "received",
      row: reply("r1", "m1", "2026-12-14T10:00:02Z"),
    });
    expect(replyIndicator(state, T0, T0 + 2000)).toBe("typing");
  });

  it("clears when the reply to the last guest message arrives", () => {
    let state = sentGuest(initialThread([HELLO]), ID_A, "m2", "2026-12-14T10:00:01Z");
    state = threadReducer(state, {
      type: "received",
      row: reply("r2", "m2", "2026-12-14T10:00:03Z"),
    });
    expect(replyIndicator(state, T0, T0 + 3000)).toBeNull();
  });

  it("a reload re-delivering known rows plus a missed reply adds only the reply and clears", () => {
    let state = sentGuest(initialThread([HELLO]), ID_A, "m2", "2026-12-14T10:00:01Z");
    const guestRow: MessageRow = {
      id: "m2",
      role: "guest",
      content: "Question",
      created_at: "2026-12-14T10:00:01Z",
      client_message_id: ID_A,
      reply_to_message_id: null,
    };
    for (const row of [HELLO, guestRow, reply("r2", "m2", "2026-12-14T10:00:03Z")]) {
      state = threadReducer(state, { type: "received", row });
    }
    expect(state.map((message) => message.id)).toEqual(["m1", "m2", "r2"]);
    expect(replyIndicator(state, T0, T0 + 3000)).toBeNull();
  });

  it("switches to slow after 60 seconds", () => {
    const state = sentGuest(initialThread([HELLO]), ID_A, "m2", "2026-12-14T10:00:01Z");
    expect(replyIndicator(state, T0, T0 + SLOW_REPLY_AFTER_MS - 1)).toBe("typing");
    expect(replyIndicator(state, T0, T0 + SLOW_REPLY_AFTER_MS)).toBe("slow");
  });

  it("clears when the message was refused or failed", () => {
    const sending = queued(initialThread([HELLO]), ID_A, "Check-in?");
    const refused = threadReducer(sending, { type: "refused", clientMessageId: ID_A });
    expect(replyIndicator(refused, T0, T0)).toBeNull();
    const failed = threadReducer(sending, { type: "failed", clientMessageId: ID_A });
    expect(replyIndicator(failed, T0, T0)).toBeNull();
  });
});

describe("senderLabel", () => {
  it("labels the guest, the assistant and the host, never by a host name", () => {
    expect(senderLabel("guest")).toBe("You");
    expect(senderLabel("assistant")).toBe("Assistant");
    expect(senderLabel("host")).toBe("Host");
    for (const role of ["guest", "assistant", "host", "system", ""]) {
      expect(senderLabel(role)).not.toContain("(host)");
    }
  });
});
