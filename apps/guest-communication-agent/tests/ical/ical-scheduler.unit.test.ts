import { describe, expect, it, vi } from "vitest";
import { fanOutDueFeeds, toSyncEvents } from "@/ical/ical-scheduler";

const rows = [
  {
    id: "00000000-0000-0000-0009-00000000000a",
    source: "airbnb",
    slot: "20261216T101500000000",
    syncVersion: 3,
  },
  {
    id: "00000000-0000-0000-0009-00000000000b",
    source: "booking",
    slot: "20261216T101612345678",
    syncVersion: 0,
  },
];

describe("toSyncEvents", () => {
  it("builds ical-<feed_id>-<slot> ids with the feed id, source and sync_version only", () => {
    expect(toSyncEvents(rows)).toEqual([
      {
        id: "ical-00000000-0000-0000-0009-00000000000a-20261216T101500000000",
        name: "ical/feed.sync",
        data: {
          ical_feed_id: "00000000-0000-0000-0009-00000000000a",
          source: "airbnb",
          sync_version: 3,
        },
      },
      {
        id: "ical-00000000-0000-0000-0009-00000000000b-20261216T101612345678",
        name: "ical/feed.sync",
        data: {
          ical_feed_id: "00000000-0000-0000-0009-00000000000b",
          source: "booking",
          sync_version: 0,
        },
      },
    ]);
  });

  it("gives identical events for the same rows (a retried run is deduplicated)", () => {
    expect(toSyncEvents(rows)).toEqual(toSyncEvents(rows.map((row) => ({ ...row }))));
  });
});

describe("fanOutDueFeeds", () => {
  it("sends nothing when no feed is due", async () => {
    const send = vi.fn(async () => undefined);
    await expect(fanOutDueFeeds({ claim: async () => [], send })).resolves.toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the claimed feeds in chunks of 500", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({
      id: `feed-${i}`,
      source: "other",
      slot: "20261216T101500000000",
      syncVersion: 0,
    }));
    const send = vi.fn(async (_chunk: number, _events: unknown[]) => undefined);
    await expect(fanOutDueFeeds({ claim: async () => many, send })).resolves.toBe(1001);
    expect(send.mock.calls.map(([chunk, events]) => [chunk, events.length])).toEqual([
      [0, 500],
      [1, 500],
      [2, 1],
    ]);
  });
});
