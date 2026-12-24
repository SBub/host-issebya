import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";
import { sendGuestMessage, sendHostMessage } from "@/lib/guest-messages";

const CONVERSATION_ID = "00000000-0000-0000-0004-00000000000a";
const CLIENT_ID = "00000000-0000-0000-0008-000000000001";

type RpcResult = {
  data: unknown;
  error: { code?: string; message: string; details?: string } | null;
};

function client(result: RpcResult) {
  const rpc = vi.fn(async () => result);
  return { supabase: { rpc } as unknown as SupabaseClient, rpc };
}

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";

const STORED = {
  data: {
    id: "m1",
    created_at: "2026-12-14T10:00:00Z",
    to_host: true,
    tenant_id: TENANT_ID,
    conversation_id: CONVERSATION_ID,
  },
  error: null,
};

describe("sendGuestMessage", () => {
  it.each([
    [
      "a bad conversation id",
      { conversationId: "nope", clientMessageId: CLIENT_ID, content: "Hi" },
    ],
    ["a bad client id", { conversationId: CONVERSATION_ID, clientMessageId: "x", content: "Hi" }],
    [
      "blank content",
      { conversationId: CONVERSATION_ID, clientMessageId: CLIENT_ID, content: "  " },
    ],
    [
      "content over the limit",
      {
        conversationId: CONVERSATION_ID,
        clientMessageId: CLIENT_ID,
        content: "a".repeat(GUEST_MESSAGE_MAX_LENGTH + 1),
      },
    ],
  ])("refuses %s without calling Postgres", async (_label, input) => {
    const { supabase, rpc } = client(STORED);
    expect(await sendGuestMessage(supabase, input)).toEqual({ status: "refused" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends exactly the ids and the trimmed content, never a tenant_id", async () => {
    const { supabase, rpc } = client(STORED);
    await sendGuestMessage(supabase, {
      conversationId: CONVERSATION_ID,
      clientMessageId: CLIENT_ID,
      content: "  Hello  ",
    });
    expect(rpc).toHaveBeenCalledWith("send_guest_message", {
      conversation_id: CONVERSATION_ID,
      client_message_id: CLIENT_ID,
      content: "Hello",
    });
  });

  it("maps 42501 to refused", async () => {
    const { supabase } = client({ data: null, error: { code: "42501", message: "no" } });
    expect(
      await sendGuestMessage(supabase, {
        conversationId: CONVERSATION_ID,
        clientMessageId: CLIENT_ID,
        content: "Hi",
      }),
    ).toEqual({ status: "refused" });
  });

  it("maps the rate limit to limited with the seconds to wait", async () => {
    const { supabase } = client({
      data: null,
      error: { code: "PT429", message: "too many messages", details: "2400" },
    });
    expect(
      await sendGuestMessage(supabase, {
        conversationId: CONVERSATION_ID,
        clientMessageId: CLIENT_ID,
        content: "Hi",
      }),
    ).toEqual({ status: "limited", retryAfterSeconds: 2400 });
  });

  it("throws on any other error", async () => {
    const { supabase } = client({ data: null, error: { code: "23514", message: "check" } });
    await expect(
      sendGuestMessage(supabase, {
        conversationId: CONVERSATION_ID,
        clientMessageId: CLIENT_ID,
        content: "Hi",
      }),
    ).rejects.toThrow("Could not send the message: check");
  });

  it("returns the stored id, created_at and the ids the database stored", async () => {
    const { supabase } = client(STORED);
    expect(
      await sendGuestMessage(supabase, {
        conversationId: CONVERSATION_ID,
        clientMessageId: CLIENT_ID,
        content: "Hi",
      }),
    ).toEqual({
      status: "sent",
      id: "m1",
      createdAt: "2026-12-14T10:00:00Z",
      toHost: true,
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
    });
  });
});

describe("sendHostMessage", () => {
  const input = {
    conversationId: CONVERSATION_ID,
    clientMessageId: CLIENT_ID,
    content: "  The pool is open.  ",
  };

  it("calls its own function with exactly the ids and the trimmed content", async () => {
    const { supabase, rpc } = client({ ...STORED, data: { ...STORED.data, to_host: false } });
    expect(await sendHostMessage(supabase, input)).toMatchObject({
      status: "sent",
      id: "m1",
      toHost: false,
    });
    expect(rpc.mock.calls).toEqual([
      [
        "send_host_message",
        {
          conversation_id: CONVERSATION_ID,
          client_message_id: CLIENT_ID,
          content: "The pool is open.",
        },
      ],
    ]);
  });

  it("maps a refusal and the rate limit", async () => {
    const refused = client({ data: null, error: { code: "42501", message: "no" } });
    expect(await sendHostMessage(refused.supabase, input)).toEqual({ status: "refused" });
    const limited = client({
      data: null,
      error: { code: "PT429", message: "too many messages", details: "2400" },
    });
    expect(await sendHostMessage(limited.supabase, input)).toEqual({
      status: "limited",
      retryAfterSeconds: 2400,
    });
  });
});
