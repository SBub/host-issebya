"use client";

import { useActionState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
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
      <p>
        <label>
          Title <input name="title" required maxLength={200} defaultValue={view.values.title} />
        </label>
      </p>
      <p>
        <label>
          Text <textarea name="body" required maxLength={20000} defaultValue={view.values.body} />
        </label>
      </p>
      <p>
        <label>
          Applies to{" "}
          <select name="applies_to" defaultValue={view.values.applies_to}>
            <option value="">Whole property</option>
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
              </option>
            ))}
          </select>
        </label>
      </p>
      <button type="submit" disabled={pending}>
        {submitLabel}
      </button>
      <FormMessage state={view.shown} />
    </form>
  );
}
