import { holdIsPast, type TripView } from "@/lib/bookings";

// The Radix Badge colour of a booking state on /trips and /trips/<id>: confirmed green, waiting
// amber, expired and cancelled gray. A held trip shows no badge (it has no status text); its blue
// is the hold Callout.
export type TripBadgeColor = "green" | "amber" | "blue" | "gray";

export const TRIP_VIEW_BADGE_COLOR: Record<Exclude<TripView, "held">, TripBadgeColor> = {
  confirmed: "green",
  waiting: "amber",
  expired: "gray",
  cancelled: "gray",
};

// Agrees with bookingStatusText: a hold past its time reads "Expired", so it is gray.
export function tripListBadgeColor(
  status: string,
  holdExpiresAt: string | null,
  now: Date,
): TripBadgeColor {
  if (status === "hold") {
    return holdIsPast(holdExpiresAt, now) ? "gray" : "amber";
  }
  return status === "confirmed" ? "green" : "gray";
}
