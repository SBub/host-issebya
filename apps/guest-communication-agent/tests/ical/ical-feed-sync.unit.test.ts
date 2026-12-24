import { describe, expect, it, vi } from "vitest";
import type { FetchResult } from "@/ical/fetch-feed";
import type { FeedForSync, SyncBlockedDatesResult } from "@/ical/ical-db";
import {
  type FeedSyncDeps,
  RUN_FAILURE_MESSAGE,
  runFeedSync,
  runFeedSyncFailure,
} from "@/ical/ical-feed-sync";
import { contentHash } from "@/ical/sync-decision";

const FEED_ID = "00000000-0000-0000-0009-00000000000a";
const RUN_ID = "01KRUN000000000000000000A1";
const URL_WITH_TOKEN = "https://www.airbnb.com/calendar/ical/1.ics?s=secret-token";

const feed: FeedForSync = {
  id: FEED_ID,
  source: "airbnb",
  url: URL_WITH_TOKEN,
  etag: '"e1"',
  contentHash: "old-hash",
  consecutiveFailures: 1,
  consecutiveEmpty: 0,
  timeZone: "Europe/Lisbon",
  checkInTime: null,
  hasBlockedDates: true,
  syncVersion: 3,
};

const CALENDAR = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:u1@airbnb.com",
  "DTSTART;VALUE=DATE:20270102",
  "DTEND;VALUE=DATE:20270105",
  "SUMMARY:Reserved",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");
// One event of each skip kind next to a readable one.
const MIXED = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:u1@airbnb.com",
  "DTSTART;VALUE=DATE:20270102",
  "DTEND;VALUE=DATE:20270105",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:bad@airbnb.com",
  "DTSTART;VALUE=DATE:20271345",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:cancelled@airbnb.com",
  "STATUS:CANCELLED",
  "DTSTART;VALUE=DATE:20270110",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20270120",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");
const EMPTY = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR";

function fakeDeps(fetched: FetchResult, overrides: Partial<FeedSyncDeps> = {}) {
  const lines: string[] = [];
  const steps: string[] = [];
  const deps = {
    loadFeed: vi.fn(async (): Promise<FeedForSync | null> => feed),
    fetch: vi.fn(async () => fetched),
    now: () => new Date("2026-12-16T12:00:00Z"),
    syncBlockedDates: vi.fn(async (): Promise<SyncBlockedDatesResult> => ({
      status: "applied",
      conflicts: 0,
      echoes: 0,
    })),
    markIcalUnchanged: vi.fn(async (): Promise<boolean> => true),
    recordIcalEmptyHold: vi.fn(async (): Promise<number | null> => 1),
    recordIcalFetchFailure: vi.fn(async (): Promise<boolean | null> => false),
    recordSyncRun: vi.fn(async (): Promise<boolean> => true),
    loadRunVersion: vi.fn(async (): Promise<number | null> => null),
    run: async <T>(id: string, fn: () => Promise<T>) => {
      steps.push(id);
      return fn();
    },
    log: (line: string) => lines.push(line),
    ...overrides,
  };
  return { deps, lines, steps };
}

function writes(deps: ReturnType<typeof fakeDeps>["deps"]) {
  return {
    sync: vi.mocked(deps.syncBlockedDates).mock.calls.length,
    unchanged: vi.mocked(deps.markIcalUnchanged).mock.calls.length,
    hold: vi.mocked(deps.recordIcalEmptyHold).mock.calls.length,
    failure: vi.mocked(deps.recordIcalFetchFailure).mock.calls.length,
  };
}

describe("runFeedSync", () => {
  it("records the version it read under its run id before fetching, inside fetch-and-parse", async () => {
    const steps: string[] = [];
    const recordedInStep: string[] = [];
    const { deps } = fakeDeps({ kind: "not_modified" });
    deps.run = async <T>(id: string, fn: () => Promise<T>) => {
      steps.push(id);
      const before = vi.mocked(deps.recordSyncRun).mock.calls.length;
      const result = await fn();
      if (vi.mocked(deps.recordSyncRun).mock.calls.length > before) {
        recordedInStep.push(id);
      }
      return result;
    };
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(deps.recordSyncRun).toHaveBeenCalledTimes(1);
    expect(deps.recordSyncRun).toHaveBeenCalledWith(FEED_ID, RUN_ID, 3);
    expect(recordedInStep).toEqual(["fetch-and-parse"]);
    expect(vi.mocked(deps.recordSyncRun).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(deps.fetch).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("records no run version for a removed feed", async () => {
    const { deps } = fakeDeps({ kind: "not_modified" }, { loadFeed: vi.fn(async () => null) });
    await expect(runFeedSync(FEED_ID, RUN_ID, deps)).resolves.toEqual({
      status: "skipped",
      reason: "feed_gone",
    });
    expect(deps.recordSyncRun).not.toHaveBeenCalled();
  });

  it("applies a normal fetch", async () => {
    const { deps, lines, steps } = fakeDeps({ kind: "ok", body: CALENDAR, etag: '"e2"' });
    await expect(runFeedSync(FEED_ID, RUN_ID, deps)).resolves.toEqual({
      status: "done",
      action: "apply",
      events: 1,
    });
    expect(deps.fetch).toHaveBeenCalledWith(URL_WITH_TOKEN, '"e1"');
    expect(deps.syncBlockedDates).toHaveBeenCalledWith(
      FEED_ID,
      [{ uid: "u1@airbnb.com", start: "2027-01-02", end: "2027-01-05" }],
      '"e2"',
      contentHash(CALENDAR),
      3,
      [],
      0,
    );
    expect(writes(deps)).toEqual({ sync: 1, unchanged: 0, hold: 0, failure: 0 });
    expect(steps).toEqual(["fetch-and-parse", "record-apply"]);
    expect(lines).toEqual([
      expect.stringMatching(
        /^\[ical\] www\.airbnb\.com #[0-9a-f]{8} apply events=1 recurring_ignored=0 old_ignored=0 invalid=0 cancelled=0 no_uid=0 conflicts=0 echo=0$/,
      ),
    ]);
  });

  it("keeps the UIDs of unreadable events and logs every skip count", async () => {
    const { deps, lines } = fakeDeps({ kind: "ok", body: MIXED, etag: '"e2"' });
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(deps.syncBlockedDates).toHaveBeenCalledWith(
      FEED_ID,
      [{ uid: "u1@airbnb.com", start: "2027-01-02", end: "2027-01-05" }],
      '"e2"',
      contentHash(MIXED),
      3,
      ["bad@airbnb.com"],
      1,
    );
    expect(lines).toEqual([
      expect.stringMatching(
        / apply events=1 recurring_ignored=0 old_ignored=0 invalid=1 cancelled=1 no_uid=1 conflicts=0 echo=0$/,
      ),
    ]);
    for (const line of lines) {
      expect(line).not.toContain("secret-token");
      expect(line).not.toContain("/calendar/");
    }
  });

  it("passes own-export events to the database and logs the conflict and echo counts", async () => {
    const own = CALENDAR.replace(
      "END:VCALENDAR",
      [
        "BEGIN:VEVENT",
        "UID:booking-00000000-0000-0000-000c-000000000001@host-issebya",
        "DTSTART;VALUE=DATE:20270102",
        "DTEND;VALUE=DATE:20270105",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );
    const { deps, lines } = fakeDeps(
      { kind: "ok", body: own, etag: '"e2"' },
      {
        syncBlockedDates: vi.fn(async (): Promise<SyncBlockedDatesResult> => ({
          status: "applied",
          conflicts: 1,
          echoes: 2,
        })),
      },
    );
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(vi.mocked(deps.syncBlockedDates).mock.calls[0]?.[1]).toEqual([
      { uid: "u1@airbnb.com", start: "2027-01-02", end: "2027-01-05" },
      {
        uid: "booking-00000000-0000-0000-000c-000000000001@host-issebya",
        start: "2027-01-02",
        end: "2027-01-05",
      },
    ]);
    expect(lines).toEqual([expect.stringMatching(/ events=2 .* no_uid=0 conflicts=1 echo=2$/)]);
  });

  it("reports a stale apply without failing", async () => {
    const { deps, lines } = fakeDeps(
      { kind: "ok", body: CALENDAR, etag: '"e2"' },
      {
        syncBlockedDates: vi.fn(async (): Promise<SyncBlockedDatesResult> => ({
          status: "stale",
          conflicts: 0,
          echoes: 0,
        })),
      },
    );
    await expect(runFeedSync(FEED_ID, RUN_ID, deps)).resolves.toEqual({
      status: "done",
      action: "stale",
      events: 0,
    });
    expect(lines).toEqual([
      expect.stringMatching(/^\[ical\] www\.airbnb\.com #[0-9a-f]{8} stale events=0 /),
    ]);
    for (const line of lines) {
      expect(line).not.toContain("secret-token");
      expect(line).not.toContain("/calendar/");
    }
  });

  it("logs a fenced health write as stale, never the decision's action", async () => {
    const cases: [FetchResult, Partial<FeedSyncDeps>][] = [
      [{ kind: "not_modified" }, { markIcalUnchanged: vi.fn(async () => false) }],
      [{ kind: "ok", body: EMPTY, etag: null }, { recordIcalEmptyHold: vi.fn(async () => null) }],
      [
        { kind: "error", message: "The calendar could not be reached." },
        { recordIcalFetchFailure: vi.fn(async () => null) },
      ],
    ];
    for (const [fetched, overrides] of cases) {
      const { deps, lines } = fakeDeps(fetched, overrides);
      await expect(runFeedSync(FEED_ID, RUN_ID, deps)).resolves.toEqual({
        status: "done",
        action: "stale",
        events: 0,
      });
      expect(lines).toEqual([
        expect.stringMatching(/^\[ical\] www\.airbnb\.com #[0-9a-f]{8} stale events=0 /),
      ]);
      for (const line of lines) {
        expect(line).not.toContain("secret-token");
        expect(line).not.toContain("/calendar/");
      }
    }
  });

  it("logs a failure that was written without queueing the email as a failure", async () => {
    const { deps, lines } = fakeDeps({
      kind: "error",
      message: "The calendar could not be reached.",
    });
    await expect(runFeedSync(FEED_ID, RUN_ID, deps)).resolves.toEqual({
      status: "done",
      action: "failure",
      events: 0,
    });
    expect(lines).toEqual([
      expect.stringMatching(/^\[ical\] www\.airbnb\.com #[0-9a-f]{8} failure events=0 /),
    ]);
  });

  it("records a fetch error with the backoff of the next failure count, never syncing", async () => {
    const { deps } = fakeDeps({ kind: "error", message: "The calendar could not be reached." });
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be reached.",
      30,
      3,
    );
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 0, hold: 0, failure: 1 });
  });

  it("records a parse error as a failure", async () => {
    const { deps } = fakeDeps({ kind: "ok", body: "<html>login</html>", etag: null });
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar file could not be read.",
      30,
      3,
    );
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 0, hold: 0, failure: 1 });
  });

  it("marks a 304 unchanged only", async () => {
    const { deps } = fakeDeps({ kind: "not_modified" });
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(deps.markIcalUnchanged).toHaveBeenCalledWith(FEED_ID, 3);
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 1, hold: 0, failure: 0 });
  });

  it("marks the same content hash unchanged without parsing it", async () => {
    const { deps } = fakeDeps(
      { kind: "ok", body: "not even a calendar", etag: '"e9"' },
      {
        loadFeed: vi.fn(async () => ({ ...feed, contentHash: contentHash("not even a calendar") })),
      },
    );
    await runFeedSync(FEED_ID, RUN_ID, deps);
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 1, hold: 0, failure: 0 });
  });

  it("holds a suspicious empty fetch, applies it the third time", async () => {
    const held = fakeDeps({ kind: "ok", body: EMPTY, etag: null });
    await runFeedSync(FEED_ID, RUN_ID, held.deps);
    expect(held.deps.recordIcalEmptyHold).toHaveBeenCalledWith(FEED_ID, 3);
    expect(writes(held.deps)).toEqual({ sync: 0, unchanged: 0, hold: 1, failure: 0 });

    const third = fakeDeps(
      { kind: "ok", body: EMPTY, etag: null },
      { loadFeed: vi.fn(async () => ({ ...feed, consecutiveEmpty: 2 })) },
    );
    await runFeedSync(FEED_ID, RUN_ID, third.deps);
    expect(third.deps.syncBlockedDates).toHaveBeenCalledWith(
      FEED_ID,
      [],
      null,
      contentHash(EMPTY),
      3,
      [],
      0,
    );
    expect(writes(third.deps)).toEqual({ sync: 1, unchanged: 0, hold: 0, failure: 0 });
  });

  it("does nothing for a removed feed", async () => {
    const { deps, lines } = fakeDeps(
      { kind: "not_modified" },
      { loadFeed: vi.fn(async () => null) },
    );
    await expect(runFeedSync(FEED_ID, RUN_ID, deps)).resolves.toEqual({
      status: "skipped",
      reason: "feed_gone",
    });
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 0, hold: 0, failure: 0 });
    expect(lines).toEqual([]);
  });

  it("lets a database error propagate so Inngest retries", async () => {
    const { deps } = fakeDeps(
      { kind: "not_modified" },
      {
        markIcalUnchanged: vi.fn(async () => {
          throw new Error("[ical] mark_ical_unchanged failed: timeout");
        }),
      },
    );
    await expect(runFeedSync(FEED_ID, RUN_ID, deps)).rejects.toThrow("mark_ical_unchanged failed");
  });

  it("never logs the feed URL or its token", async () => {
    const outcomes: FetchResult[] = [
      { kind: "ok", body: CALENDAR, etag: null },
      { kind: "error", message: "The calendar answered with HTTP 500." },
      { kind: "not_modified" },
    ];
    for (const fetched of outcomes) {
      const { deps, lines } = fakeDeps(fetched);
      await runFeedSync(FEED_ID, RUN_ID, deps);
      for (const line of lines) {
        expect(line).not.toContain("secret-token");
        expect(line).not.toContain("/calendar/");
      }
    }
  });
});

describe("runFeedSyncFailure", () => {
  it("fences with the run's version when the host saved before the run loaded the feed", async () => {
    const { deps } = fakeDeps(
      { kind: "not_modified" },
      {
        loadFeed: vi.fn(async () => ({ ...feed, syncVersion: 6 })),
        loadRunVersion: vi.fn(async () => 6),
        recordIcalFetchFailure: vi.fn(async () => true),
      },
    );
    await expect(runFeedSyncFailure(FEED_ID, RUN_ID, 5, deps)).resolves.toEqual({
      status: "recorded",
    });
    expect(deps.loadRunVersion).toHaveBeenCalledWith(FEED_ID, RUN_ID);
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      6,
    );
  });

  it("records nothing when the host saved after the run loaded the feed", async () => {
    const { deps, lines } = fakeDeps(
      { kind: "not_modified" },
      {
        loadFeed: vi.fn(async () => ({ ...feed, syncVersion: 6 })),
        loadRunVersion: vi.fn(async () => 5),
        recordIcalFetchFailure: vi.fn(async () => null),
      },
    );
    await expect(runFeedSyncFailure(FEED_ID, RUN_ID, 5, deps)).resolves.toEqual({
      status: "skipped",
      reason: "stale",
    });
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      5,
    );
    expect(lines).toEqual([
      expect.stringMatching(/^\[ical\] www\.airbnb\.com #[0-9a-f]{8} run_failed_stale$/),
    ]);
  });

  it("falls back to the event's version when no row matches the run", async () => {
    const { deps } = fakeDeps(
      { kind: "not_modified" },
      { loadFeed: vi.fn(async () => ({ ...feed, syncVersion: 6 })) },
    );
    await runFeedSyncFailure(FEED_ID, RUN_ID, 5, deps);
    expect(deps.loadRunVersion).toHaveBeenCalledWith(FEED_ID, RUN_ID);
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      5,
    );
  });

  it("never looks up a run version without a run id", async () => {
    const { deps } = fakeDeps({ kind: "not_modified" });
    await runFeedSyncFailure(FEED_ID, null, 5, deps);
    expect(deps.loadRunVersion).not.toHaveBeenCalled();
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      5,
    );
  });

  it("records a run failure with the generic message and the next backoff", async () => {
    const { deps, lines, steps } = fakeDeps({ kind: "not_modified" });
    await expect(runFeedSyncFailure(FEED_ID, RUN_ID, null, deps)).resolves.toEqual({
      status: "recorded",
    });
    expect(RUN_FAILURE_MESSAGE).toBe("The calendar could not be synced.");
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      3,
    );
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 0, hold: 0, failure: 1 });
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(steps).toEqual(["record-run-failure"]);
    expect(lines).toEqual([
      expect.stringMatching(/^\[ical\] www\.airbnb\.com #[0-9a-f]{8} run_failed$/),
    ]);
    for (const line of lines) {
      expect(line).not.toContain("secret-token");
      expect(line).not.toContain("/calendar/");
    }
  });

  it("records nothing for a removed feed", async () => {
    const { deps, lines } = fakeDeps(
      { kind: "not_modified" },
      { loadFeed: vi.fn(async () => null) },
    );
    await expect(runFeedSyncFailure(FEED_ID, RUN_ID, 3, deps)).resolves.toEqual({
      status: "skipped",
      reason: "feed_gone",
    });
    expect(writes(deps)).toEqual({ sync: 0, unchanged: 0, hold: 0, failure: 0 });
    expect(lines).toEqual([]);
  });

  it("fences the failure with the event's version, not the reloaded one", async () => {
    const { deps } = fakeDeps(
      { kind: "not_modified" },
      { loadFeed: vi.fn(async () => ({ ...feed, syncVersion: 4 })) },
    );
    await expect(runFeedSyncFailure(FEED_ID, RUN_ID, 3, deps)).resolves.toEqual({
      status: "recorded",
    });
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      3,
    );
  });

  it("falls back to the reloaded version for an event without one", async () => {
    const { deps } = fakeDeps(
      { kind: "not_modified" },
      { loadFeed: vi.fn(async () => ({ ...feed, syncVersion: 4 })) },
    );
    await runFeedSyncFailure(FEED_ID, RUN_ID, null, deps);
    expect(deps.recordIcalFetchFailure).toHaveBeenCalledWith(
      FEED_ID,
      "The calendar could not be synced.",
      30,
      4,
    );
  });

  it("skips a failure fenced by a newer version as stale, without the URL in the log", async () => {
    const { deps, lines } = fakeDeps(
      { kind: "not_modified" },
      { recordIcalFetchFailure: vi.fn(async () => null) },
    );
    await expect(runFeedSyncFailure(FEED_ID, RUN_ID, 2, deps)).resolves.toEqual({
      status: "skipped",
      reason: "stale",
    });
    expect(lines).toEqual([
      expect.stringMatching(/^\[ical\] www\.airbnb\.com #[0-9a-f]{8} run_failed_stale$/),
    ]);
    for (const line of lines) {
      expect(line).not.toContain("secret-token");
      expect(line).not.toContain("/calendar/");
    }
  });
});
