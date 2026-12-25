import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  subscribeToOpenQuestions,
  subscribeToQuestionChanges,
} from "@/lib/open-questions-subscription";

// A fake client: the channel records its change handlers and its subscribe callback, and every
// count answers the current count.
function fakeClient(counts: number[]) {
  const recorded: {
    onChange: ((payload: unknown) => void) | null;
    onStatus: ((status: string) => void) | null;
    filter: unknown;
    bindings: { filter: unknown; handler: (payload: unknown) => void }[];
    counts: number;
  } = { onChange: null, onStatus: null, filter: null, bindings: [], counts: 0 };
  const channel = {
    on: (_type: string, filter: unknown, handler: (payload: unknown) => void) => {
      recorded.bindings.push({ filter, handler });
      // The first binding is always the questions'.
      recorded.filter ??= filter;
      recorded.onChange ??= handler;
      return channel;
    },
    subscribe: (callback: (status: string) => void) => {
      recorded.onStatus = callback;
      return channel;
    },
  };
  const setAuth = vi.fn(async () => undefined);
  const removeChannel = vi.fn(async () => "ok");
  const from = vi.fn(() => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      then: (resolve: (value: unknown) => unknown) => {
        const count = counts[Math.min(recorded.counts, counts.length - 1)];
        recorded.counts += 1;
        return Promise.resolve({ data: null, error: null, count }).then(resolve);
      },
    };
    return chain;
  });
  const channelFor = vi.fn((_topic: string) => channel);
  const client = {
    auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
    realtime: { setAuth },
    channel: channelFor,
    removeChannel,
    from,
  } as unknown as SupabaseClient;
  return { client, recorded, setAuth, removeChannel, channelFor };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("subscribeToOpenQuestions", () => {
  it("counts on SUBSCRIBED and recounts on every change", async () => {
    const { client, recorded, setAuth } = fakeClient([1, 2, 0]);
    const onCount = vi.fn();
    subscribeToOpenQuestions(client, onCount);
    await flush();

    expect(setAuth).toHaveBeenCalledWith("token");
    expect(recorded.filter).toEqual({ event: "*", schema: "public", table: "unanswered_question" });
    expect(onCount).not.toHaveBeenCalled();

    recorded.onStatus?.("SUBSCRIBED");
    await flush();
    expect(onCount).toHaveBeenLastCalledWith(1);

    recorded.onChange?.({});
    await flush();
    expect(onCount).toHaveBeenLastCalledWith(2);

    recorded.onChange?.({});
    await flush();
    expect(onCount).toHaveBeenLastCalledWith(0);
    expect(onCount).toHaveBeenCalledTimes(3);
  });

  it("does nothing after cleanup and removes the channel", async () => {
    const { client, recorded, removeChannel } = fakeClient([1]);
    const onCount = vi.fn();
    const cleanup = subscribeToOpenQuestions(client, onCount);
    await flush();

    cleanup();
    expect(removeChannel).toHaveBeenCalledTimes(1);
    recorded.onStatus?.("SUBSCRIBED");
    recorded.onChange?.({});
    await flush();
    expect(onCount).not.toHaveBeenCalled();
  });
});

describe("subscribeToQuestionChanges", () => {
  it("joins the given topic and calls back on SUBSCRIBED and on every change", async () => {
    const { client, recorded, setAuth, channelFor } = fakeClient([0]);
    const onChange = vi.fn();
    subscribeToQuestionChanges(client, "unanswered_question:inbox", onChange);
    await flush();

    expect(setAuth).toHaveBeenCalledWith("token");
    expect(channelFor).toHaveBeenCalledWith("unanswered_question:inbox");
    expect(recorded.filter).toEqual({ event: "*", schema: "public", table: "unanswered_question" });
    expect(onChange).not.toHaveBeenCalled();

    recorded.onStatus?.("SUBSCRIBED");
    recorded.onChange?.({});
    recorded.onChange?.({});
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("never calls back after cleanup and removes the channel", async () => {
    const { client, recorded, removeChannel } = fakeClient([0]);
    const onChange = vi.fn();
    const cleanup = subscribeToQuestionChanges(client, "unanswered_question:inbox", onChange);
    await flush();

    cleanup();
    expect(removeChannel).toHaveBeenCalledTimes(1);
    recorded.onStatus?.("SUBSCRIBED");
    recorded.onChange?.({});
    expect(onChange).not.toHaveBeenCalled();
  });

  it("passes the changed row's id and status, and null for a join", async () => {
    const { client, recorded } = fakeClient([0]);
    const onChange = vi.fn();
    subscribeToQuestionChanges(client, "unanswered_question:inbox", onChange);
    await flush();

    recorded.onStatus?.("SUBSCRIBED");
    recorded.onChange?.({ new: { id: "q1", status: "answered" }, old: { id: "q1" } });
    recorded.onChange?.({ new: {}, old: { id: "q2" } });
    recorded.onChange?.({ new: {}, old: {} });
    expect(onChange.mock.calls).toEqual([
      [null],
      [{ id: "q1", status: "answered" }],
      [{ id: "q2", status: null }],
      [null],
    ]);
  });

  it("with skipFirstJoin skips the first SUBSCRIBED but not a rejoin", async () => {
    const { client, recorded } = fakeClient([0]);
    const onChange = vi.fn();
    subscribeToQuestionChanges(client, "unanswered_question:inbox", onChange, {
      skipFirstJoin: true,
    });
    await flush();

    recorded.onStatus?.("SUBSCRIBED");
    expect(onChange).not.toHaveBeenCalled();
    recorded.onStatus?.("SUBSCRIBED");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("with newMessages also calls back with null on every new message, until cleanup", async () => {
    const { client, recorded } = fakeClient([0]);
    const onChange = vi.fn();
    const cleanup = subscribeToQuestionChanges(client, "inbox:list", onChange, {
      newMessages: true,
    });
    await flush();

    expect(recorded.bindings.map((binding) => binding.filter)).toEqual([
      { event: "*", schema: "public", table: "unanswered_question" },
      { event: "INSERT", schema: "public", table: "message" },
    ]);
    const message = { new: { id: "m1", role: "guest" }, old: {} };
    recorded.bindings[1].handler(message);
    expect(onChange.mock.calls).toEqual([[null]]);
    cleanup();
    recorded.bindings[1].handler(message);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not listen for messages without newMessages", async () => {
    const { client, recorded } = fakeClient([0]);
    subscribeToOpenQuestions(client, vi.fn());
    await flush();
    expect(recorded.bindings).toHaveLength(1);
  });

  it("keeps the badge on its own topic", async () => {
    const { client, channelFor } = fakeClient([0]);
    subscribeToOpenQuestions(client, vi.fn());
    await flush();
    expect(channelFor).toHaveBeenCalledWith("unanswered_question:open");
  });
});
