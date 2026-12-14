"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import type { RawValues } from "@/lib/form-values";
import { timeZoneOptions } from "@/lib/timezones";
import { FormMessage } from "./form-message";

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
  reloadHref,
}: {
  action: Action;
  initial: RawValues;
  initialUpdatedAt?: string;
  submitLabel: string;
  reloadHref?: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  // On create the zone defaults to the browser's; the server snapshot is null, so there is no
  // hydration mismatch and no effect.
  const browserZone = useSyncExternalStore(subscribeNever, browserTimeZone, serverTimeZone);
  const [picked, setPicked] = useState<string | null>(null);
  const values = state.values ?? initial;
  const timezone = picked ?? (values.timezone || browserZone || "UTC");
  const updatedAt = state.updatedAt ?? initialUpdatedAt;

  return (
    <form key={state.round} action={formAction}>
      {updatedAt !== undefined ? (
        <input type="hidden" name="loaded_updated_at" value={updatedAt} />
      ) : null}
      <p>
        <label>
          Name <input name="name" required maxLength={200} defaultValue={values.name} />
        </label>
      </p>
      <p>
        <label>
          Address <input name="address" maxLength={500} defaultValue={values.address} />
        </label>
      </p>
      <p>
        <label>
          Time zone{" "}
          <select
            name="timezone"
            value={timezone}
            onChange={(event) => setPicked(event.target.value)}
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
      <FormMessage state={state} reloadHref={reloadHref} />
    </form>
  );
}
