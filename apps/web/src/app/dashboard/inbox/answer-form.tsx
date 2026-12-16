"use client";

import { useActionState, useState } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import {
  faqTitlePrefill,
  MAX_ANSWER,
  MAX_FAQ_BODY,
  MAX_FAQ_TITLE,
  WHOLE_PROPERTY_SCOPE,
} from "@/lib/inbox-form";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

// The answer to one open question. The client message id is made once per form and kept across
// error retries, so a double submit reuses it and the database stores one host message. Every
// field is controlled, so an error keeps the input. The FAQ answer mirrors the answer until the
// host edits it. onDraftChange reports whether the answer holds text, so the live list keeps the
// card when a teammate closes the question (issue #66). A closed card keeps every field visible
// and editable, so the draft can be copied, but can no longer send.
export function AnswerForm({
  action,
  question,
  unit,
  onDraftChange,
  closed = false,
}: {
  action: Action;
  question: string;
  unit: { id: string; name: string } | null;
  onDraftChange?: (hasDraft: boolean) => void;
  closed?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const [clientMessageId] = useState(() => crypto.randomUUID());
  const [answer, setAnswer] = useState("");
  const [saveToKb, setSaveToKb] = useState(true);
  const [faqTitle, setFaqTitle] = useState(() => faqTitlePrefill(question));
  const [editedFaqBody, setEditedFaqBody] = useState<string | null>(null);
  const [scope, setScope] = useState(WHOLE_PROPERTY_SCOPE);
  const faqBody = editedFaqBody ?? answer;

  return (
    <form action={formAction}>
      <input type="hidden" name="client_message_id" value={clientMessageId} />
      <p>
        <label>
          Answer{" "}
          <textarea
            name="answer"
            required
            maxLength={MAX_ANSWER}
            value={answer}
            onChange={(event) => {
              setAnswer(event.target.value);
              onDraftChange?.(event.target.value.trim() !== "");
            }}
          />
        </label>
      </p>
      <p>
        <label>
          <input
            type="checkbox"
            name="save_to_kb"
            checked={saveToKb}
            onChange={(event) => setSaveToKb(event.target.checked)}
          />{" "}
          Save to knowledge base
        </label>
      </p>
      {saveToKb ? (
        <fieldset>
          <legend>FAQ</legend>
          <p>
            <label>
              Question{" "}
              <input
                name="faq_title"
                required
                maxLength={MAX_FAQ_TITLE}
                value={faqTitle}
                onChange={(event) => setFaqTitle(event.target.value)}
              />
            </label>
          </p>
          <p>
            <label>
              Answer{" "}
              <textarea
                name="faq_body"
                required
                maxLength={MAX_FAQ_BODY}
                value={faqBody}
                onChange={(event) => setEditedFaqBody(event.target.value)}
              />
            </label>
          </p>
          <p>
            <label>
              Applies to{" "}
              <select
                name="faq_scope"
                value={scope}
                onChange={(event) => setScope(event.target.value)}
              >
                <option value={WHOLE_PROPERTY_SCOPE}>Whole property</option>
                {unit ? <option value={unit.id}>{unit.name}</option> : null}
              </select>
            </label>
          </p>
        </fieldset>
      ) : null}
      <button type="submit" disabled={pending || closed}>
        Send answer
      </button>
      <FormMessage state={state} />
    </form>
  );
}
