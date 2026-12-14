"use client";

import { useActionState } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { FormMessage } from "./form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function KbForm({
  action,
  initial,
  initialUpdatedAt,
  units,
  submitLabel,
  reloadHref,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  units: { id: string; name: string }[];
  submitLabel: string;
  reloadHref?: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const values = state.values ?? initial;
  const updatedAt = state.updatedAt ?? initialUpdatedAt;

  return (
    <form key={state.round} action={formAction}>
      {updatedAt !== undefined ? (
        <input type="hidden" name="loaded_updated_at" value={updatedAt} />
      ) : null}
      <p>
        <label>
          Title <input name="title" required maxLength={200} defaultValue={values.title} />
        </label>
      </p>
      <p>
        <label>
          Text <textarea name="body" required maxLength={20000} defaultValue={values.body} />
        </label>
      </p>
      <p>
        <label>
          Applies to{" "}
          <select name="applies_to" defaultValue={values.applies_to}>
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
      <FormMessage state={state} reloadHref={reloadHref} />
    </form>
  );
}
