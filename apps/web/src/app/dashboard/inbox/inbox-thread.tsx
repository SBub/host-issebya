"use client";

import { Box, Button, Callout, Flex, Text } from "@radix-ui/themes";
import { unstable_rethrow } from "next/navigation";
import { useCallback, useEffect, useReducer, useRef, useState, useTransition } from "react";
import { capture } from "@/lib/analytics";
import { statusText, threadReducer, withOutgoing, type MessageRow } from "@/lib/chat-thread";
import type { FormState } from "@/lib/form-state";
import { NEEDS_ANSWER_TEXT, waitingMessageId, type InboxQuestion } from "@/lib/host-inbox";
import { closedQuestionNote, mergeInboxCards, type InboxCard } from "@/lib/inbox-live";
import type { QuestionChange } from "@/lib/open-questions-subscription";
import { hostMessageLimitText } from "@/lib/rate-limit";
import { inboxPath } from "@/lib/routes";
import { waitingText } from "@/lib/waiting-text";
import { ChatHeader } from "@/app/chats/[conversationId]/chat-header";
import { MessageBubble, MessageList, RetryButton } from "@/app/chats/message-bubbles";
import { MessageComposer } from "@/app/chats/message-composer";
import { useMessageSending } from "@/app/chats/use-message-sending";
import {
  answerQuestionAction,
  dismissQuestionAction,
  sendHostMessageAction,
} from "@/app/dashboard/inbox/actions";
import { AnswerForm } from "@/app/dashboard/inbox/answer-form";
import { useInboxRefresh } from "@/app/dashboard/inbox/use-inbox-refresh";

const WAITING_TEXT_REFRESH_MS = 60_000;

const DISMISS_FAILED_TEXT = "Could not dismiss the question. Try again.";

function moreQuestionsText(count: number): string {
  return count === 1
    ? "1 more question is waiting in this conversation."
    : `${count} more questions are waiting in this conversation.`;
}

// Whole minutes, never negative when the browser's clock is behind.
function minutesSince(createdAt: string): number {
  return Math.max(0, Math.floor((Date.now() - Date.parse(createdAt)) / 60_000));
}

function withId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return set.has(id) ? set : new Set(set).add(id);
}

function withoutId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
}

// The right pane of /dashboard/inbox/<conversationId> (issues #51, #66, #298 and #299): the
// thread, and under it the answer form of the conversation's oldest open question, or the message box
// when none waits. The message box's draft lives here, so it is back once a question that arrived
// meanwhile is closed. The server page loads the messages and the open questions, and
// useInboxRefresh keeps them live. When a teammate answers or dismisses the question while this host
// holds a draft, the form stays, closed, with a note and the draft, until the host removes it. A
// question this tab answered or dismissed just leaves, and the next one takes its place. A failed Dismiss reopens the form (draft
// protection included) and says so.
export function InboxThread({
  conversationId,
  name,
  letter,
  tenantName,
  unit,
  messages,
  questions,
  loadedAt,
}: {
  conversationId: string;
  name: string;
  letter: string;
  // Only when the host has several tenants.
  tenantName: string | null;
  unit: { id: string; name: string } | null;
  messages: MessageRow[];
  // The open questions, oldest first.
  questions: InboxQuestion[];
  // The server's clock at render: the first waiting texts match on server and browser.
  loadedAt: string;
}) {
  // A redirect thrown from a transition of this hook reaches the router, like a form action's.
  const [, startTransition] = useTransition();
  const [drafts, setDrafts] = useState<ReadonlySet<string>>(() => new Set());
  const [closedHere, setClosedHere] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissFailed, setDismissFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [closedStatus, setClosedStatus] = useState<Record<string, string | null>>({});
  const [now, setNow] = useState(() => new Date(loadedAt));
  const [lastQuestions, setLastQuestions] = useState(questions);
  const [cards, setCards] = useState<InboxCard<InboxQuestion>[]>(() =>
    questions.map((question) => ({ question, closed: false })),
  );

  // The host's own messages from this tab, until a refresh brings their rows.
  const [outgoing, dispatch] = useReducer(threadReducer, []);
  const { draft, setDraft, notice, submit, retry } = useMessageSending({
    role: "host",
    dispatch,
    send: (clientMessageId, content) =>
      sendHostMessageAction(conversationId, clientMessageId, content),
    limitText: hostMessageLimitText,
  });
  const shownMessages = withOutgoing(messages, outgoing);

  // Adjust state while rendering: merge each refreshed server list into the shown cards.
  if (questions !== lastQuestions) {
    setLastQuestions(questions);
    setCards(mergeInboxCards(cards, questions, (id) => drafts.has(id) && !closedHere.has(id)));
  }

  const rememberClosedStatus = useCallback((change: QuestionChange) => {
    if (change?.status && change.status !== "open") {
      const { id, status } = change;
      setClosedStatus((prev) => ({ ...prev, [id]: status }));
    }
  }, []);
  useInboxRefresh(conversationId, rememberClosedStatus);

  // The page stays open for hours: keep the waiting text current.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), WAITING_TEXT_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const current = cards.at(0);
  const currentId = current?.question.id;
  const moreOpen = cards.slice(1).filter((card) => !card.closed).length;
  const waitingId =
    current && !current.closed ? waitingMessageId(messages, current.question) : null;

  // The DOM is an external system: keep the newest message in view on mount, when a message
  // arrives and when the form under the thread changes.
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [shownMessages.length, currentId]);

  function closeHere(id: string) {
    setClosedHere((prev) => withId(prev, id));
    setDrafts((prev) => withoutId(prev, id));
  }

  function reopenHere(id: string) {
    setClosedHere((prev) => withoutId(prev, id));
  }

  function removeCard(id: string) {
    setCards((prev) => prev.filter((card) => card.question.id !== id));
  }

  function answerAction({ id, created_at }: InboxQuestion) {
    return async (prev: FormState, formData: FormData): Promise<FormState> => {
      const next = await answerQuestionAction(id, prev, formData);
      if (next.status === "saved") {
        capture("inbox_answered", { question_age_minutes: minutesSince(created_at) });
        closeHere(id);
        // The refreshed list may have been merged before this tab knew it answered.
        removeCard(id);
      }
      return next;
    };
  }

  // closeHere runs first, so a refresh that lands before the action returns still drops the card.
  // A real failure is caught here (thrown from a form action it would reach the error boundary)
  // and reopens the card with the error. A redirect (expired session) or another Next navigation
  // error is rethrown, so the router acts on it instead of the host seeing the error line.
  function dismissAction(id: string) {
    return async () => {
      closeHere(id);
      setDismissFailed((prev) => withoutId(prev, id));
      try {
        await dismissQuestionAction(id);
      } catch (error) {
        unstable_rethrow(error);
        reopenHere(id);
        setDismissFailed((prev) => withId(prev, id));
      }
    };
  }

  function answerArea({ question, closed }: InboxCard<InboxQuestion>) {
    const asked = messages.find((message) => message.id === question.message_id);
    return (
      <>
        {closed ? (
          <Callout.Root color="amber" role="status" size="1" mb="3">
            <Callout.Text>{closedQuestionNote(closedStatus[question.id])}</Callout.Text>
          </Callout.Root>
        ) : null}
        {moreOpen > 0 ? (
          <Text as="p" color="gray" size="2" mb="3">
            {moreQuestionsText(moreOpen)}
          </Text>
        ) : null}
        <AnswerForm
          key={question.id}
          action={answerAction(question)}
          question={asked?.content || question.question}
          unit={unit}
          closed={closed}
          onDraftChange={(hasDraft) =>
            setDrafts((prev) =>
              hasDraft ? withId(prev, question.id) : withoutId(prev, question.id),
            )
          }
          secondary={
            closed ? (
              <Button
                type="button"
                variant="soft"
                color="gray"
                onClick={() => removeCard(question.id)}
              >
                Remove
              </Button>
            ) : (
              <Button
                type="button"
                variant="soft"
                color="gray"
                onClick={() => startTransition(dismissAction(question.id))}
              >
                Dismiss
              </Button>
            )
          }
        />
        {!closed && dismissFailed.has(question.id) ? (
          <Callout.Root color="red" role="alert" size="1" mt="3">
            <Callout.Text>{DISMISS_FAILED_TEXT}</Callout.Text>
          </Callout.Root>
        ) : null}
      </>
    );
  }

  return (
    <Flex direction="column" height="100%" minHeight="0">
      <ChatHeader
        name={name}
        letter={letter}
        href={null}
        back={{ href: inboxPath, label: "Back to inbox" }}
        caption={tenantName ?? undefined}
        aside={
          current && !current.closed ? (
            <Text size="2" color="gray" wrap="nowrap" asChild>
              <time dateTime={current.question.created_at}>
                {waitingText(current.question.created_at, now)}
              </time>
            </Text>
          ) : null
        }
      />
      <Box flexGrow="1" minHeight="0" style={{ overflowY: "auto", overflowX: "hidden" }}>
        <Flex direction="column" gap="2" p="4">
          <MessageList>
            {shownMessages.map((message) => (
              <MessageBubble
                key={message.key}
                role={message.role}
                content={message.content}
                viewer="host"
                status={statusText(message.status, "host")}
                action={
                  message.status === "failed" ? (
                    <RetryButton onRetry={() => retry(message)} />
                  ) : null
                }
                highlight={
                  message.id !== null && message.id === waitingId ? NEEDS_ANSWER_TEXT : undefined
                }
              />
            ))}
          </MessageList>
          <div ref={endRef} />
        </Flex>
      </Box>
      {/* The full form is tall: it scrolls on its own, so the thread always keeps some room. */}
      <Box
        p="3"
        flexShrink="0"
        maxHeight="60%"
        style={{ borderTop: "1px solid var(--gray-a5)", overflowY: "auto" }}
      >
        {current ? (
          answerArea(current)
        ) : (
          <MessageComposer
            draft={draft}
            onDraftChange={setDraft}
            onSubmit={submit}
            placeholder="Write to the guest"
            notice={notice}
          />
        )}
      </Box>
    </Flex>
  );
}
