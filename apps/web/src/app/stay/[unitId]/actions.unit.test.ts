import { beforeEach, describe, expect, it, vi } from "vitest";

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const STAY_PATH = `/stay/${UNIT_ID}`;
const CONVERSATION_ID = "00000000-0000-0000-0004-00000000000a";
const CLIENT_ID = "00000000-0000-0000-0008-000000000001";
const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const STORED_ROW = {
  id: "m1",
  created_at: "2026-12-14T10:00:00Z",
  tenant_id: TENANT_ID,
  conversation_id: CONVERSATION_ID,
};

type RpcResult = { data: unknown; error: { code: string; message: string } | null };

const state = vi.hoisted(() => ({
  ensureConversation: { data: null, error: null } as RpcResult,
  sendGuestMessage: { data: null, error: null } as RpcResult,
  markMessagesRead: { data: 0, error: null } as RpcResult,
  user: { id: "00000000-0000-0000-0000-0000000000d1" } as { id: string } | null,
  rpcCalls: [] as [string, unknown][],
}));

const revalidatePath = vi.hoisted(() => vi.fn());
const notifyGuestMessage = vi.hoisted(() => vi.fn(async (_message: { id: string }) => undefined));

vi.mock("@/lib/agent-events", () => ({ notifyGuestMessage }));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

vi.mock("next/cache", () => ({ revalidatePath }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
    },
    rpc: async (name: string, params: unknown) => {
      state.rpcCalls.push([name, params]);
      if (name === "ensure_guest") return { data: { id: "guest" }, error: null };
      if (name === "ensure_conversation") return state.ensureConversation;
      if (name === "send_guest_message") return state.sendGuestMessage;
      if (name === "mark_messages_read") return state.markMessagesRead;
      throw new Error(`unexpected rpc ${name}`);
    },
  }),
}));

const { markMessagesRead, sendMessage, startChat } = await import("@/app/stay/[unitId]/actions");

describe("startChat", () => {
  beforeEach(() => {
    revalidatePath.mockClear();
  });

  it("redirects back to the stay page on any 42501, whatever the wording", async () => {
    state.ensureConversation = { data: null, error: { code: "42501", message: "any wording" } };
    await expect(startChat(UNIT_ID)).rejects.toThrow(`REDIRECT:${STAY_PATH}`);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("throws on any other error", async () => {
    state.ensureConversation = { data: null, error: { code: "P0002", message: "no guest" } };
    await expect(startChat(UNIT_ID)).rejects.toThrow("Could not open the conversation");
  });

  it("revalidates and redirects to the stay page on success", async () => {
    state.ensureConversation = { data: { id: "conversation" }, error: null };
    await expect(startChat(UNIT_ID)).rejects.toThrow(`REDIRECT:${STAY_PATH}`);
    expect(revalidatePath).toHaveBeenCalledWith(STAY_PATH);
  });
});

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
    expect(result).toEqual({ status: "sent", id: "m1", createdAt: "2026-12-14T10:00:00Z" });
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
