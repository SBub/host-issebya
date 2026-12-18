import { describe, expect, it } from "vitest";
import type { FetchResult } from "@/ical/fetch-feed";
import type { ParseResult } from "@/ical/parse-feed";
import {
  contentHash,
  decideSync,
  EMPTY_APPLY_AFTER,
  type FeedSyncState,
  failureBackoffMinutes,
} from "@/ical/sync-decision";

const feed: FeedSyncState = {
  etag: '"e1"',
  contentHash: "old-hash",
  consecutiveFailures: 0,
  consecutiveEmpty: 0,
  hasBlockedDates: true,
  syncVersion: 7,
};
const NONE = { recurring: 0, old: 0, cancelled: 0, noUid: 0, invalid: 0, own: 0 };
const ok: FetchResult = { kind: "ok", body: "BEGIN:VCALENDAR", etag: '"e2"' };
const event = { uid: "u1", start: "2027-01-01", end: "2027-01-03" };
const parsedEvents: ParseResult = { ok: true, events: [event], skipped: NONE, invalidUids: [] };
const parsedEmpty: ParseResult = { ok: true, events: [], skipped: NONE, invalidUids: [] };

describe("failureBackoffMinutes", () => {
  it("backs off 15 min, 30 min, 1 h, then doubles up to 6 h", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50].map(failureBackoffMinutes)).toEqual([
      15, 30, 60, 120, 240, 360, 360, 360,
    ]);
  });
});

describe("decideSync", () => {
  it("is unchanged on 304", () => {
    expect(
      decideSync({ feed, fetched: { kind: "not_modified" }, hash: null, parsed: null }),
    ).toEqual({ action: "unchanged" });
  });

  it("is unchanged when the body hash equals the stored hash", () => {
    const hash = contentHash("same body");
    expect(
      decideSync({
        feed: { ...feed, contentHash: hash },
        fetched: { kind: "ok", body: "same body", etag: '"new"' },
        hash,
        parsed: null,
      }),
    ).toEqual({ action: "unchanged" });
  });

  it("is a failure with backoff on a fetch error, never an apply", () => {
    expect(
      decideSync({
        feed: { ...feed, consecutiveFailures: 2 },
        fetched: { kind: "error", message: "The calendar answered with HTTP 500." },
        hash: null,
        parsed: null,
      }),
    ).toEqual({
      action: "failure",
      message: "The calendar answered with HTTP 500.",
      retryInMinutes: 60,
    });
  });

  it("is a failure on a parse error", () => {
    expect(
      decideSync({
        feed,
        fetched: ok,
        hash: "h",
        parsed: { ok: false, message: "The calendar file could not be read." },
      }),
    ).toEqual({
      action: "failure",
      message: "The calendar file could not be read.",
      retryInMinutes: 15,
    });
  });

  it("holds the first and second empty fetch of a feed with dates, applies the third", () => {
    const decide = (consecutiveEmpty: number) =>
      decideSync({
        feed: { ...feed, consecutiveEmpty },
        fetched: ok,
        hash: "h",
        parsed: parsedEmpty,
      });
    expect(decide(0)).toEqual({ action: "empty_hold" });
    expect(decide(1)).toEqual({ action: "empty_hold" });
    expect(decide(EMPTY_APPLY_AFTER - 1)).toEqual({
      action: "apply",
      events: [],
      etag: '"e2"',
      contentHash: "h",
      keepUids: [],
      unreadableEvents: 0,
      syncVersion: 7,
    });
  });

  it("applies an empty feed that never had dates at once", () => {
    expect(
      decideSync({
        feed: { ...feed, hasBlockedDates: false },
        fetched: ok,
        hash: "h",
        parsed: parsedEmpty,
      }),
    ).toMatchObject({ action: "apply", events: [] });
  });

  it("applies a non-empty fetch, also after holds", () => {
    expect(
      decideSync({
        feed: { ...feed, consecutiveEmpty: 2 },
        fetched: ok,
        hash: "h",
        parsed: parsedEvents,
      }),
    ).toEqual({
      action: "apply",
      events: [event],
      etag: '"e2"',
      contentHash: "h",
      keepUids: [],
      unreadableEvents: 0,
      syncVersion: 7,
    });
  });

  it("applies with keepUids when events could not be read", () => {
    expect(
      decideSync({
        feed,
        fetched: ok,
        hash: "h",
        parsed: { ...parsedEvents, skipped: { ...NONE, invalid: 1 }, invalidUids: ["bad"] },
      }),
    ).toEqual({
      action: "apply",
      events: [event],
      etag: '"e2"',
      contentHash: "h",
      keepUids: ["bad"],
      unreadableEvents: 0,
      syncVersion: 7,
    });
  });

  it("carries the count of events without a readable UID", () => {
    expect(
      decideSync({
        feed,
        fetched: ok,
        hash: "h",
        parsed: { ...parsedEvents, skipped: { ...NONE, noUid: 2 } },
      }),
    ).toMatchObject({ action: "apply", events: [event], keepUids: [], unreadableEvents: 2 });
  });

  it("applies an all-invalid fetch of a feed with dates instead of holding it as empty", () => {
    expect(
      decideSync({
        feed,
        fetched: ok,
        hash: "h",
        parsed: { ...parsedEmpty, skipped: { ...NONE, invalid: 1 }, invalidUids: ["bad"] },
      }),
    ).toMatchObject({ action: "apply", events: [], keepUids: ["bad"] });
  });
});
