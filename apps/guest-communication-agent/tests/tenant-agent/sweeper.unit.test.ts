import { describe, expect, it, vi } from "vitest";
import { GUEST_MESSAGE_SENT_EVENT } from "@/tenant-agent/events";
import { sweepUnansweredMessages } from "@/tenant-agent/sweeper";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));

const rows = [
  {
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    conversation_id: "00000000-0000-0000-0004-00000000000a",
    message_id: "00000000-0000-0000-0005-00000000000a",
  },
  {
    tenant_id: "00000000-0000-0000-0000-00000000000b",
    conversation_id: "00000000-0000-0000-0004-00000000000b",
    message_id: "00000000-0000-0000-0005-00000000000b",
  },
];

describe("sweepUnansweredMessages", () => {
  it("re-sends one event per row with the msg-<message_id> id and the same data", async () => {
    const send = vi.fn(async () => undefined);
    const count = await sweepUnansweredMessages({ findUnanswered: async () => rows, send });
    expect(count).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([
      {
        id: "msg-00000000-0000-0000-0005-00000000000a",
        name: GUEST_MESSAGE_SENT_EVENT,
        data: rows[0],
      },
      {
        id: "msg-00000000-0000-0000-0005-00000000000b",
        name: GUEST_MESSAGE_SENT_EVENT,
        data: rows[1],
      },
    ]);
  });

  it("sends nothing for an empty batch", async () => {
    const send = vi.fn(async () => undefined);
    expect(await sweepUnansweredMessages({ findUnanswered: async () => [], send })).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });
});
