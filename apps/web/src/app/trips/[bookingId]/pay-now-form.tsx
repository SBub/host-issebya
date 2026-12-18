"use client";

import { useActionState } from "react";
import { INITIAL_PAY_STATE, type PayFormState } from "@/lib/bookings";

type Action = (prev: PayFormState) => Promise<PayFormState>;

export function PayNowForm({ action, totalText }: { action: Action; totalText: string }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_PAY_STATE);
  return (
    <form action={formAction}>
      <button type="submit" disabled={pending}>
        {pending ? "Opening payment..." : `Pay now ${totalText}`}
      </button>
      {state.message ? <p role="alert">{state.message}</p> : null}
    </form>
  );
}
