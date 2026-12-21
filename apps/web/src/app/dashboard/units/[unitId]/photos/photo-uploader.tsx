"use client";

import { Box, Button, Callout, Flex, Text } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";
import { UNIT_PHOTO_BUCKET, newUnitPhotoPath, validatePhotoFile } from "@/lib/unit-photos";
import { addUnitPhotoAction } from "@/app/dashboard/units/[unitId]/photos/actions";

const ACCEPT = "image/jpeg,image/png,image/webp";

function notUploadedText(count: number, remaining: number): string {
  return `Only ${remaining} more ${remaining === 1 ? "photo fits" : "photos fit"}; ${count} ${
    count === 1 ? "file was" : "files were"
  } not uploaded.`;
}

// The single client-side write of the web app (apps/web/AGENTS.md): each file goes straight to the
// unit-photos bucket with the host's session, into the unit's folder (computed on the server from
// the unit read under RLS); the storage policies decide. The row is always written by
// addUnitPhotoAction, which removes the object itself when the row is refused.
export function PhotoUploader({
  unitId,
  folder,
  remaining,
}: {
  unitId: string;
  folder: string;
  remaining: number;
}) {
  const router = useRouter();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  const full = remaining <= 0;

  // When the action call itself fails, the row may or may not exist: the object is removed only
  // when no row points at it, so a photo never loses its file.
  async function removeIfUnregistered(path: string) {
    const supabase = createClient();
    const { data, error } = await supabase
      .from("unit_photo")
      .select("id")
      .eq("storage_path", path)
      .maybeSingle();
    if (!error && !data) {
      await supabase.storage.from(UNIT_PHOTO_BUCKET).remove([path]);
    }
  }

  async function uploadOne(file: File): Promise<string | null> {
    const invalid = validatePhotoFile(file);
    if (invalid) {
      return `${file.name}: ${invalid}`;
    }
    const path = newUnitPhotoPath(folder, crypto.randomUUID(), file.type);
    const supabase = createClient();
    const { error } = await supabase.storage
      .from(UNIT_PHOTO_BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false });
    if (error) {
      return `${file.name}: ${error.message}`;
    }
    try {
      const result = await addUnitPhotoAction(unitId, path, null);
      return result.ok ? null : `${file.name}: ${result.message}`;
    } catch {
      await removeIfUnregistered(path).catch(() => undefined);
      return `${file.name}: Could not save the photo. Please try again.`;
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const files = Array.from(input.current?.files ?? []);
    if (files.length === 0 || full) {
      return;
    }
    startTransition(async () => {
      const found: string[] = [];
      const chosen = files.slice(0, remaining);
      if (files.length > chosen.length) {
        found.push(notUploadedText(files.length - chosen.length, remaining));
      }
      // One at a time, so positions follow the order the files were picked in.
      for (const file of chosen) {
        const error = await uploadOne(file);
        if (error) {
          found.push(error);
        }
      }
      setErrors(found);
      if (input.current) {
        input.current.value = "";
      }
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit}>
      <Flex direction="column" gap="3" maxWidth="640px">
        <Flex direction="column" gap="1">
          <Text as="label" htmlFor={inputId} size="2" weight="medium">
            Photos to upload
          </Text>
          <input
            id={inputId}
            ref={input}
            type="file"
            name="photos"
            multiple
            accept={ACCEPT}
            disabled={pending || full}
          />
        </Flex>
        <Box>
          <Button type="submit" disabled={pending || full}>
            Upload photos
          </Button>
        </Box>
        {full ? (
          <Text as="p" size="2" color="gray">
            This unit has the most photos it can have. Delete one to add another.
          </Text>
        ) : null}
        {errors.length > 0 ? (
          <Callout.Root color="red" role="alert" size="1">
            {errors.map((error) => (
              <Callout.Text key={error}>{error}</Callout.Text>
            ))}
          </Callout.Root>
        ) : null}
      </Flex>
    </form>
  );
}
