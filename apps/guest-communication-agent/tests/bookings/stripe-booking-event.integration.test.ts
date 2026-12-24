import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPaidBooking } from "@/analytics/booking-paid";
import { releaseBookingHoldSystemRpc } from "@/bookings/booking-db";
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

// The booking payment job down to the database (issue #163): a paid session confirms the hold with
// the payment, the two outbox rows and the email context; a redelivery is a duplicate, a second
// event id is already_confirmed, and a mismatching amount never confirms (refund_required, issue
// #164). The Stripe read is mocked (never the Stripe API). The test owns its tenant, guest and
// Stripe ids (random per run) and deletes its stripe_event rows. Skips like stripe-billing-event.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[stripe-booking-event.integration] skipped: ${skipReason}`);
}

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

describe.skipIf(skipReason !== null)("stripe booking event against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const run = randomUUID().slice(0, 8);
  const eventIds: string[] = [];
  const tracked: string[] = [];
  const bookingId = randomUUID();
  const mismatchBookingId = randomUUID();
  const sessionId = `cs_it_${run}`;
  const mismatchSessionId = `cs_it_mismatch_${run}`;
  const guestEmail = `booking-guest-${run}@test.local`;
  let admin: SupabaseClient;
  let fixture: FixtureTenant;
  let guestUserId: string | null = null;

  function check(error: { message: string } | null, what: string): void {
    if (error) {
      throw new Error(`${what} failed: ${error.message}`);
    }
  }

  async function insertHold(id: string, session: string, startOffset: number, guestId: string) {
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
          status: "hold",
          hold_expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          nightly: [{}, {}],
          total_cents: 20000,
          currency: "EUR",
          client_request_id: randomUUID(),
        })
      ).error,
      "inserting a hold",
    );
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
      .insert({ user_id: guestUserId, name: "Booking Guest" })
      .select("id")
      .single();
    check(guest.error, "creating the guest");
    await insertHold(bookingId, sessionId, 40, guest.data!.id as string);
    await insertHold(mismatchBookingId, mismatchSessionId, 50, guest.data!.id as string);
  });

  afterAll(async () => {
    if (eventIds.length > 0) {
      await admin.from("stripe_event").delete().in("event_id", eventIds);
      const { count } = await admin
        .from("stripe_event")
        .select("event_id", { count: "exact", head: true })
        .in("event_id", eventIds);
      expect(count).toBe(0);
    }
    if (!fixture) {
      return;
    }
    const leftovers = await deleteFixture(admin, {
      tenantIds: [fixture.tenantId],
      userIds: [fixture.host.userId, ...(guestUserId ? [guestUserId] : [])],
    });
    expect(leftovers).toEqual({
      unanswered_question: 0,
      conversation: 0,
      message: 0,
      kb_document: 0,
      guest: 0,
      tenant_quota: 0,
      usage_event: 0,
      llm_call: 0,
    });
    const { count } = await admin
      .from("booking")
      .select("id", { count: "exact", head: true })
      .in("id", [bookingId, mismatchBookingId]);
    expect(count).toBe(0);
  });

  function deliver(
    name: string,
    fields: { booking?: string; session?: string; amount?: number } = {},
  ): Promise<string> {
    const eventId = `evt_it_${run}_${name}`;
    if (!eventIds.includes(eventId)) {
      eventIds.push(eventId);
    }
    return applyBookingPaymentEvent({
      data: {
        event_id: eventId,
        type: "checkout.session.completed",
        created: new Date().toISOString(),
        checkout_session_id: fields.session ?? sessionId,
        booking_id: fields.booking ?? bookingId,
        payment_intent_id: `pi_it_${run}_${name}`,
        amount_total: fields.amount ?? 20000,
        currency: "EUR",
      },
      retrieveChargeId: async () => `ch_it_${run}`,
      apply: (args) => applyBookingPaymentEventRpc(admin, args),
      release: (args) => releaseBookingHoldSystemRpc(admin, args),
      refundTarget: async () => null,
      requestRefund: async () => undefined,
      trackPaid: async (id) => tracked.push(id),
      log: () => undefined,
      warn: () => undefined,
    });
  }

  it("confirms the hold with its payment and queues both emails", async () => {
    await expect(deliver("a")).resolves.toBe("confirmed");
    expect(tracked).toEqual([bookingId]);

    const booking = await admin.from("booking").select("status").eq("id", bookingId).single();
    expect(booking.data?.status).toBe("confirmed");
    const payment = await admin
      .from("payment")
      .select("status, stripe_payment_intent_id, stripe_charge_id")
      .eq("booking_id", bookingId)
      .single();
    expect(payment.data).toEqual({
      status: "paid",
      stripe_payment_intent_id: `pi_it_${run}_a`,
      stripe_charge_id: `ch_it_${run}`,
    });
    const outbox = await admin
      .from("outbox")
      .select("dedupe_key")
      .eq("tenant_id", fixture.tenantId)
      .order("dedupe_key");
    expect(outbox.data?.map((row) => row.dedupe_key)).toEqual([
      `booking-confirmed-${bookingId}`,
      `booking-host-new-${bookingId}`,
    ]);
    const email = await admin.rpc("outbox_booking_email", { booking_id: bookingId });
    expect(email.error).toBeNull();
    expect(email.data?.[0]).toMatchObject({
      booking_status: "confirmed",
      guest_email: guestEmail,
      host_recipients: [fixture.host.email],
      booking_path: `/trips/${bookingId}`,
    });
  });

  it("treats a redelivery as a duplicate and a second event id as already_confirmed", async () => {
    await expect(deliver("a")).resolves.toBe("duplicate");
    await expect(deliver("b")).resolves.toBe("already_confirmed");
    expect(tracked).toEqual([bookingId]);
    const { count } = await admin
      .from("outbox")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", fixture.tenantId);
    expect(count).toBe(2);
  });

  it("names the guest's login for analytics only with a stored consent", async () => {
    const anonymous = { unitId: fixture.unitId, nights: 2, consentedUserId: null };
    await expect(loadPaidBooking(admin, bookingId)).resolves.toEqual(anonymous);

    const choose = async (analytics_consent: string) =>
      check(
        (
          await admin.from("user_profile").upsert({
            user_id: guestUserId,
            analytics_consent,
            analytics_consent_at: new Date().toISOString(),
          })
        ).error,
        "storing the analytics choice",
      );
    await choose("granted");
    await expect(loadPaidBooking(admin, bookingId)).resolves.toEqual({
      ...anonymous,
      consentedUserId: guestUserId,
    });
    await choose("denied");
    await expect(loadPaidBooking(admin, bookingId)).resolves.toEqual(anonymous);
  });

  it("never confirms a session whose amount differs, and refunds it", async () => {
    await expect(
      deliver("mismatch", {
        booking: mismatchBookingId,
        session: mismatchSessionId,
        amount: 19999,
      }),
    ).resolves.toBe("refund_required");
    expect(tracked).not.toContain(mismatchBookingId);
    const booking = await admin
      .from("booking")
      .select("status")
      .eq("id", mismatchBookingId)
      .single();
    expect(booking.data?.status).toBe("expired");
    const payment = await admin
      .from("payment")
      .select("status")
      .eq("booking_id", mismatchBookingId)
      .single();
    expect(payment.data?.status).toBe("refund_pending");
  });
});
