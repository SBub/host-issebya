import type { SupabaseClient } from "@supabase/supabase-js";

// Typed wrappers of the M4.5 booking functions (issue #164), all service role only (D4). Each
// throws on a database error or an unexpected return value, so the Inngest step retries.

type ReleaseReason = "session_expired" | "sweeper" | "checkout_never_created";

export type ReleaseOutcome = "duplicate" | "released" | "already_done" | "unknown_booking";

export type ConfirmOutcome =
  | "confirmed"
  | "already_confirmed"
  | "reconfirmed"
  | "refund_required"
  | "already_refunded"
  | "unknown_booking";

export type RefundRecordOutcome = "refunded" | "already_refunded";

export interface ReleaseArgs {
  booking_id: string;
  reason: ReleaseReason;
  event_id?: string;
  checkout_session_id?: string;
}

// The named parameters of public.confirm_booking_from_sweeper.
export interface ConfirmFromSweeperArgs {
  booking_id: string;
  checkout_session_id: string;
  payment_intent_id: string;
  charge_id: string | null;
  amount_total: number;
  currency: string;
}

export interface ClaimedBooking {
  bookingId: string;
  checkoutSessionId: string | null;
}

export interface PendingRefund {
  paymentId: string;
  paymentIntentId: string;
}

const RELEASE_OUTCOMES: readonly string[] = [
  "duplicate",
  "released",
  "already_done",
  "unknown_booking",
];

const CONFIRM_OUTCOMES: readonly string[] = [
  "confirmed",
  "already_confirmed",
  "reconfirmed",
  "refund_required",
  "already_refunded",
  "unknown_booking",
];

async function rpc(
  client: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await client.rpc(name, args);
  if (error) {
    throw new Error(`[bookings] ${name} failed: ${error.message}`);
  }
  return data;
}

function oneOf<T extends string>(name: string, data: unknown, allowed: readonly string[]): T {
  if (typeof data !== "string" || !allowed.includes(data)) {
    throw new Error(`[bookings] ${name} returned ${JSON.stringify(data)}`);
  }
  return data as T;
}

export async function releaseBookingHoldSystemRpc(
  client: SupabaseClient,
  args: ReleaseArgs,
): Promise<ReleaseOutcome> {
  const data = await rpc(client, "release_booking_hold_system", { ...args });
  return oneOf<ReleaseOutcome>("release_booking_hold_system", data, RELEASE_OUTCOMES);
}

export async function confirmBookingFromSweeperRpc(
  client: SupabaseClient,
  args: ConfirmFromSweeperArgs,
): Promise<ConfirmOutcome> {
  const data = await rpc(client, "confirm_booking_from_sweeper", { ...args });
  return oneOf<ConfirmOutcome>("confirm_booking_from_sweeper", data, CONFIRM_OUTCOMES);
}

async function claim(
  client: SupabaseClient,
  name: string,
  batchSize: number,
): Promise<ClaimedBooking[]> {
  const data = (await rpc(client, name, { batch_size: batchSize })) as
    { booking_id: string; checkout_session_id: string | null }[] | null;
  return (data ?? []).map((row) => ({
    bookingId: row.booking_id,
    checkoutSessionId: row.checkout_session_id,
  }));
}

export function claimExpiredHoldsRpc(
  client: SupabaseClient,
  batchSize: number,
): Promise<ClaimedBooking[]> {
  return claim(client, "claim_expired_holds", batchSize);
}

export function claimUnsettledBookingsRpc(
  client: SupabaseClient,
  batchSize: number,
): Promise<ClaimedBooking[]> {
  return claim(client, "claim_unsettled_bookings", batchSize);
}

export async function pendingBookingRefundRpc(
  client: SupabaseClient,
  bookingId: string,
): Promise<PendingRefund | null> {
  const data = (await rpc(client, "pending_booking_refund", { booking_id: bookingId })) as
    { payment_id: string; payment_intent_id: string }[] | null;
  const row = data?.[0];
  return row ? { paymentId: row.payment_id, paymentIntentId: row.payment_intent_id } : null;
}

export async function recordBookingRefundRpc(
  client: SupabaseClient,
  paymentId: string,
  refundId: string,
): Promise<RefundRecordOutcome> {
  const data = await rpc(client, "record_booking_refund", {
    payment_id: paymentId,
    refund_id: refundId,
  });
  return oneOf<RefundRecordOutcome>("record_booking_refund", data, [
    "refunded",
    "already_refunded",
  ]);
}

export async function recordBookingRefundFailureRpc(
  client: SupabaseClient,
  bookingId: string,
): Promise<boolean> {
  const data = await rpc(client, "record_booking_refund_failure", { booking_id: bookingId });
  if (typeof data !== "boolean") {
    throw new Error(`[bookings] record_booking_refund_failure returned ${JSON.stringify(data)}`);
  }
  return data;
}
