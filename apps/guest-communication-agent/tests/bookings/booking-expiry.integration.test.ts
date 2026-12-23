import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claimExpiredHoldsRpc,
  confirmBookingFromSweeperRpc,
  pendingBookingRefundRpc,
  recordBookingRefundDisputedRpc,
  recordBookingRefundRpc,
  recordSweeperFailureRpc,
  releaseBookingHoldSystemRpc,
} from "@/bookings/booking-db";
import { createOrReuseRefund, refundBooking } from "@/bookings/booking-refund";
import { type CheckoutSessionState, settleBooking } from "@/bookings/hold-sweeper";
import {
  applyBookingPaymentEvent,
  applyBookingPaymentEventRpc,
} from "@/bookings/stripe-booking-event";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The two lanes down to the database (issue #164): Lane A (webhook expiry) releases a hold; Lane B
// (sweeper) releases a due hold whose session expired and confirms one whose session is paid;
// Lane C (late payment) refunds a booking whose nights another hold took, records the refund once
// and queues one refund email with Stripe's amount and the reason; a hold that failed 5 sweeper
// checks in a row is not claimed (issue #205). Stripe is mocked through the injected functions (never the Stripe
// API). The test owns its tenant, guest and Stripe ids and deletes its stripe_event rows. Skips
// like stripe-booking-event.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[booking-expiry.integration] skipped: ${skipReason}`);
}

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

describe.skipIf(skipReason !== null)("hold expiry lanes against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const run = randomUUID().slice(0, 8);
  const eventIds: string[] = [];
  const laneA = randomUUID();
  const laneBExpired = randomUUID();
  const laneBPaid = randomUUID();
  const laneC = randomUUID();
  const laneCOther = randomUUID();
  const failing = randomUUID();
  const guestEmail = `expiry-guest-${run}@test.local`;
  let admin: SupabaseClient;
  let fixture: FixtureTenant;
  let guestUserId: string | null = null;
  let guestId: string;

  function check(error: { message: string } | null, what: string): void {
    if (error) {
      throw new Error(`${what} failed: ${error.message}`);
    }
  }

  async function insertBooking(
    id: string,
    startOffset: number,
    status: "hold" | "expired",
    holdMinutes: number,
  ): Promise<string> {
    check(
      (
        await admin.from("booking").insert({
          id,
          tenant_id: fixture.tenantId,
          property_unit_id: fixture.unitId,
          guest_id: guestId,
          start_date: isoDay(startOffset),
          end_date: isoDay(startOffset + 2),
          guests_count: 2,
          status,
          hold_expires_at:
            status === "hold" ? new Date(Date.now() + holdMinutes * 60_000).toISOString() : null,
          nightly: [{}, {}],
          total_cents: 20000,
          currency: "EUR",
          client_request_id: randomUUID(),
        })
      ).error,
      "inserting a booking",
    );
    const session = `cs_it_exp_${run}_${id.slice(0, 8)}`;
    check(
      (
        await admin.from("payment").insert({
          tenant_id: fixture.tenantId,
          booking_id: id,
          stripe_checkout_session_id: session,
          amount_cents: 20000,
          currency: "EUR",
        })
      ).error,
      "inserting a payment",
    );
    return session;
  }

  const sessions: Record<string, string> = {};

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    fixture = await createFixtureTenant(admin, ready);
    // The tenant can take bookings, so a late payment is refused only for its nights.
    check(
      (
        await admin
          .from("tenant")
          .update({
            stripe_account_id: `acct_it_exp_${run}`,
            stripe_account_transfers_active: true,
            stripe_account_payouts_enabled: true,
          })
          .eq("id", fixture.tenantId)
      ).error,
      "making the tenant bookable",
    );
    const created = await admin.auth.admin.createUser({
      email: guestEmail,
      password: randomUUID(),
      email_confirm: true,
    });
    check(created.error, "creating the guest user");
    guestUserId = created.data.user?.id ?? null;
    const guest = await admin
      .from("guest")
      .insert({ user_id: guestUserId, name: "Expiry Guest" })
      .select("id")
      .single();
    check(guest.error, "creating the guest");
    guestId = guest.data!.id as string;
    sessions[laneA] = await insertBooking(laneA, 40, "hold", 30);
    sessions[laneBExpired] = await insertBooking(laneBExpired, 44, "hold", -5);
    sessions[laneBPaid] = await insertBooking(laneBPaid, 48, "hold", -5);
    sessions[laneC] = await insertBooking(laneC, 52, "expired", 0);
    // Another hold over Lane C's nights: the late payment cannot be kept.
    await insertBooking(laneCOther, 53, "hold", 30);
    sessions[failing] = await insertBooking(failing, 60, "hold", -5);
  });

  afterAll(async () => {
    if (eventIds.length > 0) {
      await admin.from("stripe_event").delete().in("event_id", eventIds);
    }
    if (!fixture) {
      return;
    }
    await deleteFixture(admin, {
      tenantIds: [fixture.tenantId],
      userIds: [fixture.host.userId, ...(guestUserId ? [guestUserId] : [])],
    });
    const { count } = await admin
      .from("booking")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", fixture.tenantId);
    expect(count).toBe(0);
  });

  async function statuses(bookingId: string): Promise<string> {
    const booking = await admin.from("booking").select("status").eq("id", bookingId).single();
    const payment = await admin
      .from("payment")
      .select("status")
      .eq("booking_id", bookingId)
      .single();
    return `${booking.data?.status}/${payment.data?.status}`;
  }

  function settleDeps(state: CheckoutSessionState) {
    return {
      retrieveSession: async () => state,
      expireSession: async (): Promise<CheckoutSessionState> => {
        throw new Error("not expected");
      },
      retrieveChargeId: async () => `ch_it_${run}`,
      confirm: (args: Parameters<typeof confirmBookingFromSweeperRpc>[1]) =>
        confirmBookingFromSweeperRpc(admin, args),
      release: (bookingId: string, reason: "sweeper" | "checkout_never_created") =>
        releaseBookingHoldSystemRpc(admin, { booking_id: bookingId, reason }),
      warn: () => undefined,
    };
  }

  it("Lane A: an expired session event releases the hold and expires its payment", async () => {
    const eventId = `evt_it_exp_${run}_a`;
    eventIds.push(eventId);
    await expect(
      applyBookingPaymentEvent({
        data: {
          event_id: eventId,
          type: "checkout.session.expired",
          created: new Date().toISOString(),
          checkout_session_id: sessions[laneA],
          booking_id: laneA,
        },
        retrieveChargeId: async () => null,
        apply: (args) => applyBookingPaymentEventRpc(admin, args),
        release: (args) => releaseBookingHoldSystemRpc(admin, args),
        refundTarget: async () => null,
        requestRefund: async () => undefined,
        trackPaid: async () => undefined,
        log: () => undefined,
        warn: () => undefined,
      }),
    ).resolves.toBe("released");
    expect(await statuses(laneA)).toBe("expired/expired");
  });

  it("Lane B: the sweeper claims due holds, releases an expired session, confirms a paid one", async () => {
    const claimed = await claimExpiredHoldsRpc(admin, 200);
    const due: string[] = [laneBExpired, laneBPaid];
    const ours = claimed.filter((row) => due.includes(row.bookingId));
    expect(ours.map((row) => row.bookingId).sort()).toEqual([laneBExpired, laneBPaid].sort());

    const expiredSession = sessions[laneBExpired]!;
    await expect(
      settleBooking(
        { bookingId: laneBExpired, checkoutSessionId: expiredSession, sweeperFailures: 0 },
        settleDeps({
          id: expiredSession,
          status: "expired",
          paymentStatus: "unpaid",
          paymentIntentId: null,
          amountTotal: 20000,
          currency: "EUR",
        }),
      ),
    ).resolves.toBe("released");
    expect(await statuses(laneBExpired)).toBe("expired/expired");

    const paidSession = sessions[laneBPaid]!;
    await expect(
      settleBooking(
        { bookingId: laneBPaid, checkoutSessionId: paidSession, sweeperFailures: 0 },
        settleDeps({
          id: paidSession,
          status: "complete",
          paymentStatus: "paid",
          paymentIntentId: `pi_it_exp_${run}_b`,
          amountTotal: 20000,
          currency: "eur",
        }),
      ),
    ).resolves.toBe("confirmed");
    expect(await statuses(laneBPaid)).toBe("confirmed/paid");
    const outbox = await admin
      .from("outbox")
      .select("dedupe_key")
      .eq("tenant_id", fixture.tenantId)
      .like("dedupe_key", `%${laneBPaid}`)
      .order("dedupe_key");
    expect(outbox.data?.map((row) => row.dedupe_key)).toEqual([
      `booking-confirmed-${laneBPaid}`,
      `booking-host-new-${laneBPaid}`,
    ]);
  });

  it("the sweeper claims skip a hold after five failed checks in a row, with one alert", async () => {
    const before = await claimExpiredHoldsRpc(admin, 200);
    expect(before.find((row) => row.bookingId === failing)).toMatchObject({
      checkoutSessionId: sessions[failing],
      sweeperFailures: 0,
    });
    const stuckAlerts = async () =>
      (
        await admin
          .from("outbox")
          .select("kind, payload, dedupe_key")
          .eq("tenant_id", fixture.tenantId)
          .eq("kind", "host_payment_check_stuck")
      ).data;
    for (let n = 1; n <= 4; n += 1) {
      await expect(
        recordSweeperFailureRpc(admin, failing, "invalid_request_error", "resource_missing"),
      ).resolves.toBe(n);
    }
    expect(await stuckAlerts()).toEqual([]);
    const afterFour = await claimExpiredHoldsRpc(admin, 200);
    expect(afterFour.find((row) => row.bookingId === failing)?.sweeperFailures).toBe(4);
    await expect(
      recordSweeperFailureRpc(admin, failing, "invalid_request_error", null),
    ).resolves.toBe(5);
    const afterFive = await claimExpiredHoldsRpc(admin, 200);
    expect(afterFive.map((row) => row.bookingId)).not.toContain(failing);
    await expect(
      recordSweeperFailureRpc(admin, failing, "invalid_request_error", null),
    ).resolves.toBe(6);
    expect(await stuckAlerts()).toEqual([
      {
        kind: "host_payment_check_stuck",
        payload: { tenant_id: fixture.tenantId, booking_id: failing },
        dedupe_key: `sweeper-stuck-${failing}`,
      },
    ]);
  });

  it("Lane C: a late payment whose nights are taken is refunded once, with one email", async () => {
    const eventId = `evt_it_exp_${run}_c`;
    eventIds.push(eventId);
    const refunds: string[] = [];
    await expect(
      applyBookingPaymentEvent({
        data: {
          event_id: eventId,
          type: "checkout.session.completed",
          created: new Date().toISOString(),
          checkout_session_id: sessions[laneC],
          booking_id: laneC,
          payment_intent_id: `pi_it_exp_${run}_c`,
          amount_total: 20000,
          currency: "EUR",
        },
        retrieveChargeId: async () => null,
        apply: (args) => applyBookingPaymentEventRpc(admin, args),
        release: (args) => releaseBookingHoldSystemRpc(admin, args),
        refundTarget: async () => null,
        requestRefund: async (event) => {
          refunds.push(event.data.booking_id);
        },
        trackPaid: async () => undefined,
        log: () => undefined,
        warn: () => undefined,
      }),
    ).resolves.toBe("refund_required");
    expect(refunds).toEqual([laneC]);
    expect(await statuses(laneC)).toBe("expired/refund_pending");
    expect(await statuses(laneCOther)).toBe("hold/open");

    const created: string[] = [];
    const stripe = {
      list: async () =>
        created.map((id) => ({
          id,
          status: "succeeded",
          bookingId: laneC as string | null,
          amount: 19000,
          currency: "eur",
        })),
      charge: async () => ({ amount: 19000, amountRefunded: 0, disputed: false }),
      create: async () => {
        const id = `re_it_exp_${run}`;
        created.push(id);
        return { id, amount: 19000, currency: "eur" };
      },
    };
    const refund = () =>
      refundBooking({
        bookingId: laneC,
        findPending: (bookingId) => pendingBookingRefundRpc(admin, bookingId),
        refund: (target) => createOrReuseRefund(stripe, laneC, target),
        record: (paymentId, refunded) => recordBookingRefundRpc(admin, paymentId, refunded),
        recordDisputed: (id) => recordBookingRefundDisputedRpc(admin, id),
        log: () => undefined,
      });
    await expect(refund()).resolves.toEqual({ status: "refunded", refund_id: `re_it_exp_${run}` });
    await expect(refund()).resolves.toEqual({ status: "nothing_to_refund" });
    expect(created).toHaveLength(1);
    expect(await statuses(laneC)).toBe("expired/refunded");

    const outbox = await admin
      .from("outbox")
      .select("kind, dedupe_key")
      .eq("tenant_id", fixture.tenantId)
      .eq("kind", "guest_booking_refunded");
    expect(outbox.data).toEqual([
      { kind: "guest_booking_refunded", dedupe_key: `booking-refunded-${laneC}` },
    ]);
    const email = await admin.rpc("outbox_booking_refund_email", { booking_id: laneC });
    expect(email.error).toBeNull();
    expect(email.data?.[0]).toMatchObject({
      payment_status: "refunded",
      guest_email: guestEmail,
      amount_cents: 19000,
      currency: "EUR",
      stay_path: `/stay/${fixture.unitId}`,
      reason: "nights_taken",
    });
  });
});
