import { describe, expect, it } from "vitest";
import { findDates, parseStays } from "@/tenant-agent/stay-text";

const today = "2026-12-14";

function stay(checkIn: string, checkOut: string) {
  return { checkIn, checkOut };
}

describe("parseStays", () => {
  const february = [stay("2027-02-18", "2027-02-21")];

  it("reads adjacent ISO dates", () => {
    expect(parseStays("From 2027-02-03 to 2027-02-06.", today)).toEqual([
      stay("2027-02-03", "2027-02-06"),
    ]);
  });

  it("reads a range sharing one month in several languages", () => {
    expect(parseStays("18 to 21 February", today)).toEqual(february);
    expect(parseStays("18-21 February", today)).toEqual(february);
    expect(parseStays("de 18 a 21 de fevereiro de 2027", today)).toEqual(february);
    expect(parseStays("del 18 al 21 de febrero", today)).toEqual(february);
    expect(parseStays("vom 18. bis 21. Februar", today)).toEqual(february);
    expect(parseStays("between 18 and 21 February", today)).toEqual(february);
  });

  it("reads a month-first range", () => {
    expect(parseStays("February 18 to 21, 2027", today)).toEqual(february);
  });

  it("reads two full dates, across the new year", () => {
    expect(parseStays("18 de fevereiro a 21 de fevereiro", today)).toEqual(february);
    expect(parseStays("28 December to 3 January", today)).toEqual([
      stay("2026-12-28", "2027-01-03"),
    ]);
  });

  it("reads numeric day-first ranges", () => {
    expect(parseStays("18-21/02/2027", today)).toEqual(february);
    expect(parseStays("18/02 a 21/02", today)).toEqual(february);
    expect(parseStays("18.02.2027 - 21.02.2027", today)).toEqual(february);
  });

  it("rolls a past date without a year to next year", () => {
    expect(parseStays("10 to 12 December", today)).toEqual([stay("2027-12-10", "2027-12-12")]);
  });

  it("finds no stay in a single date, a time or an impossible range", () => {
    for (const text of [
      "on 18 February",
      "from 15:00 on 18 February",
      "10:15 to 18 February",
      "2 may sleep on the sofa",
      "31 to 33 May",
      "30 to 31 February",
    ]) {
      expect(parseStays(text, today)).toEqual([]);
    }
  });
});

describe("parseStays ordinal and nights forms (issue #177)", () => {
  const january = [stay("2027-01-08", "2027-01-14")];

  it("reads the after a range separator", () => {
    expect(parseStays("the 8th to the 14th of January", today)).toEqual(january);
  });

  it("reads a date for a number of nights", () => {
    expect(parseStays("from 8 January for 6 nights", today)).toEqual(january);
    expect(parseStays("de 8 de janeiro por 6 noites", today)).toEqual(january);
  });

  it("reads no stay from nights or a date alone", () => {
    expect(parseStays("for 6 nights", today)).toEqual([]);
    expect(parseStays("8 January", today)).toEqual([]);
  });
});

describe("findDates", () => {
  it("finds single dates", () => {
    expect(findDates("on 3 February", today)).toEqual({ dates: ["2027-02-03"], days: [] });
    expect(findDates("18/02", today)).toEqual({ dates: ["2027-02-18"], days: [] });
    expect(findDates("2027-02-03", today)).toEqual({ dates: ["2027-02-03"], days: [] });
  });

  it("finds day-only ordinals of a range", () => {
    expect(findDates("the 8th until the 14th", today)).toEqual({ dates: [], days: [8, 14] });
  });

  it("ignores may, times, relative days and ordinals of a noun", () => {
    for (const text of ["2 may sleep", "15:00", "next weekend", "the 1st floor"]) {
      expect(findDates(text, today)).toEqual({ dates: [], days: [] });
    }
  });
});
