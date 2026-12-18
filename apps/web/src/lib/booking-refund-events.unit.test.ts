import { describe, expect, it } from "vitest";
import { BOOKING_REFUND_EVENT, bookingRefundEvent } from "@/lib/booking-refund-events";

describe("bookingRefundEvent", () => {
  it("names the agent's refund event with the booking's id rule and data", () => {
    const id = "00000000-0000-0000-000b-0000000000b1";
    expect(BOOKING_REFUND_EVENT).toBe("booking/refund.requested");
    expect(bookingRefundEvent(id)).toEqual({
      id: `booking-refund-${id}`,
      name: "booking/refund.requested",
      data: { booking_id: id },
    });
  });
});
