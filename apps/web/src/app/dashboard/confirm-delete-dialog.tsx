"use client";

import { AlertDialog, Button, Flex } from "@radix-ui/themes";
import type { ReactNode } from "react";

// A soft red delete button that opens a confirmation dialog; the delete runs only from the
// dialog's own form. The dialog is portaled, so that form is never nested inside a page form.
// children is shown under the buttons (a form message).
export function ConfirmDeleteDialog({
  triggerLabel,
  title,
  description,
  confirmLabel,
  action,
  pending = false,
  children,
}: {
  triggerLabel: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  action: (formData: FormData) => void | Promise<void>;
  pending?: boolean;
  children?: ReactNode;
}) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger>
        <Button type="button" color="red" variant="soft">
          {triggerLabel}
        </Button>
      </AlertDialog.Trigger>
      <AlertDialog.Content maxWidth="440px">
        <AlertDialog.Title>{title}</AlertDialog.Title>
        <AlertDialog.Description size="2">{description}</AlertDialog.Description>
        <Flex gap="3" mt="4" justify="end">
          <AlertDialog.Cancel>
            <Button type="button" variant="soft" color="gray">
              Cancel
            </Button>
          </AlertDialog.Cancel>
          <form action={action}>
            <Button type="submit" color="red" disabled={pending}>
              {pending ? "Deleting..." : confirmLabel}
            </Button>
          </form>
        </Flex>
        {children}
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}
