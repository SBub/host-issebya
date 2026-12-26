import {
  type ClaimedBooking,
  type ConfirmFromSweeperArgs,
  type ConfirmOutcome,
  type ReleaseOutcome,
  claimExpiredHoldsRpc,
  claimStaleRefundsRpc,
  claimUnsettledBookingsRpc,
  clearSweeperFailureRpc,
  confirmBookingFromSweeperRpc,
  recordSweeperFailureRpc,
  releaseBookingHoldSystemRpc,
  type StaleRefund,
} from "@/bookings/booking-db";
import { type BookingRefundEvent, bookingRefundEvent } from "@/bookings/events";
import { retrieveLatestChargeId } from "@/bookings/stripe-booking-event";
import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { createAdminClient } from "@/lib/supabase";
import { agentStripe } from "@/stripe/client";

// Every 10 minutes (issue #164, docs/design/multi-tenant.md D5): holds past hold_expires_at and
// expired or cancelled bookings with an unsettled payment, and refunds waiting for more than 10 minutes
// (issue #166), whose refund event is sent again. Stripe is asked about each Checkout session
// before anything is released: a paid session is confirmed (or reconfirmed, or refunded), an open
// one is expired first, an expired one is released. No guest message on expiry. Each booking is
// isolated (issue #205): a failing check counts as error and the loop goes on; after 5 failures in
// a row the claims skip the booking for 1 hour (public.record_sweeper_failure). The refund event of
// a refund_required booking is sent right after its check. Ids, counts and error types only in
// logs, never a session URL or an error message.

const CLAIM_BATCH_SIZE = 50;

export interface CheckoutSessionState {
  id: string;
  status: string | null;
  paymentStatus: string | null;
  paymentIntentId: string | null;
  amountTotal: number | null;
  // Uppercase, as payment.currency stores it.
  currency: string | null;
}

export type SettleOutcome = ConfirmOutcome | ReleaseOutcome | "skipped" | "error";
type SweepCounts = Partial<Record<SettleOutcome | "refund_resent", number>>;

type Log = (message: string, fields: Record<string, unknown>) => void;

export interface SettleDeps {
  retrieveSession: (checkoutSessionId: string) => Promise<CheckoutSessionState>;
  expireSession: (checkoutSessionId: string) => Promise<CheckoutSessionState>;
  retrieveChargeId: (paymentIntentId: string) => Promise<string | null>;
  confirm: (args: ConfirmFromSweeperArgs) => Promise<ConfirmOutcome>;
  release: (
    bookingId: string,
    reason: "sweeper" | "checkout_never_created",
  ) => Promise<ReleaseOutcome>;
  warn: Log;
}

async function openSessionSettled(
  sessionId: string,
  deps: SettleDeps,
): Promise<CheckoutSessionState> {
  try {
    return await deps.expireSession(sessionId);
  } catch (error) {
    // Stripe refuses to expire a session that completed in the meantime.
    const again = await deps.retrieveSession(sessionId);
    if (again.status === "open") {
      throw error;
    }
    return again;
  }
}

// Throws on any Stripe or database error (checkBooking records it); the hold stays held meanwhile.
export async function settleBooking(
  booking: ClaimedBooking,
  deps: SettleDeps,
): Promise<SettleOutcome> {
  if (!booking.checkoutSessionId) {
    return deps.release(booking.bookingId, "checkout_never_created");
  }
  let session = await deps.retrieveSession(booking.checkoutSessionId);
  if (session.status === "open") {
    session = await openSessionSettled(booking.checkoutSessionId, deps);
  }
  if (session.status === "expired") {
    return deps.release(booking.bookingId, "sweeper");
  }
  if (session.status === "complete" && session.paymentStatus === "paid") {
    if (!session.paymentIntentId || session.amountTotal === null || !session.currency) {
      throw new Error(`[bookings] paid session without intent or amount: ${session.id}`);
    }
    return deps.confirm({
      booking_id: booking.bookingId,
      checkout_session_id: session.id,
      payment_intent_id: session.paymentIntentId,
      charge_id: await deps.retrieveChargeId(session.paymentIntentId),
      amount_total: session.amountTotal,
      currency: session.currency.toUpperCase(),
    });
  }
  if (session.status === "complete") {
    deps.warn("[bookings] hold sweeper skipped a complete but unpaid session", {
      booking_id: booking.bookingId,
      checkout_session_id: session.id,
    });
    return "skipped";
  }
  throw new Error(`[bookings] checkout session ${session.id} is still ${session.status}`);
}

export interface SweeperErrorType {
  type: string;
  code: string | null;
}

// Stripe's API error type (invalid_request_error) and code (resource_missing) when the error
// carries them, else the error name. stripe-node sets error.type to its class name
// (StripeInvalidRequestError); the API type is error.rawType. Never the message: it can hold a
// session URL or a key fragment.
export function sweeperErrorType(error: unknown): SweeperErrorType {
  if (typeof error !== "object" || error === null) {
    return { type: "unknown", code: null };
  }
  const { rawType, name, code } = error as { rawType?: unknown; name?: unknown; code?: unknown };
  const type =
    typeof rawType === "string" && rawType
      ? rawType
      : typeof name === "string" && name
        ? name
        : "unknown";
  return { type, code: typeof code === "string" && code ? code : null };
}

export interface CheckDeps {
  settle: (booking: ClaimedBooking) => Promise<SettleOutcome>;
  recordFailure: (
    bookingId: string,
    errorType: string,
    errorCode: string | null,
  ) => Promise<number>;
  clearFailure: (bookingId: string) => Promise<void>;
  warn: Log;
}

// The body of one check step. It catches its own error: a step that throws is retried with
// backoff before the run sees it, which would stall the one-at-a-time cron on one bad booking.
// The next run is the retry.
export async function checkBooking(
  booking: ClaimedBooking,
  deps: CheckDeps,
): Promise<SettleOutcome> {
  let outcome: SettleOutcome;
  try {
    outcome = await deps.settle(booking);
  } catch (error) {
    const { type, code } = sweeperErrorType(error);
    const failures = await deps.recordFailure(booking.bookingId, type, code);
    deps.warn("[bookings] hold sweeper check failed", {
      booking_id: booking.bookingId,
      error_type: type,
      error_code: code,
      failures,
    });
    return "error";
  }
  if (booking.sweeperFailures > 0) {
    await deps.clearFailure(booking.bookingId);
  }
  return outcome;
}

export async function sweepHolds({
  claimHolds,
  claimUnsettled,
  claimStaleRefunds,
  check,
  requestRefund,
  resendRefunds,
  log = (message, fields) => console.info(message, fields),
  warn = (message, fields) => console.warn(message, fields),
}: {
  claimHolds: () => Promise<ClaimedBooking[]>;
  claimUnsettled: () => Promise<ClaimedBooking[]>;
  claimStaleRefunds: () => Promise<StaleRefund[]>;
  check: (booking: ClaimedBooking) => Promise<SettleOutcome>;
  requestRefund: (event: BookingRefundEvent) => Promise<unknown>;
  resendRefunds: (events: BookingRefundEvent[]) => Promise<unknown>;
  log?: Log;
  warn?: Log;
}): Promise<SweepCounts> {
  const claimed = [...(await claimHolds()), ...(await claimUnsettled())];
  const seen = new Set<string>();
  const counts: SweepCounts = {};
  const requested = new Set<string>();
  for (const booking of claimed) {
    if (seen.has(booking.bookingId)) {
      continue;
    }
    seen.add(booking.bookingId);
    let outcome: SettleOutcome;
    try {
      outcome = await check(booking);
      if (outcome === "refund_required") {
        // Sent now: the check's database work is committed, so a later failure must not lose it.
        // A failed send leaves the payment refund_pending; claim_stale_refunds re-sends it.
        await requestRefund(bookingRefundEvent(booking.bookingId));
        requested.add(booking.bookingId);
      }
    } catch (error) {
      outcome = "error";
      const { type, code } = sweeperErrorType(error);
      warn("[bookings] hold sweeper check failed", {
        booking_id: booking.bookingId,
        error_type: type,
        error_code: code,
      });
    }
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  }
  // A new event id per re-send (booking-refund-<booking_id>-resend-<n>): the first request's id is
  // dropped by Inngest for 24 hours.
  const stale: BookingRefundEvent[] = [];
  for (const { bookingId, resends } of await claimStaleRefunds()) {
    if (requested.has(bookingId)) {
      continue;
    }
    requested.add(bookingId);
    stale.push(bookingRefundEvent(bookingId, resends));
    counts.refund_resent = (counts.refund_resent ?? 0) + 1;
  }
  if (stale.length > 0) {
    await resendRefunds(stale);
  }
  log("[bookings] hold sweeper", counts);
  return counts;
}

function sessionState(session: {
  id: string;
  status: string | null;
  payment_status: string | null;
  payment_intent: string | { id: string } | null;
  amount_total: number | null;
  currency: string | null;
}): CheckoutSessionState {
  const intent = session.payment_intent;
  return {
    id: session.id,
    status: session.status,
    paymentStatus: session.payment_status,
    paymentIntentId: typeof intent === "string" ? intent : (intent?.id ?? null),
    amountTotal: session.amount_total,
    currency: session.currency ? session.currency.toUpperCase() : null,
  };
}

function liveSettleDeps(): SettleDeps {
  return {
    retrieveSession: async (id) => sessionState(await agentStripe().checkout.sessions.retrieve(id)),
    expireSession: async (id) => sessionState(await agentStripe().checkout.sessions.expire(id)),
    retrieveChargeId: retrieveLatestChargeId,
    confirm: (args) => confirmBookingFromSweeperRpc(createAdminClient(), args),
    release: (bookingId, reason) =>
      releaseBookingHoldSystemRpc(createAdminClient(), { booking_id: bookingId, reason }),
    warn: (message, fields) => console.warn(message, fields),
  };
}

function liveCheckDeps(): CheckDeps {
  return {
    settle: (booking) => settleBooking(booking, liveSettleDeps()),
    recordFailure: (bookingId, errorType, errorCode) =>
      recordSweeperFailureRpc(createAdminClient(), bookingId, errorType, errorCode),
    clearFailure: (bookingId) => clearSweeperFailureRpc(createAdminClient(), bookingId),
    warn: (message, fields) => console.warn(message, fields),
  };
}

export const bookingHoldSweeperFunction = inngest.createFunction(
  {
    id: "booking-hold-sweeper",
    triggers: scheduledTriggers("booking-hold-sweeper", "*/10 * * * *"),
    middleware: [ReplayMiddleware],
    concurrency: { limit: 1 },
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: () => anyDue("booking_sweep_due"),
      idle: {},
      work: () =>
        sweepHolds({
          claimHolds: () =>
            step.run("claim", () => claimExpiredHoldsRpc(createAdminClient(), CLAIM_BATCH_SIZE)),
          claimUnsettled: () =>
            step.run("claim-unsettled", () =>
              claimUnsettledBookingsRpc(createAdminClient(), CLAIM_BATCH_SIZE),
            ),
          claimStaleRefunds: () =>
            step.run("claim-stale-refunds", () =>
              claimStaleRefundsRpc(createAdminClient(), CLAIM_BATCH_SIZE),
            ),
          check: (booking) =>
            step.run(`check-${booking.bookingId}`, () => checkBooking(booking, liveCheckDeps())),
          requestRefund: (event) =>
            step.sendEvent(`request-refund-${event.data.booking_id}`, event),
          resendRefunds: (events) => step.sendEvent("resend-refunds", events),
        }),
    }),
);
