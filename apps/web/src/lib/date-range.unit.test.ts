import { describe, expect, it } from "vitest";
import { canCheckIn, canCheckOut, latestCheckout, nightsBetween, pickDay } from "@/lib/date-range";

const BUSY = ["2027-03-10", "2027-03-11", "2027-03-12"];
const day = (date: string, busy = false, past = false) => ({ date, busy, past });

describe("date range picking", () => {
  it("allows check-in only on a free, future day", () => {
    expect(canCheckIn(day("2027-03-09"))).toBe(true);
    expect(canCheckIn(day("2027-03-10", true))).toBe(false);
    expect(canCheckIn(day("2026-12-01", false, true))).toBe(false);
  });

  it("ends a stay at the latest on the first busy day (half-open range)", () => {
    expect(latestCheckout("2027-03-05", BUSY)).toBe("2027-03-10");
    expect(canCheckOut("2027-03-10", "2027-03-05", BUSY)).toBe(true);
    expect(canCheckOut("2027-03-11", "2027-03-05", BUSY)).toBe(false);
    expect(canCheckOut("2027-03-05", "2027-03-05", BUSY)).toBe(false);
    expect(latestCheckout("2027-03-13", BUSY)).toBeNull();
    expect(canCheckOut("2027-04-30", "2027-03-13", BUSY)).toBe(true);
  });

  it("picks check-in, then checkout, then starts over", () => {
    let range = { from: "", to: "" };
    range = pickDay(range, day("2027-03-05"), BUSY);
    expect(range).toEqual({ from: "2027-03-05", to: "" });
    range = pickDay(range, day("2027-03-11", true), BUSY);
    expect(range).toEqual({ from: "2027-03-05", to: "" });
    range = pickDay(range, day("2027-03-08"), BUSY);
    expect(range).toEqual({ from: "2027-03-05", to: "2027-03-08" });
    range = pickDay(range, day("2027-03-20"), BUSY);
    expect(range).toEqual({ from: "2027-03-20", to: "" });
    expect(pickDay(range, day("2027-03-15"), BUSY)).toEqual({ from: "2027-03-15", to: "" });
  });

  it("counts nights", () => {
    expect(nightsBetween("2027-03-05", "2027-03-08")).toBe(3);
  });
});
