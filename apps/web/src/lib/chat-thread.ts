import type { SendMessageResult } from "@/lib/guest-messages";

// The guest thread on /chats/<conversationId> as browser state: rows loaded by the page, messages the
// guest is sending, and rows arriving through Realtime. The host's inbox thread uses the same reducer
// for the messages the host is sending. Pure, so it is unit tested without a DOM.

export type MessageRow = {
  id: string;
  role: string;
  content: string;
  created_at: string;
  client_message_id: string | null;
  reply_to_message_id: string | null;
  to_host: boolean;
};

// The message columns a thread loads, in the server pages and in the Realtime reload.
export const MESSAGE_COLUMNS =
  "id, role, content, created_at, client_message_id, reply_to_message_id, to_host";

export type MessageStatus = "sent" | "sending" | "failed" | "refused";

export type ThreadMessage = {
  key: string;
  id: string | null;
  clientMessageId: string | null;
  replyToMessageId: string | null;
  role: string;
  content: string;
  createdAt: string | null;
  // Went to the host's Inbox (Free plan). False while pending: the plan is unknown until stored.
  toHost: boolean;
  status: MessageStatus;
};

export type ThreadAction =
  // role: who is sending, the guest by default.
  | { type: "queued"; clientMessageId: string; content: string; role?: Viewer }
  | { type: "sent"; clientMessageId: string; id: string; createdAt: string; toHost: boolean }
  | { type: "limited"; clientMessageId: string; retryAfterSeconds: number }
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

const HOST_REFUSED_TEXT = "Not sent: you cannot write in this conversation.";

export const RETRY_TEXT = "Retry";

export const SENT_TO_HOST_TEXT =
  "Your message was sent to the host. We'll email you when they answer.";

export const TYPING_TEXT = "Typing...";
export const SLOW_REPLY_TEXT = "Taking longer than usual.";
export const SLOW_REPLY_AFTER_MS = 60_000;

export type ReplyIndicator = "typing" | "slow" | null;

// Who looks at a thread: the guest on /chats, or a host in the inbox.
export type Viewer = "guest" | "host";

// Who wrote a message, as the viewer sees it: the viewer's own side is "You". For the guest a host
// reply is "Host", so a person never reads as the assistant; the guest never sees the host's
// (tenant) name.
export function senderLabel(role: string, viewer: Viewer = "guest"): string {
  if (role === viewer) return "You";
  if (role === "guest") return "Guest";
  if (role === "host") return "Host";
  return "Assistant";
}

// The text after a message the viewer is sending.
export function statusText(status: MessageStatus, viewer: Viewer = "guest"): string | null {
  return viewer === "host" && status === "refused" ? HOST_REFUSED_TEXT : STATUS_TEXT[status];
}

// A new id per message a person types, made once on Send and reused on every retry.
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
    toHost: row.to_host,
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

// The loaded rows, then the viewer's own messages that are not among them yet. Derived on render, so
// a refresh that brings a sent message's row replaces its entry.
export function withOutgoing(rows: MessageRow[], outgoing: ThreadMessage[]): ThreadMessage[] {
  const loaded = new Set(rows.map((row) => row.client_message_id));
  return [
    ...initialThread(rows),
    ...outgoing.filter((message) => !loaded.has(message.clientMessageId)),
  ];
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
          role: action.role ?? "guest",
          content: action.content,
          createdAt: null,
          toHost: false,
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
            ? {
                ...message,
                id: action.id,
                createdAt: action.createdAt,
                toHost: action.toHost,
                status: "sent",
              }
            : message,
        ),
      );
    }
    case "limited":
      // Not stored: the text goes back to the input (chat-thread.tsx).
      return state.filter((message) => !isPending(message, action.clientMessageId));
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
              ? {
                  ...message,
                  id: row.id,
                  createdAt: row.created_at,
                  toHost: row.to_host,
                  status: "sent",
                }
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
    throw new Error("Only a message typed here can be delivered");
  }
  try {
    const result = await send(clientMessageId, message.content);
    if (result.status === "sent") {
      return {
        type: "sent",
        clientMessageId,
        id: result.id,
        createdAt: result.createdAt,
        toHost: result.toHost,
      };
    }
    if (result.status === "limited") {
      return { type: "limited", clientMessageId, retryAfterSeconds: result.retryAfterSeconds };
    }
    return { type: "refused", clientMessageId };
  } catch {
    return { type: "failed", clientMessageId };
  }
}

// The key of the message that carries SENT_TO_HOST_TEXT: the first one sent to the host since the
// host last wrote, so the note shows once per wait, also after a reload. Null when there is none.
export function sentToHostNoteKey(messages: ThreadMessage[]): string | null {
  const lastHost = messages.findLastIndex((message) => message.role === "host");
  const first = messages
    .slice(lastHost + 1)
    .find((message) => message.role === "guest" && message.status === "sent" && message.toHost);
  return first?.key ?? null;
}

// Whether the guest is waiting for the assistant's reply since they pressed Send or Retry
// (waitingSince, null after a page load): "typing" until an assistant reply to their last message
// arrives, "slow" once that takes SLOW_REPLY_AFTER_MS, nothing when their last message did not go
// out or went to the host. A pending message does not know its plan yet, so it follows the previous
// stored one; with none it shows nothing until it is stored.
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
  const stored = messages.findLast((message) => message.role === "guest" && message.id !== null);
  if (!stored || stored.toHost) {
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
