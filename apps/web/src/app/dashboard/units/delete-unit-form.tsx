"use client";

import { Flex } from "@radix-ui/themes";
import { useActionState } from "react";
import { ConfirmDeleteDialog } from "@/app/dashboard/confirm-delete-dialog";
import { FormMessage } from "@/app/dashboard/form-message";
import { INITIAL_FORM_STATE, type FormState } from "@/lib/form-state";

// The unit delete button. It opens a confirmation dialog; the delete runs only from there. A
// delete the database refuses (the unit has bookings) shows a plain message in the dialog.
export function DeleteUnitForm({
  action,
  confirmText,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  confirmText: string;
}) {
  const [state, formAction, pending] = useActionState(action, INITIAL_FORM_STATE);
  return (
    <Flex direction="column" gap="2" align="end">
      <ConfirmDeleteDialog
        triggerLabel="Delete unit"
        title="Delete this unit?"
        description={`${confirmText} Its knowledge base entries are deleted too.`}
        confirmLabel="Yes, delete this unit"
        action={formAction}
        pending={pending}
      >
        <FormMessage state={state} />
      </ConfirmDeleteDialog>
    </Flex>
  );
}
