"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import {
  DUPLICATE_UNIT_NAME_TEXT,
  UNIT_HAS_BOOKINGS_TEXT,
  dbErrorText,
  isDuplicateUnitName,
  isUnitWithBookings,
} from "@/lib/db-errors";
import { nextFormState, type FormState } from "@/lib/form-state";
import { parseUnitForm } from "@/lib/form-values";
import { createUnit, deleteUnit, seasonalCurrencyText, updateUnit } from "@/lib/host-content";
import {
  CONFLICT_TEXT,
  NOT_FOUND_TEXT,
  STALE_FORM_TEXT,
  readLoadedVersion,
} from "@/lib/optimistic-update";
import { propertyPath, unitCreatedPath, unitPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { removeUnitPhotoObjects, unitPhotoPaths } from "@/lib/unit-photos";
import { isUuid } from "@/lib/uuid";
import type { DbError } from "@/lib/db-errors";

function errorText(error: DbError): string {
  return isDuplicateUnitName(error) ? DUPLICATE_UNIT_NAME_TEXT : dbErrorText(error);
}

// Creates a unit in the property the user picked. The property id is bound from the route and
// re-read under RLS; tenant_id comes from that row, never from the form.
export async function createUnitAction(
  propertyId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(propertyId)) {
    notFound();
  }
  const parsed = parseUnitForm(formData);
  if (!parsed.ok) {
    return nextFormState(prev, { status: "error", message: parsed.error, values: parsed.values });
  }

  const supabase = await createClient();
  const result = await createUnit(supabase, propertyId, parsed.value);
  switch (result.status) {
    case "created":
      revalidatePath("/dashboard");
      revalidatePath(propertyPath(propertyId));
      redirect(unitCreatedPath(result.id));
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: errorText(result.error),
        values: parsed.values,
      });
    default:
      return nextFormState(prev, {
        status: "not_found",
        message: NOT_FOUND_TEXT,
        values: parsed.values,
      });
  }
}

// Saves the unit only while its updated_at still equals the version the form loaded.
export async function updateUnitAction(
  unitId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const parsed = parseUnitForm(formData);
  const loaded = readLoadedVersion(formData);
  if (loaded === null) {
    return nextFormState(prev, {
      status: "error",
      message: STALE_FORM_TEXT,
      values: parsed.values,
    });
  }
  if (!parsed.ok) {
    return nextFormState(prev, {
      status: "error",
      message: parsed.error,
      values: parsed.values,
      updatedAt: loaded,
    });
  }

  const supabase = await createClient();
  const result = await updateUnit(supabase, unitId, loaded, parsed.value);
  switch (result.status) {
    case "saved":
      revalidatePath("/dashboard");
      revalidatePath(unitPath(unitId));
      revalidatePath(propertyPath(result.row.property_id));
      return nextFormState(prev, {
        status: "saved",
        message: "Saved.",
        values: parsed.values,
        updatedAt: result.row.updated_at,
      });
    case "currency_locked":
      return nextFormState(prev, {
        status: "error",
        message: seasonalCurrencyText(result.currency),
        values: parsed.values,
        updatedAt: loaded,
      });
    case "conflict":
      return nextFormState(prev, {
        status: "conflict",
        message: CONFLICT_TEXT,
        values: parsed.values,
        updatedAt: loaded,
      });
    case "not_found":
      return nextFormState(prev, {
        status: "not_found",
        message: NOT_FOUND_TEXT,
        values: parsed.values,
        updatedAt: loaded,
      });
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: errorText(result.error),
        values: parsed.values,
        updatedAt: loaded,
      });
  }
}

// Owner only (RLS): a staff delete removes 0 rows and is reported as not found. A unit with
// bookings cannot be deleted (booking_unit_fkey, restrict): that is a plain form message. Its
// photo rows cascade; their objects are removed best effort after the delete.
export async function deleteUnitAction(
  unitId: string,
  prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const supabase = await createClient();
  const photoPaths = await unitPhotoPaths(supabase, unitId);
  const result = await deleteUnit(supabase, unitId);
  if (result.status === "error" && isUnitWithBookings(result.error)) {
    return nextFormState(prev, { status: "error", message: UNIT_HAS_BOOKINGS_TEXT });
  }
  if (result.status === "error") {
    return failOnDbError({ error: result.error }, "Could not delete the unit");
  }
  if (result.status === "not_found") {
    notFound();
  }
  await removeUnitPhotoObjects(supabase, photoPaths);
  revalidatePath("/dashboard");
  revalidatePath(propertyPath(result.propertyId));
  redirect(propertyPath(result.propertyId));
}
