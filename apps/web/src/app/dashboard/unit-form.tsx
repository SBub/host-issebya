"use client";

import { useActionState } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { CURRENCIES, UNIT_TYPES, UNIT_TYPE_LABELS } from "@/lib/unit-display";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function UnitForm({
  action,
  initial,
  initialUpdatedAt,
  submitLabel,
}: {
  action: Action;
  initial: RawValues;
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
          Name <input name="name" required maxLength={200} defaultValue={view.values.name} />
        </label>
      </p>
      <p>
        <label>
          Type{" "}
          <select name="type" defaultValue={view.values.type}>
            {UNIT_TYPES.map((type) => (
              <option key={type} value={type}>
                {UNIT_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
      </p>
      <p>
        <label>
          Description{" "}
          <textarea name="description" maxLength={5000} defaultValue={view.values.description} />
        </label>
      </p>
      <p>
        <label>
          Max guests{" "}
          <input
            name="max_guests"
            type="number"
            min={1}
            max={100}
            step={1}
            required
            defaultValue={view.values.max_guests}
          />
        </label>
      </p>
      <p>
        <label>
          Nightly price{" "}
          <input
            name="nightly_price"
            type="number"
            min={0}
            max={100000}
            step="0.01"
            required
            defaultValue={view.values.nightly_price}
          />
        </label>{" "}
        <label>
          Currency{" "}
          <select name="currency" defaultValue={view.values.currency}>
            {CURRENCIES.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </select>
        </label>
      </p>
      <p>
        <label>
          Check-in{" "}
          <input name="check_in_time" type="time" defaultValue={view.values.check_in_time} />
        </label>{" "}
        <label>
          Check-out{" "}
          <input name="check_out_time" type="time" defaultValue={view.values.check_out_time} />
        </label>
      </p>
      <p>
        <label>
          Amenities (one per line){" "}
          <textarea name="amenities" defaultValue={view.values.amenities} />
        </label>
      </p>
      <p>
        <label>
          House rules{" "}
          <textarea name="house_rules" maxLength={5000} defaultValue={view.values.house_rules} />
        </label>
      </p>
      <p>
        <label>
          <input
            name="chat_enabled"
            type="checkbox"
            defaultChecked={view.values.chat_enabled === "on"}
          />{" "}
          AI chat on
        </label>
      </p>
      <button type="submit" disabled={pending}>
        {submitLabel}
      </button>
      <FormMessage state={view.shown} />
    </form>
  );
}
