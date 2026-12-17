"use client";

import { useActionState, useState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { mixedUnitCodesWarning } from "@/lib/kb-warnings";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function KbForm({
  action,
  initial,
  initialUpdatedAt,
  units,
  submitLabel,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  units: { id: string; name: string }[];
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const view = formView(state, initial, initialUpdatedAt);

  return (
    <form key={view.key} action={formAction}>
      {view.updatedAt !== undefined ? (
        <input type="hidden" name="loaded_updated_at" value={view.updatedAt} />
      ) : null}
      <KbFields values={view.values} units={units} />
      <button type="submit" disabled={pending}>
        {submitLabel}
      </button>
      <FormMessage state={view.shown} />
    </form>
  );
}

// The inputs stay uncontrolled; body and applies_to are mirrored only for the live warning. This
// sits inside the keyed form, so a remount with newer values resets the mirror too.
function KbFields({ values, units }: { values: RawValues; units: { id: string; name: string }[] }) {
  const [body, setBody] = useState(values.body ?? "");
  const [appliesTo, setAppliesTo] = useState(values.applies_to ?? "");
  const warning = mixedUnitCodesWarning({ body, appliesTo, units });

  return (
    <>
      <p>
        <label>
          Title <input name="title" required maxLength={200} defaultValue={values.title} />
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
      {warning ? <p role="status">{warning}</p> : null}
      <p>
        <label>
          <input type="checkbox" name="secret" defaultChecked={values.secret === "on"} /> Contains
          codes or passwords (the assistant never sends them to guests of other units)
        </label>
      </p>
    </>
  );
}
