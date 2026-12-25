"use client";

import { Box, Flex, Text } from "@radix-ui/themes";
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { capture } from "@/lib/analytics";
import {
  initialThread,
  replyIndicator,
  SENT_TO_HOST_TEXT,
  sentToHostNoteKey,
  SLOW_REPLY_AFTER_MS,
  SLOW_REPLY_TEXT,
  STATUS_TEXT,
  threadReducer,
  TYPING_TEXT,
  type MessageRow,
} from "@/lib/chat-thread";
import { messageLimitText } from "@/lib/rate-limit";
import { createReadMarker, watchVisibility } from "@/lib/read-receipts";
import { createClient } from "@/lib/supabase/client";
import { subscribeToThread } from "@/lib/thread-subscription";
import { markMessagesRead, sendMessage } from "@/app/chats/actions";
import { MessageBubble, MessageList, RetryButton } from "@/app/chats/message-bubbles";
import { MessageComposer } from "@/app/chats/message-composer";
import { useMessageSending } from "@/app/chats/use-message-sending";

// The right pane of /chats/<conversationId>: the messages scroll inside the pane, and the message
// box (or the read-only footer) stays at the bottom.
export function ChatThread({
  conversationId,
  unitId,
  initialMessages,
  canSend,
  footer,
}: {
  conversationId: string;
  // For analytics only; null when the unit was deleted.
  unitId: string | null;
  initialMessages: MessageRow[];
  canSend: boolean;
  footer?: ReactNode;
}) {
  const [messages, dispatch] = useReducer(threadReducer, initialMessages, initialThread);
  const noteKey = sentToHostNoteKey(messages);
  // Each Send or Retry starts a new wait (0: none since the page loaded). The indicator is derived
  // from the thread; time only matters through the slow-reply timer of the current wait.
  const [wait, setWait] = useState(0);
  const [slowWait, setSlowWait] = useState(0);
  const indicator = replyIndicator(
    messages,
    wait > 0 ? 0 : null,
    wait > 0 && slowWait === wait ? SLOW_REPLY_AFTER_MS : 0,
  );

  // The DOM is an external system: keep the newest message in view on mount and whenever a
  // message, the reply indicator or the sent-to-host note appears.
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, indicator, noteKey]);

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

  const { draft, setDraft, notice, submit, retry } = useMessageSending({
    role: "guest",
    dispatch,
    send: (clientMessageId, content) => sendMessage(conversationId, clientMessageId, content),
    limitText: messageLimitText,
    onStart: () => setWait((current) => current + 1),
    onSettled: (action) => {
      if (unitId && action.type === "sent") {
        capture("question_asked", { unit_id: unitId, conversation_id: conversationId });
      } else if (unitId && action.type === "limited") {
        capture("chat_limit_hit", { unit_id: unitId });
      }
      // Nothing was sent: undo the wait.
      if (action.type === "limited") setWait((current) => current - 1);
    },
  });

  return (
    <Flex direction="column" height="100%" minHeight="0">
      <Box flexGrow="1" minHeight="0" style={{ overflowY: "auto", overflowX: "hidden" }}>
        <Flex direction="column" gap="2" p="4">
          <MessageList>
            {messages.map((message) => (
              <MessageBubble
                key={message.key}
                role={message.role}
                content={message.content}
                viewer="guest"
                status={STATUS_TEXT[message.status]}
                action={
                  message.status === "failed" ? (
                    <RetryButton onRetry={() => retry(message)} />
                  ) : null
                }
                note={
                  message.key === noteKey ? (
                    <Text as="p" role="status" color="gray" size="1">
                      {SENT_TO_HOST_TEXT}
                    </Text>
                  ) : null
                }
              />
            ))}
          </MessageList>
          {indicator ? (
            <Text as="p" role="status" color="gray" size="2">
              {indicator === "slow" ? SLOW_REPLY_TEXT : TYPING_TEXT}
            </Text>
          ) : null}
          <div ref={endRef} />
        </Flex>
      </Box>
      {canSend || footer ? (
        <Box p="3" style={{ borderTop: "1px solid var(--gray-a5)" }}>
          {canSend ? (
            <MessageComposer
              draft={draft}
              onDraftChange={setDraft}
              onSubmit={submit}
              placeholder="Write a message..."
              notice={notice}
            />
          ) : null}
          {footer}
        </Box>
      ) : null}
    </Flex>
  );
}
