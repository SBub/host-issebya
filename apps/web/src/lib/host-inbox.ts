import type { MessageRow } from "@/lib/chat-thread";
import {
  avatarLetter,
  lastMessageOf,
  previewText,
  type ChatRow,
  type LastMessage,
} from "@/lib/guest-chats";

// The host's two-pane inbox (/dashboard/inbox): one row per guest conversation of the caller's
// tenants, the waiting ones first. Pure, so it is unit tested without a database.

export const NEEDS_ANSWER_TEXT = "Needs your answer";

export const NO_QUESTION_TEXT =
  "No question is waiting. The assistant is handling this conversation.";

const DELETED_UNIT_TEXT = "Deleted unit";

// The conversation list query: each conversation with its unit's name, its last message and its
// open questions embedded (the loader filters, orders and limits the embedded rows).
export const HOST_INBOX_SELECT =
  "id, tenant_id, property_unit_id, created_at, property_unit(name), message(role, content, created_at), unanswered_question(id, message_id, question, created_at)";

export type InboxQuestion = {
  id: string;
  message_id: string;
  question: string;
  created_at: string;
};

export type HostInboxConversation = {
  id: string;
  tenant_id: string;
  property_unit_id: string | null;
  created_at: string;
  property_unit: { name: string } | null;
  message: LastMessage[] | null;
  unanswered_question: InboxQuestion[] | null;
};

export type InboxConversation = ChatRow & {
  unit: { id: string; name: string } | null;
  // Open ones only, the oldest first.
  questions: InboxQuestion[];
};

function byTimeThenId(
  a: { id: string; at: string },
  b: { id: string; at: string },
  direction: 1 | -1,
): number {
  const byTime = (Date.parse(a.at) - Date.parse(b.at)) * direction;
  return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
}

// Conversations with an open question first, by their oldest open question (the longest wait on
// top), then the rest by last activity, newest first. tenantNames holds the caller's tenants; the
// tenant is named only when there is more than one.
export function inboxConversations(
  conversations: HostInboxConversation[],
  tenantNames: ReadonlyMap<string, string>,
): InboxConversation[] {
  const rows = conversations.map((conversation): InboxConversation => {
    const unit =
      conversation.property_unit_id && conversation.property_unit
        ? { id: conversation.property_unit_id, name: conversation.property_unit.name }
        : null;
    const questions = [...(conversation.unanswered_question ?? [])].sort((a, b) =>
      byTimeThenId({ id: a.id, at: a.created_at }, { id: b.id, at: b.created_at }, 1),
    );
    const last = lastMessageOf(conversation.message);
    const name = unit?.name ?? DELETED_UNIT_TEXT;
    return {
      id: conversation.id,
      name,
      letter: avatarLetter(name),
      lastAt: last?.created_at ?? conversation.created_at,
      preview: previewText(last, "host"),
      badge: questions.length > 0 ? NEEDS_ANSWER_TEXT : undefined,
      caption: tenantNames.size > 1 ? tenantNames.get(conversation.tenant_id) : undefined,
      unit,
      questions,
    };
  });
  return rows.sort((a, b) => {
    const waitingA = a.questions.at(0);
    const waitingB = b.questions.at(0);
    if (waitingA && waitingB) {
      return byTimeThenId(
        { id: a.id, at: waitingA.created_at },
        { id: b.id, at: waitingB.created_at },
        1,
      );
    }
    if (waitingA) return -1;
    if (waitingB) return 1;
    return byTimeThenId({ id: a.id, at: a.lastAt }, { id: b.id, at: b.lastAt }, -1);
  });
}

// The message that waits for the host: the question's own, or the newest message sent to the host
// since (on Free, later messages attach to the open item). The messages come oldest first.
export function waitingMessageId(
  messages: MessageRow[],
  question: Pick<InboxQuestion, "message_id">,
): string {
  const asked = messages.findIndex((message) => message.id === question.message_id);
  if (asked === -1) return question.message_id;
  const attached = messages
    .slice(asked)
    .findLast((message) => message.role === "guest" && message.to_host);
  return attached?.id ?? question.message_id;
}
