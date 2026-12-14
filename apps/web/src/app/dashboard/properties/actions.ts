"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { dbErrorText } from "@/lib/db-errors";
import { nextFormState, type FormState } from "@/lib/form-state";
import { parsePropertyForm } from "@/lib/form-values";
import { createProperty, updateProperty } from "@/lib/host-content";
import {
  CONFLICT_TEXT,
  NOT_FOUND_TEXT,
  STALE_FORM_TEXT,
  readLoadedVersion,
} from "@/lib/optimistic-update";
import { propertyPath } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Creates a property in the caller's owned tenant; tenant_id never comes from the form.
export async function createPropertyAction(
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = parsePropertyForm(formData);
  if (!parsed.ok) {
    return nextFormState(prev, { status: "error", message: parsed.error, values: parsed.values });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/dashboard");
  }

  const result = await createProperty(supabase, user.id, parsed.value);
  if (result.status !== "created") {
    const message =
      result.status === "error" ? dbErrorText(result.error) : "Only owners can add a property.";
    return nextFormState(prev, { status: "error", message, values: parsed.values });
  }

  revalidatePath("/dashboard");
  redirect(propertyPath(result.id));
}

// Saves the property only while its updated_at still equals the version the form loaded.
export async function updatePropertyAction(
  propertyId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(propertyId)) {
    notFound();
  }
  const parsed = parsePropertyForm(formData);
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
  const result = await updateProperty(supabase, propertyId, loaded, parsed.value);
  switch (result.status) {
    case "saved":
      revalidatePath("/dashboard");
      revalidatePath(propertyPath(propertyId));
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
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: dbErrorText(result.error),
        values: parsed.values,
        updatedAt: loaded,
      });
  }
}
