"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { dbErrorText } from "@/lib/db-errors";
import { nextFormState, type FormState } from "@/lib/form-state";
import { answerQuestion, dismissQuestion } from "@/lib/inbox";
import {
  ALREADY_ANSWERED_TEXT,
  ANSWERED_SAVED_TEXT,
  ANSWERED_TEXT,
  QUESTION_NOT_FOUND_TEXT,
  parseAnswerForm,
} from "@/lib/inbox-form";
import { notifyKbChanged } from "@/lib/kb-events";
import { inboxPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// The host answers an open question in the guest's conversation (issue #51, D9). The database
// does it in one transaction; a saved FAQ is then embedded through kb/changed (a lost event is
// covered by the agent's hourly kb sweeper). A host message never triggers an agent run, so no
// guest message event is sent. Revalidating the inbox as a layout covers its conversation pages.
export async function answerQuestionAction(
  questionId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(questionId)) {
    notFound();
  }
  const parsed = parseAnswerForm(formData);
  if (!parsed.ok) {
    return nextFormState(prev, { status: "error", message: parsed.error, values: parsed.values });
  }

  const supabase = await createClient();
  const result = await answerQuestion(supabase, questionId, parsed.value);
  switch (result.status) {
    case "answered":
      if (result.kb) {
        await notifyKbChanged(result.kb);
      }
      revalidatePath(inboxPath, "layout");
      return nextFormState(prev, {
        status: "saved",
        message: result.kb ? ANSWERED_SAVED_TEXT : ANSWERED_TEXT,
        values: parsed.values,
      });
    case "already_answered":
      revalidatePath(inboxPath, "layout");
      return nextFormState(prev, {
        status: "error",
        message: ALREADY_ANSWERED_TEXT,
        values: parsed.values,
      });
    case "not_found":
      return nextFormState(prev, {
        status: "not_found",
        message: QUESTION_NOT_FOUND_TEXT,
        values: parsed.values,
      });
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: dbErrorText(result.error),
        values: parsed.values,
      });
  }
}

// Closes a question without an answer. Already closed (by a teammate) just refreshes the inbox.
export async function dismissQuestionAction(questionId: string): Promise<void> {
  if (!isUuid(questionId)) {
    notFound();
  }
  const supabase = await createClient();
  await dismissQuestion(supabase, questionId);
  revalidatePath(inboxPath, "layout");
}
