import ICAL from "ical.js";
import { describe, expect, it, vi } from "vitest";
import {
  buildIcs,
  handleIcalExport,
  icalExportUrl,
  parseExportParam,
  redactedExportPath,
  type ExportBooking,
  type IcalExportLoad,
} from "@/lib/ical-export";

const TOKEN = "ab12".repeat(12);
const PARAM = `${TOKEN}.ics`;
const BOOKING: ExportBooking = {
  booking_id: "5eed0000-0000-4000-8000-000000000041",
  start_date: "2027-01-10",
  end_date: "2027-01-13",
  updated_at: "2026-12-18T00:36:29.718957+00:00",
};

function lines(ics: string): string[] {
  return ics.split("\r\n");
}

function unfold(ics: string): string {
  return ics.replace(/\r\n[ \t]/g, "");
}

describe("parseExportParam", () => {
  it("accepts a 48-character lower case hex token with .ics", () => {
    expect(parseExportParam(PARAM)).toBe(TOKEN);
  });

  it.each([
    ["no suffix", TOKEN],
    ["upper case suffix", `${TOKEN}.ICS`],
    [".ical suffix", `${TOKEN}.ical`],
    ["47 characters", `${TOKEN.slice(1)}.ics`],
    ["49 characters", `${TOKEN}a.ics`],
    ["upper case hex", `${TOKEN.toUpperCase()}.ics`],
    ["a path", `../${TOKEN}.ics`],
    [".ics twice", `${TOKEN}.ics.ics`],
    ["empty", ""],
    ["only the suffix", ".ics"],
  ])("refuses %s", (_label, param) => {
    expect(parseExportParam(param)).toBeNull();
  });
});

describe("redactedExportPath", () => {
  it("shows the first 6 characters only", () => {
    expect(redactedExportPath(PARAM)).toBe(`/ical/${TOKEN.slice(0, 6)}...`);
    expect(redactedExportPath(PARAM)).not.toContain(TOKEN);
    expect(redactedExportPath("ab")).toBe("/ical/ab...");
  });
});

describe("icalExportUrl", () => {
  it("is absolute with a base URL and a path without one", () => {
    expect(icalExportUrl("https://app.test", TOKEN)).toBe(`https://app.test/ical/${TOKEN}.ics`);
    expect(icalExportUrl(null, TOKEN)).toBe(`/ical/${TOKEN}.ics`);
  });
});

describe("buildIcs", () => {
  it("writes all-day events with the exclusive end kept", () => {
    const ics = buildIcs({ unitName: "Sea View", bookings: [BOOKING] });
    const all = lines(ics);
    expect(all).toContain("DTSTART;VALUE=DATE:20270110");
    expect(all).toContain("DTEND;VALUE=DATE:20270113");
    expect(all).toContain(`UID:booking-${BOOKING.booking_id}@host-issebya`);
    expect(all).toContain("DTSTAMP:20261218T003629Z");
    expect(all).toContain("SUMMARY:Reserved");
    expect(all).toContain("VERSION:2.0");
    expect(all).toContain("PRODID:-//host-issebya//Booking export//EN");
    expect(all).toContain("CALSCALE:GREGORIAN");
    expect(all).toContain("METHOD:PUBLISH");
    expect(all).toContain("X-WR-CALNAME:Sea View");
  });

  it("never shifts a date through the process time zone", () => {
    vi.stubEnv("TZ", "Pacific/Kiritimati");
    try {
      const all = lines(buildIcs({ unitName: "U", bookings: [BOOKING] }));
      expect(all).toContain("DTSTART;VALUE=DATE:20270110");
      expect(all).toContain("DTEND;VALUE=DATE:20270113");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the UID stable across builds", () => {
    const uid = (ics: string) => lines(ics).find((line) => line.startsWith("UID:"));
    const later = { ...BOOKING, updated_at: "2026-12-19T00:00:00+00:00" };
    expect(uid(buildIcs({ unitName: "U", bookings: [BOOKING] }))).toBe(
      uid(buildIcs({ unitName: "U", bookings: [later] })),
    );
  });

  it("uses CRLF line ends and ends with CRLF", () => {
    const ics = buildIcs({ unitName: "U", bookings: [BOOKING] });
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("escapes the unit name", () => {
    const ics = buildIcs({ unitName: "A, b; c\\ d\nnext", bookings: [] });
    expect(lines(unfold(ics))).toContain("X-WR-CALNAME:A\\, b\\; c\\\\ d\\nnext");
  });

  it("folds long lines at 75 octets and unfolding restores them", () => {
    const name = "x".repeat(200);
    const ics = buildIcs({ unitName: name, bookings: [BOOKING] });
    for (const line of lines(ics)) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(lines(unfold(ics))).toContain(`X-WR-CALNAME:${name}`);
  });

  it("writes a valid empty calendar without bookings", () => {
    const ics = buildIcs({ unitName: "U", bookings: [] });
    expect(ics).not.toContain("BEGIN:VEVENT");
    const parsed = new ICAL.Component(ICAL.parse(ics));
    expect(parsed.name).toBe("vcalendar");
    expect(parsed.getAllSubcomponents("vevent")).toHaveLength(0);
  });

  it("parses back into the same events", () => {
    const second: ExportBooking = {
      booking_id: "5eed0000-0000-4000-8000-000000000042",
      start_date: "2027-02-01",
      end_date: "2027-02-03",
      updated_at: "2026-12-18T10:00:00Z",
    };
    const parsed = new ICAL.Component(
      ICAL.parse(buildIcs({ unitName: "U", bookings: [BOOKING, second] })),
    );
    const events = parsed.getAllSubcomponents("vevent").map((event) => ({
      uid: event.getFirstPropertyValue("uid"),
      start: String(event.getFirstPropertyValue("dtstart")),
      end: String(event.getFirstPropertyValue("dtend")),
    }));
    expect(events).toEqual([
      { uid: `booking-${BOOKING.booking_id}@host-issebya`, start: "2027-01-10", end: "2027-01-13" },
      { uid: `booking-${second.booking_id}@host-issebya`, start: "2027-02-01", end: "2027-02-03" },
    ]);
  });

  it("writes no price, guest or status", () => {
    const ics = buildIcs({ unitName: "U", bookings: [BOOKING] });
    expect(ics).not.toMatch(/price|guest|confirmed|hold|total|EUR/i);
  });
});

describe("handleIcalExport", () => {
  function logger() {
    const log = { info: vi.fn(), error: vi.fn() };
    const logged = () => [...log.info.mock.calls, ...log.error.mock.calls].flat().join(" ");
    return { log, logged };
  }

  it("is a 404 with an empty body for a malformed param, without loading", async () => {
    const { log, logged } = logger();
    const load = vi.fn();
    const response = await handleIcalExport({ param: `${TOKEN}.ICS`, load, log });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(load).not.toHaveBeenCalled();
    expect(logged()).not.toContain(TOKEN);
  });

  it("is a 404 with an empty body for an unknown token", async () => {
    const { log, logged } = logger();
    const load = vi.fn(async (): Promise<IcalExportLoad> => ({ status: "not_found" }));
    const response = await handleIcalExport({ param: PARAM, load, log });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(load).toHaveBeenCalledWith(TOKEN);
    expect(log.info).toHaveBeenCalledWith("ical export", redactedExportPath(PARAM), 404);
    expect(logged()).not.toContain(TOKEN);
  });

  it("serves the calendar with its content type and no-store", async () => {
    const { log, logged } = logger();
    const response = await handleIcalExport({
      param: PARAM,
      load: async () => ({ status: "found", unitName: "Sea View", bookings: [BOOKING] }),
      log,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("BEGIN:VEVENT");
    expect(log.info).toHaveBeenCalledWith("ical export", redactedExportPath(PARAM), 200);
    expect(logged()).not.toContain(TOKEN);
  });

  it("is a 503 with an empty body on a database error", async () => {
    const { log, logged } = logger();
    const response = await handleIcalExport({
      param: PARAM,
      load: async () => ({ status: "error" }),
      log,
    });
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(log.error).toHaveBeenCalledWith("ical export failed", redactedExportPath(PARAM));
    expect(logged()).not.toContain(TOKEN);
  });
});
