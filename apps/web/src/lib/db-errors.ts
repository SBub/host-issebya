// Mapping PostgREST errors to form messages.

export type DbError = { code?: string; message: string };

const UNIT_NAME_CONSTRAINT = "property_unit_property_id_name_key";
export const DUPLICATE_UNIT_NAME_TEXT = "A unit with this name already exists in this property";
export const BAD_UNIT_TEXT = "That unit is not part of this property";

// PostgREST exposes no separate constraint field, so the quoted constraint identifier in the
// message is matched (not the English wording). supabase/tests/unit_name_unique.test.sql pins it.
export function isDuplicateUnitName(error: DbError | null | undefined): boolean {
  return error?.code === "23505" && error.message.includes(`"${UNIT_NAME_CONSTRAINT}"`);
}

const ICAL_FEED_URL_CONSTRAINT = "ical_feed_property_unit_id_url_key";
export const DUPLICATE_ICAL_FEED_TEXT = "This calendar is already linked.";

// supabase/tests/ical_feed.test.sql pins the constraint name.
export function isDuplicateIcalFeed(error: DbError | null | undefined): boolean {
  return error?.code === "23505" && error.message.includes(`"${ICAL_FEED_URL_CONSTRAINT}"`);
}

const PRICE_PERIOD_OVERLAP_CONSTRAINT = "price_period_no_overlap";

// An exclusion violation (23P01) of the seasonal price constraint. supabase/tests/price_period.test.sql
// pins the constraint name.
export function isPricePeriodOverlap(error: DbError | null | undefined): boolean {
  return error?.code === "23P01" && error.message.includes(`"${PRICE_PERIOD_OVERLAP_CONSTRAINT}"`);
}

const SEASONAL_CURRENCY_CONSTRAINT = "price_period_unit_currency_fkey";

// A unit currency change refused (23503, ON UPDATE RESTRICT) because the unit has seasonal prices.
// supabase/tests/price_period_currency.test.sql pins the constraint name.
export function isSeasonalCurrencyLocked(error: DbError | null | undefined): boolean {
  return error?.code === "23503" && error.message.includes(`"${SEASONAL_CURRENCY_CONSTRAINT}"`);
}

const BOOKING_UNIT_CONSTRAINT = "booking_unit_fkey";
export const UNIT_HAS_BOOKINGS_TEXT = "This unit has bookings, so it cannot be deleted.";

// A unit delete refused (23503, ON DELETE RESTRICT) because the unit has bookings, which are never
// deleted (D5). supabase/tests/booking.test.sql pins the constraint name.
export function isUnitWithBookings(error: DbError | null | undefined): boolean {
  return error?.code === "23503" && error.message.includes(`"${BOOKING_UNIT_CONSTRAINT}"`);
}

const BOOKING_OVERLAP_CONSTRAINT = "booking_no_overlap";
export const BOOKING_OVERLAP_TEXT =
  "Someone has just reserved some of these nights. Please pick other dates.";

// An exclusion violation (23P01) of the booking constraint: another guest holds or booked some of
// the nights. supabase/tests/booking_hold.test.sql pins the constraint name.
export function isBookingOverlap(error: DbError | null | undefined): boolean {
  return error?.code === "23P01" && error.message.includes(`"${BOOKING_OVERLAP_CONSTRAINT}"`);
}

// A generic form message for any other database error.
export function dbErrorText(error: DbError): string {
  if (error.code === "23514") {
    return `A value was not accepted: ${error.message}`;
  }
  if (error.code === "42501") {
    return "You are not allowed to do this.";
  }
  return `Could not save: ${error.message}`;
}
