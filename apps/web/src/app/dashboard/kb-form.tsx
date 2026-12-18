"use client";

import { useActionState, useState } from "react";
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
  SPLIT_ENTRY_WARNING,
  splitEntryUnits,
  TICKED_SHARED_NOTICE,
  unitDraftBody,
  UNSAVED_CODES_NOTICE,
} from "@/lib/kb-warnings";
import { FormMessage } from "@/app/dashboard/form-message";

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
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const [split, setSplit] = useState<SplitState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const view = formView(state, initial, initialUpdatedAt);
  // The edit page always passes initialUpdatedAt, so this is a new entry not yet submitted.
  const prefillSecret = initialUpdatedAt === undefined && state.values === undefined;
  // A new entry that saved without leaving the page (a split draft): a second click would
  // create it twice.
  const created = initialUpdatedAt === undefined && state.status === "saved";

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
        <KbFields
          values={view.values}
          units={units}
          prefillSecret={prefillSecret}
          onSplit={
            splitAction && (split === null || split.drafts.length === 0) ? startSplit : undefined
          }
        />
        <button type="submit" disabled={pending || created}>
          {submitLabel}
        </button>
        <FormMessage state={view.shown} />
      </form>
      {offerDelete ? (
        <>
          <p role="status">{DELETE_ORIGINAL_NOTICE}</p>
          {deleteAction && missing.length === 0 ? (
            <form action={deleteAction}>
              <button type="submit">Delete original entry</button>
            </form>
          ) : null}
          {deleteAction && missing.length > 0 && !confirmDelete ? (
            <button type="button" onClick={() => setConfirmDelete(true)}>
              Delete original entry
            </button>
          ) : null}
          {deleteAction && missing.length > 0 && confirmDelete ? (
            <>
              <p role="status">{UNSAVED_CODES_NOTICE}</p>
              <ul>
                {missing.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
              <p>{DELETE_ANYWAY_QUESTION}</p>
              <form action={deleteAction}>
                <button type="submit">Delete anyway</button>
              </form>
              <button type="button" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
            </>
          ) : null}
        </>
      ) : null}
      {split && splitAction ? (
        <section aria-labelledby="split-heading">
          <h2 id="split-heading">New unit entries</h2>
          {split.dropped.length > 0 ? (
            <>
              <p role="status">{DROPPED_LINES_NOTICE}</p>
              <ul>
                {split.dropped.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </>
          ) : null}
          {split.drafts.map((draft) => (
            <div key={`${split.round}:${draft.unit.id}`}>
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
                <button type="button" onClick={() => discardDraft(draft.unit.id)}>
                  Discard this draft
                </button>
              )}
            </div>
          ))}
        </section>
      ) : null}
      {deleteAction && initialUpdatedAt !== undefined && unsaved === 0 && !offerDelete ? (
        <form action={deleteAction}>
          <button type="submit">Delete entry</button>
        </form>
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
      <p>
        <label>
          Title{" "}
          <input
            name="title"
            required
            maxLength={200}
            defaultValue={values.title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
      </p>
      <p>
        <label>
          Text{" "}
          <textarea
            name="body"
            required
            maxLength={20000}
            defaultValue={values.body}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
      </p>
      <p>
        <label>
          Applies to{" "}
          <select
            name="applies_to"
            defaultValue={values.applies_to}
            onChange={(event) => setAppliesTo(event.target.value)}
          >
            <option value="">Whole property</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
              </option>
            ))}
          </select>
        </label>
      </p>
      {splitUnits.length > 0 ? (
        <>
          <p role="status">{SPLIT_ENTRY_WARNING}</p>
          {onSplit ? (
            <p>
              <button
                type="button"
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
              </button>
            </p>
          ) : null}
        </>
      ) : null}
      {warning ? <p role="status">{warning}</p> : null}
      <p>
        <label>
          <input
            type="checkbox"
            name="secret"
            checked={secret}
            onChange={(event) => setSecretChoice(event.target.checked)}
          />{" "}
          Contains codes or passwords (only this unit&apos;s guests get them; a whole-property entry
          with this ticked is never sent)
        </label>
      </p>
      {appliesTo === "" && secret ? <p role="status">{TICKED_SHARED_NOTICE}</p> : null}
    </>
  );
}
