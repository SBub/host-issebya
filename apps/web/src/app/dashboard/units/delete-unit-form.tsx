"use client";

import { Button } from "@radix-ui/themes";
import { useActionState } from "react";
import { FormMessage } from "@/app/dashboard/form-message";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";

// The unit delete button. A delete the database refuses (the unit has bookings) shows a plain
// message under it instead of an error page.
export function DeleteUnitForm({
  action,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <form action={formAction}>
      <Button type="submit" color="red" disabled={pending}>
        Yes, delete this unit
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
