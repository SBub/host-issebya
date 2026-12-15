"use client";

import { useEffect, useMemo, useReducer, useState, type FormEvent } from "react";
import {
  deliver,
  initialThread,
  newClientMessageId,
  replyIndicator,
  RETRY_TEXT,
  senderLabel,
  SLOW_REPLY_AFTER_MS,
  SLOW_REPLY_TEXT,
  STATUS_TEXT,
  threadReducer,
  TYPING_TEXT,
  type MessageRow,
  type ThreadMessage,
} from "@/lib/chat-thread";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";
import { createReadMarker, watchVisibility } from "@/lib/read-receipts";
import { createClient } from "@/lib/supabase/client";
import { subscribeToThread } from "@/lib/thread-subscription";
import { markMessagesRead, sendMessage } from "@/app/stay/[unitId]/actions";

// A host reply stands apart from the assistant's.
const HOST_MESSAGE_STYLE = {
  borderLeft: "3px solid #b45309",
  background: "#fef3c7",
  paddingLeft: "0.5rem",
} as const;

export function ChatThread({
  conversationId,
  initialMessages,
  canSend,
  hostName,
}: {
  conversationId: string;
  initialMessages: MessageRow[];
  canSend: boolean;
  hostName: string | null;
}) {
  const [messages, dispatch] = useReducer(threadReducer, initialMessages, initialThread);
  const [draft, setDraft] = useState("");
  // Each Send or Retry starts a new wait (0: none since the page loaded). The indicator is derived
  // from the thread; time only matters through the slow-reply timer of the current wait.
  const [wait, setWait] = useState(0);
  const [slowWait, setSlowWait] = useState(0);
  const indicator = replyIndicator(
    messages,
    wait > 0 ? 0 : null,
    wait > 0 && slowWait === wait ? SLOW_REPLY_AFTER_MS : 0,
  );

  // A timer is an external system: one per wait, cleared when the guest sends again or leaves.
  useEffect(() => {
    if (wait === 0) return;
    const timer = setTimeout(() => setSlowWait(wait), SLOW_REPLY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [wait]);

  // Realtime is an external system: subscribe to inserts of this conversation only, and reload
  // the thread on every (re)join. Realtime and the reload both apply the message SELECT policies,
  // so only rows the user may read ever arrive.
  // Read receipts (issue #52): an answer the guest has seen here gets no email. The reload on
  // SUBSCRIBED delivers every row, which covers the page load.
  const readMarker = useMemo(
    () =>
      createReadMarker(
        () => markMessagesRead(conversationId),
        () => document.visibilityState === "visible",
      ),
    [conversationId],
  );

  useEffect(
    () =>
      subscribeToThread(createClient(), conversationId, (row) => {
        dispatch({ type: "received", row });
        if (row.role !== "guest") readMarker.request();
      }),
    [conversationId, readMarker],
  );

  // Visibility is an external system: mark on mount and each time the tab becomes visible.
  useEffect(() => {
    readMarker.request();
    return watchVisibility(document, readMarker.request);
  }, [readMarker]);

  async function send(message: Pick<ThreadMessage, "clientMessageId" | "content">) {
    dispatch(await deliver(message, (id, text) => sendMessage(conversationId, id, text)));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = draft.trim();
    if (!content) return;
    const clientMessageId = newClientMessageId();
    dispatch({ type: "queued", clientMessageId, content });
    setWait((current) => current + 1);
    setDraft("");
    void send({ clientMessageId, content });
  }

  function handleRetry(message: ThreadMessage) {
    if (!message.clientMessageId) return;
    dispatch({ type: "retry", clientMessageId: message.clientMessageId });
    setWait((current) => current + 1);
    void send(message);
  }

  return (
    <>
      {messages.length > 0 ? (
        <ul>
          {messages.map((message) => {
            const status = STATUS_TEXT[message.status];
            return (
              <li
                key={message.key}
                data-role={message.role}
                style={message.role === "host" ? HOST_MESSAGE_STYLE : undefined}
              >
                <strong>{senderLabel(message.role, hostName)}</strong>: {message.content}
                {status ? <span> {status}</span> : null}
                {message.status === "failed" ? (
                  <button type="button" onClick={() => handleRetry(message)}>
                    {RETRY_TEXT}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>No messages yet.</p>
      )}
      {indicator ? (
        <p role="status">{indicator === "slow" ? SLOW_REPLY_TEXT : TYPING_TEXT}</p>
      ) : null}
      {canSend ? (
        <form onSubmit={handleSubmit}>
          <textarea
            aria-label="Message"
            maxLength={GUEST_MESSAGE_MAX_LENGTH}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit">Send</button>
        </form>
      ) : null}
    </>
  );
}
