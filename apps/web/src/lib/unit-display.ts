// Formatting of unit fields for /stay and the dashboard forms.

export const UNIT_TYPES = ["room", "apartment", "studio", "house"] as const;
export type UnitType = (typeof UNIT_TYPES)[number];

export const UNIT_TYPE_LABELS: Record<UnitType, string> = {
  room: "Room",
  apartment: "Apartment",
  studio: "Studio",
  house: "House",
};

// Two-decimal currencies only; a zero-decimal currency (JPY) needs minor-unit handling first.
export const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "CAD", "AUD"] as const;

export function unitTypeLabel(type: string): string {
  return (UNIT_TYPE_LABELS as Record<string, string>)[type] ?? type;
}

// "€120.50". With wholeWithoutCents, a whole amount drops its cents: "€29".
export function formatPrice(
  cents: number,
  currency: string,
  { wholeWithoutCents = false }: { wholeWithoutCents?: boolean } = {},
): string {
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    ...(wholeWithoutCents && cents % 100 === 0 ? { minimumFractionDigits: 0 } : {}),
  }).format(cents / 100);
}

// The unit's nightly price, "from €120.00" when seasonal prices may change it.
export function nightlyPriceText(unit: {
  nightly_price_cents: number;
  currency: string;
  has_seasonal_prices: boolean;
}): string {
  return `${unit.has_seasonal_prices ? "from " : ""}${formatPrice(unit.nightly_price_cents, unit.currency)}`;
}

// "15:00:00" (Postgres time) to "15:00"; null stays null.
export function formatTime(value: string | null): string | null {
  return value === null ? null : value.slice(0, 5);
}

// Integer cents to the price input value, by string arithmetic: 12050 to "120.50".
export function priceInputValue(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rest = String(cents % 100).padStart(2, "0");
  return `${whole}.${rest}`;
}

export function guestsText(maxGuests: number): string {
  return `Up to ${maxGuests} ${maxGuests === 1 ? "guest" : "guests"}`;
}
