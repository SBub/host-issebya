"use client";

import { useActionState } from "react";
import {
  CONNECT_COUNTRIES,
  CONNECT_COUNTRY_NAMES,
  LINK_EXPIRED_TEXT,
  payoutsStatusText,
  type PayoutsState,
} from "@/lib/connect";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import { FormMessage } from "@/app/dashboard/form-message";

type FormAction = (prev: FormState, formData: FormData) => Promise<FormState>;
type ButtonAction = (prev: FormState) => Promise<FormState>;

export type PayoutsActions = {
  startOnboarding: FormAction;
  refreshStatus: ButtonAction;
  openStripeDashboard: ButtonAction;
};

function OnboardingForm({ action, linked }: { action: FormAction; linked: boolean }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      {linked ? null : (
        <p>
          <label>
            Country of your bank account{" "}
            <select name="country" defaultValue="" required>
              <option value="" disabled>
                Choose a country
              </option>
              {CONNECT_COUNTRIES.map((code) => (
                <option key={code} value={code}>
                  {CONNECT_COUNTRY_NAMES[code]}
                </option>
              ))}
            </select>
          </label>
        </p>
      )}
      <button type="submit" disabled={pending}>
        {pending ? "Opening Stripe..." : linked ? "Continue setup" : "Set up payouts"}
      </button>
      <FormMessage state={state} />
    </form>
  );
}

function ButtonForm({
  action,
  label,
  pendingLabel,
}: {
  action: ButtonAction;
  label: string;
  pendingLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <button type="submit" disabled={pending}>
        {pending ? pendingLabel : label}
      </button>
      <FormMessage state={state} />
    </form>
  );
}

// The Payouts page body: the status sentence and the forms that fit the account's state.
export function PayoutsStatus({
  state,
  linkExpired,
  actions,
}: {
  state: PayoutsState;
  linkExpired: boolean;
  actions: PayoutsActions;
}) {
  const ready = state.linked && state.bookingsReady === true;
  return (
    <>
      <p role="status">{payoutsStatusText(state)}</p>
      {linkExpired && !ready ? <p>{LINK_EXPIRED_TEXT}</p> : null}
      {ready ? null : <OnboardingForm action={actions.startOnboarding} linked={state.linked} />}
      {state.linked ? (
        <ButtonForm
          action={actions.refreshStatus}
          label="Refresh status"
          pendingLabel="Checking..."
        />
      ) : null}
      {state.linked && state.detailsSubmitted ? (
        <ButtonForm
          action={actions.openStripeDashboard}
          label="Open Stripe dashboard"
          pendingLabel="Opening Stripe..."
        />
      ) : null}
    </>
  );
}
