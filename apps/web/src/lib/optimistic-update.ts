import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbError } from "@/lib/db-errors";

// Optimistic locking for the dashboard edit forms: a save succeeds only while the row's
// updated_at still equals the value the form loaded.

export const CONFLICT_TEXT = "Someone else changed this. Reload to see their version.";
export const NOT_FOUND_TEXT = "This item was not found. It may have been deleted.";
export const STALE_FORM_TEXT = "This form is out of date. Reload and try again.";

export type VersionedTable = "property" | "property_unit" | "kb_document" | "price_period";

export type VersionedResult<T> =
  | { status: "saved"; row: T }
  | { status: "conflict" }
  | { status: "not_found" }
  | { status: "error"; error: DbError };

// The version the form loaded (hidden `loaded_updated_at`), or null when it is missing or blank,
// so the action can refuse the save before any database call. Returned untouched, see below.
export function readLoadedVersion(formData: FormData): string | null {
  const raw = formData.get("loaded_updated_at");
  if (typeof raw !== "string" || raw.trim() === "") {
    return null;
  }
  return raw;
}

// `loadedUpdatedAt` is the exact string Postgres returned and is passed through untouched: no
// `new Date`, no `toISOString`. Postgres keeps microseconds, a JavaScript Date only milliseconds,
// so a round trip through Date would never match and every save would look like a conflict.
// `scope` adds equality filters to both queries, so a row outside it is not_found, never conflict.
export async function updateWithVersion<T>(
  supabase: SupabaseClient,
  table: VersionedTable,
  id: string,
  loadedUpdatedAt: string,
  patch: Record<string, unknown>,
  columns: string,
  scope: Record<string, string> = {},
): Promise<VersionedResult<T>> {
  let update = supabase.from(table).update(patch).eq("id", id).eq("updated_at", loadedUpdatedAt);
  for (const [column, value] of Object.entries(scope)) {
    update = update.eq(column, value);
  }
  const { data, error } = await update.select(columns);
  if (error) {
    return { status: "error", error };
  }
  const rows = (data ?? []) as T[];
  if (rows.length > 0) {
    return { status: "saved", row: rows[0] };
  }

  // Zero rows: either someone saved first (the row still exists) or it is gone or hidden by RLS.
  let reread = supabase.from(table).select("id").eq("id", id);
  for (const [column, value] of Object.entries(scope)) {
    reread = reread.eq(column, value);
  }
  const { data: existing, error: readError } = await reread.maybeSingle();
  if (readError) {
    return { status: "error", error: readError };
  }
  return existing ? { status: "conflict" } : { status: "not_found" };
}
