import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbError } from "@/lib/db-errors";

// The host's booking list (/dashboard/bookings) and the guest's trip list (/trips) (issue #163):
// row shapes, parsers, status texts and loaders. Nothing here imports next/*; the pages turn a
// failed load into failOnDbError.

const BOOKING_STATUS_TEXT: Record<string, string> = {
  hold: "Waiting for payment",
  confirmed: "Confirmed",
  expired: "Expired",
  cancelled: "Cancelled",
};

export function bookingStatusText(status: string): string {
  return BOOKING_STATUS_TEXT[status] ?? status;
}

// A guest without a name (email OTP gives none).
const UNNAMED_GUEST_TEXT = "Guest";

export type HostBookingRow = {
  id: string;
  status: string;
  start_date: string;
  end_date: string;
  guests_count: number;
  total_cents: number;
  currency: string;
  unit_name: string;
  guest_name: string;
};

export type GuestTripRow = {
  booking_id: string;
  unit_name: string;
  status: string;
  start_date: string;
  end_date: string;
  nights: number;
  guests_count: number;
  total_cents: number;
  currency: string;
  hold_expires_at: string | null;
  payment_status: string | null;
  created_at: string;
};

export type LoadResult<T> = { rows: T[] } | { failed: { status?: number; error: DbError } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasStrings(row: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof row[key] === "string");
}

function hasNumbers(row: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof row[key] === "number");
}

const HOST_STRINGS = ["id", "status", "start_date", "end_date", "currency"] as const;
const HOST_NUMBERS = ["guests_count", "total_cents"] as const;

// The rows of the booking select with the embedded unit; malformed rows are dropped. The guest
// name is filled in later (UNNAMED_GUEST_TEXT until then).
export function parseHostBookings(data: unknown): HostBookingRow[] {
  if (!Array.isArray(data)) {
    return [];
  }
  const rows: HostBookingRow[] = [];
  for (const row of data) {
    if (!isRecord(row) || !hasStrings(row, HOST_STRINGS) || !hasNumbers(row, HOST_NUMBERS)) {
      continue;
    }
    const unit = row.property_unit;
    if (!isRecord(unit) || typeof unit.name !== "string") {
      continue;
    }
    rows.push({
      id: row.id as string,
      status: row.status as string,
      start_date: row.start_date as string,
      end_date: row.end_date as string,
      guests_count: row.guests_count as number,
      total_cents: row.total_cents as number,
      currency: row.currency as string,
      unit_name: unit.name,
      guest_name: UNNAMED_GUEST_TEXT,
    });
  }
  return rows;
}

// booking_guest_names rows to a map; a null name is left out (the row keeps UNNAMED_GUEST_TEXT).
export function guestNamesById(data: unknown): Map<string, string> {
  const names = new Map<string, string>();
  if (!Array.isArray(data)) {
    return names;
  }
  for (const row of data) {
    if (isRecord(row) && typeof row.booking_id === "string" && typeof row.guest_name === "string") {
      names.set(row.booking_id, row.guest_name);
    }
  }
  return names;
}

export function withGuestNames(
  rows: HostBookingRow[],
  names: Map<string, string>,
): HostBookingRow[] {
  return rows.map((row) => ({ ...row, guest_name: names.get(row.id) ?? UNNAMED_GUEST_TEXT }));
}

const TRIP_STRINGS = [
  "booking_id",
  "unit_name",
  "status",
  "start_date",
  "end_date",
  "currency",
  "created_at",
] as const;
const TRIP_NUMBERS = ["nights", "guests_count", "total_cents"] as const;

// guest_trips rows; malformed rows are dropped.
export function parseGuestTrips(data: unknown): GuestTripRow[] {
  if (!Array.isArray(data)) {
    return [];
  }
  const rows: GuestTripRow[] = [];
  for (const row of data) {
    if (!isRecord(row) || !hasStrings(row, TRIP_STRINGS) || !hasNumbers(row, TRIP_NUMBERS)) {
      continue;
    }
    rows.push({
      booking_id: row.booking_id as string,
      unit_name: row.unit_name as string,
      status: row.status as string,
      start_date: row.start_date as string,
      end_date: row.end_date as string,
      nights: row.nights as number,
      guests_count: row.guests_count as number,
      total_cents: row.total_cents as number,
      currency: row.currency as string,
      hold_expires_at: typeof row.hold_expires_at === "string" ? row.hold_expires_at : null,
      payment_status: typeof row.payment_status === "string" ? row.payment_status : null,
      created_at: row.created_at as string,
    });
  }
  return rows;
}

// RLS decides the tenant (no tenant filter); booking_guest_names adds the names, members only.
export async function loadHostBookings(
  supabase: SupabaseClient,
): Promise<LoadResult<HostBookingRow>> {
  const bookings = await supabase
    .from("booking")
    .select(
      "id, status, start_date, end_date, guests_count, total_cents, currency, property_unit!booking_unit_fkey(name)",
    )
    .order("start_date", { ascending: false })
    .limit(100);
  if (bookings.error) {
    return { failed: { status: bookings.status, error: bookings.error } };
  }
  const rows = parseHostBookings(bookings.data);
  if (rows.length === 0) {
    return { rows };
  }
  const names = await supabase.rpc("booking_guest_names", {
    booking_ids: rows.map((row) => row.id),
  });
  if (names.error) {
    return { failed: { status: names.status, error: names.error } };
  }
  return { rows: withGuestNames(rows, guestNamesById(names.data)) };
}

// The caller's own bookings; a caller without a guest row gets none.
export async function loadGuestTrips(supabase: SupabaseClient): Promise<LoadResult<GuestTripRow>> {
  const result = await supabase.rpc("guest_trips");
  if (result.error) {
    return { failed: { status: result.status, error: result.error } };
  }
  return { rows: parseGuestTrips(result.data) };
}
