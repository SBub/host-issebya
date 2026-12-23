import { beforeEach, describe, expect, it, vi } from "vitest";

const CONVERSATION_ID = "00000000-0000-0000-0004-00000000000a";
const CLIENT_ID = "00000000-0000-0000-0008-000000000001";
const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const STORED_ROW = {
  id: "m1",
  created_at: "2026-12-14T10:00:00Z",
  to_host: false,
  tenant_id: TENANT_ID,
  conversation_id: CONVERSATION_ID,
};

type RpcResult = {
  data: unknown;
  error: { code: string; message: string; details?: string } | null;
};

const state = vi.hoisted(() => ({
  sendGuestMessage: { data: null, error: null } as RpcResult,
  markMessagesRead: { data: 0, error: null } as RpcResult,
  user: { id: "00000000-0000-0000-0000-0000000000d1" } as { id: string } | null,
  rpcCalls: [] as [string, unknown][],
}));

const notifyGuestMessage = vi.hoisted(() => vi.fn(async (_message: { id: string }) => undefined));

vi.mock("@/lib/agent-events", () => ({ notifyGuestMessage }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
    },
    rpc: async (name: string, params: unknown) => {
      state.rpcCalls.push([name, params]);
      if (name === "send_guest_message") return state.sendGuestMessage;
      if (name === "mark_messages_read") return state.markMessagesRead;
      throw new Error(`unexpected rpc ${name}`);
    },
  }),
}));

const { markMessagesRead, sendMessage } = await import("@/app/chats/actions");

describe("sendMessage", () => {
  beforeEach(() => {
    state.user = { id: "00000000-0000-0000-0000-0000000000d1" };
    state.rpcCalls = [];
    notifyGuestMessage.mockClear();
  });

  it("calls send_guest_message with exactly the ids and the content", async () => {
    state.sendGuestMessage = { data: STORED_ROW, error: null };
    expect(await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello")).toEqual({
      status: "sent",
      id: "m1",
      createdAt: "2026-12-14T10:00:00Z",
      toHost: false,
    });
    expect(state.rpcCalls).toEqual([
      [
        "send_guest_message",
        { conversation_id: CONVERSATION_ID, client_message_id: CLIENT_ID, content: "Hello" },
      ],
    ]);
  });

  it("notifies the agent once with the stored row's ids and returns no tenant id", async () => {
    state.sendGuestMessage = { data: STORED_ROW, error: null };
    const result = await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello");
    expect(result).toEqual({
      status: "sent",
      id: "m1",
      createdAt: "2026-12-14T10:00:00Z",
      toHost: false,
    });
    expect(result).not.toHaveProperty("tenantId");
    expect(notifyGuestMessage).toHaveBeenCalledTimes(1);
    expect(notifyGuestMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: "m1", tenantId: TENANT_ID, conversationId: CONVERSATION_ID }),
    );
  });

  it("notifies again with the same message id when a retry returns the stored row", async () => {
    state.sendGuestMessage = { data: STORED_ROW, error: null };
    await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello");
    await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello");
    expect(notifyGuestMessage).toHaveBeenCalledTimes(2);
    expect(notifyGuestMessage.mock.calls.map(([row]) => row.id)).toEqual(["m1", "m1"]);
  });

  it("never notifies the agent of a message sent to the host", async () => {
    state.sendGuestMessage = { data: { ...STORED_ROW, to_host: true }, error: null };
    expect(await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello")).toEqual({
      status: "sent",
      id: "m1",
      createdAt: "2026-12-14T10:00:00Z",
      toHost: true,
    });
    expect(notifyGuestMessage).not.toHaveBeenCalled();
  });

  it("returns the rate limit and notifies nobody", async () => {
    state.sendGuestMessage = {
      data: null,
      error: { code: "PT429", message: "too many messages", details: "90" },
    };
    expect(await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello")).toEqual({
      status: "limited",
      retryAfterSeconds: 90,
    });
    expect(notifyGuestMessage).not.toHaveBeenCalled();
  });

  it("returns refused on 42501 and notifies nobody", async () => {
    state.sendGuestMessage = { data: null, error: { code: "42501", message: "chat off" } };
    expect(await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello")).toEqual({ status: "refused" });
    expect(notifyGuestMessage).not.toHaveBeenCalled();
  });

  it("throws on any other error", async () => {
    state.sendGuestMessage = { data: null, error: { code: "XX000", message: "boom" } };
    await expect(sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello")).rejects.toThrow(
      "Could not send the message",
    );
  });

  it("returns refused without a user and calls no RPC", async () => {
    state.user = null;
    expect(await sendMessage(CONVERSATION_ID, CLIENT_ID, "Hello")).toEqual({ status: "refused" });
    expect(state.rpcCalls).toEqual([]);
  });
});

describe("markMessagesRead", () => {
  beforeEach(() => {
    state.rpcCalls = [];
    state.markMessagesRead = { data: 2, error: null };
  });

  it("ignores an id that is not a uuid", async () => {
    await markMessagesRead("not-a-uuid");
    expect(state.rpcCalls).toEqual([]);
  });

  it("calls mark_messages_read with the conversation id", async () => {
    await markMessagesRead(CONVERSATION_ID);
    expect(state.rpcCalls).toEqual([["mark_messages_read", { conversation_id: CONVERSATION_ID }]]);
  });

  it("throws on a database error", async () => {
    state.markMessagesRead = { data: null, error: { code: "XX000", message: "boom" } };
    await expect(markMessagesRead(CONVERSATION_ID)).rejects.toThrow("Could not mark messages read");
  });
});
