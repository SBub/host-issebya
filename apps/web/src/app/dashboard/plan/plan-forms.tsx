"use client";

import { useActionState } from "react";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

// requestId is rendered once per page load, so a double submit sends the same id and Stripe
// returns the same Checkout Session.
export function UpgradeForm({ action, requestId }: { action: Action; requestId: string }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <input type="hidden" name="request_id" value={requestId} />
      <button type="submit" disabled={pending}>
        {pending ? "Opening checkout..." : "Upgrade to Pro"}
      </button>
      <FormMessage state={state} />
    </form>
  );
}

export function ManageBillingForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <button type="submit" disabled={pending}>
        {pending ? "Opening billing..." : "Manage billing"}
      </button>
      <FormMessage state={state} />
    </form>
  );
}
