import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  pendingBookingRefundRpc,
  recordBookingRefundDisputedRpc,
  recordBookingRefundRpc,
} from "@/bookings/booking-db";
import { createOrReuseRefund, type RefundStripe, refundBooking } from "@/bookings/booking-refund";
import { parseFeed } from "@/ical/parse-feed";
import { todayIn } from "@/lib/local-date";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
  signedInClient,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The conflict chain down to the database (issues #166, #210): a parsed feed with an event over a
// confirmed booking applied through sync_blocked_dates (one conflict, one alert, none more on a
// re-apply, block_removed once the event is gone, a new conflict when it comes back; the unit's
// own export UID is parsed but never stored), then the owner's cancel_booking_by_host (the
// guest_booking_cancelled outbox row at once) and the refund job with an in-memory Stripe mock
// (never the Stripe API): payment refunded and one guest_booking_refunded outbox row. Skips like
// booking-transfers.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[booking-conflict.integration] skipped: ${skipReason}`);
}

const TIME_ZONE = "Europe/Lisbon";

function lisbonDay(offsetDays: number): string {
  const date = new Date(`${todayIn(TIME_ZONE, new Date())}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function icsDate(isoDate: string): string {
  return isoDate.replaceAll("-", "");
}

function calendar(events: { uid: string; start: string; end: string }[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//conflict//EN",
    ...events.flatMap((event) => [
      "BEGIN:VEVENT",
      `UID:${event.uid}`,
      `DTSTART;VALUE=DATE:${icsDate(event.start)}`,
      `DTEND;VALUE=DATE:${icsDate(event.end)}`,
      "SUMMARY:Reserved",
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");
}

class MockStripe implements RefundStripe {
  refunds: { id: string; status: string; bookingId: string; paymentIntentId: string }[] = [];

  list = async (paymentIntentId: string) =>
    this.refunds
      .filter((refund) => refund.paymentIntentId === paymentIntentId)
      .map(({ id, status, bookingId }) => ({
        id,
        status,
        bookingId,
        amount: 20000,
        currency: "eur",
      }));

  charge = async () => ({ amount: 20000, amountRefunded: 0, disputed: false });

  create = async (args: { paymentIntentId: string; bookingId: string }) => {
    const id = `re_it_${randomUUID().slice(0, 8)}`;
    this.refunds.push({ id, status: "succeeded", ...args });
    return { id, amount: 20000, currency: "eur" };
  };
}

describe.skipIf(skipReason !== null)(
  "an iCal conflict and a host cancel on the local stack",
  () => {
    const ready = stack as Extract<typeof stack, { ready: true }>;
    const serviceReady = service as Extract<typeof service, { ready: true }>;
    const run = randomUUID().slice(0, 8);
    const bookingId = randomUUID();
    const feedId = randomUUID();
    const start = lisbonDay(40);
    const end = lisbonDay(44);
    let admin: SupabaseClient;
    let fixture: FixtureTenant;
    let guestUserId: string | null = null;

    function check(error: { message: string } | null, what: string): void {
      if (error) {
        throw new Error(`${what} failed: ${error.message}`);
      }
    }

    async function apply(text: string) {
      const parsed = parseFeed(text, {
        timeZone: TIME_ZONE,
        today: todayIn(TIME_ZONE, new Date()),
        checkInTime: null,
      });
      if (!parsed.ok) {
        throw new Error("the test calendar did not parse");
      }
      const feed = await admin.from("ical_feed").select("sync_version").eq("id", feedId).single();
      check(feed.error, "reading the feed");
      const { data, error } = await admin.rpc("sync_blocked_dates", {
        feed_id: feedId,
        events: parsed.events,
        etag: null,
        content_hash: null,
        expected_version: (feed.data as { sync_version: number }).sync_version,
        keep_uids: parsed.invalidUids,
        unreadable_events: parsed.skipped.noUid,
      });
      check(error, "applying the feed");
      return { result: (data as { conflicts: number; echoes: number }[])[0], parsed };
    }

    async function rows(table: string, columns: string, filter: Record<string, string>) {
      let query = admin.from(table).select(columns);
      for (const [column, value] of Object.entries(filter)) {
        query = query.eq(column, value);
      }
      const { data, error } = await query;
      check(error, `reading ${table}`);
      return data as unknown as Record<string, unknown>[];
    }

    beforeAll(async () => {
      admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      fixture = await createFixtureTenant(admin, ready);
      const created = await admin.auth.admin.createUser({
        email: `conflict-guest-${run}@test.local`,
        password: randomUUID(),
        email_confirm: true,
      });
      check(created.error, "creating the guest user");
      guestUserId = created.data.user?.id ?? null;
      const guest = await admin
        .from("guest")
        .insert({ user_id: guestUserId, name: "Conflict Guest" })
        .select("id")
        .single();
      check(guest.error, "creating the guest");
      check(
        (
          await admin.from("booking").insert({
            id: bookingId,
            tenant_id: fixture.tenantId,
            property_unit_id: fixture.unitId,
            guest_id: guest.data!.id as string,
            start_date: start,
            end_date: end,
            guests_count: 2,
            status: "confirmed",
            nightly: [{}, {}, {}, {}],
            total_cents: 40000,
            platform_fee_cents: 3000,
            currency: "EUR",
            client_request_id: randomUUID(),
          })
        ).error,
        "inserting the booking",
      );
      check(
        (
          await admin.from("payment").insert({
            tenant_id: fixture.tenantId,
            booking_id: bookingId,
            stripe_checkout_session_id: `cs_it_cf_${run}`,
            stripe_payment_intent_id: `pi_it_cf_${run}`,
            stripe_charge_id: `ch_it_cf_${run}`,
            amount_cents: 40000,
            currency: "EUR",
            status: "paid",
            paid_at: new Date().toISOString(),
          })
        ).error,
        "inserting the payment",
      );
      check(
        (
          await admin.from("ical_feed").insert({
            id: feedId,
            tenant_id: fixture.tenantId,
            property_unit_id: fixture.unitId,
            source: "booking",
            url: `https://calendar.example.test/${randomUUID()}.ics`,
          })
        ).error,
        "inserting the feed",
      );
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

    const over = () => ({
      uid: `over-${run}@booking.com`,
      start: lisbonDay(42),
      end: lisbonDay(46),
    });
    const own = () => ({ uid: `booking-${bookingId}@host-issebya`, start, end });
    const other = () => ({
      uid: `other-${run}@booking.com`,
      start: lisbonDay(50),
      end: lisbonDay(52),
    });

    it("records one conflict and one alert, none more on a re-apply, block_removed when gone", async () => {
      const first = await apply(calendar([over(), own(), other()]));
      expect(first.parsed.events.map((event) => event.uid)).toContain(own().uid);
      expect(first.result).toEqual(expect.objectContaining({ conflicts: 1, echoes: 0 }));

      const conflicts = await rows("booking_conflict", "id, ical_uid, resolution", {
        booking_id: bookingId,
      });
      expect(conflicts).toEqual([
        { id: expect.any(String), ical_uid: over().uid, resolution: null },
      ]);
      const alerts = await rows("outbox", "dedupe_key", {
        tenant_id: fixture.tenantId,
        kind: "host_booking_conflict",
      });
      expect(alerts).toEqual([{ dedupe_key: `booking-conflict-${conflicts[0]!.id as string}` }]);
      expect(
        await rows("blocked_date", "ical_uid", { ical_feed_id: feedId, ical_uid: own().uid }),
      ).toEqual([]);

      const again = await apply(calendar([over(), own(), other()]));
      expect(again.result).toEqual(expect.objectContaining({ conflicts: 0 }));
      expect(
        await rows("outbox", "id", { tenant_id: fixture.tenantId, kind: "host_booking_conflict" }),
      ).toHaveLength(1);

      await apply(calendar([other()]));
      expect(await rows("booking_conflict", "resolution", { booking_id: bookingId })).toEqual([
        { resolution: "block_removed" },
      ]);
    });

    it("reopens the returning block, cancels as the owner with the email at once, refunds once", async () => {
      const back = await apply(calendar([over(), other()]));
      expect(back.result).toEqual(expect.objectContaining({ conflicts: 1 }));
      const owner = await signedInClient(ready, fixture.host);
      const cancelled = await owner.rpc("cancel_booking_by_host", {
        booking_id: bookingId,
        reason: "host_cancelled",
      });
      check(cancelled.error, "cancelling");
      const row = (
        cancelled.data as { cancelled_booking_id: string; payment_id: string | null }[]
      )[0];
      expect(row?.cancelled_booking_id).toBe(bookingId);
      expect(row?.payment_id).toEqual(expect.any(String));
      const guestKinds = async () =>
        (await rows("outbox", "kind, dedupe_key", { tenant_id: fixture.tenantId })).filter(
          (email) => String(email.kind).startsWith("guest_"),
        );
      // The cancel email is queued with the cancel, before any refund.
      expect(await guestKinds()).toEqual([
        { kind: "guest_booking_cancelled", dedupe_key: `booking-cancelled-${bookingId}` },
      ]);

      const stripe = new MockStripe();
      const refund = () =>
        refundBooking({
          bookingId,
          findPending: (id) => pendingBookingRefundRpc(admin, id),
          refund: (target) => createOrReuseRefund(stripe, bookingId, target),
          record: (paymentId, refunded) => recordBookingRefundRpc(admin, paymentId, refunded),
          recordDisputed: (id) => recordBookingRefundDisputedRpc(admin, id),
          log: () => undefined,
        });
      await expect(refund()).resolves.toEqual({
        status: "refunded",
        refund_id: expect.any(String),
      });
      // A second request (the sweeper or a second press) finds nothing to refund.
      await expect(refund()).resolves.toEqual({ status: "nothing_to_refund" });
      expect(stripe.refunds).toHaveLength(1);

      expect(await rows("payment", "status", { booking_id: bookingId })).toEqual([
        { status: "refunded" },
      ]);
      expect(await rows("booking", "status", { id: bookingId })).toEqual([{ status: "cancelled" }]);
      expect(
        (await guestKinds()).sort((a, b) => String(a.kind).localeCompare(String(b.kind))),
      ).toEqual([
        { kind: "guest_booking_cancelled", dedupe_key: `booking-cancelled-${bookingId}` },
        { kind: "guest_booking_refunded", dedupe_key: `booking-refunded-${bookingId}` },
      ]);
      // The first conflict was resolved earlier (block_removed) and the cancel never rewrites it;
      // the reopened one is cancelled_and_refunded.
      expect(
        (await rows("booking_conflict", "resolution", { booking_id: bookingId }))
          .map((conflict) => conflict.resolution)
          .sort(),
      ).toEqual(["block_removed", "cancelled_and_refunded"]);
    });
  },
);
