import { afterEach, describe, expect, it, vi } from "vitest";
import { KB_CHANGED_EVENT, type KbChangedEvent, notifyKbChanged } from "@/lib/kb-events";

const entry = { id: "00000000-0000-0000-0006-00000000000a", contentHash: "abc123" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("notifyKbChanged", () => {
  it("sends kb/changed with the kb-<id>-<content_hash> id and the entry id only", async () => {
    const send = vi.fn(async (_event: KbChangedEvent) => undefined);
    await notifyKbChanged(entry, send);
    expect(send).toHaveBeenCalledWith({
      id: "kb-00000000-0000-0000-0006-00000000000a-abc123",
      name: KB_CHANGED_EVENT,
      data: { kb_document_id: entry.id },
    });
    expect(KB_CHANGED_EVENT).toBe("kb/changed");
  });

  it("sends the same event id for the same saved text", async () => {
    const send = vi.fn(async (_event: KbChangedEvent) => undefined);
    await notifyKbChanged(entry, send);
    await notifyKbChanged(entry, send);
    expect(send.mock.calls[0]?.[0].id).toBe(send.mock.calls[1]?.[0].id);
    await notifyKbChanged({ ...entry, contentHash: "def456" }, send);
    expect(send.mock.calls[2]?.[0].id).not.toBe(send.mock.calls[0]?.[0].id);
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
