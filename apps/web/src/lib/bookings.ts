import type { SupabaseClient } from "@supabase/supabase-js";
import { isAuthError } from "@/lib/auth-errors";
import { checkoutExpiresAt, openBookingCheckout, type BookingStripe } from "@/lib/booking-checkout";
import { BOOKING_OVERLAP_TEXT, isBookingOverlap, type DbError } from "@/lib/db-errors";

// The guest's booking flow (issue #162, D5): the plain sentences, the shapes of the booking RPCs
// and the Pay logic shared by the booking page's Pay and the trip page's Pay now. Nothing here
// imports next/*, so the integration test runs the same code against the local stack.

export const BOOKING_REASON_TEXT: Record<string, string> = {
  bookings_disabled: "Online booking is not open yet. Message the host instead.",
  too_many_holds: "You already have dates on hold. Finish paying or wait until they are released.",
  bookings_off_for_unit: "This host cannot take bookings online yet. Message them instead.",
  own_unit: "This is your property, so you cannot book it.",
  unavailable: "These dates are not available.",
  calendar_not_confirmed: "We are checking the host's calendars. This takes up to a minute.",
  too_far_ahead_for_booking: "Bookings open 90 days ahead. Please pick an earlier stay.",
  too_far_ahead: "These dates are too far ahead. Please pick an earlier stay.",
  in_the_past: "These dates are in the past. Please pick other dates.",
  invalid_dates: "These dates are not valid. Please pick other dates.",
  check_out_not_after_check_in: "The check-out date must be after the check-in date.",
  invalid_guests: "Please choose at least one guest.",
  too_many_guests: "This place does not take that many guests.",
};

const GENERIC_REASON_TEXT = "These dates cannot be booked.";

export function bookingReasonText(code: string | null | undefined): string {
  return (code && BOOKING_REASON_TEXT[code]) || GENERIC_REASON_TEXT;
}

export const BOOKING_LINK_INVALID_TEXT = "This booking link is not valid.";
export const PAYMENT_START_FAILED_TEXT = "Payment could not start. Please try again.";
export const HOLD_TOO_OLD_TEXT = "This took too long. Please press Pay again.";
export const HOLD_ENDED_TEXT = "This hold has ended. Please start a new booking.";
export const CALENDAR_GAVE_UP_TEXT =
  "We could not confirm the host's calendars. Please try again later.";
export const NO_CANCELLATION_POLICY_TEXT =
  "Non-refundable. You cannot cancel this booking yourself. If the host cancels it, you get a full refund.";
export const OWN_HOLD_TEXT = "You already hold these dates.";
export const OWN_HOLD_LINK_TEXT = "Go to your booking";

export function paymentWindowClosedText(releaseTime: string): string {
  return `Your payment window has closed. The dates are released at ${releaseTime}.`;
}

// Checkout's expires_at is the hold's created_at + 33 minutes (checkoutExpiresAt), and Stripe
// needs it at least 30 minutes ahead; a hold older than this cannot open a session. The 90 seconds
// leave 89 s of slack (see CHECKOUT_MINUTES_AFTER_HOLD in booking-checkout.ts).
const HOLD_MAX_AGE_SECONDS = 90;

export function isHoldTooOld(createdAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(createdAt) > HOLD_MAX_AGE_SECONDS * 1000;
}

// Pay now replays the hold's Checkout session only while it has at least this long to live, so the
// guest never lands on a session that expires before they can pay.
const PAY_NOW_MIN_REMAINING_MS = 45_000;

export function isPayNowOpen(booking: Pick<GuestBooking, "created_at">, now: Date): boolean {
  return checkoutExpiresAt(booking) * 1000 - now.getTime() >= PAY_NOW_MIN_REMAINING_MS;
}

// The message for a create_booking_hold error: the overlap, a refusal code (P0001 with the code as
// the message), or the generic sentence.
export function holdErrorText(error: DbError): string {
  if (isBookingOverlap(error)) {
    return BOOKING_OVERLAP_TEXT;
  }
  if (error.code === "P0001" && BOOKING_REASON_TEXT[error.message]) {
    return BOOKING_REASON_TEXT[error.message] as string;
  }
  return PAYMENT_START_FAILED_TEXT;
}

export type Stay = { from: string; to: string; guests: number };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// from, to (ISO dates) and guests (an integer 1 to 100) of a booking link, or null.
export function parseStayQuery(params: Record<string, string | string[] | undefined>): Stay | null {
  const from = first(params.from);
  const to = first(params.to);
  const guests = first(params.guests);
  if (!from || !to || !guests || !isIsoDate(from) || !isIsoDate(to) || !/^\d{1,3}$/.test(guests)) {
    return null;
  }
  const count = Number(guests);
  if (count < 1 || count > 100) {
    return null;
  }
  return { from, to, guests: count };
}

// "Tue, 5 Jan 2027": a calendar date of the property, formatted without shifting it.
const STAY_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function formatStayDate(isoDate: string): string {
  return STAY_DATE_FORMAT.format(new Date(`${isoDate}T00:00:00Z`));
}

// "14:35" in the property's time zone; a zone the runtime rejects falls back to UTC.
export function formatHoldUntil(iso: string, timeZone: string): string {
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  try {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone }).format(new Date(iso));
  } catch {
    return `${new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(iso))} UTC`;
  }
}

// RPC shapes ------------------------------------------------------------------------------------

type NightlyPrice = { date: string; price_cents: number; period: string | null };

type BookingQuote = {
  nights: number;
  nightly: NightlyPrice[];
  total_cents: number;
  currency: string;
};

export type BookingPage = {
  bookable: boolean;
  reason: string | null;
  quote: BookingQuote | null;
  calendar_fresh: boolean;
  hold_minutes: number;
  // The caller's own live hold of these nights, if any.
  own_hold_id: string | null;
  unit: {
    id: string;
    name: string;
    property_name: string;
    timezone: string;
    cancellation_policy_text: string | null;
    max_guests: number;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseQuote(value: unknown): BookingQuote | null {
  if (!isRecord(value) || !Array.isArray(value.nightly)) {
    return null;
  }
  if (typeof value.total_cents !== "number" || typeof value.currency !== "string") {
    return null;
  }
  const nightly: NightlyPrice[] = [];
  for (const row of value.nightly) {
    if (!isRecord(row) || typeof row.date !== "string" || typeof row.price_cents !== "number") {
      return null;
    }
    nightly.push({
      date: row.date,
      price_cents: row.price_cents,
      period: typeof row.period === "string" ? row.period : null,
    });
  }
  return {
    nights: typeof value.nights === "number" ? value.nights : nightly.length,
    nightly,
    total_cents: value.total_cents,
    currency: value.currency,
  };
}

// booking_page's jsonb, or null when it does not have the expected shape.
export function parseBookingPage(value: unknown): BookingPage | null {
  if (!isRecord(value) || !isRecord(value.unit) || typeof value.bookable !== "boolean") {
    return null;
  }
  const unit = value.unit;
  if (
    typeof unit.id !== "string" ||
    typeof unit.name !== "string" ||
    typeof unit.property_name !== "string" ||
    typeof unit.timezone !== "string"
  ) {
    return null;
  }
  const quote = parseQuote(value.quote);
  return {
    // A bookable page without a readable quote cannot show a total, so it is not bookable.
    bookable: value.bookable && quote !== null,
    reason: typeof value.reason === "string" ? value.reason : null,
    quote,
    calendar_fresh: value.calendar_fresh === true,
    hold_minutes: typeof value.hold_minutes === "number" ? value.hold_minutes : 36,
    own_hold_id: typeof value.own_hold_id === "string" ? value.own_hold_id : null,
    unit: {
      id: unit.id,
      name: unit.name,
      property_name: unit.property_name,
      timezone: unit.timezone,
      cancellation_policy_text:
        typeof unit.cancellation_policy_text === "string" ? unit.cancellation_policy_text : null,
      max_guests: typeof unit.max_guests === "number" ? unit.max_guests : 0,
    },
  };
}

export type HoldResult = {
  booking_id: string;
  status: string;
  hold_expires_at: string | null;
  total_cents: number;
  currency: string;
  created: boolean;
  created_at: string;
};

export function parseHoldResult(value: unknown): HoldResult | null {
  const row = Array.isArray(value) ? value[0] : value;
  if (
    !isRecord(row) ||
    typeof row.booking_id !== "string" ||
    typeof row.status !== "string" ||
    typeof row.total_cents !== "number" ||
    typeof row.currency !== "string" ||
    typeof row.created !== "boolean" ||
    typeof row.created_at !== "string"
  ) {
    return null;
  }
  return {
    booking_id: row.booking_id,
    status: row.status,
    hold_expires_at: typeof row.hold_expires_at === "string" ? row.hold_expires_at : null,
    total_cents: row.total_cents,
    currency: row.currency,
    created: row.created,
    created_at: row.created_at,
  };
}

export type GuestBooking = {
  booking_id: string;
  tenant_id: string;
  property_unit_id: string;
  unit_name: string;
  timezone: string;
  status: string;
  start_date: string;
  end_date: string;
  nights: number;
  guests_count: number;
  total_cents: number;
  currency: string;
  created_at: string;
  hold_expires_at: string | null;
  payment_status: string | null;
  // The Checkout snapshot written by the hold (null for a booking without one).
  checkout_item_name: string | null;
  checkout_customer_email: string | null;
};

const GUEST_BOOKING_STRINGS = [
  "booking_id",
  "tenant_id",
  "property_unit_id",
  "unit_name",
  "timezone",
  "status",
  "start_date",
  "end_date",
  "currency",
  "created_at",
] as const;

// guest_booking's single row, or null (no row: not the caller's booking).
export function parseGuestBooking(value: unknown): GuestBooking | null {
  const row = Array.isArray(value) ? value[0] : value;
  if (!isRecord(row)) {
    return null;
  }
  for (const key of GUEST_BOOKING_STRINGS) {
    if (typeof row[key] !== "string") {
      return null;
    }
  }
  if (
    typeof row.nights !== "number" ||
    typeof row.guests_count !== "number" ||
    typeof row.total_cents !== "number"
  ) {
    return null;
  }
  return {
    booking_id: row.booking_id as string,
    tenant_id: row.tenant_id as string,
    property_unit_id: row.property_unit_id as string,
    unit_name: row.unit_name as string,
    timezone: row.timezone as string,
    status: row.status as string,
    start_date: row.start_date as string,
    end_date: row.end_date as string,
    nights: row.nights,
    guests_count: row.guests_count,
    total_cents: row.total_cents,
    currency: row.currency as string,
    created_at: row.created_at as string,
    hold_expires_at: typeof row.hold_expires_at === "string" ? row.hold_expires_at : null,
    payment_status: typeof row.payment_status === "string" ? row.payment_status : null,
    checkout_item_name: typeof row.checkout_item_name === "string" ? row.checkout_item_name : null,
    checkout_customer_email:
      typeof row.checkout_customer_email === "string" ? row.checkout_customer_email : null,
  };
}

export type TripView = "waiting" | "held" | "confirmed" | "expired" | "cancelled";

// The one "hold past its time" rule of the trip page and the lists: a hold the sweeper has not
// expired yet shows as expired once hold_expires_at has passed.
export function holdIsPast(holdExpiresAt: string | null, now: Date): boolean {
  return holdExpiresAt !== null && Date.parse(holdExpiresAt) <= now.getTime();
}

// What the trip page shows, from guest_booking only (the return URL never changes anything):
// waiting while a hold has an open payment and Checkout did not report a cancel, held while a hold
// has no payment or the guest cancelled Checkout. A hold past hold_expires_at shows as expired.
export function tripView(
  booking: GuestBooking,
  checkoutParam: string | null | undefined,
  now: Date,
): TripView {
  if (booking.status === "confirmed") {
    return "confirmed";
  }
  if (booking.status === "cancelled") {
    return "cancelled";
  }
  if (booking.status !== "hold") {
    return "expired";
  }
  if (holdIsPast(booking.hold_expires_at, now)) {
    return "expired";
  }
  if (booking.payment_status === "open" && checkoutParam !== "cancelled") {
    return "waiting";
  }
  return "held";
}

// The Pay logic ---------------------------------------------------------------------------------

type DbResult = { status?: number; error: DbError };

// redirect: open Checkout at url. message: show it; freshRequest says the form needs a new
// client_request_id (no live hold of the old one is left). auth: the session is unusable.
export type PayOutcome =
  | { kind: "redirect"; url: string }
  | { kind: "message"; message: string; freshRequest: boolean }
  | { kind: "auth"; result: DbResult };

function message(text: string, freshRequest: boolean): PayOutcome {
  return { kind: "message", message: text, freshRequest };
}

function errorType(err: unknown): string {
  if (err && typeof err === "object" && "type" in err) {
    return String((err as { type: unknown }).type);
  }
  return err instanceof Error ? err.name : "unknown";
}

// stripe is called only when a session is opened, so a missing Stripe env is a failed payment
// start (logged, the hold released) rather than a crash.
type CheckoutDeps = {
  supabase: SupabaseClient;
  stripe: () => { stripe: BookingStripe; baseUrl: string };
  now: () => Date;
};

async function loadGuestBooking(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<{ booking: GuestBooking | null } | { failed: DbResult }> {
  const result = await supabase.rpc("guest_booking", { booking_id: bookingId });
  if (result.error) {
    return { failed: { status: result.status, error: result.error } };
  }
  return { booking: parseGuestBooking(result.data) };
}

async function release(supabase: SupabaseClient, bookingId: string): Promise<void> {
  const result = await supabase.rpc("release_booking_hold", { booking_id: bookingId });
  if (result.error) {
    console.error("[bookings] could not release the hold", {
      booking_id: bookingId,
      code: result.error.code ?? "unknown",
    });
  }
}

// Opens (or, with the same idempotency key, reopens) the Checkout session of a hold and records
// it. releaseOnFailure: a fresh hold without a payment is released when Stripe fails, so its
// nights are free again at once. The session URL is never logged or stored.
async function checkoutHold(
  deps: CheckoutDeps,
  booking: GuestBooking,
  releaseOnFailure: boolean,
): Promise<PayOutcome> {
  const { supabase } = deps;
  if (booking.payment_status === null && isHoldTooOld(booking.created_at, deps.now())) {
    await release(supabase, booking.booking_id);
    return message(HOLD_TOO_OLD_TEXT, true);
  }

  let session: { sessionId: string; url: string };
  try {
    const { stripe, baseUrl } = deps.stripe();
    session = await openBookingCheckout({ stripe, booking, baseUrl });
  } catch (err) {
    console.error("[bookings] could not open the checkout", {
      booking_id: booking.booking_id,
      error: errorType(err),
    });
    if (releaseOnFailure && booking.payment_status === null) {
      await release(supabase, booking.booking_id);
      return message(PAYMENT_START_FAILED_TEXT, true);
    }
    return message(PAYMENT_START_FAILED_TEXT, false);
  }

  const recorded = await supabase.rpc("record_booking_checkout", {
    booking_id: booking.booking_id,
    checkout_session_id: session.sessionId,
  });
  if (recorded.error) {
    if (isAuthError({ status: recorded.status, error: recorded.error })) {
      return { kind: "auth", result: { status: recorded.status, error: recorded.error } };
    }
    // The hold stays: Pay again reopens the same session (same key) and records it.
    console.error("[bookings] could not record the checkout", {
      booking_id: booking.booking_id,
      checkout_session_id: session.sessionId,
      code: recorded.error.code ?? "unknown",
    });
    return message(PAYMENT_START_FAILED_TEXT, false);
  }
  return { kind: "redirect", url: session.url };
}

// Pay on the booking page: hold the stay (or find the hold of this request id), then open and
// record Checkout. The caller has already run ensure_guest.
export async function holdAndCheckout(
  deps: CheckoutDeps & { unitId: string; stay: Stay; clientRequestId: string },
): Promise<PayOutcome> {
  const { supabase } = deps;
  const held = await supabase.rpc("create_booking_hold", {
    unit_id: deps.unitId,
    check_in: deps.stay.from,
    check_out: deps.stay.to,
    guests: deps.stay.guests,
    client_request_id: deps.clientRequestId,
  });
  if (held.error) {
    if (isAuthError({ status: held.status, error: held.error })) {
      return { kind: "auth", result: { status: held.status, error: held.error } };
    }
    return message(holdErrorText(held.error), true);
  }
  const hold = parseHoldResult(held.data);
  if (!hold) {
    return message(PAYMENT_START_FAILED_TEXT, true);
  }
  if (hold.status !== "hold") {
    // The booking of this request id was released, expired or confirmed: a new press is a new
    // request.
    return message(HOLD_TOO_OLD_TEXT, true);
  }

  const loaded = await loadGuestBooking(supabase, hold.booking_id);
  if ("failed" in loaded) {
    if (isAuthError(loaded.failed)) {
      return { kind: "auth", result: loaded.failed };
    }
    return message(PAYMENT_START_FAILED_TEXT, false);
  }
  if (!loaded.booking) {
    return message(PAYMENT_START_FAILED_TEXT, true);
  }
  return checkoutHold(deps, loaded.booking, hold.created);
}

// Pay now on the trip page: the same Checkout for a hold that is still live. Holds last 36 minutes,
// far inside Stripe's 24 hour idempotency window, so the same key always returns the same session.
// Never releases a hold that has a payment.
export async function checkoutExistingHold(
  deps: CheckoutDeps & { bookingId: string },
): Promise<PayOutcome | { kind: "not_found" }> {
  const loaded = await loadGuestBooking(deps.supabase, deps.bookingId);
  if ("failed" in loaded) {
    if (isAuthError(loaded.failed)) {
      return { kind: "auth", result: loaded.failed };
    }
    return message(PAYMENT_START_FAILED_TEXT, false);
  }
  const booking = loaded.booking;
  if (!booking) {
    return { kind: "not_found" };
  }
  const now = deps.now();
  const view = tripView(booking, null, now);
  if (view !== "held" && view !== "waiting") {
    return message(HOLD_ENDED_TEXT, false);
  }
  // A page loaded while Pay now was open and pressed after its window closed.
  if (!isPayNowOpen(booking, now)) {
    return message(
      booking.hold_expires_at
        ? paymentWindowClosedText(formatHoldUntil(booking.hold_expires_at, booking.timezone))
        : HOLD_ENDED_TEXT,
      false,
    );
  }
  return checkoutHold(deps, booking, false);
}

// The Pay form's state: the message to show and, when the old request id has no live hold left,
// the fresh client_request_id the next press sends (null keeps the one rendered with the page).
export type PayFormState = { message: string | null; requestId: string | null; round: number };

export const INITIAL_PAY_STATE: PayFormState = { message: null, requestId: null, round: 0 };
