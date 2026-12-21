"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { nextFormState, type FormState } from "@/lib/form-state";
import { loadUnitForEdit } from "@/lib/host-content";
import { NOT_FOUND_TEXT } from "@/lib/optimistic-update";
import { unitPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import {
  ALT_TEXT_MAX,
  ALT_TEXT_TOO_LONG_TEXT,
  PHOTO_PATH_TEXT,
  type MoveDirection,
  deleteUnitPhoto,
  moveUnitPhoto,
  registerUploadedPhoto,
  unitPhotoErrorText,
  updateUnitPhotoAlt,
} from "@/lib/unit-photos";
import { isUuid } from "@/lib/uuid";

export type PhotoActionResult = { ok: true } | { ok: false; message: string };

function revalidateUnit(unitId: string) {
  revalidatePath(unitPath(unitId));
  revalidatePath(`/stay/${unitId}`);
}

// Trimmed; empty is null. Over ALT_TEXT_MAX characters is refused before the database.
function parseAltText(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > ALT_TEXT_MAX) {
    return { ok: false };
  }
  return { ok: true, value: text === "" ? null : text };
}

// Writes the row of a photo the browser has just uploaded to `path`. The unit is re-read under
// RLS; tenant_id comes from that row. A refused insert removes the uploaded object.
export async function addUnitPhotoAction(
  unitId: string,
  path: string,
  altText: string | null,
): Promise<PhotoActionResult> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const alt = parseAltText(altText);
  if (!alt.ok) {
    return { ok: false, message: ALT_TEXT_TOO_LONG_TEXT };
  }
  const supabase = await createClient();
  const unit = await loadUnitForEdit(supabase, unitId);
  if (!unit) {
    return { ok: false, message: NOT_FOUND_TEXT };
  }
  const result = await registerUploadedPhoto(supabase, unit, path, alt.value);
  switch (result.status) {
    case "created":
      revalidateUnit(unitId);
      return { ok: true };
    case "bad_path":
      return { ok: false, message: PHOTO_PATH_TEXT };
    case "error":
      return { ok: false, message: unitPhotoErrorText(result.error) };
  }
}

export async function moveUnitPhotoAction(
  unitId: string,
  photoId: string,
  direction: MoveDirection,
): Promise<PhotoActionResult> {
  if (!isUuid(unitId) || !isUuid(photoId) || (direction !== "up" && direction !== "down")) {
    notFound();
  }
  const supabase = await createClient();
  const result = await moveUnitPhoto(supabase, photoId, direction);
  switch (result.status) {
    case "moved":
    case "unchanged":
      revalidateUnit(unitId);
      return { ok: true };
    case "not_found":
      return { ok: false, message: NOT_FOUND_TEXT };
    case "error":
      return failOnDbError(
        { status: result.httpStatus, error: result.error },
        "Could not move the photo",
      );
  }
}

export async function updateUnitPhotoAltAction(
  unitId: string,
  photoId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(unitId) || !isUuid(photoId)) {
    notFound();
  }
  const raw = formData.get("alt_text");
  const values = { alt_text: typeof raw === "string" ? raw : "" };
  const alt = parseAltText(raw);
  if (!alt.ok) {
    return nextFormState(prev, { status: "error", message: ALT_TEXT_TOO_LONG_TEXT, values });
  }
  const supabase = await createClient();
  const result = await updateUnitPhotoAlt(supabase, unitId, photoId, alt.value);
  switch (result.status) {
    case "saved":
      revalidateUnit(unitId);
      return nextFormState(prev, {
        status: "saved",
        message: "Saved.",
        values: { alt_text: alt.value ?? "" },
      });
    case "not_found":
      return nextFormState(prev, { status: "not_found", message: NOT_FOUND_TEXT, values });
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: unitPhotoErrorText(result.error),
        values,
      });
  }
}

export async function deleteUnitPhotoAction(
  unitId: string,
  photoId: string,
): Promise<PhotoActionResult> {
  if (!isUuid(unitId) || !isUuid(photoId)) {
    notFound();
  }
  const supabase = await createClient();
  const result = await deleteUnitPhoto(supabase, unitId, photoId);
  switch (result.status) {
    case "saved":
      revalidateUnit(unitId);
      return { ok: true };
    case "not_found":
      return { ok: false, message: NOT_FOUND_TEXT };
    case "error":
      return { ok: false, message: unitPhotoErrorText(result.error) };
  }
}
