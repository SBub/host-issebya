import type { SupabaseClient } from "@supabase/supabase-js";
import { failOnDbError } from "@/lib/supabase/db-failure";
import type { UnitPhotoRow } from "@/lib/unit-photos";

// Server-only: failOnDbError reads next/headers, so this stays out of unit-photos.ts, which the
// photo uploader (a client component) imports.

const COLUMNS = "id, storage_path, position, alt_text";

export async function loadUnitPhotos(
  supabase: SupabaseClient,
  unitId: string,
): Promise<UnitPhotoRow[]> {
  const { data, error, status } = await supabase
    .from("unit_photo")
    .select(COLUMNS)
    .eq("property_unit_id", unitId)
    .order("position");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the photos");
  }
  return (data ?? []) as UnitPhotoRow[];
}
