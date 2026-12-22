"use client";

import { Box, Button, Callout, Card, Flex, Heading, Text } from "@radix-ui/themes";
import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react";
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

// A Stripe button. Its result message is shown by PayoutsStatus under the whole row, so a
// message never moves the button or the status line.
function ButtonForm({
  formAction,
  pending,
  label,
  pendingLabel,
  soft = false,
}: {
  formAction: () => void;
  pending: boolean;
  label: string;
  pendingLabel: string;
  soft?: boolean;
}) {
  return (
    <form action={formAction}>
      <Button type="submit" variant={soft ? "soft" : "solid"} disabled={pending}>
        {pending ? pendingLabel : label}
      </Button>
    </form>
  );
}

// The result of a Stripe button as a plain line: grey for information, red for an error.
function ResultNote({ state }: { state: FormState }) {
  if (!state.message) return null;
  return (
    <Text as="p" role="status" size="2" mt="3" color={state.status === "error" ? "red" : "gray"}>
      {state.message}
    </Text>
  );
}

// The Payouts page body: one card with the status line, the Stripe buttons in one row on the
// right, and the setup form below while the account is not ready.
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
  const [refreshState, refreshAction, refreshPending] = useActionState(
    actions.refreshStatus,
    INITIAL_FORM_STATE,
  );
  const [dashboardState, dashboardAction, dashboardPending] = useActionState(
    actions.openStripeDashboard,
    INITIAL_FORM_STATE,
  );
  const color = payoutsStatusColor(state);
  const Icon = color === "green" ? CircleCheck : color === "amber" ? CircleAlert : CircleDashed;
  return (
    <Card size="3">
      <Heading as="h2" size="4" mb="1">
        Payout account
      </Heading>
      <Text as="p" size="2" color="gray" mb="4">
        Guests pay through Stripe. After check-out, your share goes to your Stripe account and then
        to your bank.
      </Text>
      <Flex justify="between" align="center" gap="3" wrap="wrap">
        <Flex align="center" gap="2">
          <Text color={color} asChild>
            <Icon size={20} aria-hidden="true" />
          </Text>
          <Text role="status" weight="medium" color={color === "gray" ? undefined : color}>
            {payoutsStatusText(state)}
          </Text>
        </Flex>
        {state.linked ? (
          <Flex gap="3" align="start" wrap="wrap">
            {state.detailsSubmitted ? (
              <ButtonForm
                formAction={dashboardAction}
                pending={dashboardPending}
                label="Open Stripe dashboard"
                pendingLabel="Opening Stripe..."
              />
            ) : null}
            <ButtonForm
              formAction={refreshAction}
              pending={refreshPending}
              label="Refresh status"
              pendingLabel="Checking..."
              soft
            />
          </Flex>
        ) : null}
      </Flex>
      <ResultNote state={refreshState} />
      <ResultNote state={dashboardState} />
      {linkExpired && !ready ? (
        <Callout.Root color="amber" mt="4">
          <Callout.Text>{LINK_EXPIRED_TEXT}</Callout.Text>
        </Callout.Root>
      ) : null}
      {ready ? null : (
        <Box mt="4">
          <OnboardingForm action={actions.startOnboarding} linked={state.linked} />
        </Box>
      )}
    </Card>
  );
}
