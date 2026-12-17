import type { SupabaseClient } from "@supabase/supabase-js";
import { type DbError, dbErrorText, isPricePeriodOverlap } from "@/lib/db-errors";
import { NIGHTLY_PRICE_TEXT, priceToCents, type Parsed, type RawValues } from "@/lib/form-values";
import { updateWithVersion, type VersionedResult } from "@/lib/optimistic-update";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { priceInputValue } from "@/lib/unit-display";

// The Seasonal prices section of a unit (issue #96): nightly prices for date ranges
// [start_date, end_date). The database refuses overlapping periods of one unit
// (price_period_no_overlap, 23P01); the overlap message is built after that refusal, never from a
// pre-check, so two tabs saving at once cannot both pass.

const NAME_MAX = 100;
export const PRICE_PERIOD_NAME_TEXT = `Enter a name of 1 to ${NAME_MAX} characters.`;
export const PRICE_PERIOD_DATES_TEXT = "Enter a start date and an end date after it.";
export const PRICE_PERIOD_PRICE_TEXT = NIGHTLY_PRICE_TEXT;
export const PRICE_PERIOD_ADDED_TEXT = "Seasonal price added.";
export const OVERLAP_FALLBACK_TEXT = "These dates overlap another seasonal price.";

export function overlapText(name: string): string {
  return `These dates overlap ${name}.`;
}

export type PricePeriodValue = {
  name: string;
  start_date: string;
  end_date: string;
  nightly_price_cents: number;
};

export type PricePeriodRow = PricePeriodValue & { id: string; updated_at: string };

const FIELDS = ["name", "start_date", "end_date", "nightly_price"] as const;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

// A real calendar date as YYYY-MM-DD (2030-02-30 is refused), else null.
function parseDate(input: string): string | null {
  const text = input.trim();
  const match = DATE_PATTERN.exec(text);
  if (!match) {
    return null;
  }
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? text
    : null;
}

// Never reads tenant_id, property_unit_id or id: those come from the route and the unit row.
export function parsePricePeriodForm(formData: FormData): Parsed<PricePeriodValue> {
  const values: RawValues = {};
  for (const field of FIELDS) {
    const raw = formData.get(field);
    values[field] = typeof raw === "string" ? raw : "";
  }
  const name = values.name.trim();
  if (name.length < 1 || name.length > NAME_MAX) {
    return { ok: false, error: PRICE_PERIOD_NAME_TEXT, values };
  }
  const start = parseDate(values.start_date);
  const end = parseDate(values.end_date);
  // ISO dates compare correctly as strings.
  if (start === null || end === null || end <= start) {
    return { ok: false, error: PRICE_PERIOD_DATES_TEXT, values };
  }
  const cents = priceToCents(values.nightly_price);
  if (cents === null) {
    return { ok: false, error: PRICE_PERIOD_PRICE_TEXT, values };
  }
  return {
    ok: true,
    value: { name, start_date: start, end_date: end, nightly_price_cents: cents },
    values,
  };
}

export function pricePeriodFormValues(row: PricePeriodValue): RawValues {
  return {
    name: row.name,
    start_date: row.start_date,
    end_date: row.end_date,
    nightly_price: priceInputValue(row.nightly_price_cents),
  };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
});

// "1 Jul 2030 to 1 Aug 2030 (end not included)". Dates are calendar days, formatted in UTC so the
// server's time zone never shifts them.
export function periodDatesText(row: Pick<PricePeriodValue, "start_date" | "end_date">): string {
  const format = (date: string) => DATE_FORMAT.format(new Date(`${date}T00:00:00Z`));
  return `${format(row.start_date)} to ${format(row.end_date)} (end not included)`;
}

const COLUMNS = "id, name, start_date, end_date, nightly_price_cents, updated_at";

export async function loadPricePeriods(
  supabase: SupabaseClient,
  unitId: string,
): Promise<PricePeriodRow[]> {
  const { data, error, status } = await supabase
    .from("price_period")
    .select(COLUMNS)
    .eq("property_unit_id", unitId)
    .order("start_date");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the seasonal prices");
  }
  return (data ?? []) as PricePeriodRow[];
}

type AddResult =
  { status: "created" } | { status: "not_found" } | { status: "error"; error: DbError };

// The unit is re-read under RLS; tenant_id comes from that row, never from the form.
export async function addPricePeriod(
  supabase: SupabaseClient,
  unitId: string,
  value: PricePeriodValue,
): Promise<AddResult> {
  const { data: unit, error: unitError } = await supabase
    .from("property_unit")
    .select("id, tenant_id")
    .eq("id", unitId)
    .maybeSingle();
  if (unitError) {
    return { status: "error", error: unitError };
  }
  if (!unit) {
    return { status: "not_found" };
  }
  const { error } = await supabase.from("price_period").insert({
    tenant_id: (unit as { tenant_id: string }).tenant_id,
    property_unit_id: unitId,
    ...value,
  });
  if (error) {
    return { status: "error", error };
  }
  return { status: "created" };
}

// Saves only while updated_at still equals the version the form loaded, and only a period of
// `unitId`: RLS scopes to the tenant, not the unit.
export async function updatePricePeriod(
  supabase: SupabaseClient,
  unitId: string,
  periodId: string,
  loadedUpdatedAt: string,
  value: PricePeriodValue,
): Promise<VersionedResult<PricePeriodRow>> {
  return updateWithVersion<PricePeriodRow>(
    supabase,
    "price_period",
    periodId,
    loadedUpdatedAt,
    { ...value },
    COLUMNS,
    { property_unit_id: unitId },
  );
}

type RemoveResult =
  { status: "removed" } | { status: "not_found" } | { status: "error"; error: DbError };

export async function removePricePeriod(
  supabase: SupabaseClient,
  unitId: string,
  periodId: string,
): Promise<RemoveResult> {
  const { data, error } = await supabase
    .from("price_period")
    .delete()
    .eq("id", periodId)
    .eq("property_unit_id", unitId)
    .select("id");
  if (error) {
    return { status: "error", error };
  }
  return (data ?? []).length > 0 ? { status: "removed" } : { status: "not_found" };
}

// The first period of the unit overlapping [start, end), other than the one being edited. Null
// when none is found or the read fails: the message then falls back to OVERLAP_FALLBACK_TEXT.
async function findOverlappingPeriodName(
  supabase: SupabaseClient,
  unitId: string,
  value: Pick<PricePeriodValue, "start_date" | "end_date">,
  excludeId?: string,
): Promise<string | null> {
  let query = supabase
    .from("price_period")
    .select("name")
    .eq("property_unit_id", unitId)
    .lt("start_date", value.end_date)
    .gt("end_date", value.start_date);
  if (excludeId) {
    query = query.neq("id", excludeId);
  }
  const { data, error } = await query.order("start_date").limit(1).maybeSingle();
  if (error || !data) {
    return null;
  }
  return (data as { name: string }).name;
}

// The form message for a write the database refused. Called only after the refusal.
export async function pricePeriodErrorText(
  supabase: SupabaseClient,
  unitId: string,
  value: PricePeriodValue,
  error: DbError,
  excludeId?: string,
): Promise<string> {
  if (!isPricePeriodOverlap(error)) {
    return dbErrorText(error);
  }
  const name = await findOverlappingPeriodName(supabase, unitId, value, excludeId);
  return name === null ? OVERLAP_FALLBACK_TEXT : overlapText(name);
}
