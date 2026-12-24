import { MAX_PRICE_CENTS, priceToCents } from "@/lib/form-values";
import { formatPrice } from "@/lib/unit-display";

// The platform fee and the host's payout, with the database's rule: create_booking_hold stores
// (total_cents * bps) / 10000 in whole cents, truncated, and the host receives the rest. The rate
// is always an argument, loaded by loadPlatformFeeBps. Client components import this file, so it
// must not import anything server-only.

// How many basis points make a whole. The definition of the unit, not the fee.
export const BPS_DENOMINATOR = 10_000;

// Integers only: the remainder is taken off first, so the division is exact.
export function payoutPreview(
  totalCents: number,
  feeBps: number,
): { feeCents: number; payoutCents: number } {
  const scaled = totalCents * feeBps;
  const feeCents = (scaled - (scaled % BPS_DENOMINATOR)) / BPS_DENOMINATOR;
  return { feeCents, payoutCents: totalCents - feeCents };
}

// The smallest price whose payout is at least targetCents, or null when even the highest allowed
// price pays less. One more cent of price raises the fee by 0 or 1 cent, so the payout never falls
// and a binary search finds it.
export function priceForPayout(targetCents: number, feeBps: number): number | null {
  const pays = (price: number) => payoutPreview(price, feeBps).payoutCents >= targetCents;
  if (!pays(MAX_PRICE_CENTS)) {
    return null;
  }
  let low = 0;
  let high = MAX_PRICE_CENTS;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (pays(middle)) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

// "10%", "12.5%", "12.34%".
export function feePercentText(feeBps: number): string {
  const hundredths = feeBps % 100;
  const whole = (feeBps - hundredths) / 100;
  const decimals = String(hundredths).padStart(2, "0").replace(/0+$/, "");
  return decimals === "" ? `${whole}%` : `${whole}.${decimals}%`;
}

// The line under a price field, or null while the typed price is empty or invalid.
export function payoutLineText(price: string, currency: string, feeBps: number): string | null {
  const cents = priceToCents(price);
  if (cents === null) {
    return null;
  }
  const { payoutCents } = payoutPreview(cents, feeBps);
  return `Guests see ${formatPrice(cents, currency)} per night · You receive ${formatPrice(payoutCents, currency)} per night after the ${feePercentText(feeBps)} platform fee.`;
}

type PriceSuggestion =
  { kind: "price"; priceCents: number; text: string } | { kind: "too_high"; text: string };

// The answer to "I want to receive", or null while the amount is empty, invalid or zero.
export function priceSuggestion(
  amount: string,
  currency: string,
  feeBps: number,
): PriceSuggestion | null {
  const targetCents = priceToCents(amount);
  if (targetCents === null || targetCents === 0) {
    return null;
  }
  const priceCents = priceForPayout(targetCents, feeBps);
  if (priceCents === null) {
    return {
      kind: "too_high",
      text: `No price up to ${formatPrice(MAX_PRICE_CENTS, currency)} per night pays that much.`,
    };
  }
  return {
    kind: "price",
    priceCents,
    text: `Set your price to ${formatPrice(priceCents, currency)} to receive ${formatPrice(targetCents, currency)} per night`,
  };
}
