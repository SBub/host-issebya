import { afterEach, describe, expect, it, vi } from "vitest";
import { KB_CHANGED_EVENT, type KbChangedEvent, notifyKbChanged } from "@/lib/kb-events";

const entry = {
  id: "00000000-0000-0000-0006-00000000000a",
  contentHash: "abc123",
  updatedAt: "2026-12-15T10:00:00.123456+00:00",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("notifyKbChanged", () => {
  it("sends kb/changed with the kb-<id>-<content_hash>-<updated_at digits> id and the entry id only", async () => {
    const send = vi.fn(async (_event: KbChangedEvent) => undefined);
    await notifyKbChanged(entry, send);
    expect(send).toHaveBeenCalledWith({
      id: "kb-00000000-0000-0000-0006-00000000000a-abc123-202612151000001234560000",
      name: KB_CHANGED_EVENT,
      data: { kb_document_id: entry.id },
    });
    expect(KB_CHANGED_EVENT).toBe("kb/changed");
  });

  it("sends the same event id when one save is sent twice", async () => {
    const send = vi.fn(async (_event: KbChangedEvent) => undefined);
    await notifyKbChanged(entry, send);
    await notifyKbChanged(entry, send);
    expect(send.mock.calls[0]?.[0].id).toBe(send.mock.calls[1]?.[0].id);
  });

  it("gives a reverted edit a new id, so Inngest does not drop it", async () => {
    const send = vi.fn(async (_event: KbChangedEvent) => undefined);
    await notifyKbChanged(
      { ...entry, contentHash: "hashA", updatedAt: "2026-12-15T10:00:00+00:00" },
      send,
    );
    await notifyKbChanged(
      { ...entry, contentHash: "hashB", updatedAt: "2026-12-15T10:05:00+00:00" },
      send,
    );
    await notifyKbChanged(
      { ...entry, contentHash: "hashA", updatedAt: "2026-12-15T10:10:00+00:00" },
      send,
    );
    const ids = send.mock.calls.map((call) => call[0].id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("swallows a send error and logs the id only", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => {
      throw new Error("event key secret-value rejected");
    });
    await expect(notifyKbChanged(entry, send)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain(entry.id);
    expect(logged).not.toContain("secret-value");
  });
});
