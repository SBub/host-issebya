import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type DueTransfer,
  claimDueTransfersRpc,
  noteTransferErrorRpc,
  recordTransferRpc,
  releaseTransferClaimRpc,
  skipTransferRpc,
} from "@/bookings/booking-db";
import {
  type CreateTransferArgs,
  type TransferDeps,
  type TransferSummary,
  reconcileTransfer,
  runBookingTransfers,
  transferBooking,
} from "@/bookings/booking-transfers";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The transfer job down to the database (issue #165): claim, Stripe list before create, record,
// release for a host whose account is not ready, a crash between the Stripe create and the
// database write, a charge refunded outside the app (issue #200) and the final failed status after
// 3 failed attempts. Stripe is an in-memory mock keyed by transfer_group that honours the idempotency
// key (never the Stripe API). Every claim passes only_tenant, so other checkouts' bookings on a
// shared stack are never touched. Skips like stripe-booking-event.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[booking-transfers.integration] skipped: ${skipReason}`);
}

// The fixture property's time zone.
function lisbonDay(offsetDays: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

class MockStripe {
  transfers: (TransferSummary & { group: string })[] = [];
  refundedCharges = new Set<string>();
  private byKey = new Map<string, TransferSummary>();

  retrieveCharge = async (chargeId: string) => ({
    amountRefunded: this.refundedCharges.has(chargeId) ? 500 : 0,
    disputed: false,
  });

  listByGroup = async (group: string): Promise<TransferSummary[]> =>
    this.transfers.filter((transfer) => transfer.group === group);

  create = async (args: CreateTransferArgs, key: string): Promise<TransferSummary> => {
    const seen = this.byKey.get(key);
    if (seen) {
      return seen;
    }
    const transfer = {
      id: `tr_it_${randomUUID().slice(0, 8)}`,
      destination: args.destination,
      amount: args.amount,
      reversed: false,
      group: args.transfer_group,
    };
    this.transfers.push(transfer);
    this.byKey.set(key, transfer);
    return transfer;
  };
}

describe.skipIf(skipReason !== null)("booking transfers against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const run = randomUUID().slice(0, 8);
  const guestEmail = `transfer-guest-${run}@test.local`;
  const paid = randomUUID();
  const refunded = randomUUID();
  const clean = randomUUID();
  const dashboardRefunded = randomUUID();
  const failing = randomUUID();
  let admin: SupabaseClient;
  let fixture: FixtureTenant;
  let guestUserId: string | null = null;
  let guestId: string;

  function check(error: { message: string } | null, what: string): void {
    if (error) {
      throw new Error(`${what} failed: ${error.message}`);
    }
  }

  async function insertPaidBooking(
    id: string,
    startOffset: number,
    paymentStatus: "paid" | "refunded",
  ): Promise<void> {
    check(
      (
        await admin.from("booking").insert({
          id,
          tenant_id: fixture.tenantId,
          property_unit_id: fixture.unitId,
          guest_id: guestId,
          start_date: lisbonDay(startOffset),
          end_date: lisbonDay(startOffset + 2),
          guests_count: 2,
          status: "confirmed",
          nightly: [{}, {}],
          total_cents: 20000,
          platform_fee_cents: 1500,
          currency: "EUR",
          client_request_id: randomUUID(),
        })
      ).error,
      "inserting a booking",
    );
    const suffix = `${run}_${id.slice(0, 8)}`;
    check(
      (
        await admin.from("payment").insert({
          tenant_id: fixture.tenantId,
          booking_id: id,
          stripe_checkout_session_id: `cs_it_tr_${suffix}`,
          stripe_payment_intent_id: `pi_it_tr_${suffix}`,
          stripe_charge_id: `ch_it_${suffix}`,
          amount_cents: 20000,
          currency: "EUR",
          status: paymentStatus,
          paid_at: new Date().toISOString(),
        })
      ).error,
      "inserting a payment",
    );
  }

  async function setAccountReady(readyNow: boolean): Promise<void> {
    check(
      (
        await admin
          .from("tenant")
          .update({
            stripe_account_id: `acct_it_${run}`,
            stripe_account_transfers_active: readyNow,
          })
          .eq("id", fixture.tenantId)
      ).error,
      "updating the account",
    );
  }

  function deps(stripe: MockStripe, overrides: Partial<TransferDeps> = {}): TransferDeps {
    return {
      stripe,
      latestChargeId: async () => null,
      record: (bookingId, transferId) => recordTransferRpc(admin, bookingId, transferId),
      release: (bookingId, error) => releaseTransferClaimRpc(admin, bookingId, error),
      skip: (bookingId, reason) => skipTransferRpc(admin, bookingId, reason),
      ...overrides,
    };
  }

  function runJob(stripe: MockStripe, overrides: Partial<TransferDeps> = {}) {
    return runBookingTransfers({
      claim: () => claimDueTransfersRpc(admin, 50, fixture.tenantId),
      runOne: (row: DueTransfer) => transferBooking(row, deps(stripe, overrides)),
      reconcile: (row: DueTransfer) => reconcileTransfer(row, deps(stripe, overrides)),
      noteError: (bookingId, error) => noteTransferErrorRpc(admin, bookingId, error),
      log: () => undefined,
      error: () => undefined,
    });
  }

  async function transferState(bookingId: string) {
    const { data, error } = await admin
      .from("booking")
      .select("transfer_status, stripe_transfer_id, transfer_amount_cents, transfer_last_error")
      .eq("id", bookingId)
      .single();
    check(error, "reading the booking");
    return data as {
      transfer_status: string;
      stripe_transfer_id: string | null;
      transfer_amount_cents: number | null;
      transfer_last_error: string | null;
    };
  }

  async function backdateClaim(bookingId: string): Promise<void> {
    check(
      (
        await admin
          .from("booking")
          .update({ transfer_claimed_at: new Date(Date.now() - 61 * 60_000).toISOString() })
          .eq("id", bookingId)
      ).error,
      "backdating the claim",
    );
  }

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    fixture = await createFixtureTenant(admin, ready);
    const created = await admin.auth.admin.createUser({
      email: guestEmail,
      password: randomUUID(),
      email_confirm: true,
    });
    check(created.error, "creating the guest user");
    guestUserId = created.data.user?.id ?? null;
    const guest = await admin
      .from("guest")
      .insert({ user_id: guestUserId, name: "Transfer Guest" })
      .select("id")
      .single();
    check(guest.error, "creating the guest");
    guestId = guest.data!.id as string;
    // Checks out today in Lisbon.
    await insertPaidBooking(paid, -2, "paid");
    await insertPaidBooking(refunded, -6, "refunded");
  });

  afterAll(async () => {
    if (!fixture) {
      return;
    }
    await deleteFixture(admin, {
      tenantIds: [fixture.tenantId],
      userIds: [fixture.host.userId, ...(guestUserId ? [guestUserId] : [])],
    });
  });

  it("releases the claim of a host whose account is not ready, with one email", async () => {
    await setAccountReady(false);
    const stripe = new MockStripe();
    await expect(runJob(stripe)).resolves.toEqual({ account_not_ready: 1 });
    expect(stripe.transfers).toHaveLength(0);
    expect(await transferState(paid)).toMatchObject({
      transfer_status: "none",
      transfer_last_error: "The host has not finished Stripe setup.",
    });
    const outbox = await admin
      .from("outbox")
      .select("kind, payload")
      .eq("tenant_id", fixture.tenantId)
      .eq("kind", "host_payout_blocked");
    expect(outbox.data).toEqual([
      { kind: "host_payout_blocked", payload: { tenant_id: fixture.tenantId } },
    ]);
    // A second release on the same day queues nothing new.
    await expect(runJob(stripe)).resolves.toEqual({ account_not_ready: 1 });
    const again = await admin
      .from("outbox")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", fixture.tenantId)
      .eq("kind", "host_payout_blocked");
    expect(again.count).toBe(1);
  });

  it("survives a crash after the Stripe create: the next run finds and records the transfer", async () => {
    await setAccountReady(true);
    const stripe = new MockStripe();
    const crash = await runJob(stripe, {
      record: async () => {
        throw new Error("database went away");
      },
    });
    expect(crash).toEqual({ failed: 1 });
    expect(stripe.transfers).toHaveLength(1);
    // The reconcile found the sent transfer, so the failure is never noted (issue #217).
    const crashed = await transferState(paid);
    expect(crashed).toMatchObject({ transfer_status: "pending" });
    expect(crashed.transfer_last_error).not.toBe("database went away");

    // Not claimed again within the hour.
    await expect(runJob(stripe)).resolves.toEqual({});
    await backdateClaim(paid);
    await expect(runJob(stripe)).resolves.toEqual({ found_existing: 1 });
    expect(stripe.transfers).toHaveLength(1);
    expect(stripe.transfers[0]).toMatchObject({
      destination: `acct_it_${run}`,
      amount: 18500,
      group: paid,
    });
    expect(await transferState(paid)).toEqual({
      transfer_status: "transferred",
      stripe_transfer_id: stripe.transfers[0]!.id,
      transfer_amount_cents: 18500,
      transfer_last_error: null,
    });
    const events = await admin
      .from("booking_event")
      .select("type, data")
      .eq("booking_id", paid)
      .eq("type", "transferred");
    expect(events.data).toEqual([
      {
        type: "transferred",
        data: { amount_cents: 18500, transfer_id: stripe.transfers[0]!.id },
      },
    ]);
  });

  it("transfers a due booking once in one run", async () => {
    await insertPaidBooking(clean, -10, "paid");
    const stripe = new MockStripe();
    await expect(runJob(stripe)).resolves.toEqual({ transferred: 1 });
    expect(stripe.transfers).toHaveLength(1);
    expect(stripe.transfers[0]).toMatchObject({ amount: 18500, group: clean });
    expect(await transferState(clean)).toMatchObject({
      transfer_status: "transferred",
      stripe_transfer_id: stripe.transfers[0]!.id,
      transfer_amount_cents: 18500,
    });
  });

  it("claims nothing more: a transferred and a refunded booking are never claimed", async () => {
    const stripe = new MockStripe();
    await expect(runJob(stripe)).resolves.toEqual({});
    expect(stripe.transfers).toHaveLength(0);
    expect((await transferState(refunded)).transfer_status).toBe("none");
  });

  it("skips a booking whose charge was refunded outside the app, without a transfer", async () => {
    await insertPaidBooking(dashboardRefunded, -14, "paid");
    const stripe = new MockStripe();
    stripe.refundedCharges.add(`ch_it_${run}_${dashboardRefunded.slice(0, 8)}`);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await expect(runJob(stripe)).resolves.toEqual({ skipped_refunded: 1 });
    } finally {
      console.warn = warn;
    }
    expect(stripe.transfers).toHaveLength(0);
    expect(await transferState(dashboardRefunded)).toEqual({
      transfer_status: "skipped",
      stripe_transfer_id: null,
      transfer_amount_cents: 18500,
      transfer_last_error: "refunded_outside_app",
    });
    const events = await admin
      .from("booking_event")
      .select("type, data")
      .eq("booking_id", dashboardRefunded);
    expect(events.data).toEqual([
      {
        type: "transfer_skipped",
        data: { reason: "refunded_outside_app", amount_cents: 18500 },
      },
    ]);
  });

  it("moves a booking that fails 3 times to failed, never claimed again", async () => {
    await insertPaidBooking(failing, -18, "paid");
    const stripe = new MockStripe();
    const failingCreate = {
      stripe: Object.assign(new MockStripe(), {
        create: async (): Promise<TransferSummary> => {
          throw new Error("Stripe error (api_error)");
        },
      }),
    };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await expect(runJob(stripe, failingCreate)).resolves.toEqual({ failed: 1 });
      await backdateClaim(failing);
    }
    expect(await transferState(failing)).toMatchObject({
      transfer_status: "failed",
      transfer_last_error: "Stripe error (api_error)",
    });
    const events = await admin.from("booking_event").select("type, data").eq("booking_id", failing);
    expect(events.data).toEqual([{ type: "transfer_failed", data: { failures: 3 } }]);
    await expect(runJob(stripe)).resolves.toEqual({});
    expect(stripe.transfers).toHaveLength(0);
  });
});
