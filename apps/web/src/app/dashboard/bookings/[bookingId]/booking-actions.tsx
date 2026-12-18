"use client";

import { useActionState } from "react";
import { FormMessage } from "@/app/dashboard/form-message";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

// One button of the booking page (cancel and refund, or keep), with its outcome line.
export function BookingActionForm({ action, label }: { action: Action; label: string }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <button type="submit" disabled={pending || state.status === "saved"}>
        {label}
      </button>
      <FormMessage state={state} />
    </form>
  );
}
