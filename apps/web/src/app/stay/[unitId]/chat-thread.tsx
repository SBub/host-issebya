"use client";

import { useEffect, useReducer, useState, type FormEvent } from "react";
import {
  deliver,
  initialThread,
  newClientMessageId,
  replyIndicator,
  RETRY_TEXT,
  SLOW_REPLY_AFTER_MS,
  SLOW_REPLY_TEXT,
  STATUS_TEXT,
  threadReducer,
  TYPING_TEXT,
  type MessageRow,
  type ThreadMessage,
} from "@/lib/chat-thread";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";
import { createClient } from "@/lib/supabase/client";
import { sendMessage } from "@/app/stay/[unitId]/actions";

export function ChatThread({
  conversationId,
  initialMessages,
  canSend,
}: {
  conversationId: string;
  initialMessages: MessageRow[];
  canSend: boolean;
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

  // Realtime is an external system: subscribe to inserts of this conversation only. Realtime
  // applies the message SELECT policies, so only rows the user may read ever arrive.
  useEffect(() => {
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;

    void supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled || !session) return;
      void supabase.realtime.setAuth(session.access_token);
      channel = supabase
        .channel(`message:${conversationId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "message",
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => dispatch({ type: "received", row: payload.new as MessageRow }),
        )
        .subscribe();
    });

    return () => {
      cancelled = true;
      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [conversationId]);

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
              <li key={message.key}>
                {message.role}: {message.content}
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
