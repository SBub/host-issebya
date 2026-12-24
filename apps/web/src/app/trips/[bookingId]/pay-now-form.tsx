"use client";

import { Button, Callout } from "@radix-ui/themes";
import { useActionState } from "react";
import { INITIAL_PAY_STATE, type PayFormState } from "@/lib/bookings";

type Action = (prev: PayFormState) => Promise<PayFormState>;

export function PayNowForm({ action, totalText }: { action: Action; totalText: string }) {
  const [state, formAction, pending] = useActionState(action, INITIAL_PAY_STATE);
  return (
    <form action={formAction}>
      <Button type="submit" size="3" disabled={pending}>
        {pending ? "Opening payment..." : `Pay now ${totalText}`}
      </Button>
      {state.message ? (
        <Callout.Root color="red" role="alert" mt="3">
          <Callout.Text>{state.message}</Callout.Text>
        </Callout.Root>
      ) : null}
    </form>
  );
}
