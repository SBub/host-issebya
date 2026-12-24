import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";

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
  // Failed sweeper checks in a row (public.booking_sweeper_failure).
  sweeperFailures: number;
}

// What Stripe refunded, as public.record_booking_refund stores it.
export interface RecordedRefund {
  id: string;
  amountCents: number;
  // Uppercase, as payment.currency stores it.
  currency: string;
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
    | { booking_id: string; checkout_session_id: string | null; sweeper_failures?: number | null }[]
    | null;
  return (data ?? []).map((row) => ({
    bookingId: row.booking_id,
    checkoutSessionId: row.checkout_session_id,
    sweeperFailures: row.sweeper_failures ?? 0,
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

// Bookings whose refund has waited in refund_pending for more than 10 minutes (the refund event was
// lost); the sweeper sends booking/refund.requested for them again.
export interface StaleRefund {
  bookingId: string;
  resends: number;
}

// Each claimed row has counted one more re-send (payment.refund_resends); malformed rows are
// dropped.
export async function claimStaleRefundsRpc(
  client: SupabaseClient,
  batchSize: number,
): Promise<StaleRefund[]> {
  const data = (await rpc(client, "claim_stale_refunds", { batch_size: batchSize })) as
    { booking_id?: unknown; resends?: unknown }[] | null;
  return (data ?? []).flatMap((row) =>
    typeof row.booking_id === "string" &&
    typeof row.resends === "number" &&
    Number.isSafeInteger(row.resends)
      ? [{ bookingId: row.booking_id, resends: row.resends }]
      : [],
  );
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

// Counts one failed sweeper check; returns the failures in a row (0 for an unknown booking).
export async function recordSweeperFailureRpc(
  client: SupabaseClient,
  bookingId: string,
  errorType: string,
  errorCode: string | null,
): Promise<number> {
  const data = await rpc(client, "record_sweeper_failure", {
    booking_id: bookingId,
    error_type: errorType,
    error_code: errorCode,
  });
  if (typeof data !== "number") {
    throw new Error(`[bookings] record_sweeper_failure returned ${JSON.stringify(data)}`);
  }
  return data;
}

export async function clearSweeperFailureRpc(
  client: SupabaseClient,
  bookingId: string,
): Promise<void> {
  await rpc(client, "clear_sweeper_failure", { booking_id: bookingId });
}

// The booking whose payment has the session; it can differ from the session's metadata booking.
export async function bookingOfCheckoutSessionRpc(
  client: SupabaseClient,
  checkoutSessionId: string,
): Promise<string | null> {
  const data = await rpc(client, "booking_of_checkout_session", {
    checkout_session_id: checkoutSessionId,
  });
  if (data !== null && typeof data !== "string") {
    throw new Error(`[bookings] booking_of_checkout_session returned ${JSON.stringify(data)}`);
  }
  return data;
}

export async function recordBookingRefundRpc(
  client: SupabaseClient,
  paymentId: string,
  refund: RecordedRefund,
): Promise<RefundRecordOutcome> {
  const data = await rpc(client, "record_booking_refund", {
    payment_id: paymentId,
    refund_id: refund.id,
    amount_cents: refund.amountCents,
    currency: refund.currency,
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

// True when the refund_pending payment was marked disputed (one event, one host email queued).
export async function recordBookingRefundDisputedRpc(
  client: SupabaseClient,
  bookingId: string,
): Promise<boolean> {
  const data = await rpc(client, "record_booking_refund_disputed", { booking_id: bookingId });
  if (typeof data !== "boolean") {
    throw new Error(`[bookings] record_booking_refund_disputed returned ${JSON.stringify(data)}`);
  }
  return data;
}

// The M4.6 transfer functions (issue #165), service role only like the ones above.

export type TransferRecordOutcome = "recorded" | "already_recorded";

// One row of public.claim_due_transfers, as the RPC returns it. amount_cents is the database's
// total_cents - platform_fee_cents; it is sent to Stripe as is.
export interface DueTransfer {
  booking_id: string;
  tenant_id: string;
  amount_cents: number;
  currency: string;
  stripe_account_id: string | null;
  stripe_charge_id: string | null;
  stripe_payment_intent_id: string | null;
  transfers_active: boolean;
}

async function transferRpc(
  client: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { data, error } = await client.rpc(name, args);
  if (error) {
    throw new Error(`[transfers] ${name} failed: ${error.message}`);
  }
  return data;
}

function transferBoolean(name: string, data: unknown): boolean {
  if (typeof data !== "boolean") {
    throw new Error(`[transfers] ${name} returned ${JSON.stringify(data)}`);
  }
  return data;
}

function isDueTransfer(row: unknown): row is DueTransfer {
  const r = row as Record<string, unknown> | null;
  return (
    typeof r === "object" &&
    r !== null &&
    typeof r.booking_id === "string" &&
    typeof r.tenant_id === "string" &&
    Number.isSafeInteger(r.amount_cents) &&
    typeof r.currency === "string" &&
    typeof r.transfers_active === "boolean"
  );
}

export async function claimDueTransfersRpc(
  client: SupabaseClient,
  batchSize: number,
  onlyTenant?: string,
): Promise<DueTransfer[]> {
  const data = await transferRpc(client, "claim_due_transfers", {
    batch_size: batchSize,
    ...(onlyTenant ? { only_tenant: onlyTenant } : {}),
  });
  const rows = (data ?? []) as unknown[];
  if (!Array.isArray(rows) || !rows.every(isDueTransfer)) {
    throw new Error("[transfers] claim_due_transfers returned an unexpected row");
  }
  return rows.map((row) => ({
    booking_id: row.booking_id,
    tenant_id: row.tenant_id,
    amount_cents: row.amount_cents,
    currency: row.currency,
    stripe_account_id: row.stripe_account_id ?? null,
    stripe_charge_id: row.stripe_charge_id ?? null,
    stripe_payment_intent_id: row.stripe_payment_intent_id ?? null,
    transfers_active: row.transfers_active,
  }));
}

export async function recordTransferRpc(
  client: SupabaseClient,
  bookingId: string,
  transferId: string,
): Promise<TransferRecordOutcome> {
  const { data, error } = await client.rpc("record_transfer", {
    booking_id: bookingId,
    transfer_id: transferId,
  });
  if (error) {
    // One transfer must never be recorded on two bookings: no retry, a human looks.
    if (error.code === "23505" && error.message.includes("booking_stripe_transfer_id_key")) {
      throw new NonRetriableError(
        `[transfers] record_transfer: transfer already pays another booking (booking ${bookingId})`,
      );
    }
    throw new Error(`[transfers] record_transfer failed: ${error.message}`);
  }
  if (data !== "recorded" && data !== "already_recorded") {
    throw new Error(`[transfers] record_transfer returned ${JSON.stringify(data)}`);
  }
  return data;
}

export async function releaseTransferClaimRpc(
  client: SupabaseClient,
  bookingId: string,
  error: string,
): Promise<boolean> {
  const data = await transferRpc(client, "release_transfer_claim", {
    booking_id: bookingId,
    error,
  });
  return transferBoolean("release_transfer_claim", data);
}

export async function skipTransferRpc(
  client: SupabaseClient,
  bookingId: string,
  reason: string,
): Promise<boolean> {
  const data = await transferRpc(client, "skip_transfer", { booking_id: bookingId, reason });
  return transferBoolean("skip_transfer", data);
}

export type NoteTransferOutcome = "noted" | "failed" | "not_pending";

const NOTE_TRANSFER_OUTCOMES: readonly string[] = ["noted", "failed", "not_pending"];

export async function noteTransferErrorRpc(
  client: SupabaseClient,
  bookingId: string,
  error: string,
): Promise<NoteTransferOutcome> {
  const data = await transferRpc(client, "note_transfer_error", { booking_id: bookingId, error });
  if (typeof data !== "string" || !NOTE_TRANSFER_OUTCOMES.includes(data)) {
    throw new Error(`[transfers] note_transfer_error returned ${JSON.stringify(data)}`);
  }
  return data as NoteTransferOutcome;
}
