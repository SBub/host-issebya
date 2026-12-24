"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { DUPLICATE_ICAL_FEED_TEXT, dbErrorText, isDuplicateIcalFeed } from "@/lib/db-errors";
import { nextFormState, type FormState } from "@/lib/form-state";
import { notifyIcalSync } from "@/lib/ical-events";
import {
  ICAL_FEED_LINKED_TEXT,
  addIcalFeed,
  parseIcalFeedForm,
  removeIcalFeed,
  requestIcalSync,
} from "@/lib/ical-feeds";
import { NOT_FOUND_TEXT } from "@/lib/optimistic-update";
import { unitPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Links a calendar to the unit of the route. A duplicate is reported from the UNIQUE violation
// (ical_feed_property_unit_id_url_key), never from a pre-check.
export async function addIcalFeedAction(
  unitId: string,
  prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const parsed = parseIcalFeedForm(formData, { nodeEnv: process.env.NODE_ENV });
  if (!parsed.ok) {
    return nextFormState(prev, { status: "error", message: parsed.error, values: parsed.values });
  }

  const supabase = await createClient();
  const result = await addIcalFeed(supabase, unitId, parsed.value);
  switch (result.status) {
    case "created":
      revalidatePath(unitPath(unitId));
      return nextFormState(prev, { status: "saved", message: ICAL_FEED_LINKED_TEXT });
    case "not_found":
      return nextFormState(prev, {
        status: "not_found",
        message: NOT_FOUND_TEXT,
        values: parsed.values,
      });
    case "error":
      return nextFormState(prev, {
        status: "error",
        message: isDuplicateIcalFeed(result.error)
          ? DUPLICATE_ICAL_FEED_TEXT
          : dbErrorText(result.error),
        values: parsed.values,
      });
  }
}

export async function removeIcalFeedAction(unitId: string, feedId: string): Promise<void> {
  if (!isUuid(unitId) || !isUuid(feedId)) {
    notFound();
  }
  const supabase = await createClient();
  const result = await removeIcalFeed(supabase, unitId, feedId);
  if (result.status === "error") {
    return failOnDbError({ error: result.error }, "Could not remove the calendar");
  }
  if (result.status === "not_found") {
    notFound();
  }
  revalidatePath(unitPath(unitId));
}

// Two presses in one minute get the same slot from the database and send the same event id, so
// Inngest syncs the feed once.
export async function syncIcalFeedNowAction(unitId: string, feedId: string): Promise<void> {
  if (!isUuid(unitId) || !isUuid(feedId)) {
    notFound();
  }
  const supabase = await createClient();
  const result = await requestIcalSync(supabase, feedId);
  if (result.status === "error") {
    return failOnDbError({ error: result.error }, "Could not request a sync");
  }
  if (result.status === "not_found") {
    notFound();
  }
  await notifyIcalSync({
    feedId,
    source: result.source,
    slot: result.slot,
    syncVersion: result.syncVersion,
  });
  revalidatePath(unitPath(unitId));
}

// Makes a new export link for the unit (members only, checked by the database). The old link
// stops working at once. The new token is never logged; the page reloads and reads it.
export async function rotateIcalExportTokenAction(unitId: string): Promise<void> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("rotate_ical_export_token", { unit_id: unitId });
  if (error?.code === "42501") {
    notFound();
  }
  if (error) {
    return failOnDbError({ error }, "Could not make a new export link");
  }
  revalidatePath(unitPath(unitId));
}
