import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/bookings/events.ts receives this event (name, id
// rule `booking-refund-<booking_id>` and data shape) in its booking-refund job; the hold sweeper
// sends the same id, so Inngest drops a duplicate. Change both together.
export const BOOKING_REFUND_EVENT = "booking/refund.requested";

export type BookingRefundEvent = {
  id: string;
  name: typeof BOOKING_REFUND_EVENT;
  data: { booking_id: string };
};

export function bookingRefundEvent(bookingId: string): BookingRefundEvent {
  return {
    id: `booking-refund-${bookingId}`,
    name: BOOKING_REFUND_EVENT,
    data: { booking_id: bookingId },
  };
}

// Built at call time so env is read per call and `next build` passes without env.
export async function sendBookingRefundEvent(event: BookingRefundEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}
