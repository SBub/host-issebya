"use client";

import { AlertDialog, Badge, Box, Button, Callout, Flex, Text, TextField } from "@radix-ui/themes";
import Image from "next/image";
import { useActionState, useState, useTransition } from "react";
import { INITIAL_FORM_STATE, formView } from "@/lib/form-state";
import { ALT_TEXT_MAX, PHOTO_DELETE_CONFIRM_TEXT, type MoveDirection } from "@/lib/unit-photos";
import { FormMessage } from "@/app/dashboard/form-message";
import {
  deleteUnitPhotoAction,
  moveUnitPhotoAction,
  updateUnitPhotoAltAction,
  type PhotoActionResult,
} from "@/app/dashboard/units/[unitId]/photos/actions";

export type PhotoItemPhoto = {
  id: string;
  url: string;
  alt_text: string | null;
  unoptimized: boolean;
};

// One photo of the unit's Photos card: thumbnail, cover badge on the first, Move up / Move down,
// alt text and Delete with a confirmation. The page re-renders after each action (revalidatePath).
export function PhotoItem({
  unitId,
  photo,
  index,
  canMoveUp,
  canMoveDown,
}: {
  unitId: string;
  photo: PhotoItemPhoto;
  index: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [altState, altAction, altPending] = useActionState(
    updateUnitPhotoAltAction.bind(null, unitId, photo.id),
    INITIAL_FORM_STATE,
  );
  const altView = formView(altState, { alt_text: photo.alt_text ?? "" });
  const label = `Photo ${index + 1}`;

  function run(action: () => Promise<PhotoActionResult>) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.message);
      }
    });
  }

  const move = (direction: MoveDirection) => () =>
    run(() => moveUnitPhotoAction(unitId, photo.id, direction));

  return (
    <Flex gap="4" wrap="wrap" align="start">
      <Box position="relative" flexShrink="0">
        <Image
          src={photo.url}
          alt={photo.alt_text ?? label}
          width={160}
          height={107}
          unoptimized={photo.unoptimized}
          style={{ objectFit: "cover", borderRadius: "var(--radius-3)" }}
        />
      </Box>
      <Flex direction="column" gap="2" flexGrow="1" minWidth="240px">
        <Flex gap="2" align="center">
          <Text weight="medium">{label}</Text>
          {index === 0 ? <Badge color="green">Cover</Badge> : null}
        </Flex>
        <Flex gap="2" wrap="wrap">
          <Button
            type="button"
            size="1"
            variant="soft"
            disabled={pending || !canMoveUp}
            onClick={move("up")}
          >
            Move up
          </Button>
          <Button
            type="button"
            size="1"
            variant="soft"
            disabled={pending || !canMoveDown}
            onClick={move("down")}
          >
            Move down
          </Button>
          <AlertDialog.Root>
            <AlertDialog.Trigger>
              <Button type="button" size="1" variant="soft" color="red" disabled={pending}>
                Delete
              </Button>
            </AlertDialog.Trigger>
            <AlertDialog.Content maxWidth="420px">
              <AlertDialog.Title>Delete photo</AlertDialog.Title>
              <AlertDialog.Description size="2">
                {PHOTO_DELETE_CONFIRM_TEXT}
              </AlertDialog.Description>
              <Flex gap="3" mt="4" justify="end">
                <AlertDialog.Cancel>
                  <Button variant="soft" color="gray">
                    Cancel
                  </Button>
                </AlertDialog.Cancel>
                <AlertDialog.Action>
                  <Button
                    color="red"
                    onClick={() => run(() => deleteUnitPhotoAction(unitId, photo.id))}
                  >
                    Delete
                  </Button>
                </AlertDialog.Action>
              </Flex>
            </AlertDialog.Content>
          </AlertDialog.Root>
        </Flex>
        <form key={altView.key} action={altAction}>
          <Flex gap="2" align="end" wrap="wrap">
            <Text as="label" size="2" weight="medium">
              <Flex direction="column" gap="1">
                {`Alt text of ${label.toLowerCase()}`}
                <TextField.Root
                  name="alt_text"
                  maxLength={ALT_TEXT_MAX}
                  defaultValue={altView.values.alt_text}
                />
              </Flex>
            </Text>
            <Button type="submit" size="2" variant="soft" disabled={altPending}>
              Save alt text
            </Button>
          </Flex>
          <FormMessage state={altView.shown} />
        </form>
        {error ? (
          <Callout.Root color="red" role="alert" size="1">
            <Callout.Text>{error}</Callout.Text>
          </Callout.Root>
        ) : null}
      </Flex>
    </Flex>
  );
}
