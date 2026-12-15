import { redirect } from "next/navigation";
import { loadInboxQuestions, type InboxContextMessage } from "@/lib/inbox";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, inboxPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { answerQuestionAction, dismissQuestionAction } from "@/app/dashboard/inbox/actions";
import { AnswerForm } from "@/app/dashboard/inbox/answer-form";
import { InboxLiveRefresh } from "@/app/dashboard/inbox/inbox-live-refresh";

const EMPTY_INBOX_TEXT = "No open questions.";
const DELETED_UNIT_TEXT = "Deleted unit";

const ROLE_LABELS: Record<string, string> = {
  guest: "Guest",
  assistant: "Assistant",
  host: "Host",
};

function formatCreatedAt(value: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(value));
}

function ContextList({ messages }: { messages: InboxContextMessage[] }) {
  return (
    <ol>
      {messages.map((message) => (
        <li key={`${message.created_at}-${message.role}-${message.content.slice(0, 20)}`}>
          <strong>{ROLE_LABELS[message.role] ?? message.role}</strong>: {message.content}
        </li>
      ))}
    </ol>
  );
}

// The open questions the agent handed to the hosts of the caller's tenants (issue #51, D9),
// newest first. RLS decides which questions come back.
export default async function InboxPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${inboxPath}`);
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }

  const questions = await loadInboxQuestions(supabase);

  return (
    <main>
      <h1>Inbox</h1>
      <InboxLiveRefresh />
      {questions.length === 0 ? <p>{EMPTY_INBOX_TEXT}</p> : null}
      {questions.map((question) => (
        <article key={question.id}>
          {tenants.length > 1 ? <p>{question.tenant_name}</p> : null}
          <h2>{question.unit_name ?? DELETED_UNIT_TEXT}</h2>
          <p>
            <time dateTime={question.created_at}>{formatCreatedAt(question.created_at)} UTC</time>
          </p>
          <p>
            Guest asked: <q>{question.guest_message}</q>
          </p>
          <p>
            Question for you: <q>{question.question}</q>
          </p>
          <details>
            <summary>Conversation</summary>
            <ContextList messages={question.context} />
          </details>
          <AnswerForm
            action={answerQuestionAction.bind(null, question.id)}
            question={question.question}
            unit={
              question.property_unit_id && question.unit_name
                ? { id: question.property_unit_id, name: question.unit_name }
                : null
            }
          />
          <form action={dismissQuestionAction.bind(null, question.id)}>
            <button type="submit">Dismiss</button>
          </form>
        </article>
      ))}
    </main>
  );
}
