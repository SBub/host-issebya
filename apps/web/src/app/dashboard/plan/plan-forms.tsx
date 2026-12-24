"use client";

import { Button } from "@radix-ui/themes";
import { useActionState } from "react";
import { capture } from "@/lib/analytics";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import { FormMessage } from "@/app/dashboard/form-message";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

// requestId is rendered once per page load, so a double submit sends the same id and Stripe
// returns the same Checkout Session.
export function UpgradeForm({ action, requestId }: { action: Action; requestId: string }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction} onSubmit={() => capture("plan_upgrade_started")}>
      <input type="hidden" name="request_id" value={requestId} />
      <Button type="submit" size="3" disabled={pending}>
        {pending ? "Opening checkout..." : "Upgrade to Pro"}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export function ManageBillingForm({ action }: { action: Action }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <Button type="submit" size="3" variant="soft" disabled={pending}>
        {pending ? "Opening billing..." : "Manage billing"}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
