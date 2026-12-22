import type { SupabaseClient } from "@supabase/supabase-js";
import { formatStayDate, holdIsPast } from "@/lib/bookings";
import type { DbError } from "@/lib/db-errors";
import { formatPrice } from "@/lib/unit-display";

// The host's booking list (/dashboard/bookings) and the guest's trip list (/trips) (issue #163):
// row shapes, parsers, status texts and loaders. Nothing here imports next/*; the pages turn a
// failed load into failOnDbError.

const BOOKING_STATUS_TEXT: Record<string, string> = {
  hold: "Waiting for payment",
  confirmed: "Confirmed",
  expired: "Expired",
  cancelled: "Cancelled",
};

// A hold past hold_expires_at reads "Expired", as on the trip page (tripView).
export function bookingStatusText(status: string, holdExpiresAt: string | null, now: Date): string {
  if (status === "hold" && holdIsPast(holdExpiresAt, now)) {
    return "Expired";
  }
  return BOOKING_STATUS_TEXT[status] ?? status;
}

// The skip reasons of a positive payout (skip_transfer, issue #200).
const SKIPPED_PAYOUT_TEXT: Record<string, string> = {
  refunded_outside_app: "Not paid out (refunded)",
  disputed: "Not paid out (disputed)",
};

export const PAYOUT_FAILED_TEXT = "Payout problem, we are looking into it";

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
  hold_expires_at: string | null;
  unit_name: string;
  guest_name: string;
  transfer_status: string;
  transfer_amount_cents: number | null;
  transferred_at: string | null;
  transfer_last_error: string | null;
  payment_status: string | null;
  // hasOpenConflict (issues #166, #210): the list and the booking page show a badge.
  has_conflict: boolean;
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

// The UTC calendar date of a transfer timestamp: "2027-02-10T12:00:00+00:00" to "Wed, 10 Feb 2027".
export function formatSentDate(iso: string): string {
  return formatStayDate(new Date(iso).toISOString().slice(0, 10));
}

// What happens to the host's money for this booking (issue #165).
export function payoutText(row: HostBookingRow): string {
  if (
    row.transfer_status === "transferred" &&
    row.transferred_at !== null &&
    row.transfer_amount_cents !== null
  ) {
    return `Sent ${formatSentDate(row.transferred_at)}, ${formatPrice(row.transfer_amount_cents, row.currency)}`;
  }
  if (row.payment_status === "refund_pending" || row.payment_status === "refunded") {
    return "Not paid out (refunded)";
  }
  if (row.status === "cancelled") {
    return "Not paid out";
  }
  if (row.transfer_status === "skipped") {
    return SKIPPED_PAYOUT_TEXT[row.transfer_last_error ?? ""] ?? "Nothing to pay out";
  }
  if (row.transfer_status === "failed") {
    return PAYOUT_FAILED_TEXT;
  }
  if (row.status === "confirmed") {
    if (row.transfer_status === "none" && row.transfer_last_error !== null) {
      return "Waiting for your Stripe setup";
    }
    return "After check-out";
  }
  return "";
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asRows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

// The one badge rule of the booking list and the booking page (issue #210): an iCal conflict
// (booking_conflict row) open while resolved_at is null, or a payment conflict (a booking_event
// conflict with a reason) while the booking is still confirmed. A cancelled or expired booking's
// payment conflict was settled by its refund, so it shows no badge.
export function hasOpenConflict(status: string, conflicts: unknown, events: unknown): boolean {
  if (asRows(conflicts).some((row) => isRecord(row) && row.resolved_at === null)) {
    return true;
  }
  return (
    status === "confirmed" &&
    asRows(events).some(
      (row) =>
        isRecord(row) &&
        row.type === "conflict" &&
        isRecord(row.data) &&
        typeof row.data.reason === "string",
    )
  );
}

// The embedded payment (one per booking) comes back as an object or a one-element array.
function embeddedPaymentStatus(value: unknown): string | null {
  const payment = Array.isArray(value) ? value[0] : value;
  return isRecord(payment) ? stringOrNull(payment.status) : null;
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
      hold_expires_at: stringOrNull(row.hold_expires_at),
      unit_name: unit.name,
      guest_name: UNNAMED_GUEST_TEXT,
      transfer_status: typeof row.transfer_status === "string" ? row.transfer_status : "none",
      transfer_amount_cents:
        typeof row.transfer_amount_cents === "number" ? row.transfer_amount_cents : null,
      transferred_at: stringOrNull(row.transferred_at),
      transfer_last_error: stringOrNull(row.transfer_last_error),
      payment_status: embeddedPaymentStatus(row.payment),
      // The iCal half; loadHostBookings adds the payment conflict events.
      has_conflict: hasOpenConflict(row.status as string, row.booking_conflict, []),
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

// booking_event rows grouped by booking id.
function eventsByBooking(data: unknown): Map<string, unknown[]> {
  const byBooking = new Map<string, unknown[]>();
  for (const row of asRows(data)) {
    if (isRecord(row) && typeof row.booking_id === "string") {
      byBooking.set(row.booking_id, [...(byBooking.get(row.booking_id) ?? []), row]);
    }
  }
  return byBooking;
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
      "id, status, start_date, end_date, guests_count, total_cents, currency, hold_expires_at, transfer_status, transfer_amount_cents, transferred_at, transfer_last_error, property_unit!booking_unit_fkey(name), payment!payment_booking_fkey(status), booking_conflict!booking_conflict_booking_fkey(resolved_at)",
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
  const conflicts = await supabase
    .from("booking_event")
    .select("booking_id, type, data")
    .eq("type", "conflict")
    .in(
      "booking_id",
      rows.map((row) => row.id),
    );
  if (conflicts.error) {
    return { failed: { status: conflicts.status, error: conflicts.error } };
  }
  const events = eventsByBooking(conflicts.data);
  return {
    rows: withGuestNames(rows, guestNamesById(names.data)).map((row) => ({
      ...row,
      has_conflict: row.has_conflict || hasOpenConflict(row.status, [], events.get(row.id) ?? []),
    })),
  };
}

// The caller's own bookings; a caller without a guest row gets none.
export async function loadGuestTrips(supabase: SupabaseClient): Promise<LoadResult<GuestTripRow>> {
  const result = await supabase.rpc("guest_trips");
  if (result.error) {
    return { failed: { status: result.status, error: result.error } };
  }
  return { rows: parseGuestTrips(result.data) };
}

// The host's list order: stays not over yet first, the closest check-in on top; then past stays,
// the most recent first. Dates are YYYY-MM-DD strings, so they compare as text.
export function sortForHost<T extends { start_date: string; end_date: string }>(
  rows: T[],
  today: string,
): T[] {
  const upcoming = rows
    .filter((row) => row.end_date >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  const past = rows
    .filter((row) => row.end_date < today)
    .sort((a, b) => b.start_date.localeCompare(a.start_date));
  return [...upcoming, ...past];
}
