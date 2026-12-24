"use client";

import { Box, Button, Flex, IconButton, Text } from "@radix-ui/themes";
import { ArrowUp } from "lucide-react";
import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { capture } from "@/lib/analytics";
import {
  deliver,
  initialThread,
  newClientMessageId,
  replyIndicator,
  RETRY_TEXT,
  SENT_TO_HOST_TEXT,
  sentToHostNoteKey,
  SLOW_REPLY_AFTER_MS,
  SLOW_REPLY_TEXT,
  STATUS_TEXT,
  threadReducer,
  TYPING_TEXT,
  type MessageRow,
  type ThreadMessage,
} from "@/lib/chat-thread";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";
import { messageLimitText } from "@/lib/rate-limit";
import { createReadMarker, watchVisibility } from "@/lib/read-receipts";
import { createClient } from "@/lib/supabase/client";
import { subscribeToThread } from "@/lib/thread-subscription";
import { markMessagesRead, sendMessage } from "@/app/chats/actions";
import { MessageBubble, MessageList } from "@/app/chats/message-bubbles";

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
  const [draft, setDraft] = useState("");
  const [limitText, setLimitText] = useState<string | null>(null);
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

  async function send(message: Pick<ThreadMessage, "clientMessageId" | "content">) {
    setLimitText(null);
    setWait((current) => current + 1);
    const action = await deliver(message, (id, text) => sendMessage(conversationId, id, text));
    dispatch(action);
    if (unitId && action.type === "sent") {
      capture("question_asked", { unit_id: unitId, conversation_id: conversationId });
    } else if (unitId && action.type === "limited") {
      capture("chat_limit_hit", { unit_id: unitId });
    }
    if (action.type === "limited") {
      // Nothing was sent: undo the wait, and give the text back before anything typed since.
      setWait((current) => current - 1);
      setLimitText(messageLimitText(action.retryAfterSeconds));
      setDraft((current) => (current ? `${message.content}\n${current}` : message.content));
    }
  }

  // Enter sends, Shift+Enter adds a line break.
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = draft.trim();
    if (!content) return;
    const clientMessageId = newClientMessageId();
    dispatch({ type: "queued", clientMessageId, content });
    setDraft("");
    void send({ clientMessageId, content });
  }

  function handleRetry(message: ThreadMessage) {
    if (!message.clientMessageId) return;
    dispatch({ type: "retry", clientMessageId: message.clientMessageId });
    void send(message);
  }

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
                    <Button
                      type="button"
                      size="1"
                      variant="soft"
                      onClick={() => handleRetry(message)}
                    >
                      {RETRY_TEXT}
                    </Button>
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
            <form onSubmit={handleSubmit}>
              {limitText ? (
                <Text as="p" role="status" color="gray" size="2" mb="2">
                  {limitText}
                </Text>
              ) : null}
              <Box
                p="3"
                style={{
                  border: "1px solid var(--gray-a7)",
                  borderRadius: "var(--radius-5)",
                  background: "var(--color-surface)",
                }}
              >
                <textarea
                  aria-label="Message"
                  placeholder="Write a message..."
                  rows={2}
                  maxLength={GUEST_MESSAGE_MAX_LENGTH}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleKeyDown}
                  style={{
                    width: "100%",
                    border: "none",
                    outline: "none",
                    resize: "none",
                    background: "transparent",
                    font: "inherit",
                    fontSize: "var(--font-size-3)",
                    color: "var(--gray-12)",
                  }}
                />
                <Flex justify="end">
                  <IconButton
                    type="submit"
                    aria-label="Send"
                    radius="full"
                    size="2"
                    disabled={draft.trim() === ""}
                  >
                    <ArrowUp size={18} />
                  </IconButton>
                </Flex>
              </Box>
            </form>
          ) : null}
          {footer}
        </Box>
      ) : null}
    </Flex>
  );
}
