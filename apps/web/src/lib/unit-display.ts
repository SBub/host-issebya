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

export function formatPrice(cents: number, currency: string): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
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
