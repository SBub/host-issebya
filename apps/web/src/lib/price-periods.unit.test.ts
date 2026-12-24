import { describe, expect, it } from "vitest";
import { isPricePeriodOverlap } from "@/lib/db-errors";
import {
  PRICE_PERIOD_DATES_TEXT,
  PRICE_PERIOD_NAME_TEXT,
  PRICE_PERIOD_PRICE_TEXT,
  overlapText,
  parsePricePeriodForm,
  periodDatesText,
  pricePeriodFormValues,
} from "@/lib/price-periods";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  const all = {
    name: "Summer",
    start_date: "2030-07-01",
    end_date: "2030-08-01",
    nightly_price: "140",
    ...values,
  };
  for (const [key, value] of Object.entries(all)) {
    data.set(key, value);
  }
  return data;
}

describe("parsePricePeriodForm", () => {
  it("parses a valid period with the price in cents", () => {
    expect(parsePricePeriodForm(form({ name: "  Summer  ", nightly_price: "140.5" }))).toEqual({
      ok: true,
      value: {
        name: "Summer",
        start_date: "2030-07-01",
        end_date: "2030-08-01",
        nightly_price_cents: 14050,
      },
      values: {
        name: "  Summer  ",
        start_date: "2030-07-01",
        end_date: "2030-08-01",
        nightly_price: "140.5",
      },
    });
  });

  it("ignores forged tenant_id, property_unit_id and id fields", () => {
    const parsed = parsePricePeriodForm(
      form({ tenant_id: "forged", property_unit_id: "forged", id: "forged" }),
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && Object.keys(parsed.value).sort()).toEqual([
      "end_date",
      "name",
      "nightly_price_cents",
      "start_date",
    ]);
    expect(Object.keys(parsed.values)).not.toContain("tenant_id");
  });

  it("refuses a blank or too long name", () => {
    expect(parsePricePeriodForm(form({ name: "   " }))).toMatchObject({
      ok: false,
      error: PRICE_PERIOD_NAME_TEXT,
    });
    expect(parsePricePeriodForm(form({ name: "a".repeat(101) }))).toMatchObject({
      ok: false,
      error: PRICE_PERIOD_NAME_TEXT,
    });
  });

  it("refuses an end not after the start, an impossible date and a missing date", () => {
    const cases: Record<string, string>[] = [
      { end_date: "2030-07-01" },
      { end_date: "2030-06-30" },
      { start_date: "2030-02-30", end_date: "2030-03-05" },
      { start_date: "" },
      { end_date: "01/08/2030" },
    ];
    for (const values of cases) {
      expect(parsePricePeriodForm(form(values))).toMatchObject({
        ok: false,
        error: PRICE_PERIOD_DATES_TEXT,
      });
    }
  });

  it("refuses a negative, three-decimal, empty or too large price and accepts 0 to 100000", () => {
    for (const nightly_price of ["-1", "10.555", "", "abc", "99999999", "100000.01"]) {
      expect(parsePricePeriodForm(form({ nightly_price }))).toMatchObject({
        ok: false,
        error: PRICE_PERIOD_PRICE_TEXT,
      });
    }
    expect(parsePricePeriodForm(form({ nightly_price: "0" }))).toMatchObject({
      ok: true,
      value: { nightly_price_cents: 0 },
    });
    expect(parsePricePeriodForm(form({ nightly_price: "100000" }))).toMatchObject({
      ok: true,
      value: { nightly_price_cents: 10_000_000 },
    });
  });
});

describe("price period display", () => {
  it("names the overlapping period", () => {
    expect(overlapText("Summer")).toBe("These dates overlap Summer.");
  });

  it("formats the dates with the end marked as not included", () => {
    expect(periodDatesText({ start_date: "2030-07-01", end_date: "2030-08-01" })).toBe(
      "1 Jul 2030 to 1 Aug 2030 (end not included)",
    );
  });

  it("turns a row into edit form values", () => {
    expect(
      pricePeriodFormValues({
        name: "Summer",
        start_date: "2030-07-01",
        end_date: "2030-08-01",
        nightly_price_cents: 14005,
      }),
    ).toEqual({
      name: "Summer",
      start_date: "2030-07-01",
      end_date: "2030-08-01",
      nightly_price: "140.05",
    });
  });
});

describe("isPricePeriodOverlap", () => {
  const message = 'conflicting key value violates exclusion constraint "price_period_no_overlap"';

  it("matches 23P01 on price_period_no_overlap", () => {
    expect(isPricePeriodOverlap({ code: "23P01", message })).toBe(true);
  });

  it("does not match another code, another constraint or no error", () => {
    expect(isPricePeriodOverlap({ code: "23505", message })).toBe(false);
    expect(
      isPricePeriodOverlap({
        code: "23P01",
        message: 'conflicting key value violates exclusion constraint "booking_no_overlap"',
      }),
    ).toBe(false);
    expect(isPricePeriodOverlap(null)).toBe(false);
  });
});
