"use client";

import {
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Flex,
  Heading,
  Text,
  TextArea,
  TextField,
} from "@radix-ui/themes";
import { useActionState, useState } from "react";
import { capture } from "@/lib/analytics";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import {
  codeLines,
  DELETE_ANYWAY_QUESTION,
  DELETE_ORIGINAL_NOTICE,
  DROPPED_LINES_NOTICE,
  droppedLines,
  linesMissingFrom,
  looksLikeCodes,
  mixedUnitCodesWarning,
  otherUnitsWarning,
  SECRET_CHECKBOX_HINT,
  SECRET_CHECKBOX_LABEL,
  SPLIT_ENTRY_WARNING,
  splitEntryUnits,
  TICKED_SHARED_NOTICE,
  unitDraftBody,
  UNSAVED_CODES_NOTICE,
} from "@/lib/kb-warnings";
import { CheckboxField } from "@/app/dashboard/checkbox-field";
import { ConfirmDeleteDialog } from "@/app/dashboard/confirm-delete-dialog";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

type Unit = { id: string; name: string };

interface SplitDraft {
  unit: Unit;
  title: string;
  body: string;
}

interface SplitResult {
  drafts: SplitDraft[];
  dropped: string[];
  // The code-like lines or sentences of the body at split time (codeLines).
  codes: string[];
}

interface SplitState extends SplitResult {
  round: number;
  // The unit ids of the drafts saved in this split; a failed save adds none.
  saved: string[];
  // The bodies of the drafts saved in this split, checked for the original's code lines before
  // the original is deleted.
  savedBodies: string[];
}

export function KbForm({
  action,
  initial,
  initialUpdatedAt,
  units,
  submitLabel,
  splitAction,
  deleteAction,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  units: Unit[];
  submitLabel: string;
  // Saves one split draft without leaving the page; without it there is no Split button.
  splitAction?: Action;
  // Deletes the entry (edit page, owners only). It renders the edit page's Delete entry button,
  // hidden while a split has unsaved drafts, and the Delete original entry offer after a split.
  deleteAction?: () => Promise<void>;
}) {
  const [state, formAction, pending] = useActionState(savingAction, INITIAL_FORM_STATE);
  const [split, setSplit] = useState<SplitState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const view = formView(state, initial, initialUpdatedAt);
  // The edit page always passes initialUpdatedAt, so this is a new entry not yet submitted.
  const prefillSecret = initialUpdatedAt === undefined && state.values === undefined;
  // A new entry that saved without leaving the page (a split draft): a second click would
  // create it twice.
  const created = initialUpdatedAt === undefined && state.status === "saved";

  // Counts a save that stays on the page: an update, or a split draft (each draft is a KbForm of its
  // own). A create from the new-entry page redirects and is counted by the property page.
  async function savingAction(prev: FormState, formData: FormData): Promise<FormState> {
    const next = await action(prev, formData);
    if (next.status === "saved") {
      capture("kb_entry_saved");
    }
    return next;
  }

  // Only reachable while no split has drafts on screen (the Split button is hidden otherwise), so
  // nothing saved is ever reset and shown as unsaved again.
  function startSplit({ drafts, dropped, codes }: SplitResult): void {
    setSplit((current) => ({
      round: (current?.round ?? 0) + 1,
      drafts,
      dropped,
      codes,
      saved: [],
      savedBodies: [],
    }));
  }

  function saveDraftFor(unitId: string): Action {
    return async (prev, formData) => {
      if (!splitAction) {
        return prev;
      }
      const next = await splitAction(prev, formData);
      if (next.status === "saved") {
        const body = String(formData.get("body") ?? "");
        setSplit(
          (current) =>
            current && {
              ...current,
              saved: current.saved.includes(unitId) ? current.saved : [...current.saved, unitId],
              savedBodies: [...current.savedBodies, body],
            },
        );
      }
      return next;
    };
  }

  // Removes an unsaved draft from the split; nothing stored is deleted.
  function discardDraft(unitId: string): void {
    setSplit(
      (current) =>
        current && {
          ...current,
          drafts: current.drafts.filter((draft) => draft.unit.id !== unitId),
        },
    );
  }

  const unsaved = split
    ? split.drafts.filter((draft) => !split.saved.includes(draft.unit.id)).length
    : 0;

  // Only a saved whole-property entry (the edit page) has an original left to delete, and only
  // once at least one draft is saved and none is unsaved: deleting redirects, which would lose
  // the unsaved drafts, and discarding every draft must never offer to delete the only copy.
  // Saved drafts start without codes and a discarded draft drops its unit, so before deleting,
  // every code line of the original (at split time and as stored) missing from every saved draft
  // body is listed and the host confirms (issue #185).
  const offerDelete =
    split !== null &&
    split.saved.length > 0 &&
    unsaved === 0 &&
    initialUpdatedAt !== undefined &&
    (initial.applies_to ?? "") === "";
  const missing =
    offerDelete && split !== null
      ? linesMissingFrom(
          [...split.codes, ...codeLines(initial.body ?? "", units)],
          split.savedBodies,
        )
      : [];

  return (
    <>
      <form key={view.key} action={formAction}>
        {view.updatedAt !== undefined ? (
          <input type="hidden" name="loaded_updated_at" value={view.updatedAt} />
        ) : null}
        <Flex direction="column" gap="3">
          <KbFields
            values={view.values}
            units={units}
            prefillSecret={prefillSecret}
            onSplit={
              splitAction && (split === null || split.drafts.length === 0) ? startSplit : undefined
            }
          />
          <Flex justify="between" align="center" gap="3" wrap="wrap">
            <Button type="submit" disabled={pending || created}>
              {submitLabel}
            </Button>
            {deleteAction && initialUpdatedAt !== undefined && unsaved === 0 && !offerDelete ? (
              <ConfirmDeleteDialog
                triggerLabel="Delete entry"
                title="Delete this entry?"
                description="The assistant stops using it to answer guests. This cannot be undone."
                confirmLabel="Yes, delete this entry"
                action={deleteAction}
              />
            ) : null}
          </Flex>
          <FormMessage state={view.shown} />
        </Flex>
      </form>
      {offerDelete ? (
        <Flex direction="column" gap="3" mt="4">
          <Callout.Root color="amber" role="status" size="1">
            <Callout.Text>{DELETE_ORIGINAL_NOTICE}</Callout.Text>
          </Callout.Root>
          {deleteAction && missing.length === 0 ? (
            <form action={deleteAction}>
              <Button type="submit" color="red">
                Delete original entry
              </Button>
            </form>
          ) : null}
          {deleteAction && missing.length > 0 && !confirmDelete ? (
            <Box>
              <Button type="button" color="red" onClick={() => setConfirmDelete(true)}>
                Delete original entry
              </Button>
            </Box>
          ) : null}
          {deleteAction && missing.length > 0 && confirmDelete ? (
            <>
              <Callout.Root color="amber" role="status" size="1">
                <Callout.Text>{UNSAVED_CODES_NOTICE}</Callout.Text>
              </Callout.Root>
              <Card variant="surface">
                <ul>
                  {missing.map((line, index) => (
                    <li key={index}>
                      <Text size="2">{line}</Text>
                    </li>
                  ))}
                </ul>
              </Card>
              <Text as="p" weight="medium">
                {DELETE_ANYWAY_QUESTION}
              </Text>
              <Flex gap="2" wrap="wrap">
                <form action={deleteAction}>
                  <Button type="submit" color="red">
                    Delete anyway
                  </Button>
                </form>
                <Button
                  type="button"
                  variant="soft"
                  color="gray"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </Button>
              </Flex>
            </>
          ) : null}
        </Flex>
      ) : null}
      {split && splitAction ? (
        <Box asChild mt="5">
          <section aria-labelledby="split-heading">
            <Heading as="h2" id="split-heading" size="4" mb="3">
              New unit entries
            </Heading>
            {split.dropped.length > 0 ? (
              <Flex direction="column" gap="2" mb="3">
                <Callout.Root color="amber" role="status" size="1">
                  <Callout.Text>{DROPPED_LINES_NOTICE}</Callout.Text>
                </Callout.Root>
                <Card variant="surface">
                  <ul>
                    {split.dropped.map((line, index) => (
                      <li key={index}>
                        <Text size="2">{line}</Text>
                      </li>
                    ))}
                  </ul>
                </Card>
              </Flex>
            ) : null}
            {split.drafts.map((draft) => (
              <Card key={`${split.round}:${draft.unit.id}`} size="2" mb="3">
                <KbForm
                  action={saveDraftFor(draft.unit.id)}
                  initial={{
                    title: `${draft.title} (${draft.unit.name})`,
                    body: draft.body,
                    applies_to: draft.unit.id,
                    secret: "on",
                  }}
                  units={units}
                  submitLabel={`Create entry for ${draft.unit.name}`}
                />
                {split.saved.includes(draft.unit.id) ? null : (
                  <Button
                    type="button"
                    variant="soft"
                    color="gray"
                    mt="3"
                    onClick={() => discardDraft(draft.unit.id)}
                  >
                    Discard this draft
                  </Button>
                )}
              </Card>
            ))}
          </section>
        </Box>
      ) : null}
    </>
  );
}

// The text inputs stay uncontrolled; title, body and applies_to are mirrored only for the live
// warnings and the split drafts. Each split draft starts with only the non-code lines or sentences
// containing its unit's full name and no other unit's (unitDraftBody); codes are never copied, and
// every line copied into no draft (droppedLines) is listed above the drafts (issues #175, #180).
// The Split button is hidden (no onSplit) while a split has drafts on screen, saved or not, so a
// second click never shows saved drafts as unsaved again; once every draft is discarded the host
// may split again. The split also carries the body's code lines (codeLines), which the delete
// confirm checks against the saved drafts (issue #185).
// The secret checkbox is controlled: it shows the stored or
// submitted value; only on a new entry not yet submitted (prefillSecret) that applies to a unit is
// it also ticked while the body looks like it holds codes, so a shared front door code is never
// hidden from every guest by default. Once the host clicks it, their choice wins. This sits inside
// the keyed form, so a remount with newer values resets the mirror and the choice too.
function KbFields({
  values,
  units,
  prefillSecret,
  onSplit,
}: {
  values: RawValues;
  units: Unit[];
  prefillSecret: boolean;
  onSplit?: (split: SplitResult) => void;
}) {
  const [title, setTitle] = useState(values.title ?? "");
  const [body, setBody] = useState(values.body ?? "");
  const [appliesTo, setAppliesTo] = useState(values.applies_to ?? "");
  const [secretChoice, setSecretChoice] = useState<boolean | null>(null);
  const splitUnits = splitEntryUnits({ body, appliesTo, units });
  const warning =
    splitUnits.length > 0
      ? null
      : (mixedUnitCodesWarning({ body, appliesTo, units }) ??
        otherUnitsWarning({ body, appliesTo, units }));
  const secret =
    secretChoice ??
    (values.secret === "on" || (prefillSecret && appliesTo !== "" && looksLikeCodes(body, units)));

  return (
    <>
      <Text as="label" size="2" weight="medium">
        <Flex direction="column" gap="1">
          Title
          <TextField.Root
            name="title"
            required
            maxLength={200}
            defaultValue={values.title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Flex>
      </Text>
      <Text as="label" size="2" weight="medium">
        <Flex direction="column" gap="1">
          Text
          <TextArea
            name="body"
            required
            maxLength={20000}
            rows={6}
            resize="vertical"
            defaultValue={values.body}
            onChange={(event) => setBody(event.target.value)}
          />
        </Flex>
      </Text>
      <FormSelect
        label="Applies to"
        name="applies_to"
        value={appliesTo}
        onValueChange={setAppliesTo}
        options={[
          { value: "", label: "Whole property" },
          ...units.map((unit) => ({ value: unit.id, label: unit.name })),
        ]}
      />
      {splitUnits.length > 0 ? (
        <>
          <Callout.Root color="amber" role="status" size="1">
            <Callout.Text>{SPLIT_ENTRY_WARNING}</Callout.Text>
          </Callout.Root>
          {onSplit ? (
            <Box>
              <Button
                type="button"
                variant="soft"
                onClick={() =>
                  onSplit({
                    drafts: splitUnits.map((unit) => ({
                      unit,
                      title,
                      body: unitDraftBody(body, unit, units),
                    })),
                    dropped: droppedLines(body, units),
                    codes: codeLines(body, units),
                  })
                }
              >
                Split into unit entries
              </Button>
            </Box>
          ) : null}
        </>
      ) : null}
      {warning ? (
        <Callout.Root color="amber" role="status" size="1">
          <Callout.Text>{warning}</Callout.Text>
        </Callout.Root>
      ) : null}
      <CheckboxField
        checkbox={
          <Checkbox
            name="secret"
            checked={secret}
            onCheckedChange={(checked) => setSecretChoice(checked === true)}
          />
        }
        label={SECRET_CHECKBOX_LABEL}
        hint={SECRET_CHECKBOX_HINT}
      />
      {appliesTo === "" && secret ? (
        <Callout.Root color="gray" role="status" size="1">
          <Callout.Text>{TICKED_SHARED_NOTICE}</Callout.Text>
        </Callout.Root>
      ) : null}
    </>
  );
}
