import type { SupabaseClient } from "@supabase/supabase-js";
import { isAuthError } from "@/lib/auth-errors";
import type { DbError } from "@/lib/db-errors";
import type { AnswerValue } from "@/lib/inbox-form";
import { failOnDbError } from "@/lib/supabase/db-failure";

// The host inbox of unanswered questions (issue #51, D9). Every call runs as the logged-in user;
// RLS and the security invoker functions decide the tenant, so nothing here filters by tenant.

export type InboxContextMessage = { role: string; content: string; created_at: string };

export type InboxQuestion = {
  id: string;
  tenant_id: string;
  tenant_name: string;
  conversation_id: string;
  property_id: string;
  property_unit_id: string | null;
  unit_name: string | null;
  guest_message: string;
  question: string;
  created_at: string;
  context: InboxContextMessage[];
};

export async function loadInboxQuestions(supabase: SupabaseClient): Promise<InboxQuestion[]> {
  const { data, error, status } = await supabase.rpc("inbox_questions");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the inbox");
  }
  return (data ?? []) as InboxQuestion[];
}

type SavedFaq = { id: string; contentHash: string; updatedAt: string };

export type AnswerOutcome =
  | { status: "answered"; kb: SavedFaq | null }
  | { status: "already_answered" }
  | { status: "not_found" }
  | { status: "error"; error: DbError };

type AnswerResult = {
  status: "answered" | "already_answered";
  kb_document_id?: string | null;
  kb_content_hash?: string | null;
  kb_updated_at?: string | null;
};

// One transaction in the database: closes the question once, inserts the host message once per
// client message id and, when asked, saves one FAQ. 42501 means the question is not the caller's
// (or gone); an auth error signs the user out.
export async function answerQuestion(
  supabase: SupabaseClient,
  questionId: string,
  value: AnswerValue,
): Promise<AnswerOutcome> {
  const { data, error, status } = await supabase.rpc("answer_unanswered_question", {
    question_id: questionId,
    answer: value.answer,
    client_message_id: value.clientMessageId,
    save_to_kb: value.saveToKb,
    faq_title: value.faq?.title ?? null,
    faq_body: value.faq?.body ?? null,
    faq_unit_id: value.faq?.unitId ?? null,
    faq_secret: value.faq?.secret ?? false,
  });
  if (error) {
    if (isAuthError({ status, error })) {
      return failOnDbError({ status, error }, "Could not send the answer");
    }
    if (error.code === "42501") {
      return { status: "not_found" };
    }
    return { status: "error", error };
  }
  const result = data as AnswerResult;
  if (result.status === "already_answered") {
    return { status: "already_answered" };
  }
  const kb =
    result.kb_document_id && result.kb_content_hash && result.kb_updated_at
      ? {
          id: result.kb_document_id,
          contentHash: result.kb_content_hash,
          updatedAt: result.kb_updated_at,
        }
      : null;
  return { status: "answered", kb };
}

export type DismissOutcome = { status: "dismissed" } | { status: "already_closed" };

// Only an open question is dismissed; 0 rows means a teammate closed it first (or it is gone).
export async function dismissQuestion(
  supabase: SupabaseClient,
  questionId: string,
): Promise<DismissOutcome> {
  const { data, error, status } = await supabase
    .from("unanswered_question")
    .update({ status: "dismissed" })
    .eq("id", questionId)
    .eq("status", "open")
    .select("id");
  if (error) {
    return failOnDbError({ status, error }, "Could not dismiss the question");
  }
  return (data ?? []).length > 0 ? { status: "dismissed" } : { status: "already_closed" };
}
