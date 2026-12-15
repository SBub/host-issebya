import { describe, expect, it, vi } from "vitest";
import { createReadMarker, watchVisibility } from "@/lib/read-receipts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("createReadMarker", () => {
  it("marks when visible", async () => {
    const markRead = vi.fn(async () => undefined);
    createReadMarker(markRead, () => true).request();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(1);
  });

  it("never marks while hidden", async () => {
    const markRead = vi.fn(async () => undefined);
    const marker = createReadMarker(markRead, () => false);
    marker.request();
    marker.request();
    await flush();
    expect(markRead).not.toHaveBeenCalled();
  });

  it("collapses a burst into at most two calls", async () => {
    const calls: ReturnType<typeof deferred>[] = [];
    const markRead = vi.fn(() => {
      const call = deferred();
      calls.push(call);
      return call.promise;
    });
    const marker = createReadMarker(markRead, () => true);
    for (let i = 0; i < 5; i += 1) marker.request();
    expect(markRead).toHaveBeenCalledTimes(1);
    calls[0]?.resolve();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(2);
    calls[1]?.resolve();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(2);
  });

  it("runs exactly one follow-up for a request during a call, then is idle again", async () => {
    const calls: ReturnType<typeof deferred>[] = [];
    const markRead = vi.fn(() => {
      const call = deferred();
      calls.push(call);
      return call.promise;
    });
    const marker = createReadMarker(markRead, () => true);
    marker.request();
    marker.request();
    calls[0]?.resolve();
    await flush();
    calls[1]?.resolve();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(2);

    marker.request();
    expect(markRead).toHaveBeenCalledTimes(3);
  });

  it("keeps working after a failed call", async () => {
    const markRead = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);
    const marker = createReadMarker(markRead, () => true);
    marker.request();
    await flush();
    marker.request();
    await flush();
    expect(markRead).toHaveBeenCalledTimes(2);
  });
});

describe("watchVisibility", () => {
  function fakeDocument() {
    const target = new EventTarget();
    const doc = {
      visibilityState: "hidden" as DocumentVisibilityState,
      addEventListener: vi.fn(target.addEventListener.bind(target)),
      removeEventListener: vi.fn(target.removeEventListener.bind(target)),
    };
    const change = (state: DocumentVisibilityState) => {
      doc.visibilityState = state;
      target.dispatchEvent(new Event("visibilitychange"));
    };
    return { doc, change };
  }

  it("calls back only when the document becomes visible", () => {
    const { doc, change } = fakeDocument();
    const onVisible = vi.fn();
    watchVisibility(doc as unknown as Document, onVisible);
    change("hidden");
    expect(onVisible).not.toHaveBeenCalled();
    change("visible");
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it("removes the listener on cleanup", () => {
    const { doc, change } = fakeDocument();
    const onVisible = vi.fn();
    const cleanup = watchVisibility(doc as unknown as Document, onVisible);
    cleanup();
    change("visible");
    expect(onVisible).not.toHaveBeenCalled();
    expect(doc.removeEventListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });
});
