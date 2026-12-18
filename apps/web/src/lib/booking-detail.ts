import type { SupabaseClient } from "@supabase/supabase-js";
import {
  guestNamesById,
  hasOpenConflict,
  PAYOUT_FAILED_TEXT,
  parseHostBookings,
  withGuestNames,
  type HostBookingRow,
} from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import { dbErrorText, type DbError } from "@/lib/db-errors";
import { ICAL_SOURCE_LABELS, type IcalSource } from "@/lib/ical-sources";

// The host's page of one booking (/dashboard/bookings/<id>, issue #166): loader, parsers, event
// and conflict texts, and the cancel error texts. Nothing here imports next/*; the page turns a
// failed load into failOnDbError. Never a feed URL, a UID or a Stripe id.

export type BookingEventRow = {
  id: number;
  type: string;
  data: Record<string, unknown>;
  created_at: string;
};

export type BookingConflictRow = {
  id: string;
  start_date: string;
  end_date: string;
  resolved_at: string | null;
  resolution: string | null;
  source: string | null;
};

type HostBookingDetail = {
  booking: HostBookingRow;
  events: BookingEventRow[];
  conflicts: BookingConflictRow[];
};

export type HostBookingLoad =
  HostBookingDetail | { notFound: true } | { failed: { status?: number; error: DbError } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function parseBookingEvents(data: unknown): BookingEventRow[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data.flatMap((row) =>
    isRecord(row) &&
    typeof row.id === "number" &&
    typeof row.type === "string" &&
    typeof row.created_at === "string"
      ? [
          {
            id: row.id,
            type: row.type,
            data: isRecord(row.data) ? row.data : {},
            created_at: row.created_at,
          },
        ]
      : [],
  );
}

// booking_conflict rows with the embedded feed's source (one feed per conflict).
export function parseBookingConflicts(data: unknown): BookingConflictRow[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data.flatMap((row) => {
    if (
      !isRecord(row) ||
      typeof row.id !== "string" ||
      typeof row.start_date !== "string" ||
      typeof row.end_date !== "string"
    ) {
      return [];
    }
    const feed = Array.isArray(row.ical_feed) ? row.ical_feed[0] : row.ical_feed;
    return [
      {
        id: row.id,
        start_date: row.start_date,
        end_date: row.end_date,
        resolved_at: stringOrNull(row.resolved_at),
        resolution: stringOrNull(row.resolution),
        source: isRecord(feed) ? stringOrNull(feed.source) : null,
      },
    ];
  });
}

// "Airbnb", "Booking.com", "VRBO", or "Other calendar" for any other source.
export function sourceLabel(source: string | null): string {
  if (source && source !== "other" && source in ICAL_SOURCE_LABELS) {
    return ICAL_SOURCE_LABELS[source as IcalSource];
  }
  return "Other calendar";
}

function stay(startDate: string, endDate: string): string {
  return `${formatStayDate(startDate)} to ${formatStayDate(endDate)}`;
}

// The notice of a payment conflict event (M4.5: it carries a reason), else null.
export function paymentConflictText(event: BookingEventRow): string | null {
  if (event.type !== "conflict" || typeof event.data.reason !== "string") {
    return null;
  }
  switch (event.data.reason) {
    case "payment_mismatch":
      return "A payment did not match this booking. It is being refunded in full.";
    case "booking_cancelled":
      return "The guest paid after the booking was cancelled. The payment is being refunded in full.";
    case "nights_taken":
      return "The guest paid after the hold ended and the nights were no longer free. The payment is being refunded in full.";
    case "blocked_date_overlap":
      return event.data.late_hold === true
        ? "Possible double booking: the guest paid after the hold ran out, and another calendar now blocks some of these nights."
        : "The guest paid after the hold ended and the nights were no longer free. The payment is being refunded in full.";
    default:
      return "There is a problem with a payment for this booking.";
  }
}

// One line of the booking's history.
// The status line of a cancelled booking whose refund will not go through by itself.
export function refundProblemText(events: BookingEventRow[]): string | null {
  const failed = events.find(
    (event) => event.type === "payment_failed" && event.data.reason === "refund_failed",
  );
  if (!failed) {
    return null;
  }
  return failed.data.cause === "disputed"
    ? "Cancelled. This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard."
    : "Cancelled. The refund failed. A manual refund is needed.";
}

export function eventText(event: BookingEventRow): string {
  switch (event.type) {
    case "hold_created":
      return "Hold created";
    case "checkout_opened":
      return "Checkout opened";
    case "paid":
      return event.data.late === true ? "Paid after the hold ended" : "Paid";
    case "payment_after_expiry":
      return "Paid after the hold ended";
    case "payment_failed":
      if (event.data.reason !== "refund_failed") {
        return "A payment did not match the booking";
      }
      return event.data.cause === "disputed"
        ? "The payment is disputed in Stripe. No refund was made."
        : "The refund failed. A manual refund is needed.";
    case "expired":
      return "Hold expired";
    case "cancelled":
      return event.data.by === "host" ? "Cancelled by the host" : "Cancelled";
    case "conflict":
      return (
        paymentConflictText(event) ??
        `Possible double booking: ${sourceLabel(stringOrNull(event.data.source))} blocks some of these nights`
      );
    case "refund_requested":
      return "Refund requested";
    case "refunded":
      return "Refunded";
    case "transferred":
      return "Paid out to you";
    case "transfer_skipped":
      return "Not paid out: refunded or disputed in Stripe";
    case "transfer_failed":
      return PAYOUT_FAILED_TEXT;
    default:
      return event.type;
  }
}

export function conflictText(conflict: BookingConflictRow): string {
  return `${sourceLabel(conflict.source)} shows ${stay(conflict.start_date, conflict.end_date)}`;
}

// The payout was skipped because the charge was refunded or disputed in Stripe (skip_transfer):
// the money already went back, so a cancel would ask Stripe for a second refund.
export function isRefundedOutsideApp(row: HostBookingRow): boolean {
  return (
    row.status === "confirmed" &&
    row.transfer_status === "skipped" &&
    (row.transfer_last_error === "refunded_outside_app" || row.transfer_last_error === "disputed")
  );
}

// Confirmed and not paid out to the host (claimed or sent payouts need a transfer reversal).
export function canCancel(row: HostBookingRow): boolean {
  return (
    row.status === "confirmed" &&
    (row.transfer_status === "none" || row.transfer_status === "skipped") &&
    !isRefundedOutsideApp(row)
  );
}

export function isPaidOut(row: HostBookingRow): boolean {
  return (
    row.status === "confirmed" &&
    (row.transfer_status === "pending" || row.transfer_status === "transferred")
  );
}

export const BAD_BOOKING_TEXT = "This booking could not be found.";
export const REFUND_RETRY_TEXT = "Cancelled. The refund is being retried.";

export const BOOKING_TRANSFERRED_TEXT =
  "This booking was already paid out to you, so it cannot be cancelled here. Contact support.";
export const BOOKING_NOT_CONFIRMED_TEXT = "Only a confirmed booking can be cancelled.";
export const CANCEL_FORBIDDEN_TEXT = "You cannot cancel this booking.";
export const REFUNDED_OUTSIDE_APP_TEXT =
  "This booking was refunded or disputed in Stripe. Handle it in the Stripe dashboard.";

// cancel_booking_by_host raises P0001 booking_transferred, refunded_outside_app or
// booking_not_confirmed, 42501 for a booking of another tenant. supabase/tests/booking_conflict.test.sql
// and supabase/tests/booking_switch_follow_ups.test.sql pin them.
export function cancelErrorText(error: DbError): string {
  if (error.code === "P0001" && error.message.includes("booking_transferred")) {
    return BOOKING_TRANSFERRED_TEXT;
  }
  if (error.code === "P0001" && error.message.includes("refunded_outside_app")) {
    return REFUNDED_OUTSIDE_APP_TEXT;
  }
  if (error.code === "P0001" && error.message.includes("booking_not_confirmed")) {
    return BOOKING_NOT_CONFIRMED_TEXT;
  }
  if (error.code === "42501") {
    return CANCEL_FORBIDDEN_TEXT;
  }
  return dbErrorText(error);
}

// RLS decides (no tenant filter): a guest, a stranger or another tenant's member gets no row.
export async function loadHostBooking(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<HostBookingLoad> {
  const booking = await supabase
    .from("booking")
    .select(
      "id, status, start_date, end_date, guests_count, total_cents, currency, hold_expires_at, transfer_status, transfer_amount_cents, transferred_at, transfer_last_error, property_unit!booking_unit_fkey(name), payment!payment_booking_fkey(status)",
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (booking.error) {
    return { failed: { status: booking.status, error: booking.error } };
  }
  const row = parseHostBookings(booking.data ? [booking.data] : [])[0];
  if (!row) {
    return { notFound: true };
  }

  const events = await supabase
    .from("booking_event")
    .select("id, type, data, created_at")
    .eq("booking_id", bookingId)
    .order("created_at", { ascending: true });
  if (events.error) {
    return { failed: { status: events.status, error: events.error } };
  }
  const conflicts = await supabase
    .from("booking_conflict")
    .select(
      "id, start_date, end_date, resolved_at, resolution, ical_feed!booking_conflict_ical_feed_fkey(source)",
    )
    .eq("booking_id", bookingId)
    .order("detected_at", { ascending: true });
  if (conflicts.error) {
    return { failed: { status: conflicts.status, error: conflicts.error } };
  }
  const names = await supabase.rpc("booking_guest_names", { booking_ids: [bookingId] });
  if (names.error) {
    return { failed: { status: names.status, error: names.error } };
  }

  const parsedConflicts = parseBookingConflicts(conflicts.data);
  return {
    booking: {
      ...withGuestNames([row], guestNamesById(names.data))[0]!,
      has_conflict: hasOpenConflict(row.status, conflicts.data, events.data),
    },
    events: parseBookingEvents(events.data),
    conflicts: parsedConflicts,
  };
}
