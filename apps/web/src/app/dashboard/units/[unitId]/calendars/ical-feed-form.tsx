"use client";

import { useActionState } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import { ICAL_SOURCES, ICAL_SOURCE_LABELS } from "@/lib/ical-sources";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

export function IcalFeedForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  const values = state.status === "saved" ? {} : (state.values ?? {});

  return (
    <form key={state.round} action={formAction}>
      <p>
        <label>
          From{" "}
          <select name="source" defaultValue={values.source ?? "airbnb"}>
            {ICAL_SOURCES.map((source) => (
              <option key={source} value={source}>
                {ICAL_SOURCE_LABELS[source]}
              </option>
            ))}
          </select>
        </label>
      </p>
      <p>
        <label>
          Calendar link (iCal){" "}
          <input
            name="url"
            type="url"
            required
            maxLength={2000}
            placeholder="https://"
            defaultValue={values.url ?? ""}
          />
        </label>
      </p>
      <button type="submit" disabled={pending}>
        Link calendar
      </button>
      <FormMessage state={state} />
    </form>
  );
}
