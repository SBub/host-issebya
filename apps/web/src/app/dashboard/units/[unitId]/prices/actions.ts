"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { nextFormState, type FormState } from "@/lib/form-state";
import {
  CONFLICT_TEXT,
  NOT_FOUND_TEXT,
  STALE_FORM_TEXT,
  readLoadedVersion,
} from "@/lib/optimistic-update";
import {
  PRICE_PERIOD_ADDED_TEXT,
  addPricePeriod,
  parsePricePeriodForm,
  pricePeriodErrorText,
  removePricePeriod,
  updatePricePeriod,
} from "@/lib/price-periods";
import { unitPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Adds a seasonal price to the unit of the route. An overlap is reported from the 23P01 refusal
// of price_period_no_overlap, never from a pre-check.
export async function addPricePeriodAction(
  unitId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const parsed = parsePricePeriodForm(formData);
  if (!parsed.ok) {
    return nextFormState(prev, { status: "error", message: parsed.error, values: parsed.values });
  }

  const supabase = await createClient();
  const result = await addPricePeriod(supabase, unitId, parsed.value);
  switch (result.status) {
    case "created":
      revalidatePath(unitPath(unitId));
      return nextFormState(prev, { status: "saved", message: PRICE_PERIOD_ADDED_TEXT });
    case "not_found":
      return nextFormState(prev, {
        status: "not_found",
        message: NOT_FOUND_TEXT,
        values: parsed.values,
      });
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: await pricePeriodErrorText(supabase, unitId, parsed.value, result.error),
        values: parsed.values,
      });
  }
}

// Saves the period only while its updated_at still equals the version the form loaded.
export async function updatePricePeriodAction(
  unitId: string,
  periodId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(unitId) || !isUuid(periodId)) {
    notFound();
  }
  const parsed = parsePricePeriodForm(formData);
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
  const result = await updatePricePeriod(supabase, unitId, periodId, loaded, parsed.value);
  switch (result.status) {
    case "saved":
      revalidatePath(unitPath(unitId));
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
        message: await pricePeriodErrorText(supabase, unitId, parsed.value, result.error, periodId),
        values: parsed.values,
        updatedAt: loaded,
      });
  }
}

export async function removePricePeriodAction(unitId: string, periodId: string): Promise<void> {
  if (!isUuid(unitId) || !isUuid(periodId)) {
    notFound();
  }
  const supabase = await createClient();
  const result = await removePricePeriod(supabase, unitId, periodId);
  if (result.status === "error") {
    return failOnDbError({ error: result.error }, "Could not delete the seasonal price");
  }
  if (result.status === "not_found") {
    notFound();
  }
  revalidatePath(unitPath(unitId));
}
