import { webAppUrlFromEnv } from "@/outbox/providers";

// The booking link a quote ends with (issue #162, D5) when BOOKINGS_ENABLED is exactly "true" and
// the unit's tenant can take bookings. The link only opens the booking page: the dates are held
// when the guest presses Pay there, never by the agent.

type Env = Record<string, string | undefined>;

export const BOOKING_LINK_NOTE =
  "A link is not a reservation: the dates are held only when the guest presses Pay.";

// The web app's base URL (WEB_APP_URL) without trailing slashes, or null while bookings are off.
export function bookingLinkBaseFromEnv(env: Env = process.env): string | null {
  if (env.BOOKINGS_ENABLED !== "true") {
    return null;
  }
  return webAppUrlFromEnv(env).replace(/\/+$/, "");
}

export function bookingLink(
  base: string,
  unitId: string,
  input: { checkIn: string; checkOut: string; guests: number },
): string {
  const query = new URLSearchParams({
    from: input.checkIn,
    to: input.checkOut,
    guests: String(input.guests),
  });
  return `${base.replace(/\/+$/, "")}/book/${unitId}?${query.toString()}`;
}
