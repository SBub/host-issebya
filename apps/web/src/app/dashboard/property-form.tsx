"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { INITIAL_FORM_STATE, formView, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { timeZoneOptions } from "@/lib/timezones";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

function subscribeNever(): () => void {
  return () => {};
}

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function serverTimeZone(): null {
  return null;
}

export function PropertyForm({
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
  // On create the zone defaults to the browser's; the server snapshot is null, so there is no
  // hydration mismatch and no effect.
  const browserZone = useSyncExternalStore(subscribeNever, browserTimeZone, serverTimeZone);
  const view = formView(state, initial, initialUpdatedAt);
  // A pick belongs to the form round it was made in; a new round or a reload resets it.
  const [picked, setPicked] = useState<{ key: string; zone: string } | null>(null);
  const timezone =
    (picked?.key === view.key ? picked.zone : null) ??
    (view.values.timezone || browserZone || "UTC");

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
          Address <input name="address" maxLength={500} defaultValue={view.values.address} />
        </label>
      </p>
      <p>
        <label>
          Time zone{" "}
          <select
            name="timezone"
            value={timezone}
            onChange={(event) => setPicked({ key: view.key, zone: event.target.value })}
          >
            {timeZoneOptions(timezone).map((zone) => (
              <option key={zone} value={zone}>
                {zone}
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
