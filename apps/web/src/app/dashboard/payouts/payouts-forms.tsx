"use client";

import { Button, Callout, Flex } from "@radix-ui/themes";
import { useActionState } from "react";
import {
  CONNECT_COUNTRIES,
  CONNECT_COUNTRY_NAMES,
  LINK_EXPIRED_TEXT,
  payoutsStatusColor,
  payoutsStatusText,
  type PayoutsState,
} from "@/lib/connect";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";
import { FormMessage } from "@/app/dashboard/form-message";
import { FormSelect } from "@/app/dashboard/form-select";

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
      <Flex direction="column" gap="3" align="start">
        {linked ? null : (
          <FormSelect
            label="Country of your bank account"
            name="country"
            required
            placeholder="Choose a country"
            options={CONNECT_COUNTRIES.map((code) => ({
              value: code,
              label: CONNECT_COUNTRY_NAMES[code],
            }))}
          />
        )}
        <Button type="submit" disabled={pending}>
          {pending ? "Opening Stripe..." : linked ? "Continue setup" : "Set up payouts"}
        </Button>
        <FormMessage state={state} />
      </Flex>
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
      <Flex direction="column" gap="2" align="start">
        <Button type="submit" variant="soft" disabled={pending}>
          {pending ? pendingLabel : label}
        </Button>
        <FormMessage state={state} />
      </Flex>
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
    <Flex direction="column" gap="3" align="start">
      <Callout.Root color={payoutsStatusColor(state)} role="status">
        <Callout.Text>{payoutsStatusText(state)}</Callout.Text>
      </Callout.Root>
      {linkExpired && !ready ? (
        <Callout.Root color="amber">
          <Callout.Text>{LINK_EXPIRED_TEXT}</Callout.Text>
        </Callout.Root>
      ) : null}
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
    </Flex>
  );
}
