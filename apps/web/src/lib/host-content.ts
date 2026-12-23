import type { SupabaseClient } from "@supabase/supabase-js";
import { isSeasonalCurrencyLocked, type DbError } from "@/lib/db-errors";
import type { KbValue, PropertyValue, UnitValue } from "@/lib/form-values";
import { updateWithVersion, type VersionedResult } from "@/lib/optimistic-update";
import type { Membership } from "@/lib/permissions";
import { failOnDbError } from "@/lib/supabase/db-failure";

// Data functions behind the dashboard property, unit and knowledge base pages, shared by the
// server actions and the integration test. Every query runs as the logged-in user; RLS decides
// what comes back, so there is no tenant filter. tenant_id is never taken from a form: a create
// reads it from the caller's owned membership (property) or the parent property row (unit, kb).

export const UNIT_DELETE_CONFIRM_TEXT = "Guests will no longer be able to message about this unit.";

export type PropertyRow = {
  id: string;
  tenant_id: string;
  name: string;
  address: string | null;
  timezone: string;
  updated_at: string;
};

export type UnitRow = {
  id: string;
  tenant_id: string;
  property_id: string;
  name: string;
  type: string;
  description: string | null;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  check_in_time: string | null;
  check_out_time: string | null;
  amenities: string[];
  house_rules: string | null;
  chat_enabled: boolean;
  updated_at: string;
};

export type KbRow = {
  id: string;
  tenant_id: string;
  property_id: string;
  property_unit_id: string | null;
  kind: string;
  title: string;
  body: string;
  secret: boolean;
  updated_at: string;
  confirmed_at: string;
};

export type UnitSummary = { id: string; name: string; chat_enabled: boolean; updated_at: string };
export type KbSummary = {
  id: string;
  title: string;
  property_unit_id: string | null;
  kind: string;
  body: string;
  secret: boolean;
  updated_at: string;
  confirmed_at: string;
  kb_review_due: boolean;
};

// An entry on the knowledge base page of every property. Never the body.
export type KbListEntry = {
  id: string;
  title: string;
  property_unit_id: string | null;
  confirmed_at: string;
  kb_review_due: boolean;
  property: { name: string } | null;
  property_unit: { name: string } | null;
};

const PROPERTY_COLUMNS = "id, tenant_id, name, address, timezone, updated_at";
// Never ical_export_token, hashes or embeddings.
const UNIT_COLUMNS =
  "id, tenant_id, property_id, name, type, description, max_guests, nightly_price_cents, currency, check_in_time, check_out_time, amenities, house_rules, chat_enabled, updated_at";
const KB_COLUMNS =
  "id, tenant_id, property_id, property_unit_id, kind, title, body, secret, updated_at, confirmed_at";
// content_hash (set by the database from title and body) is read back after a save only to name
// the kb/changed event, together with updated_at; members may read the hash of their own text.
const KB_SAVED_COLUMNS = `${KB_COLUMNS}, content_hash`;

export type KbSavedRow = KbRow & { content_hash: string };

export type CreateResult =
  | { status: "created"; id: string }
  | { status: "not_found" }
  | { status: "not_allowed" }
  | { status: "bad_unit" }
  | { status: "error"; error: DbError };

export type KbCreateResult =
  | Exclude<CreateResult, { status: "created" }>
  | { status: "created"; id: string; contentHash: string; updatedAt: string };

export type ConfirmResult =
  | { status: "confirmed"; propertyId: string }
  | { status: "not_found" }
  | { status: "error"; error: DbError };

export type DeleteResult =
  | { status: "deleted"; propertyId: string }
  | { status: "not_found" }
  | { status: "error"; error: DbError };

// The caller's memberships. The user_id filter is required: members see every membership of
// their tenants.
export async function loadMemberships(
  supabase: SupabaseClient,
  userId: string,
): Promise<Membership[]> {
  const { data, error, status } = await supabase
    .from("tenant_member")
    .select("tenant_id, role")
    .eq("user_id", userId);
  if (error) {
    return failOnDbError({ status, error }, "Could not load memberships");
  }
  return data as Membership[];
}

export async function loadPropertyForEdit(
  supabase: SupabaseClient,
  propertyId: string,
): Promise<{ property: PropertyRow; units: UnitSummary[]; kb: KbSummary[] } | null> {
  const {
    data: property,
    error,
    status,
  } = await supabase.from("property").select(PROPERTY_COLUMNS).eq("id", propertyId).maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the property");
  }
  if (!property) {
    return null;
  }
  const units = await supabase
    .from("property_unit")
    .select("id, name, chat_enabled, updated_at")
    .eq("property_id", propertyId)
    .order("name");
  if (units.error) {
    return failOnDbError(units, "Could not load the units");
  }
  const kb = await supabase
    .from("kb_document")
    .select(
      "id, title, property_unit_id, kind, body, secret, updated_at, confirmed_at, kb_review_due",
    )
    .eq("property_id", propertyId)
    .order("kb_review_due", { ascending: false })
    .order("title");
  if (kb.error) {
    return failOnDbError(kb, "Could not load the knowledge base");
  }
  return {
    property: property as PropertyRow,
    units: units.data as UnitSummary[],
    kb: kb.data as KbSummary[],
  };
}

// Every entry of the caller's tenants, those due for review first. kb_review_due is a computed field:
// the database holds the rule (private.kb_review_due).
export async function loadKbEntries(supabase: SupabaseClient): Promise<KbListEntry[]> {
  const { data, error, status } = await supabase
    .from("kb_document")
    .select(
      "id, title, property_unit_id, confirmed_at, kb_review_due, property(name), property_unit(name)",
    )
    .order("kb_review_due", { ascending: false })
    .order("title");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the knowledge base");
  }
  return data as unknown as KbListEntry[];
}

export async function loadUnitForEdit(
  supabase: SupabaseClient,
  unitId: string,
): Promise<UnitRow | null> {
  const { data, error, status } = await supabase
    .from("property_unit")
    .select(UNIT_COLUMNS)
    .eq("id", unitId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the unit");
  }
  return data as UnitRow | null;
}

export async function loadKbForEdit(
  supabase: SupabaseClient,
  kbId: string,
): Promise<{ entry: KbRow; units: { id: string; name: string }[] } | null> {
  const { data, error, status } = await supabase
    .from("kb_document")
    .select(KB_COLUMNS)
    .eq("id", kbId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the entry");
  }
  if (!data) {
    return null;
  }
  const entry = data as KbRow;
  const units = await supabase
    .from("property_unit")
    .select("id, name")
    .eq("property_id", entry.property_id)
    .order("name");
  if (units.error) {
    return failOnDbError(units, "Could not load the units");
  }
  return { entry, units: units.data as { id: string; name: string }[] };
}

// The parent property re-read under RLS: its tenant_id is the one a child row gets.
async function readParentProperty(
  supabase: SupabaseClient,
  propertyId: string,
): Promise<{ id: string; tenant_id: string } | null | DbError> {
  const { data, error } = await supabase
    .from("property")
    .select("id, tenant_id")
    .eq("id", propertyId)
    .maybeSingle();
  return error ?? (data as { id: string; tenant_id: string } | null);
}

function isDbError(value: unknown): value is DbError {
  return typeof value === "object" && value !== null && "message" in value;
}

// Whether the unit belongs to the property, read under RLS. The composite foreign key on
// kb_document is the final guard.
async function unitInProperty(
  supabase: SupabaseClient,
  unitId: string,
  propertyId: string,
): Promise<boolean | DbError> {
  const { data, error } = await supabase
    .from("property_unit")
    .select("id")
    .eq("id", unitId)
    .eq("property_id", propertyId)
    .maybeSingle();
  return error ?? data !== null;
}

export async function createProperty(
  supabase: SupabaseClient,
  userId: string,
  value: PropertyValue,
): Promise<CreateResult> {
  // A login owns at most one tenant (tenant_member_one_owned_tenant_per_user_key).
  const owned = await supabase
    .from("tenant_member")
    .select("tenant_id")
    .eq("user_id", userId)
    .eq("role", "owner")
    .maybeSingle();
  if (owned.error) {
    return { status: "error", error: owned.error };
  }
  if (!owned.data) {
    return { status: "not_allowed" };
  }
  const { data, error } = await supabase
    .from("property")
    .insert({
      tenant_id: owned.data.tenant_id,
      name: value.name,
      address: value.address,
      timezone: value.timezone,
    })
    .select("id")
    .single();
  if (error) {
    return { status: "error", error };
  }
  return { status: "created", id: data.id };
}

export async function createUnit(
  supabase: SupabaseClient,
  propertyId: string,
  value: UnitValue,
): Promise<CreateResult> {
  const parent = await readParentProperty(supabase, propertyId);
  if (isDbError(parent)) {
    return { status: "error", error: parent };
  }
  if (!parent) {
    return { status: "not_found" };
  }
  const { data, error } = await supabase
    .from("property_unit")
    .insert({ ...unitPatch(value), tenant_id: parent.tenant_id, property_id: parent.id })
    .select("id")
    .single();
  if (error) {
    return { status: "error", error };
  }
  return { status: "created", id: data.id };
}

export async function createKbEntry(
  supabase: SupabaseClient,
  propertyId: string,
  value: KbValue,
): Promise<KbCreateResult> {
  const parent = await readParentProperty(supabase, propertyId);
  if (isDbError(parent)) {
    return { status: "error", error: parent };
  }
  if (!parent) {
    return { status: "not_found" };
  }
  if (value.property_unit_id !== null) {
    const inProperty = await unitInProperty(supabase, value.property_unit_id, parent.id);
    if (isDbError(inProperty)) {
      return { status: "error", error: inProperty };
    }
    if (!inProperty) {
      return { status: "bad_unit" };
    }
  }
  const { data, error } = await supabase
    .from("kb_document")
    .insert({ ...kbPatch(value), tenant_id: parent.tenant_id, property_id: parent.id })
    .select("id, content_hash, updated_at")
    .single();
  if (error) {
    return { status: "error", error };
  }
  return {
    status: "created",
    id: data.id,
    contentHash: data.content_hash,
    updatedAt: data.updated_at,
  };
}

// Patches carry only the parsed form value: never tenant_id, property_id, id, kind, hashes or
// embeddings (the database refuses those for kb_document anyway).
function unitPatch(value: UnitValue): Record<string, unknown> {
  return {
    name: value.name,
    type: value.type,
    description: value.description,
    max_guests: value.max_guests,
    nightly_price_cents: value.nightly_price_cents,
    currency: value.currency,
    check_in_time: value.check_in_time,
    check_out_time: value.check_out_time,
    amenities: value.amenities,
    house_rules: value.house_rules,
    chat_enabled: value.chat_enabled,
  };
}

function kbPatch(value: KbValue): Record<string, unknown> {
  return {
    title: value.title,
    body: value.body,
    property_unit_id: value.property_unit_id,
    secret: value.secret,
  };
}

export async function updateProperty(
  supabase: SupabaseClient,
  propertyId: string,
  loadedUpdatedAt: string,
  value: PropertyValue,
): Promise<VersionedResult<PropertyRow>> {
  return updateWithVersion<PropertyRow>(
    supabase,
    "property",
    propertyId,
    loadedUpdatedAt,
    { name: value.name, address: value.address, timezone: value.timezone },
    PROPERTY_COLUMNS,
  );
}

export function seasonalCurrencyText(currency: string): string {
  return `This unit has seasonal prices in ${currency}. Delete or change them first.`;
}

// Seasonal prices are bare cents in the unit currency, so a currency change while any exist would
// silently re-label them all. The database refuses it (price_period_unit_currency_fkey, ON UPDATE
// RESTRICT), also for a season added in another tab after the pre-check below; the pre-check only
// avoids a write that is already known to fail. Both map to currency_locked.
export async function updateUnit(
  supabase: SupabaseClient,
  unitId: string,
  loadedUpdatedAt: string,
  value: UnitValue,
): Promise<VersionedResult<UnitRow> | { status: "currency_locked"; currency: string }> {
  const { data: stored, error: readError } = await supabase
    .from("property_unit")
    .select("currency")
    .eq("id", unitId)
    .maybeSingle();
  if (readError) {
    return { status: "error", error: readError };
  }
  if (!stored) {
    return { status: "not_found" };
  }
  const storedCurrency = (stored as { currency: string }).currency;
  if (storedCurrency !== value.currency) {
    const { count, error: countError } = await supabase
      .from("price_period")
      .select("id", { count: "exact", head: true })
      .eq("property_unit_id", unitId);
    if (countError) {
      return { status: "error", error: countError };
    }
    if ((count ?? 0) > 0) {
      return { status: "currency_locked", currency: storedCurrency };
    }
  }
  const result = await updateWithVersion<UnitRow>(
    supabase,
    "property_unit",
    unitId,
    loadedUpdatedAt,
    unitPatch(value),
    UNIT_COLUMNS,
  );
  if (result.status === "error" && isSeasonalCurrencyLocked(result.error)) {
    return { status: "currency_locked", currency: storedCurrency };
  }
  return result;
}

export async function updateKbEntry(
  supabase: SupabaseClient,
  kbId: string,
  loadedUpdatedAt: string,
  value: KbValue,
): Promise<VersionedResult<KbSavedRow> | { status: "bad_unit" }> {
  if (value.property_unit_id !== null) {
    const { data: entry, error } = await supabase
      .from("kb_document")
      .select("id, property_id")
      .eq("id", kbId)
      .maybeSingle();
    if (error) {
      return { status: "error", error };
    }
    if (!entry) {
      return { status: "not_found" };
    }
    const inProperty = await unitInProperty(supabase, value.property_unit_id, entry.property_id);
    if (isDbError(inProperty)) {
      return { status: "error", error: inProperty };
    }
    if (!inProperty) {
      return { status: "bad_unit" };
    }
  }
  return updateWithVersion<KbSavedRow>(
    supabase,
    "kb_document",
    kbId,
    loadedUpdatedAt,
    kbPatch(value),
    KB_SAVED_COLUMNS,
  );
}

// "Still true": sets confirmed_at only, so an edit form loaded before still saves. Null means not
// found or not allowed.
export async function confirmKbEntry(
  supabase: SupabaseClient,
  kbId: string,
): Promise<ConfirmResult> {
  const { data, error } = await supabase.rpc("confirm_kb_entry", { kb_document_id: kbId });
  if (error) {
    return { status: "error", error };
  }
  const propertyId = data as string | null;
  return propertyId ? { status: "confirmed", propertyId } : { status: "not_found" };
}

// Zero rows means not found or not allowed: RLS turns a staff delete into a silent 0.
async function deleteRow(
  supabase: SupabaseClient,
  table: "property_unit" | "kb_document",
  id: string,
): Promise<DeleteResult> {
  const { data, error } = await supabase
    .from(table)
    .delete()
    .eq("id", id)
    .select("id, property_id");
  if (error) {
    return { status: "error", error };
  }
  const row = (data ?? [])[0] as { property_id: string } | undefined;
  return row ? { status: "deleted", propertyId: row.property_id } : { status: "not_found" };
}

export async function deleteUnit(supabase: SupabaseClient, unitId: string): Promise<DeleteResult> {
  return deleteRow(supabase, "property_unit", unitId);
}

export async function deleteKbEntry(supabase: SupabaseClient, kbId: string): Promise<DeleteResult> {
  return deleteRow(supabase, "kb_document", kbId);
}
