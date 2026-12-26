import { NonRetriableError } from "inngest";
import {
  type DueTransfer,
  type NoteTransferOutcome,
  type TransferRecordOutcome,
  claimDueTransfersRpc,
  noteTransferErrorRpc,
  recordTransferRpc,
  releaseTransferClaimRpc,
  skipTransferRpc,
} from "@/bookings/booking-db";
import { retrieveLatestChargeId } from "@/bookings/stripe-booking-event";
import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { createAdminClient } from "@/lib/supabase";
import { agentStripe } from "@/stripe/client";

// The host's payout after check-out (issue #165, docs/design/multi-tenant.md D5): every hour the
// confirmed, paid bookings whose check-out day has come in the property's time zone are claimed
// and transferred to the tenant's Stripe account, once. The amount is the claimed integer
// (total_cents - platform_fee_cents, computed by the database); no money arithmetic here. Stripe,
// not our payment row, knows about a refund made in the Stripe dashboard or a dispute: the charge
// is read before every transfer and such a booking is skipped, never paid out. The database moves
// a booking to the final transfer status failed after 3 failed attempts; a transfer that exists at
// Stripe is recorded instead and never counted toward failed. Logs carry counts and booking ids
// only, never an account or charge id.

const CLAIM_BATCH_SIZE = 50;

export const ACCOUNT_NOT_READY_ERROR = "The host has not finished Stripe setup.";
export const NOTHING_TO_PAY_OUT = "Nothing to pay out.";
export const REFUNDED_OUTSIDE_APP = "refunded_outside_app";
export const DISPUTED = "disputed";

export type TransferOutcome =
  | "transferred"
  | "already_transferred"
  | "found_existing"
  | "account_not_ready"
  | "skipped_zero"
  | "skipped_refunded"
  | "skipped_disputed"
  | "failed";

// What a reconcile before noting a failure found: the recorded outcome of a live transfer,
// sent_not_recorded when recording it failed again, or null when the group holds none.
export type ReconcileOutcome = TransferOutcome | "sent_not_recorded" | null;

export interface TransferSummary {
  id: string;
  destination: string | null;
  amount: number;
  // Stripe's reversed flag: true only once the whole amount was reversed.
  reversed: boolean;
}

export interface CreateTransferArgs {
  amount: number;
  currency: string;
  destination: string;
  transfer_group: string;
  source_transaction: string;
  metadata: { booking_id: string; tenant_id: string };
}

interface ChargeState {
  amountRefunded: number;
  disputed: boolean;
}

interface TransferStripe {
  listByGroup: (transferGroup: string) => Promise<TransferSummary[]>;
  retrieveCharge: (chargeId: string) => Promise<ChargeState>;
  create: (args: CreateTransferArgs, idempotencyKey: string) => Promise<TransferSummary>;
}

export interface TransferDeps {
  stripe: TransferStripe;
  latestChargeId: (paymentIntentId: string) => Promise<string | null>;
  record: (bookingId: string, transferId: string) => Promise<TransferRecordOutcome>;
  release: (bookingId: string, error: string) => Promise<boolean>;
  skip: (bookingId: string, reason: string) => Promise<boolean>;
}

type Log = (message: string, fields: Record<string, unknown>) => void;

const defaultLog: Log = (message, fields) => console.info(message, fields);
const defaultWarn: Log = (message, fields) => console.warn(message, fields);
const defaultError: Log = (message, fields) => console.error(message, fields);

// Stripe ids that point at an account or a payment never reach a log or the database error.
export function redactStripeIds(text: string): string {
  return text.replace(/\b(acct|ch|py|pi)_\w+/g, "$1_***");
}

function transferIdempotencyKey(bookingId: string): string {
  return `booking-transfer-${bookingId}`;
}

// The list is the guard on any later day (see createOrReuseRefund's LANDMINE in
// booking-refund.ts: Stripe keeps an idempotency key for 24 hours only); the idempotency key covers
// a create whose response was lost and that the list may not show yet. Both are needed.
// A null account with any live transfer is a mismatch.
async function findLiveTransfer(stripe: TransferStripe, row: DueTransfer): Promise<string | null> {
  const live = (await stripe.listByGroup(row.booking_id)).filter((transfer) => !transfer.reversed);
  const mismatch = live.find(
    (transfer) =>
      row.stripe_account_id === null ||
      transfer.destination !== row.stripe_account_id ||
      transfer.amount !== row.amount_cents,
  );
  if (mismatch) {
    console.error("[transfers] transfer group mismatch", {
      booking_id: row.booking_id,
      transfer_id: mismatch.id,
    });
    throw new NonRetriableError("[transfers] transfer group mismatch");
  }
  return live[0]?.id ?? null;
}

async function recordedOutcome(
  deps: TransferDeps,
  bookingId: string,
  transferId: string,
  existing: boolean,
): Promise<TransferOutcome> {
  const recorded = await deps.record(bookingId, transferId);
  if (recorded === "already_recorded") {
    return "already_transferred";
  }
  return existing ? "found_existing" : "transferred";
}

// One claimed booking. Throws on any Stripe or database error so the step retries; the booking
// stays pending meanwhile. LANDMINE: the order is group lookup, then charge check, then not-ready
// release. The group lookup comes first, so a transfer already sent (whose record failed) is
// recorded and never released back to none, where a host cancel could refund the guest after the
// host was paid. The charge check comes before the release, so a stay refunded or disputed in
// Stripe is skipped at once instead of being released and claimed again every hour.
export async function transferBooking(
  row: DueTransfer,
  deps: TransferDeps,
  warn: Log = defaultWarn,
): Promise<TransferOutcome> {
  if (row.amount_cents === 0) {
    await deps.skip(row.booking_id, NOTHING_TO_PAY_OUT);
    return "skipped_zero";
  }
  const existing = await findLiveTransfer(deps.stripe, row);
  if (existing) {
    return recordedOutcome(deps, row.booking_id, existing, true);
  }
  const account = row.stripe_account_id;
  const ready = row.transfers_active && account !== null;
  let chargeId = row.stripe_charge_id;
  if (!chargeId) {
    chargeId = row.stripe_payment_intent_id
      ? await deps.latestChargeId(row.stripe_payment_intent_id)
      : null;
    if (!chargeId) {
      if (!ready) {
        await deps.release(row.booking_id, ACCOUNT_NOT_READY_ERROR);
        return "account_not_ready";
      }
      throw new Error(`[transfers] no charge yet for booking ${row.booking_id}`);
    }
  }
  const charge = await deps.stripe.retrieveCharge(chargeId);
  const skipReason =
    charge.amountRefunded > 0 ? REFUNDED_OUTSIDE_APP : charge.disputed ? DISPUTED : null;
  if (skipReason) {
    await deps.skip(row.booking_id, skipReason);
    warn("[transfers] charge refunded or disputed outside the app, not paid out", {
      booking_id: row.booking_id,
      reason: skipReason,
    });
    return skipReason === REFUNDED_OUTSIDE_APP ? "skipped_refunded" : "skipped_disputed";
  }
  if (!ready || !account) {
    await deps.release(row.booking_id, ACCOUNT_NOT_READY_ERROR);
    return "account_not_ready";
  }
  const created = await deps.stripe.create(
    {
      amount: row.amount_cents,
      currency: row.currency.toLowerCase(),
      destination: account,
      transfer_group: row.booking_id,
      source_transaction: chargeId,
      metadata: { booking_id: row.booking_id, tenant_id: row.tenant_id },
    },
    transferIdempotencyKey(row.booking_id),
  );
  return recordedOutcome(deps, row.booking_id, created.id, false);
}

// Before a failure is counted: a live transfer of the right account and amount in the group is
// recorded; if recording fails again, the booking must stay pending, never move to failed. A
// mismatch throws a NonRetriableError, the only reconcile error the caller treats as nothing
// found; any other error leaves the booking pending, uncounted.
export async function reconcileTransfer(
  row: DueTransfer,
  deps: TransferDeps,
): Promise<ReconcileOutcome> {
  if (row.amount_cents === 0) {
    return null;
  }
  const existing = await findLiveTransfer(deps.stripe, row);
  if (!existing) {
    return null;
  }
  try {
    return await recordedOutcome(deps, row.booking_id, existing, true);
  } catch {
    return "sent_not_recorded";
  }
}

// By name, not instanceof: see the LANDMINE on bookingTransfersFunction.
function isGroupMismatch(error: unknown): boolean {
  return error instanceof Error && error.name === "NonRetriableError";
}

function errorText(error: unknown): string {
  return redactStripeIds(error instanceof Error ? error.message : String(error));
}

export async function runBookingTransfers({
  claim,
  runOne,
  reconcile,
  noteError,
  log = defaultLog,
  error: logError = defaultError,
}: {
  claim: () => Promise<DueTransfer[]>;
  runOne: (row: DueTransfer) => Promise<TransferOutcome>;
  reconcile: (row: DueTransfer) => Promise<ReconcileOutcome>;
  noteError: (bookingId: string, error: string) => Promise<NoteTransferOutcome>;
  log?: Log;
  error?: Log;
}): Promise<Partial<Record<TransferOutcome, number>>> {
  const counts: Partial<Record<TransferOutcome, number>> = {};
  for (const row of await claim()) {
    let outcome: TransferOutcome;
    try {
      outcome = await runOne(row);
    } catch (error) {
      outcome = "failed";
      const message = errorText(error);
      log("[transfers] booking failed", { booking_id: row.booking_id, error: message });
      let found: ReconcileOutcome = null;
      let reconcileFailure: { error: unknown } | null = null;
      try {
        found = await reconcile(row);
      } catch (caught) {
        reconcileFailure = isGroupMismatch(caught) ? null : { error: caught };
      }
      if (reconcileFailure) {
        // Stays pending (claimed again once its claim is 1 hour old), never counted toward failed.
        logError("[transfers] reconcile failed, left pending", {
          booking_id: row.booking_id,
          error: errorText(reconcileFailure.error),
        });
      } else if (found === "sent_not_recorded") {
        // Stays pending (claimed again once its claim is 1 hour old), never counted toward failed.
        logError("[transfers] transfer sent but not recorded", { booking_id: row.booking_id });
      } else if (found !== null) {
        outcome = found;
        log("[transfers] recorded a sent transfer after an error", { booking_id: row.booking_id });
      } else {
        try {
          if ((await noteError(row.booking_id, message)) === "failed") {
            logError("[transfers] payout failed for good", {
              booking_id: row.booking_id,
              failures: 3,
            });
          }
        } catch {
          log("[transfers] noting the error failed", { booking_id: row.booking_id });
        }
      }
    }
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  }
  log("[transfers] run", counts);
  return counts;
}

function transferSummary(transfer: {
  id: string;
  destination: string | { id: string } | null;
  amount: number;
  reversed: boolean;
}): TransferSummary {
  const destination = transfer.destination;
  return {
    id: transfer.id,
    destination: typeof destination === "string" ? destination : (destination?.id ?? null),
    amount: transfer.amount,
    reversed: transfer.reversed,
  };
}

// A Stripe error's message can name the account or the charge: keep its code only.
async function stripeCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const fields = error as { code?: unknown; type?: unknown };
    const code = typeof fields.code === "string" ? fields.code : fields.type;
    throw new Error(`Stripe error (${typeof code === "string" ? code : "unknown"})`);
  }
}

function liveTransferStripe(): TransferStripe {
  return {
    listByGroup: (transferGroup) =>
      stripeCall(async () => {
        const transfers = await agentStripe().transfers.list({
          transfer_group: transferGroup,
          limit: 10,
        });
        return transfers.data.map(transferSummary);
      }),
    retrieveCharge: (chargeId) =>
      stripeCall(async () => {
        const charge = await agentStripe().charges.retrieve(chargeId);
        return { amountRefunded: charge.amount_refunded, disputed: charge.disputed };
      }),
    create: (args, idempotencyKey) =>
      stripeCall(async () =>
        transferSummary(await agentStripe().transfers.create(args, { idempotencyKey })),
      ),
  };
}

function liveTransferDeps(): TransferDeps {
  return {
    stripe: liveTransferStripe(),
    latestChargeId: (paymentIntentId) => stripeCall(() => retrieveLatestChargeId(paymentIntentId)),
    record: (bookingId, transferId) =>
      recordTransferRpc(createAdminClient(), bookingId, transferId),
    release: (bookingId, error) => releaseTransferClaimRpc(createAdminClient(), bookingId, error),
    skip: (bookingId, reason) => skipTransferRpc(createAdminClient(), bookingId, reason),
  };
}

// LANDMINE: a step.run that still fails after its retries throws a StepError into this handler
// (Inngest v4), so runBookingTransfers' catch notes the error and keeps the batch going. A
// StepError keeps the original error's name, not its class: a NonRetriableError thrown inside the
// reconcile step arrives as an Error named "NonRetriableError", never instanceof it. The
// booking stays pending and is claimed again once its claim is 1 hour old, until its 3rd failure
// moves it to failed; before each note the reconcile step looks up the transfer group, so a
// transfer that exists at Stripe is recorded (or left pending) and never ends as failed.
export const bookingTransfersFunction = inngest.createFunction(
  {
    id: "booking-transfers",
    triggers: scheduledTriggers("booking-transfers", "17 * * * *"),
    middleware: [ReplayMiddleware],
    concurrency: { limit: 1 },
    retries: 3,
    // A failed claim knows no booking: claimed rows stay pending and are claimed again after 1 hour.
    onFailure: async ({ error }) => {
      console.error("[transfers] run failed", { error: errorText(error) });
    },
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: () => anyDue("transfers_due"),
      idle: {},
      work: () =>
        runBookingTransfers({
          claim: () =>
            step.run("claim", () => claimDueTransfersRpc(createAdminClient(), CLAIM_BATCH_SIZE)),
          runOne: (row) =>
            step.run(`transfer-${row.booking_id}`, () => transferBooking(row, liveTransferDeps())),
          reconcile: (row) =>
            step.run(`transfer-reconcile-${row.booking_id}`, () =>
              reconcileTransfer(row, liveTransferDeps()),
            ),
          noteError: (bookingId, error) =>
            step.run(`transfer-error-${bookingId}`, () =>
              noteTransferErrorRpc(createAdminClient(), bookingId, error),
            ),
        }),
    }),
);
