import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GUEST_MESSAGE_SENT_EVENT,
  type GuestMessageEvent,
  notifyGuestMessage,
} from "@/lib/agent-events";

const message = {
  id: "00000000-0000-0000-0005-00000000000a",
  tenantId: "00000000-0000-0000-0000-00000000000a",
  conversationId: "00000000-0000-0000-0004-00000000000a",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("notifyGuestMessage", () => {
  it("sends the guest message event with the msg-<id> id and the stored row's ids", async () => {
    const send = vi.fn(async (_event: GuestMessageEvent) => undefined);
    await notifyGuestMessage(message, send);
    expect(send).toHaveBeenCalledWith({
      id: "msg-00000000-0000-0000-0005-00000000000a",
      name: GUEST_MESSAGE_SENT_EVENT,
      data: {
        tenant_id: message.tenantId,
        conversation_id: message.conversationId,
        message_id: message.id,
      },
    });
    expect(GUEST_MESSAGE_SENT_EVENT).toBe("tenant-agent/guest-message.sent");
  });

  it("sends the same event id for the same message", async () => {
    const send = vi.fn(async (_event: GuestMessageEvent) => undefined);
    await notifyGuestMessage(message, send);
    await notifyGuestMessage(message, send);
    expect(send.mock.calls[0]?.[0].id).toBe(send.mock.calls[1]?.[0].id);
  });

  it("swallows a send error and logs ids only", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn(async () => {
      throw new Error("event key secret-value rejected");
    });
    await expect(notifyGuestMessage(message, send)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain(message.id);
    expect(logged).not.toContain("secret-value");
  });
});
