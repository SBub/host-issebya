"use client";

import { useActionState } from "react";
import { INITIAL_PAY_STATE, type PayFormState, type Stay } from "@/lib/bookings";

type Action = (prev: PayFormState, formData: FormData) => Promise<PayFormState>;

// requestId is rendered once per page load, so a double press sends the same id and finds the
// same hold and Checkout session. After a refusal or a released hold the action returns a fresh
// one, so the next press is a new request.
export function PayForm({
  action,
  requestId,
  stay,
  totalText,
}: {
  action: Action;
  requestId: string;
  stay: Stay;
  totalText: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_PAY_STATE);
  return (
    <form action={formAction}>
      <input type="hidden" name="client_request_id" value={state.requestId ?? requestId} />
      <input type="hidden" name="from" value={stay.from} />
      <input type="hidden" name="to" value={stay.to} />
      <input type="hidden" name="guests" value={String(stay.guests)} />
      <button type="submit" disabled={pending}>
        {pending ? "Opening payment..." : `Pay ${totalText}`}
      </button>
      {state.message ? <p role="alert">{state.message}</p> : null}
    </form>
  );
}
