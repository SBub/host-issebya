import { describe, expect, it, vi } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import { fakeClient, happyState, IDS, resolverFor, testSigningKey } from "./fake-agent-db";

const key = testSigningKey();
const ids = { tenantId: IDS.tenantId, conversationId: IDS.conversationId };

function storeFor(state = happyState()) {
  const tokens: string[] = [];
  const store = createAgentStore(ids, key, (token) => {
    tokens.push(token);
    return fakeClient(resolverFor(state));
  });
  return { store, tokens };
}

describe("createAgentStore check", () => {
  it("replies to the newest unanswered guest message on a chat unit", async () => {
    expect(await storeFor().store.check(IDS.messageId)).toEqual({ outcome: "reply" });
  });

  it("skips when chat is off or the unit is gone", async () => {
    expect(
      await storeFor({ ...happyState(), chatAvailable: false }).store.check(IDS.messageId),
    ).toEqual({ outcome: "skip", reason: "chat_off" });
    expect(await storeFor({ ...happyState(), unitId: null }).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "chat_off",
    });
  });

  it("skips when a newer guest message exists", async () => {
    const state = { ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" };
    expect(await storeFor(state).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "newer_message",
    });
  });

  it("skips when the message is answered or not visible", async () => {
    expect(await storeFor({ ...happyState(), answered: true }).store.check(IDS.messageId)).toEqual({
      outcome: "skip",
      reason: "already_answered",
    });
    expect(
      await storeFor({ ...happyState(), messageExists: false }).store.check(IDS.messageId),
    ).toEqual({ outcome: "skip", reason: "not_found" });
  });

  it("throws on a database error so the step retries", async () => {
    const store = createAgentStore(ids, key, () =>
      fakeClient(() => ({ data: null, error: { message: "JWT expired" } })),
    );
    await expect(store.check(IDS.messageId)).rejects.toThrow(/JWT expired/);
  });
});

describe("createAgentStore tokens", () => {
  it("mints a fresh token for every call", async () => {
    vi.useFakeTimers();
    try {
      const { store, tokens } = storeFor();
      vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 0, 0));
      await store.check(IDS.messageId);
      vi.setSystemTime(Date.UTC(2026, 11, 14, 12, 0, 5));
      await store.load();
      expect(tokens).toHaveLength(2);
      expect(tokens[0]).not.toBe(tokens[1]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createAgentStore load", () => {
  it("returns the unit facts and the thread oldest first", async () => {
    const context = await storeFor().store.load();
    expect(context.facts).toMatchObject({
      unitName: "Unit A",
      checkInTime: "15:00:00",
      propertyName: "Property A",
      timezone: "Europe/Lisbon",
    });
    expect(context.messages.map((m) => m.content)).toEqual(["Hello!", "What time is check-in?"]);
  });
});
