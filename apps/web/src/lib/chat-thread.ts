import type { SendMessageResult } from "@/lib/guest-messages";

// The guest thread on /stay/<unitId> as browser state: rows loaded by the page, messages the
// guest is sending, and rows arriving through Realtime. Pure, so it is unit tested without a DOM.

export type MessageRow = {
  id: string;
  role: string;
  content: string;
  created_at: string;
  client_message_id: string | null;
  reply_to_message_id: string | null;
};

// The message columns a thread loads, in the server pages and in the Realtime reload.
export const MESSAGE_COLUMNS =
  "id, role, content, created_at, client_message_id, reply_to_message_id";

export type MessageStatus = "sent" | "sending" | "failed" | "refused";

export type ThreadMessage = {
  key: string;
  id: string | null;
  clientMessageId: string | null;
  replyToMessageId: string | null;
  role: string;
  content: string;
  createdAt: string | null;
  status: MessageStatus;
};

export type ThreadAction =
  | { type: "queued"; clientMessageId: string; content: string }
  | { type: "sent"; clientMessageId: string; id: string; createdAt: string }
  | { type: "failed"; clientMessageId: string }
  | { type: "refused"; clientMessageId: string }
  | { type: "retry"; clientMessageId: string }
  | { type: "received"; row: MessageRow };

export const STATUS_TEXT: Record<MessageStatus, string | null> = {
  sent: null,
  sending: "Sending...",
  failed: "Not sent.",
  refused: "Not sent: chat is not available for this unit right now.",
};

export const RETRY_TEXT = "Retry";

export const TYPING_TEXT = "Typing...";
export const SLOW_REPLY_TEXT = "Taking longer than usual.";
export const SLOW_REPLY_AFTER_MS = 60_000;

export type ReplyIndicator = "typing" | "slow" | null;

// Who wrote a message, as the guest sees it. A host reply carries the host's (tenant) name so it
// never reads as the assistant.
export function senderLabel(role: string, hostName: string | null): string {
  if (role === "guest") return "You";
  if (role === "host") return `${hostName ?? "Host"} (host)`;
  return "Assistant";
}

// A new id per message the guest types, made once on Send and reused on every retry.
export function newClientMessageId(): string {
  return crypto.randomUUID();
}

function fromRow(row: MessageRow): ThreadMessage {
  return {
    key: row.id,
    id: row.id,
    clientMessageId: row.client_message_id,
    replyToMessageId: row.reply_to_message_id ?? null,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    status: "sent",
  };
}

function compareSent(a: ThreadMessage, b: ThreadMessage): number {
  const byTime = (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
  if (byTime !== 0) return byTime;
  return (a.id ?? "").localeCompare(b.id ?? "");
}

// Sent messages by created_at then id; unsent ones after them, in the order they were queued.
function ordered(messages: ThreadMessage[]): ThreadMessage[] {
  const sent = messages.filter((message) => message.status === "sent").sort(compareSent);
  const unsent = messages.filter((message) => message.status !== "sent");
  return [...sent, ...unsent];
}

export function initialThread(rows: MessageRow[]): ThreadMessage[] {
  return ordered(rows.map(fromRow));
}

function isPending(message: ThreadMessage, clientMessageId: string): boolean {
  return message.id === null && message.clientMessageId === clientMessageId;
}

function withStatus(
  state: ThreadMessage[],
  clientMessageId: string,
  status: MessageStatus,
): ThreadMessage[] {
  return state.map((message) =>
    isPending(message, clientMessageId) ? { ...message, status } : message,
  );
}

export function threadReducer(state: ThreadMessage[], action: ThreadAction): ThreadMessage[] {
  switch (action.type) {
    case "queued":
      return [
        ...state,
        {
          key: action.clientMessageId,
          id: null,
          clientMessageId: action.clientMessageId,
          replyToMessageId: null,
          role: "guest",
          content: action.content,
          createdAt: null,
          status: "sending",
        },
      ];
    case "sent": {
      // The Realtime echo may have arrived first: then drop the pending entry.
      if (state.some((message) => message.id === action.id)) {
        return state.filter((message) => !isPending(message, action.clientMessageId));
      }
      return ordered(
        state.map((message) =>
          isPending(message, action.clientMessageId)
            ? { ...message, id: action.id, createdAt: action.createdAt, status: "sent" }
            : message,
        ),
      );
    }
    case "failed":
      return withStatus(state, action.clientMessageId, "failed");
    case "refused":
      return withStatus(state, action.clientMessageId, "refused");
    case "retry":
      return withStatus(state, action.clientMessageId, "sending");
    case "received": {
      const { row } = action;
      if (state.some((message) => message.id === row.id)) {
        return state;
      }
      const clientId = row.client_message_id;
      if (clientId && state.some((message) => isPending(message, clientId))) {
        return ordered(
          state.map((message) =>
            isPending(message, clientId)
              ? { ...message, id: row.id, createdAt: row.created_at, status: "sent" }
              : message,
          ),
        );
      }
      return ordered([...state, fromRow(row)]);
    }
  }
}

// Sends a queued or retried message with its own client id (the same id on every retry) and
// turns the outcome into the action to dispatch.
export async function deliver(
  message: Pick<ThreadMessage, "clientMessageId" | "content">,
  send: (clientMessageId: string, content: string) => Promise<SendMessageResult>,
): Promise<ThreadAction> {
  const clientMessageId = message.clientMessageId;
  if (!clientMessageId) {
    throw new Error("Only a message the guest typed can be delivered");
  }
  try {
    const result = await send(clientMessageId, message.content);
    if (result.status === "sent") {
      return { type: "sent", clientMessageId, id: result.id, createdAt: result.createdAt };
    }
    return { type: "refused", clientMessageId };
  } catch {
    return { type: "failed", clientMessageId };
  }
}

// Whether the guest is waiting for the assistant's reply since they pressed Send or Retry
// (waitingSince, null after a page load): "typing" until an assistant reply to their last message
// arrives, "slow" once that takes SLOW_REPLY_AFTER_MS, nothing when their last message did not go
// out.
export function replyIndicator(
  messages: ThreadMessage[],
  waitingSince: number | null,
  now: number,
): ReplyIndicator {
  if (waitingSince === null) {
    return null;
  }
  const lastGuest = messages.findLast((message) => message.role === "guest");
  if (!lastGuest || lastGuest.status === "failed" || lastGuest.status === "refused") {
    return null;
  }
  if (
    lastGuest.id !== null &&
    messages.some(
      (message) => message.role === "assistant" && message.replyToMessageId === lastGuest.id,
    )
  ) {
    return null;
  }
  return now - waitingSince >= SLOW_REPLY_AFTER_MS ? "slow" : "typing";
}
