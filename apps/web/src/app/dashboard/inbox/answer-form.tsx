"use client";

import {
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Flex,
  Text,
  TextArea,
  TextField,
} from "@radix-ui/themes";
import { useActionState, useState } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import {
  faqTitlePrefill,
  MAX_ANSWER,
  MAX_FAQ_BODY,
  MAX_FAQ_TITLE,
  WHOLE_PROPERTY_SCOPE,
} from "@/lib/inbox-form";
import { looksLikeCodes, TICKED_SHARED_NOTICE, wholePropertyCodesWarning } from "@/lib/kb-warnings";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

// The answer to one open question. The client message id is made once per form and kept across
// error retries, so a double submit reuses it and the database stores one host message. Every
// field is controlled, so an error keeps the input. The FAQ answer mirrors the answer until the
// host edits it. onDraftChange reports whether the answer holds text, so the live list keeps the
// card when a teammate closes the question (issue #66). A closed card keeps every field visible
// and editable, so the draft can be copied, but can no longer send. The FAQ applies to the
// conversation's unit by default (issue #167), and its "Contains codes or passwords" box is ticked
// while the FAQ answer looks like codes and the FAQ applies to the unit, so a unit's code never
// lands unticked in a whole-property FAQ by default; a shared front door code is never pre-ticked
// on a whole-property FAQ. Once the host clicks the box, their choice wins. An unticked
// whole-property FAQ whose answer looks like codes warns that every unit's guests get it, without
// blocking the send (issue #175); a ticked one shows only the never-sent notice.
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
  const [scope, setScope] = useState(() => unit?.id ?? WHOLE_PROPERTY_SCOPE);
  const [secretChoice, setSecretChoice] = useState<boolean | null>(null);
  const faqBody = editedFaqBody ?? answer;
  const secret =
    secretChoice ?? (scope !== WHOLE_PROPERTY_SCOPE && looksLikeCodes(faqBody, unit ? [unit] : []));

  return (
    <form action={formAction}>
      <input type="hidden" name="client_message_id" value={clientMessageId} />
      <Flex direction="column" gap="3">
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Answer
            <TextArea
              name="answer"
              required
              maxLength={MAX_ANSWER}
              value={answer}
              onChange={(event) => {
                setAnswer(event.target.value);
                onDraftChange?.(event.target.value.trim() !== "");
              }}
            />
          </Flex>
        </Text>
        <Text as="label" size="2">
          <Flex gap="2" align="center">
            <Checkbox
              name="save_to_kb"
              checked={saveToKb}
              onCheckedChange={(checked) => setSaveToKb(checked === true)}
            />
            Save to knowledge base
          </Flex>
        </Text>
        {saveToKb ? (
          <Card variant="surface" asChild>
            <fieldset>
              <legend>
                <Text weight="bold" size="2">
                  FAQ
                </Text>
              </legend>
              <Flex direction="column" gap="3">
                <Text as="label" size="2" weight="medium">
                  <Flex direction="column" gap="1">
                    Question
                    <TextField.Root
                      name="faq_title"
                      required
                      maxLength={MAX_FAQ_TITLE}
                      value={faqTitle}
                      onChange={(event) => setFaqTitle(event.target.value)}
                    />
                  </Flex>
                </Text>
                <Text as="label" size="2" weight="medium">
                  <Flex direction="column" gap="1">
                    Answer
                    <TextArea
                      name="faq_body"
                      required
                      maxLength={MAX_FAQ_BODY}
                      value={faqBody}
                      onChange={(event) => setEditedFaqBody(event.target.value)}
                    />
                  </Flex>
                </Text>
                <FormSelect
                  label="Applies to"
                  name="faq_scope"
                  value={scope}
                  onValueChange={setScope}
                  options={[
                    { value: WHOLE_PROPERTY_SCOPE, label: "Whole property" },
                    ...(unit ? [{ value: unit.id, label: unit.name }] : []),
                  ]}
                />
                <Text as="label" size="2">
                  <Flex gap="2" align="start">
                    <Checkbox
                      name="faq_secret"
                      checked={secret}
                      onCheckedChange={(checked) => setSecretChoice(checked === true)}
                    />
                    <span>
                      Contains codes or passwords (only this unit&apos;s guests get them; a
                      whole-property entry with this ticked is never sent)
                    </span>
                  </Flex>
                </Text>
                {unit &&
                scope === WHOLE_PROPERTY_SCOPE &&
                !secret &&
                looksLikeCodes(faqBody, [unit]) ? (
                  <Callout.Root color="amber" role="status" size="1">
                    <Callout.Text>{wholePropertyCodesWarning(unit.name)}</Callout.Text>
                  </Callout.Root>
                ) : null}
                {scope === WHOLE_PROPERTY_SCOPE && secret ? (
                  <Callout.Root color="gray" role="status" size="1">
                    <Callout.Text>{TICKED_SHARED_NOTICE}</Callout.Text>
                  </Callout.Root>
                ) : null}
              </Flex>
            </fieldset>
          </Card>
        ) : null}
        <Box>
          <Button type="submit" disabled={pending || closed}>
            Send answer
          </Button>
        </Box>
        <FormMessage state={state} />
      </Flex>
    </form>
  );
}
