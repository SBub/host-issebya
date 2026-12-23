import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { MessageRow } from "@/lib/chat-thread";
import { subscribeToThread } from "@/lib/thread-subscription";

const CONVERSATION_ID = "00000000-0000-0000-0004-00000000000a";

function row(id: string): MessageRow {
  return {
    id,
    role: "guest",
    content: `Message ${id}`,
    created_at: "2026-12-14T10:00:00Z",
    client_message_id: null,
    reply_to_message_id: null,
    to_host: false,
  };
}

// A fake client: the channel records its INSERT handler and its subscribe callback, and every
// message query answers the current rows.
function fakeClient(rows: MessageRow[]) {
  const recorded: {
    onInsert: ((payload: { new: unknown }) => void) | null;
    onStatus: ((status: string) => void) | null;
    loads: [string, unknown][][];
  } = { onInsert: null, onStatus: null, loads: [] };
  const channel = {
    on: (_type: string, _filter: unknown, handler: (payload: { new: unknown }) => void) => {
      recorded.onInsert = handler;
      return channel;
    },
    subscribe: (callback: (status: string) => void) => {
      recorded.onStatus = callback;
      return channel;
    },
  };
  const setAuth = vi.fn(async () => undefined);
  const removeChannel = vi.fn(async () => "ok");
  const from = vi.fn((table: string) => {
    if (table !== "message") throw new Error(`unexpected table ${table}`);
    const filters: [string, unknown][] = [];
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return chain;
      },
      order: () => chain,
      then: (resolve: (value: unknown) => unknown) => {
        recorded.loads.push(filters);
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return chain;
  });
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: "token" } } }),
    },
    realtime: { setAuth },
    channel: vi.fn(() => channel),
    removeChannel,
    from,
  } as unknown as SupabaseClient;
  return { client, recorded, setAuth, removeChannel };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("subscribeToThread", () => {
  it("reloads the thread on every SUBSCRIBED and on nothing else", async () => {
    const { client, recorded, setAuth } = fakeClient([row("m1"), row("m2")]);
    const onRow = vi.fn();
    subscribeToThread(client, CONVERSATION_ID, onRow);
    await flush();

    expect(setAuth).toHaveBeenCalledWith("token");
    expect(recorded.loads).toHaveLength(0);
    expect(onRow).not.toHaveBeenCalled();

    recorded.onStatus?.("SUBSCRIBED");
    await flush();
    expect(recorded.loads).toEqual([[["conversation_id", CONVERSATION_ID]]]);
    expect(onRow.mock.calls.map(([message]) => (message as MessageRow).id)).toEqual(["m1", "m2"]);

    recorded.onStatus?.("CHANNEL_ERROR");
    recorded.onStatus?.("TIMED_OUT");
    await flush();
    expect(recorded.loads).toHaveLength(1);

    // A rejoin after a reconnect reports SUBSCRIBED again.
    recorded.onStatus?.("SUBSCRIBED");
    await flush();
    expect(recorded.loads).toHaveLength(2);
    expect(onRow).toHaveBeenCalledTimes(4);
  });

  it("passes an inserted row to onRow", async () => {
    const { client, recorded } = fakeClient([]);
    const onRow = vi.fn();
    subscribeToThread(client, CONVERSATION_ID, onRow);
    await flush();

    recorded.onInsert?.({ new: row("m3") });
    expect(onRow).toHaveBeenCalledWith(row("m3"));
  });

  it("does nothing after cleanup and removes the channel", async () => {
    const { client, recorded, removeChannel } = fakeClient([row("m1")]);
    const onRow = vi.fn();
    const cleanup = subscribeToThread(client, CONVERSATION_ID, onRow);
    await flush();

    cleanup();
    expect(removeChannel).toHaveBeenCalledTimes(1);

    recorded.onStatus?.("SUBSCRIBED");
    recorded.onInsert?.({ new: row("m2") });
    await flush();
    expect(recorded.loads).toHaveLength(0);
    expect(onRow).not.toHaveBeenCalled();
  });
});
