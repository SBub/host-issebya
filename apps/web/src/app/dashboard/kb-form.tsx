"use client";

import { useActionState, useState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import {
  looksLikeCodes,
  mixedUnitCodesWarning,
  SPLIT_ENTRY_WARNING,
  splitEntryUnits,
  TICKED_SHARED_NOTICE,
} from "@/lib/kb-warnings";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

type Unit = { id: string; name: string };

interface SplitDraft {
  unit: Unit;
  title: string;
  body: string;
}

export function KbForm({
  action,
  initial,
  initialUpdatedAt,
  units,
  submitLabel,
  splitAction,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  units: Unit[];
  submitLabel: string;
  // Saves one split draft without leaving the page; without it there is no Split button.
  splitAction?: Action;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const [split, setSplit] = useState<{ round: number; drafts: SplitDraft[] } | null>(null);
  const view = formView(state, initial, initialUpdatedAt);
  // The edit page always passes initialUpdatedAt, so this is a new entry not yet submitted.
  const prefillSecret = initialUpdatedAt === undefined && state.values === undefined;
  // A new entry that saved without leaving the page (a split draft): a second click would
  // create it twice.
  const created = initialUpdatedAt === undefined && state.status === "saved";

  function startSplit(drafts: SplitDraft[]): void {
    setSplit((current) => ({ round: (current?.round ?? 0) + 1, drafts }));
  }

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
          onSplit={splitAction ? startSplit : undefined}
        />
        <button type="submit" disabled={pending || created}>
          {submitLabel}
        </button>
        <FormMessage state={view.shown} />
      </form>
      {split && splitAction ? (
        <section aria-labelledby="split-heading">
          <h2 id="split-heading">New unit entries</h2>
          {split.drafts.map((draft) => (
            <KbForm
              key={`${split.round}:${draft.unit.id}`}
              action={splitAction}
              initial={{
                title: `${draft.title} (${draft.unit.name})`,
                body: draft.body,
                applies_to: draft.unit.id,
                secret: "on",
              }}
              units={units}
              submitLabel={`Create entry for ${draft.unit.name}`}
            />
          ))}
        </section>
      ) : null}
    </>
  );
}

// The text inputs stay uncontrolled; title, body and applies_to are mirrored only for the live
// warnings and the split drafts. The secret checkbox is controlled: it shows the stored or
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
  onSplit?: (drafts: SplitDraft[]) => void;
}) {
  const [title, setTitle] = useState(values.title ?? "");
  const [body, setBody] = useState(values.body ?? "");
  const [appliesTo, setAppliesTo] = useState(values.applies_to ?? "");
  const [secretChoice, setSecretChoice] = useState<boolean | null>(null);
  const splitUnits = splitEntryUnits({ body, appliesTo, units });
  const warning = splitUnits.length > 0 ? null : mixedUnitCodesWarning({ body, appliesTo, units });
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
                onClick={() => onSplit(splitUnits.map((unit) => ({ unit, title, body })))}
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
