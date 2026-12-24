import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BookingStripe } from "@/lib/booking-checkout";
import {
  BOOKING_REASON_TEXT,
  checkoutExistingHold,
  holdAndCheckout,
  parseBookingPage,
  parseGuestBooking,
} from "@/lib/bookings";
import { todayIn } from "@/lib/busy-calendar";
import { BOOKING_OVERLAP_TEXT } from "@/lib/db-errors";
import {
  createFixtureTenant,
  deleteFixture,
  localServiceClient,
  setBookingsEnabled,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { localSupabase, skipOrFail } from "./local-supabase";

// The booking hold and Checkout record (issue #162) as real signed-in guests see them through
// supabase-js: booking_page, create_booking_hold, guest_booking and record_booking_checkout, with a
// fake Stripe. The service client only makes the fixture tenant ready for bookings, turns the
// database switch on (restored in afterAll), creates the guest users, renames the unit for the
// snapshot case (issue #197) and deletes everything in afterAll.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping booking integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping booking integration test: no local service role key in yarn supabase status -o env",
  );
}

function day(offset: number): string {
  const today = todayIn("Europe/Lisbon", new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function fakeStripe() {
  // Like Stripe, the same idempotency key returns the same session.
  const create = vi.fn(async (_params: unknown, options: { idempotencyKey: string }) => ({
    id: `cs_test_${options.idempotencyKey}`,
    url: "https://checkout.stripe.test/c/pay/test",
  }));
  const stripe: BookingStripe = { checkout: { sessions: { create } } };
  return { stripe, create };
}

describe.skipIf(!env || !service)("booking hold and checkout against local Supabase", () => {
  let tenant: FixtureTenant;
  const createdUsers: string[] = [];
  const createdTenants: string[] = [];
  let savedBookingsEnabled: boolean | null = null;

  async function newGuest(): Promise<FixtureTenant["host"]> {
    if (!service) throw new Error("no service client");
    const email = `booking-guest-${randomUUID()}@test.local`;
    const password = randomUUID();
    const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) {
      throw new Error(`creating a guest failed: ${created.error?.message}`);
    }
    createdUsers.push(created.data.user.id);
    return { email, password, userId: created.data.user.id };
  }

  beforeAll(async () => {
    if (!env || !service) return;
    savedBookingsEnabled = await setBookingsEnabled(service, true);
    tenant = await createFixtureTenant(service, env);
    createdTenants.push(tenant.tenantId);
    createdUsers.push(tenant.host.userId);
    const { error } = await service
      .from("tenant")
      .update({
        stripe_account_id: `acct_it_${randomUUID().slice(0, 8)}`,
        stripe_account_transfers_active: true,
        stripe_account_payouts_enabled: true,
      })
      .eq("id", tenant.tenantId);
    if (error) {
      throw new Error(`making the tenant ready failed: ${error.message}`);
    }
  });

  afterAll(async () => {
    if (!service) return;
    if (savedBookingsEnabled !== null) {
      await setBookingsEnabled(service, savedBookingsEnabled);
    }
    const leftovers = await deleteFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  it("holds the stay, records one payment, and refuses a second guest on the same nights", async () => {
    if (!env) return;
    const stay = { from: day(10), to: day(13), guests: 2 };
    const guestUser = await newGuest();
    const guest = await signedInClient(env, guestUser);
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();

    const pageResult = await guest.rpc("booking_page", {
      unit_id: tenant.unitId,
      check_in: stay.from,
      check_out: stay.to,
      guests: stay.guests,
    });
    expect(pageResult.error).toBeNull();
    const page = parseBookingPage(pageResult.data);
    expect(page).toMatchObject({ bookable: true, reason: null, hold_minutes: 36 });
    expect(page?.quote?.total_cents).toBe(30000);

    const { stripe, create } = fakeStripe();
    const requestId = randomUUID();
    const run = () =>
      holdAndCheckout({
        supabase: guest,
        stripe: () => ({ stripe, baseUrl: "http://localhost:3011" }),
        now: () => new Date(),
        unitId: tenant.unitId,
        stay,
        clientRequestId: requestId,
      });

    expect(await run()).toEqual({
      kind: "redirect",
      url: "https://checkout.stripe.test/c/pay/test",
    });
    const bookings = await guest.from("booking").select("id, status, total_cents");
    expect(bookings.error).toBeNull();
    expect(bookings.data).toHaveLength(1);
    const booked = bookings.data?.[0];
    expect(booked).toMatchObject({ status: "hold", total_cents: 30000 });

    const trip = parseGuestBooking(
      (await guest.rpc("guest_booking", { booking_id: booked?.id })).data,
    );
    expect(trip?.payment_status).toBe("open");
    expect(create.mock.calls[0]?.[1]).toEqual({ idempotencyKey: `booking-checkout-${booked?.id}` });

    // The guest never reads payment rows; the host member does.
    const guestPayments = await guest.from("payment").select("id");
    expect(guestPayments.error).toBeNull();
    expect(guestPayments.data).toEqual([]);
    const host = await signedInClient(env, tenant.host);
    const hostPayments = await host.from("payment").select("booking_id, amount_cents, status");
    expect(hostPayments.data).toEqual([
      { booking_id: booked?.id, amount_cents: 30000, status: "open" },
    ]);

    // A double press: the same request id and key give the same session, one booking, one payment.
    expect(await run()).toMatchObject({ kind: "redirect" });
    expect((await guest.from("booking").select("id")).data).toHaveLength(1);
    expect((await host.from("payment").select("id")).data).toHaveLength(1);
    expect(create.mock.calls[1]?.[1]).toEqual(create.mock.calls[0]?.[1]);

    // Another guest on overlapping nights gets the overlap sentence.
    const otherUser = await newGuest();
    const other = await signedInClient(env, otherUser);
    expect((await other.rpc("ensure_guest", { name: null })).error).toBeNull();
    const refused = await holdAndCheckout({
      supabase: other,
      stripe: () => ({ stripe, baseUrl: "http://localhost:3011" }),
      now: () => new Date(),
      unitId: tenant.unitId,
      stay: { from: day(11), to: day(14), guests: 2 },
      clientRequestId: randomUUID(),
    });
    expect(refused).toMatchObject({ kind: "message", message: BOOKING_OVERLAP_TEXT });
  });

  it("replays Pay now with byte-identical Checkout parameters after a unit rename", async () => {
    if (!env || !service) return;
    const guestUser = await newGuest();
    const guest = await signedInClient(env, guestUser);
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
    const { stripe, create } = fakeStripe();
    const deps = {
      supabase: guest,
      stripe: () => ({ stripe, baseUrl: "http://localhost:3011" }),
      now: () => new Date(),
    };

    const paid = await holdAndCheckout({
      ...deps,
      unitId: tenant.unitId,
      stay: { from: day(20), to: day(22), guests: 2 },
      clientRequestId: randomUUID(),
    });
    expect(paid).toMatchObject({ kind: "redirect" });
    const booked = (await guest.from("booking").select("id")).data?.[0] as { id: string };

    const renamed = await service
      .from("property_unit")
      .update({ name: `Renamed ${randomUUID().slice(0, 8)}` })
      .eq("id", tenant.unitId);
    expect(renamed.error).toBeNull();

    expect(await checkoutExistingHold({ ...deps, bookingId: booked.id })).toMatchObject({
      kind: "redirect",
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(create.mock.calls[0]?.[0]).toMatchObject({ customer_email: guestUser.email });
  });

  it("refuses a third live hold of one guest with the too-many-holds sentence", async () => {
    if (!env) return;
    const guestUser = await newGuest();
    const guest = await signedInClient(env, guestUser);
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
    for (const [from, to] of [
      [30, 31],
      [40, 41],
    ] as const) {
      const held = await guest.rpc("create_booking_hold", {
        unit_id: tenant.unitId,
        check_in: day(from),
        check_out: day(to),
        guests: 2,
        client_request_id: randomUUID(),
      });
      expect(held.error).toBeNull();
    }
    const { stripe, create } = fakeStripe();
    const refused = await holdAndCheckout({
      supabase: guest,
      stripe: () => ({ stripe, baseUrl: "http://localhost:3011" }),
      now: () => new Date(),
      unitId: tenant.unitId,
      stay: { from: day(50), to: day(51), guests: 2 },
      clientRequestId: randomUUID(),
    });
    expect(refused).toMatchObject({
      kind: "message",
      message: BOOKING_REASON_TEXT.too_many_holds,
    });
    expect(create).not.toHaveBeenCalled();
  });
});
