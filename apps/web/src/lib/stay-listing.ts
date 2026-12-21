// The listing layout of /stay/[unitId]: amenity icons, the amenity preview, the clamp decision for
// long texts and the booking card's link. Pure helpers, no React and no next/*.

import { parseStayQuery } from "@/lib/bookings";
import { bookPath } from "@/lib/routes";

export type AmenityIconKey =
  | "wifi"
  | "kitchen"
  | "parking"
  | "washer"
  | "dryer"
  | "airConditioning"
  | "heating"
  | "tv"
  | "workspace"
  | "balcony"
  | "garden"
  | "pool"
  | "crib"
  | "coffee"
  | "dishwasher"
  | "iron"
  | "hairDryer"
  | "towels"
  | "linens"
  | "pets"
  | "elevator"
  | "fireplace"
  | "view"
  | "check";

// Ordered: the first match wins, so the more specific rules come first (a hair dryer is not a
// tumble dryer, a dishwasher is not a washing machine).
const AMENITY_RULES: [AmenityIconKey, RegExp][] = [
  ["hairDryer", /hair\s*-?\s*dryer|hairdryer|blow\s*dryer/],
  ["dishwasher", /dish\s*-?\s*washer/],
  ["washer", /washer|washing machine|laundry/],
  ["dryer", /dryer|tumble/],
  ["wifi", /wi-?\s?fi|wireless|internet/],
  ["kitchen", /kitchen|kitchenette/],
  ["parking", /parking|garage|carport/],
  ["airConditioning", /air\s*-?\s*condition|\ba\/c\b|aircon/],
  ["heating", /heating|heater/],
  ["tv", /\btv\b|television|netflix|smart tv/],
  ["workspace", /workspace|work space|\bdesk\b/],
  ["balcony", /balcony|terrace|patio/],
  ["garden", /garden|backyard|back yard/],
  ["pool", /\bpool\b|swimming/],
  ["crib", /\bcrib\b|\bcot\b|baby bed/],
  ["coffee", /coffee|espresso|nespresso/],
  ["iron", /\biron(ing)?\b/],
  ["towels", /towel/],
  ["linens", /linen|bedding|sheets/],
  ["pets", /\bpets?\b|pet[\s-]friendly|dogs? allowed/],
  ["elevator", /elevator|\blift\b/],
  ["fireplace", /fireplace|wood stove/],
  ["view", /sea view|ocean view|beach|seaside|sea-view/],
];

// The icon of a free-text amenity label; a label no rule knows gets the check mark.
export function amenityIconKey(label: string): AmenityIconKey {
  const text = label.toLowerCase();
  for (const [key, pattern] of AMENITY_RULES) {
    if (pattern.test(text)) {
      return key;
    }
  }
  return "check";
}

export const AMENITY_PREVIEW_COUNT = 10;

// The first 10 amenities for the page; the rest open in a dialog.
export function amenityPreview(amenities: string[]): {
  shown: string[];
  total: number;
  hasMore: boolean;
} {
  return {
    shown: amenities.slice(0, AMENITY_PREVIEW_COUNT),
    total: amenities.length,
    hasMore: amenities.length > AMENITY_PREVIEW_COUNT,
  };
}

// The host's line breaks become paragraphs; blank lines are dropped.
export function textParagraphs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");
}

const CLAMP_LINES = 4;

// An estimate of the rendered lines, not a DOM measurement, so the server render already knows
// whether the Show more toggle exists (no effect, no hydration flash).
export function needsClamp(text: string, charsPerLine = 80): boolean {
  const lines = textParagraphs(text).reduce(
    (sum, paragraph) => sum + Math.max(1, Math.ceil(paragraph.length / charsPerLine)),
    0,
  );
  return lines > CLAMP_LINES;
}

// YYYY-MM-DD plus one day, in UTC so no day shifts with the time zone.
export function nextDay(date: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

// The booking page link of the stay card, or null when the dates or guests are not a valid stay.
// The booking page does every other check and the pricing.
export function bookingCardHref(input: {
  unitId: string;
  from: string;
  to: string;
  guests: number;
  today: string;
  maxGuests: number;
}): string | null {
  const stay = parseStayQuery({ from: input.from, to: input.to, guests: String(input.guests) });
  if (!stay || stay.from < input.today || stay.to <= stay.from || stay.guests > input.maxGuests) {
    return null;
  }
  return bookPath(input.unitId, stay);
}
