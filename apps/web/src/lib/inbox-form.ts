import type { RawValues } from "@/lib/form-values";
import { isUuid } from "@/lib/uuid";

// Parsing of the inbox answer form and its texts (issue #51). Pure, so it is unit tested without
// a DOM. The question id comes from the page (bound to the action), never from the form; the FAQ
// scope is "property" or the conversation's unit, which the database checks again.

const ANSWER_FIELDS = [
  "answer",
  "client_message_id",
  "save_to_kb",
  "faq_title",
  "faq_body",
  "faq_scope",
  "faq_secret",
] as const;

export const MAX_ANSWER = 4000;
export const MAX_FAQ_TITLE = 200;
export const MAX_FAQ_BODY = 4000;
export const WHOLE_PROPERTY_SCOPE = "property";

export const ANSWERED_TEXT = "Answer sent.";
export const ANSWERED_SAVED_TEXT = "Answer sent and saved to the knowledge base.";
export const ALREADY_ANSWERED_TEXT = "A teammate already answered or dismissed this question.";
export const QUESTION_NOT_FOUND_TEXT = "This question no longer exists.";

export type AnswerValue = {
  answer: string;
  clientMessageId: string;
  saveToKb: boolean;
  faq: { title: string; body: string; unitId: string | null; secret: boolean } | null;
};

export type ParsedAnswer =
  | { ok: true; value: AnswerValue; values: RawValues }
  | { ok: false; error: string; values: RawValues };

function readValues(formData: FormData): RawValues {
  const values: RawValues = {};
  for (const field of ANSWER_FIELDS) {
    const raw = formData.get(field);
    values[field] = typeof raw === "string" ? raw : "";
  }
  return values;
}

export function parseAnswerForm(formData: FormData): ParsedAnswer {
  const values = readValues(formData);
  const fail = (error: string): ParsedAnswer => ({ ok: false, error, values });

  const answer = values.answer.trim();
  if (answer.length < 1 || answer.length > MAX_ANSWER) {
    return fail(`Enter an answer of 1 to ${MAX_ANSWER} characters.`);
  }
  const clientMessageId = values.client_message_id;
  if (!isUuid(clientMessageId)) {
    return fail("The form is out of date. Reload the page and try again.");
  }
  const saveToKb = values.save_to_kb === "on";
  if (!saveToKb) {
    return { ok: true, value: { answer, clientMessageId, saveToKb, faq: null }, values };
  }

  const title = values.faq_title.trim();
  if (title.length < 1 || title.length > MAX_FAQ_TITLE) {
    return fail(`Enter an FAQ question of 1 to ${MAX_FAQ_TITLE} characters.`);
  }
  const body = values.faq_body.trim();
  if (body.length < 1 || body.length > MAX_FAQ_BODY) {
    return fail(`Enter an FAQ answer of 1 to ${MAX_FAQ_BODY} characters.`);
  }
  const scope = values.faq_scope;
  if (scope !== WHOLE_PROPERTY_SCOPE && !isUuid(scope)) {
    return fail("Pick where the FAQ applies.");
  }
  const unitId = scope === WHOLE_PROPERTY_SCOPE ? null : scope;
  const secret = values.faq_secret === "on";
  return {
    ok: true,
    value: { answer, clientMessageId, saveToKb, faq: { title, body, unitId, secret } },
    values,
  };
}

// The FAQ question field starts as the agent's question, cut to the title limit.
export function faqTitlePrefill(question: string): string {
  return question.trim().slice(0, MAX_FAQ_TITLE);
}
