// The calendar sources a host can link (issue #94). Kept apart from ical-feeds.ts, which imports
// server-only code, because the client-side feed form needs these too.

export const ICAL_SOURCES = ["airbnb", "booking", "vrbo", "other"] as const;
export type IcalSource = (typeof ICAL_SOURCES)[number];

export const ICAL_SOURCE_LABELS: Record<IcalSource, string> = {
  airbnb: "Airbnb",
  booking: "Booking.com",
  vrbo: "VRBO",
  other: "Other",
};
