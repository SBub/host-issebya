import { NonRetriableError } from "inngest";
import {
  type DueTransfer,
  type TransferRecordOutcome,
  claimDueTransfersRpc,
  noteTransferErrorRpc,
  recordTransferRpc,
  releaseTransferClaimRpc,
  skipTransferRpc,
} from "@/bookings/booking-db";
import { retrieveLatestChargeId } from "@/bookings/stripe-booking-event";
import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { agentStripe } from "@/stripe/client";

// The host's payout after check-out (issue #165, docs/design/multi-tenant.md D5): every hour the
// confirmed, paid bookings whose check-out day has come in the property's time zone are claimed
// and transferred to the tenant's Stripe account, once. The amount is the claimed integer
// (total_cents - platform_fee_cents, computed by the database); no money arithmetic here. Logs
// carry counts and booking ids only, never an account or charge id.

const CLAIM_BATCH_SIZE = 50;

export const ACCOUNT_NOT_READY_ERROR = "The host has not finished Stripe setup.";
export const NOTHING_TO_PAY_OUT = "Nothing to pay out.";

export type TransferOutcome =
  | "transferred"
  | "already_transferred"
  | "found_existing"
  | "account_not_ready"
  | "skipped_zero"
  | "failed";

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

interface TransferStripe {
  listByGroup: (transferGroup: string) => Promise<TransferSummary[]>;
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
async function createOrReuseTransfer(
  stripe: TransferStripe,
  row: DueTransfer & { stripe_account_id: string },
  chargeId: () => Promise<string>,
): Promise<{ transferId: string; existing: boolean }> {
  const live = (await stripe.listByGroup(row.booking_id)).filter((transfer) => !transfer.reversed);
  const mismatch = live.find(
    (transfer) =>
      transfer.destination !== row.stripe_account_id || transfer.amount !== row.amount_cents,
  );
  if (mismatch) {
    console.error("[transfers] transfer group mismatch", {
      booking_id: row.booking_id,
      transfer_id: mismatch.id,
    });
    throw new NonRetriableError("[transfers] transfer group mismatch");
  }
  const existing = live[0];
  if (existing) {
    return { transferId: existing.id, existing: true };
  }
  const created = await stripe.create(
    {
      amount: row.amount_cents,
      currency: row.currency.toLowerCase(),
      destination: row.stripe_account_id,
      transfer_group: row.booking_id,
      source_transaction: await chargeId(),
      metadata: { booking_id: row.booking_id, tenant_id: row.tenant_id },
    },
    transferIdempotencyKey(row.booking_id),
  );
  return { transferId: created.id, existing: false };
}

// One claimed booking. Throws on any Stripe or database error so the step retries; the booking
// stays pending meanwhile.
export async function transferBooking(
  row: DueTransfer,
  deps: TransferDeps,
): Promise<TransferOutcome> {
  const account = row.stripe_account_id;
  if (!row.transfers_active || !account) {
    await deps.release(row.booking_id, ACCOUNT_NOT_READY_ERROR);
    return "account_not_ready";
  }
  if (row.amount_cents === 0) {
    await deps.skip(row.booking_id, NOTHING_TO_PAY_OUT);
    return "skipped_zero";
  }
  const chargeId = async (): Promise<string> => {
    if (row.stripe_charge_id) {
      return row.stripe_charge_id;
    }
    const latest = row.stripe_payment_intent_id
      ? await deps.latestChargeId(row.stripe_payment_intent_id)
      : null;
    if (!latest) {
      throw new Error(`[transfers] no charge yet for booking ${row.booking_id}`);
    }
    return latest;
  };
  const { transferId, existing } = await createOrReuseTransfer(
    deps.stripe,
    { ...row, stripe_account_id: account },
    chargeId,
  );
  const recorded = await deps.record(row.booking_id, transferId);
  if (recorded === "already_recorded") {
    return "already_transferred";
  }
  return existing ? "found_existing" : "transferred";
}

function errorText(error: unknown): string {
  return redactStripeIds(error instanceof Error ? error.message : String(error));
}

export async function runBookingTransfers({
  claim,
  runOne,
  noteError,
  log = defaultLog,
}: {
  claim: () => Promise<DueTransfer[]>;
  runOne: (row: DueTransfer) => Promise<TransferOutcome>;
  noteError: (bookingId: string, error: string) => Promise<unknown>;
  log?: Log;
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
      try {
        await noteError(row.booking_id, message);
      } catch {
        log("[transfers] noting the error failed", { booking_id: row.booking_id });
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
// (Inngest v4), so runBookingTransfers' catch notes the error and keeps the batch going. The
// booking stays pending and is claimed again once its claim is 1 hour old.
export const bookingTransfersFunction = inngest.createFunction(
  {
    id: "booking-transfers",
    triggers: [{ cron: "17 * * * *" }],
    concurrency: { limit: 1 },
    retries: 3,
    // A failed claim knows no booking: claimed rows stay pending and are claimed again after 1 hour.
    onFailure: async ({ error }) => {
      console.error("[transfers] run failed", { error: errorText(error) });
    },
  },
  async ({ step }) =>
    runBookingTransfers({
      claim: () =>
        step.run("claim", () => claimDueTransfersRpc(createAdminClient(), CLAIM_BATCH_SIZE)),
      runOne: (row) =>
        step.run(`transfer-${row.booking_id}`, () => transferBooking(row, liveTransferDeps())),
      noteError: (bookingId, error) =>
        step.run(`transfer-error-${bookingId}`, () =>
          noteTransferErrorRpc(createAdminClient(), bookingId, error),
        ),
    }),
);
