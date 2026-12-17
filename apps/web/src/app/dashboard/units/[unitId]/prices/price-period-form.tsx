"use client";

import { useActionState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

const EMPTY: RawValues = { name: "", start_date: "", end_date: "", nightly_price: "" };

// Adds a seasonal price (no initialUpdatedAt) or edits one (with the loaded version). An add form
// clears after a save: a saved state carries no values, and the key changes on every response.
export function PricePeriodForm({
  action,
  initial = EMPTY,
  initialUpdatedAt,
  submitLabel,
}: {
  action: Action;
  initial?: RawValues;
  initialUpdatedAt?: string;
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
          Name <input name="name" required maxLength={100} defaultValue={view.values.name} />
        </label>{" "}
        <small>Guests may see this name.</small>
      </p>
      <p>
        <label>
          Start date{" "}
          <input name="start_date" type="date" required defaultValue={view.values.start_date} />
        </label>
      </p>
      <p>
        <label>
          End date (not included: the first night at the base price again){" "}
          <input name="end_date" type="date" required defaultValue={view.values.end_date} />
        </label>
      </p>
      <p>
        <label>
          Nightly price{" "}
          <input
            name="nightly_price"
            required
            inputMode="decimal"
            defaultValue={view.values.nightly_price}
          />
        </label>
      </p>
      <button type="submit" disabled={pending}>
        {submitLabel}
      </button>
      <FormMessage state={view.shown} />
    </form>
  );
}
