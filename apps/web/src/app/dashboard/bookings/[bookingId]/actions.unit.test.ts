import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BAD_BOOKING_TEXT,
  BOOKING_TRANSFERRED_TEXT,
  CANCEL_FORBIDDEN_TEXT,
  REFUND_RETRY_TEXT,
  REFUNDED_OUTSIDE_APP_TEXT,
} from "@/lib/booking-detail";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const BOOKING_ID = "00000000-0000-0000-000b-0000000000b1";
const PAYMENT_ID = "00000000-0000-0000-000d-0000000000d1";
const CONFLICT_ID = "00000000-0000-0000-000f-0000000000f1";

const state = vi.hoisted(() => ({
  client: null as unknown,
  send: vi.fn(async (_event: unknown): Promise<unknown> => undefined),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/booking-refund-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking-refund-events")>()),
  sendBookingRefundEvent: state.send,
}));

const { cancelBookingAction, keepBookingAction } =
  await import("@/app/dashboard/bookings/[bookingId]/actions");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

const cancelled = ok([{ cancelled_booking_id: BOOKING_ID, payment_id: PAYMENT_ID }]);

describe("cancelBookingAction", () => {
  beforeEach(() => {
    state.send.mockReset();
    state.send.mockResolvedValue(undefined);
  });

  it("cancels as the user, sends the refund event and says the guest gets a full refund", async () => {
    const calls = use(() => cancelled);
    const result = await cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData());
    expect(result).toMatchObject({
      status: "saved",
      message: "Cancelled. Ana will get a full refund.",
    });
    expect(calls).toEqual([
      expect.objectContaining({
        table: "rpc:cancel_booking_by_host",
        payload: { booking_id: BOOKING_ID, reason: "host_cancelled" },
      }),
    ]);
    expect(state.send).toHaveBeenCalledWith({
      id: `booking-refund-${BOOKING_ID}`,
      name: "booking/refund.requested",
      data: { booking_id: BOOKING_ID },
    });
  });

  it("gives the same result on a second press", async () => {
    use(() => cancelled);
    const first = await cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData());
    const second = await cancelBookingAction(BOOKING_ID, "Ana", first, new FormData());
    expect(second.message).toBe(first.message);
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it("sends no refund event without a payment", async () => {
    use(() => ok([{ cancelled_booking_id: BOOKING_ID, payment_id: null }]));
    await cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData());
    expect(state.send).not.toHaveBeenCalled();
  });

  it("says the refund is being retried when the event cannot be sent", async () => {
    use(() => cancelled);
    state.send.mockRejectedValue(new Error("inngest down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData());
    expect(result).toMatchObject({ status: "saved", message: REFUND_RETRY_TEXT });
    expect(warn).toHaveBeenCalledWith("[bookings] refund event not sent", {
      booking_id: BOOKING_ID,
    });
    warn.mockRestore();
  });

  it("explains a transferred booking and a forbidden cancel", async () => {
    use(() => ({ data: null, error: { code: "P0001", message: "booking_transferred" } }));
    await expect(
      cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData()),
    ).resolves.toMatchObject({ status: "error", message: BOOKING_TRANSFERRED_TEXT });
    use(() => ({ data: null, error: { code: "P0001", message: "refunded_outside_app" } }));
    await expect(
      cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData()),
    ).resolves.toMatchObject({ status: "error", message: REFUNDED_OUTSIDE_APP_TEXT });
    use(() => ({ data: null, error: { code: "42501", message: "not allowed" } }));
    await expect(
      cancelBookingAction(BOOKING_ID, "Ana", INITIAL_FORM_STATE, new FormData()),
    ).resolves.toMatchObject({ status: "error", message: CANCEL_FORBIDDEN_TEXT });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("refuses a bad booking id without an rpc call", async () => {
    const calls = use(() => cancelled);
    await expect(
      cancelBookingAction("nope", "Ana", INITIAL_FORM_STATE, new FormData()),
    ).resolves.toMatchObject({ status: "error", message: BAD_BOOKING_TEXT });
    expect(calls).toEqual([]);
  });
});

describe("keepBookingAction", () => {
  it("keeps the booking and names the other platform", async () => {
    const calls = use(() => ok(true));
    await expect(
      keepBookingAction(BOOKING_ID, CONFLICT_ID, "Airbnb", INITIAL_FORM_STATE, new FormData()),
    ).resolves.toMatchObject({
      status: "saved",
      message: "Kept. Cancel the other booking on Airbnb.",
    });
    expect(calls).toEqual([
      expect.objectContaining({
        table: "rpc:keep_booking_despite_conflict",
        payload: { conflict_id: CONFLICT_ID },
      }),
    ]);
  });

  it("refuses bad ids without an rpc call", async () => {
    const calls = use(() => ok(true));
    await expect(
      keepBookingAction(BOOKING_ID, "bad", "Airbnb", INITIAL_FORM_STATE, new FormData()),
    ).resolves.toMatchObject({ status: "error", message: BAD_BOOKING_TEXT });
    expect(calls).toEqual([]);
  });
});
