import { afterEach, describe, expect, it, vi } from "vitest";
import { ICAL_FEED_SYNC_EVENT, type IcalFeedSyncEvent, notifyIcalSync } from "@/lib/ical-events";

const request = {
  feedId: "00000000-0000-0000-0009-00000000000a",
  source: "airbnb",
  slot: "20261216T101500000000",
  syncVersion: 3,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("notifyIcalSync", () => {
  it("sends ical/feed.sync with the ical-<feed_id>-<slot> id and the feed id, source and sync_version only", async () => {
    const send = vi.fn(async (_event: IcalFeedSyncEvent) => undefined);
    await notifyIcalSync(request, send);
    expect(send).toHaveBeenCalledWith({
      id: "ical-00000000-0000-0000-0009-00000000000a-20261216T101500000000",
      name: "ical/feed.sync",
      data: { ical_feed_id: request.feedId, source: "airbnb", sync_version: 3 },
    });
    expect(ICAL_FEED_SYNC_EVENT).toBe("ical/feed.sync");
  });

  it("logs and swallows a failed send", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn(async () => {
      throw new Error("inngest down");
    });
    await expect(notifyIcalSync(request, send)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("ical/feed.sync"), {
      ical_feed_id: request.feedId,
      error: "Error",
    });
  });
});
