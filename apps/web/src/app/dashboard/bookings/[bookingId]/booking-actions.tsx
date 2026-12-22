"use client";

import { Button, Flex } from "@radix-ui/themes";
import { useActionState } from "react";
import { FormMessage } from "@/app/dashboard/form-message";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

// One button of the booking page (cancel and refund, or keep), with its outcome line. The
// main one (cancel and refund) is a plain solid dark button, keep is a soft grey one.
export function BookingActionForm({
  action,
  label,
  destructive = false,
}: {
  action: Action;
  label: string;
  destructive?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <Flex direction="column" gap="2" align="start">
        <Button
          type="submit"
          color="gray"
          highContrast={destructive}
          variant={destructive ? "solid" : "soft"}
          disabled={pending || state.status === "saved"}
        >
          {label}
        </Button>
        <FormMessage state={state} />
      </Flex>
    </form>
  );
}
