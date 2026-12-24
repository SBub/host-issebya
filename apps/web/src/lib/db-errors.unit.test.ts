import { describe, expect, it } from "vitest";
import {
  BOOKING_OVERLAP_TEXT,
  dbErrorText,
  isBookingOverlap,
  isDuplicateUnitName,
  isSeasonalCurrencyLocked,
  isUnitWithBookings,
} from "@/lib/db-errors";

describe("isDuplicateUnitName", () => {
  it("matches 23505 on property_unit_property_id_name_key", () => {
    expect(
      isDuplicateUnitName({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "property_unit_property_id_name_key"',
      }),
    ).toBe(true);
  });

  it("does not match 23505 on another constraint", () => {
    expect(
      isDuplicateUnitName({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "property_unit_ical_export_token_key"',
      }),
    ).toBe(false);
  });

  it("does not match another code or no error", () => {
    expect(
      isDuplicateUnitName({ code: "23503", message: '"property_unit_property_id_name_key"' }),
    ).toBe(false);
    expect(isDuplicateUnitName(null)).toBe(false);
  });
});

describe("isSeasonalCurrencyLocked", () => {
  const message =
    'update or delete on table "property_unit" violates foreign key constraint "price_period_unit_currency_fkey" on table "price_period"';

  it("matches 23503 on price_period_unit_currency_fkey", () => {
    expect(isSeasonalCurrencyLocked({ code: "23503", message })).toBe(true);
  });

  it("does not match 23503 on another foreign key", () => {
    expect(
      isSeasonalCurrencyLocked({
        code: "23503",
        message:
          'insert or update on table "price_period" violates foreign key constraint "price_period_unit_fkey"',
      }),
    ).toBe(false);
  });

  it("does not match another code or no error", () => {
    expect(isSeasonalCurrencyLocked({ code: "23505", message })).toBe(false);
    expect(isSeasonalCurrencyLocked(null)).toBe(false);
  });
});

describe("dbErrorText", () => {
  it("names check violations, permission errors and anything else", () => {
    expect(dbErrorText({ code: "23514", message: "bad zone" })).toContain("bad zone");
    expect(dbErrorText({ code: "42501", message: "rls" })).toBe("You are not allowed to do this.");
    expect(dbErrorText({ code: "XX000", message: "boom" })).toBe("Could not save: boom");
  });
});

describe("isUnitWithBookings", () => {
  const message =
    'update or delete on table "property_unit" violates foreign key constraint "booking_unit_fkey" on table "booking"';

  it("matches 23503 on booking_unit_fkey", () => {
    expect(isUnitWithBookings({ code: "23503", message })).toBe(true);
  });

  it("does not match another code or another foreign key", () => {
    expect(isUnitWithBookings({ code: "23505", message })).toBe(false);
    expect(
      isUnitWithBookings({
        code: "23503",
        message:
          'update or delete on table "property_unit" violates foreign key constraint "price_period_unit_currency_fkey"',
      }),
    ).toBe(false);
    expect(isUnitWithBookings(null)).toBe(false);
  });
});

describe("isBookingOverlap", () => {
  it("matches 23P01 on booking_no_overlap", () => {
    expect(
      isBookingOverlap({
        code: "23P01",
        message: 'conflicting key value violates exclusion constraint "booking_no_overlap"',
      }),
    ).toBe(true);
  });

  it("does not match another constraint, another code or no error", () => {
    expect(
      isBookingOverlap({
        code: "23P01",
        message: 'conflicting key value violates exclusion constraint "price_period_no_overlap"',
      }),
    ).toBe(false);
    expect(isBookingOverlap({ code: "23505", message: '"booking_no_overlap"' })).toBe(false);
    expect(isBookingOverlap(null)).toBe(false);
  });

  it("has a plain sentence", () => {
    expect(BOOKING_OVERLAP_TEXT).toBe(
      "Someone has just reserved some of these nights. Please pick other dates.",
    );
  });
});
