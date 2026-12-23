"use client";

import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Flex,
  Heading,
  Separator,
  Text,
} from "@radix-ui/themes";
import { unstable_rethrow, useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { capture } from "@/lib/analytics";
import type { FormState } from "@/lib/form-state";
import type { InboxContextMessage, InboxQuestion } from "@/lib/inbox";
import { closedQuestionNote, mergeInboxCards, type InboxCard } from "@/lib/inbox-live";
import { subscribeToQuestionChanges } from "@/lib/open-questions-subscription";
import { plainText } from "@/lib/plain-text";
import { createClient } from "@/lib/supabase/client";
import { waitingText } from "@/lib/waiting-text";
import { answerQuestionAction, dismissQuestionAction } from "@/app/dashboard/inbox/actions";
import { AnswerForm } from "@/app/dashboard/inbox/answer-form";

const WAITING_TEXT_REFRESH_MS = 60_000;

const EMPTY_INBOX_TEXT = "No open questions.";
const DELETED_UNIT_TEXT = "Deleted unit";
const DISMISS_FAILED_TEXT = "Could not dismiss the question. Try again.";

const ROLE_LABELS: Record<string, string> = {
  guest: "Guest",
  assistant: "Assistant",
  host: "You",
};

function formatCreatedAt(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(value));
}

// The conversation as chat bubbles: the guest on the left, the assistant and the host on the
// right, Markdown stripped. The guest's last message is the one waiting for the host.
function ContextThread({ messages }: { messages: InboxContextMessage[] }) {
  const lastGuest = messages.map((message) => message.role).lastIndexOf("guest");
  return (
    <Flex direction="column" gap="2">
      {messages.map((message, index) => {
        const fromGuest = message.role === "guest";
        const waiting = index === lastGuest;
        return (
          <Flex
            key={`${message.created_at}-${message.role}-${message.content.slice(0, 20)}`}
            direction="column"
            align={fromGuest ? "start" : "end"}
            gap="1"
          >
            <Flex align="center" gap="2">
              <Text size="1" color="gray">
                {ROLE_LABELS[message.role] ?? message.role}
              </Text>
              {waiting ? (
                <Badge color="amber" size="1">
                  Needs your answer
                </Badge>
              ) : null}
            </Flex>
            <Box
              px="3"
              py="2"
              maxWidth="85%"
              style={{
                borderRadius: "var(--radius-4)",
                background: fromGuest ? "var(--gray-a3)" : "var(--accent-a3)",
                outline: waiting ? "2px solid var(--amber-a7)" : undefined,
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
              }}
            >
              <Text size="2">{plainText(message.content)}</Text>
            </Box>
          </Flex>
        );
      })}
    </Flex>
  );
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

// The live inbox list (issues #51 and #66, D9). The server page loads the open questions; this
// list keeps them live without writing anything: Realtime is an external system, and a refresh
// re-runs the server page, so inbox_questions reads the list again under RLS. No refresh on the
// first join (the page was just rendered); a rejoin refreshes to catch missed changes. When a
// teammate answers or dismisses a question while this host holds a draft in its card, the card
// stays, closed, with a note and the draft, until the host removes it. A card this tab answered
// or dismissed just leaves. A failed Dismiss reopens the card (draft protection included) and says so.
export function InboxLiveRefresh({
  questions,
  showTenantName,
  loadedAt,
}: {
  questions: InboxQuestion[];
  showTenantName: boolean;
  // The server's clock at render: the first waiting texts match on server and browser.
  loadedAt: string;
}) {
  const router = useRouter();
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

  // Adjust state while rendering: merge each refreshed server list into the shown cards.
  if (questions !== lastQuestions) {
    setLastQuestions(questions);
    setCards(mergeInboxCards(cards, questions, (id) => drafts.has(id) && !closedHere.has(id)));
  }

  useEffect(
    () =>
      subscribeToQuestionChanges(
        createClient(),
        "unanswered_question:inbox",
        (change) => {
          if (change?.status && change.status !== "open") {
            const { id, status } = change;
            setClosedStatus((prev) => ({ ...prev, [id]: status }));
          }
          router.refresh();
        },
        { skipFirstJoin: true },
      ),
    [router],
  );

  // The page stays open for hours: keep the waiting texts current.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), WAITING_TEXT_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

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

  if (cards.length === 0) {
    return (
      <Text as="p" color="gray">
        {EMPTY_INBOX_TEXT}
      </Text>
    );
  }

  return (
    <Flex direction="column" gap="4">
      {cards.map(({ question, closed }) => (
        <Card key={question.id} size="3" asChild>
          <article>
            {showTenantName ? (
              <Text as="p" size="1" color="gray" weight="medium">
                {question.tenant_name}
              </Text>
            ) : null}
            <Flex justify="between" align="baseline" gap="3" wrap="wrap">
              <Heading as="h2" size="4">
                {question.unit_name ?? DELETED_UNIT_TEXT}
              </Heading>
              <Text as="p" size="2" color="gray">
                <time dateTime={question.created_at}>
                  {formatCreatedAt(question.created_at)} UTC
                </time>
                {closed ? null : (
                  <>
                    {", "}
                    <span>{waitingText(question.created_at, now)}</span>
                  </>
                )}
              </Text>
            </Flex>
            {closed ? (
              <Callout.Root color="amber" role="status" size="1" my="2">
                <Callout.Text>{closedQuestionNote(closedStatus[question.id])}</Callout.Text>
              </Callout.Root>
            ) : null}
            <Box mt="3">
              <ContextThread
                messages={
                  question.context.length > 0
                    ? question.context
                    : [
                        {
                          role: "guest",
                          content: question.guest_message,
                          created_at: question.created_at,
                        },
                      ]
                }
              />
            </Box>
            <Separator size="4" my="3" />
            <AnswerForm
              action={answerAction(question)}
              question={question.guest_message || question.question}
              unit={
                question.property_unit_id && question.unit_name
                  ? { id: question.property_unit_id, name: question.unit_name }
                  : null
              }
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
          </article>
        </Card>
      ))}
    </Flex>
  );
}
