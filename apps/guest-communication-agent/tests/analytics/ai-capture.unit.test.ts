import { describe, expect, it, vi } from "vitest";
import { type AiEvent, createTraceSink, TRACE_NOT_SENT_LOG } from "@/analytics/ai-capture";

// The LLM trace sender: one awaited upload per call, nothing without a key, and no PostHog failure
// or delay ever reaches the caller.

const EVENT: AiEvent = {
  event: "$ai_generation",
  uuid: "6b1c3d1e-2f4a-5b6c-8d7e-9f0a1b2c3d4e",
  distinctId: "conversation-1",
  timestamp: "2026-12-14T12:00:00.000Z",
  properties: { $ai_trace_id: "message-1", $ai_input: [{ role: "user", content: "Hi" }] },
};

function setup(captureAiImmediate: (message: unknown) => Promise<string | undefined>) {
  const listeners: ((error: unknown) => void)[] = [];
  const captured = vi.fn(captureAiImmediate);
  const shutdown = vi.fn(async () => undefined);
  const createClient = vi.fn((_key: string) => ({
    captureAiImmediate: captured,
    on: (_event: string, listener: (error: unknown) => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    shutdown,
  }));
  const warn = vi.fn();
  const sink = createTraceSink({
    env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" },
    createClient,
    warn,
    limitMs: 50,
  });
  return { sink, captured, shutdown, createClient, warn, listeners };
}

describe("createTraceSink", () => {
  it.each([{}, { NEXT_PUBLIC_POSTHOG_KEY: "" }, { NEXT_PUBLIC_POSTHOG_KEY: "  " }])(
    "sends nothing without a key (%j)",
    async (env) => {
      const createClient = vi.fn();
      await createTraceSink({ env, createClient }).send([EVENT]);
      expect(createClient).not.toHaveBeenCalled();
    },
  );

  it("captures each event on the AI endpoint with its own uuid and time, then shuts down", async () => {
    const { sink, captured, shutdown, createClient } = setup(async () => EVENT.uuid);
    await sink.send([EVENT]);
    expect(createClient).toHaveBeenCalledWith("phc_test");
    expect(captured.mock.calls).toEqual([
      [
        {
          event: "$ai_generation",
          distinctId: "conversation-1",
          uuid: EVENT.uuid,
          timestamp: new Date(EVENT.timestamp),
          properties: EVENT.properties,
          options: { process_person_profile: false },
        },
      ],
    ]);
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it("creates no client for an empty list", async () => {
    const { sink, createClient } = setup(async () => undefined);
    await sink.send([]);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("logs a rejected capture with the event names and error name only", async () => {
    const { sink, warn } = setup(async () => {
      throw new TypeError("secret detail");
    });
    await expect(sink.send([EVENT])).resolves.toBeUndefined();
    expect(warn.mock.calls).toEqual([
      [TRACE_NOT_SENT_LOG, { events: ["$ai_generation"], error: "TypeError" }],
    ]);
  });

  it("logs a failure the client only reports as an error event", async () => {
    const context = setup(async () => {
      context.listeners.forEach((listener) => listener(new RangeError("http 500")));
      return undefined;
    });
    await context.sink.send([EVENT]);
    expect(context.warn).toHaveBeenCalledWith(TRACE_NOT_SENT_LOG, {
      events: ["$ai_generation"],
      error: "RangeError",
    });
  });

  it("gives up on a hanging upload within the time limit", async () => {
    const { sink, warn } = setup(() => new Promise(() => undefined));
    const started = Date.now();
    await sink.send([EVENT]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledWith(TRACE_NOT_SENT_LOG, {
      events: ["$ai_generation"],
      error: "TimeoutError",
    });
  });
});
