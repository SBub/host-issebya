import { describe, expect, it } from "vitest";
import {
  ICAL_SOURCE_TEXT,
  ICAL_URL_TEXT,
  addIcalFeed,
  feedHost,
  loadUpcomingBlockedDates,
  localToday,
  parseIcalFeedForm,
  requestIcalSync,
} from "@/lib/ical-feeds";
import { fakeSupabase, ok } from "@/testing/fake-supabase";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const FORGED = "00000000-0000-0000-0000-00000000000b";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const FEED_ID = "00000000-0000-0000-0009-00000000000a";

function form(source: string, url: string, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set("source", source);
  data.set("url", url);
  for (const [key, value] of Object.entries(extra)) {
    data.set(key, value);
  }
  return data;
}

const PROD = { nodeEnv: "production" };
const DEV = { nodeEnv: "development" };

describe("parseIcalFeedForm", () => {
  it("accepts an https link, trimmed", () => {
    expect(
      parseIcalFeedForm(form("airbnb", "  https://www.airbnb.com/calendar/ical/1.ics?s=x  "), PROD),
    ).toMatchObject({
      ok: true,
      value: { source: "airbnb", url: "https://www.airbnb.com/calendar/ical/1.ics?s=x" },
    });
  });

  it("refuses http, other schemes, credentials, garbage and very long links", () => {
    for (const url of [
      "http://www.airbnb.com/a.ics",
      "ftp://example.com/a.ics",
      "https://user:pass@example.com/a.ics",
      "not a link",
      `https://example.com/${"a".repeat(2000)}`,
    ]) {
      expect(parseIcalFeedForm(form("other", url), DEV)).toMatchObject({
        ok: false,
        error: ICAL_URL_TEXT,
      });
    }
  });

  it("accepts http://localhost and 127.0.0.1 only in development", () => {
    const local = "http://localhost:3011/dev/ical/airbnb-sample.ics";
    expect(parseIcalFeedForm(form("other", local), DEV).ok).toBe(true);
    expect(parseIcalFeedForm(form("other", "http://127.0.0.1:3011/dev/ical/a.ics"), DEV).ok).toBe(
      true,
    );
    expect(parseIcalFeedForm(form("other", local), PROD).ok).toBe(false);
    expect(parseIcalFeedForm(form("other", local), { nodeEnv: "test" }).ok).toBe(false);
  });

  it("refuses an unknown source", () => {
    expect(parseIcalFeedForm(form("expedia", "https://example.com/a.ics"), PROD)).toMatchObject({
      ok: false,
      error: ICAL_SOURCE_TEXT,
    });
  });
});

describe("feedHost", () => {
  it("shows the host only", () => {
    expect(feedHost("https://www.airbnb.com/calendar/ical/1.ics?s=secret")).toBe("www.airbnb.com");
    expect(feedHost("http://localhost:3011/dev/ical/a.ics")).toBe("localhost:3011");
  });
});

describe("localToday", () => {
  it("is the date in the property's timezone", () => {
    const now = new Date("2026-12-16T23:30:00Z");
    expect(localToday("Europe/Lisbon", now)).toBe("2026-12-16");
    expect(localToday("Asia/Tokyo", now)).toBe("2026-12-17");
  });
});

describe("addIcalFeed", () => {
  it("takes tenant_id from the unit row read under RLS, never from the form", async () => {
    const { client, calls } = fakeSupabase((call) => {
      if (call.table === "property_unit") return ok({ id: UNIT_ID, tenant_id: TENANT_ID });
      if (call.table === "ical_feed") return ok(null);
      throw new Error(`unexpected ${call.table}`);
    });
    const parsed = parseIcalFeedForm(
      form("vrbo", "https://www.vrbo.com/icalendar/1.ics", { tenant_id: FORGED }),
      PROD,
    );
    if (!parsed.ok) throw new Error("expected a valid form");
    await expect(addIcalFeed(client, UNIT_ID, parsed.value)).resolves.toEqual({
      status: "created",
    });
    expect(calls.find((call) => call.op === "insert")?.payload).toEqual({
      tenant_id: TENANT_ID,
      property_unit_id: UNIT_ID,
      source: "vrbo",
      url: "https://www.vrbo.com/icalendar/1.ics",
    });
  });

  it("is not found when the unit is not readable", async () => {
    const { client, calls } = fakeSupabase(() => ok(null));
    await expect(
      addIcalFeed(client, UNIT_ID, { source: "other", url: "https://example.com/a.ics" }),
    ).resolves.toEqual({ status: "not_found" });
    expect(calls.some((call) => call.op === "insert")).toBe(false);
  });
});

describe("loadUpcomingBlockedDates", () => {
  it("asks for ranges overlapping the next 90 days and names their source", async () => {
    const { client, calls } = fakeSupabase(() =>
      ok([{ ical_feed_id: FEED_ID, start_date: "2026-12-20", end_date: "2026-12-23" }]),
    );
    await expect(
      loadUpcomingBlockedDates(client, UNIT_ID, "2026-12-16", [{ id: FEED_ID, source: "booking" }]),
    ).resolves.toEqual([{ start_date: "2026-12-20", end_date: "2026-12-23", source: "booking" }]);
    expect(calls[0]?.filters).toEqual([
      ["property_unit_id", UNIT_ID],
      ["end_date gt", "2026-12-16"],
      ["start_date lt", "2027-03-16"],
    ]);
  });
});

describe("requestIcalSync", () => {
  it("returns the source, slot and sync_version of the RPC row, or not found", async () => {
    const row = fakeSupabase(() =>
      ok([{ source: "airbnb", slot: "20261216T101500000000", sync_version: 3 }]),
    );
    await expect(requestIcalSync(row.client, FEED_ID)).resolves.toEqual({
      status: "requested",
      source: "airbnb",
      slot: "20261216T101500000000",
      syncVersion: 3,
    });
    expect(row.calls[0]).toMatchObject({
      table: "rpc:request_ical_sync",
      payload: { feed_id: FEED_ID },
    });
    const none = fakeSupabase(() => ok([]));
    await expect(requestIcalSync(none.client, FEED_ID)).resolves.toEqual({
      status: "not_found",
    });
  });
});
