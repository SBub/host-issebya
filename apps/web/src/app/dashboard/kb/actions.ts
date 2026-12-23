"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { BAD_UNIT_TEXT, dbErrorText, type DbError } from "@/lib/db-errors";
import { nextFormState, type FormState } from "@/lib/form-state";
import { parseKbForm, type RawValues } from "@/lib/form-values";
import { confirmKbEntry, createKbEntry, deleteKbEntry, updateKbEntry } from "@/lib/host-content";
import { notifyKbChanged } from "@/lib/kb-events";
import {
  CONFLICT_TEXT,
  NOT_FOUND_TEXT,
  STALE_FORM_TEXT,
  readLoadedVersion,
} from "@/lib/optimistic-update";
import { kbListPath, kbPath, kbSavedPath, propertyPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// 23503: the composite foreign key refused a unit of another property.
function errorText(error: DbError): string {
  return error.code === "23503" ? BAD_UNIT_TEXT : dbErrorText(error);
}

// Adds a knowledge base entry to the property the user picked (owners and staff). The property
// id is re-read under RLS; tenant_id comes from that row, never from the form. Every successful
// save sends kb/changed so the agent re-embeds the entry, then calls onCreated (a redirect throws,
// so it comes last).
async function createKb(
  propertyId: string,
  prev: FormState,
  formData: FormData,
  onCreated: (values: RawValues) => FormState,
): Promise<FormState> {
  if (!isUuid(propertyId)) {
    notFound();
  }
  const parsed = parseKbForm(formData);
  if (!parsed.ok) {
    return nextFormState(prev, { status: "error", message: parsed.error, values: parsed.values });
  }

  const supabase = await createClient();
  const result = await createKbEntry(supabase, propertyId, parsed.value);
  switch (result.status) {
    case "created":
      await notifyKbChanged({
        id: result.id,
        contentHash: result.contentHash,
        updatedAt: result.updatedAt,
      });
      revalidatePath(propertyPath(propertyId));
      return onCreated(parsed.values);
    case "bad_unit":
      return nextFormState(prev, {
        status: "error",
        message: BAD_UNIT_TEXT,
        values: parsed.values,
      });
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

export async function createKbAction(
  propertyId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  return createKb(propertyId, prev, formData, () => redirect(kbSavedPath(propertyId)));
}

// One of the split drafts (Split into unit entries): saves without leaving the page, so the other
// drafts stay on screen.
export async function createKbDraftAction(
  propertyId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  return createKb(propertyId, prev, formData, (values) =>
    nextFormState(prev, { status: "saved", message: "Saved.", values }),
  );
}

// Saves the entry only while its updated_at still equals the version the form loaded.
export async function updateKbAction(
  kbId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(kbId)) {
    notFound();
  }
  const parsed = parseKbForm(formData);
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
  const result = await updateKbEntry(supabase, kbId, loaded, parsed.value);
  switch (result.status) {
    case "saved":
      await notifyKbChanged({
        id: result.row.id,
        contentHash: result.row.content_hash,
        updatedAt: result.row.updated_at,
      });
      revalidatePath(kbListPath);
      revalidatePath(kbPath(kbId));
      revalidatePath(propertyPath(result.row.property_id));
      return nextFormState(prev, {
        status: "saved",
        message: "Saved.",
        values: parsed.values,
        updatedAt: result.row.updated_at,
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
    case "bad_unit":
      return nextFormState(prev, {
        status: "error",
        message: BAD_UNIT_TEXT,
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

// "Still true" (owners and staff). No kb/changed: the text did not change, nothing to embed.
export async function confirmKbAction(kbId: string): Promise<void> {
  if (!isUuid(kbId)) {
    notFound();
  }
  const supabase = await createClient();
  const result = await confirmKbEntry(supabase, kbId);
  if (result.status === "error") {
    return failOnDbError({ error: result.error }, "Could not confirm the entry");
  }
  if (result.status === "not_found") {
    notFound();
  }
  revalidatePath(kbListPath);
  revalidatePath(kbPath(kbId));
  revalidatePath(propertyPath(result.propertyId));
}

// Owner only (RLS): a staff delete removes 0 rows and is reported as not found.
export async function deleteKbAction(kbId: string): Promise<void> {
  if (!isUuid(kbId)) {
    notFound();
  }
  const supabase = await createClient();
  const result = await deleteKbEntry(supabase, kbId);
  if (result.status === "error") {
    return failOnDbError({ error: result.error }, "Could not delete the entry");
  }
  if (result.status === "not_found") {
    notFound();
  }
  revalidatePath(kbListPath);
  revalidatePath(propertyPath(result.propertyId));
  redirect(propertyPath(result.propertyId));
}
