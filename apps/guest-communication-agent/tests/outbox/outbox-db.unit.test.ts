import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markFailed, markSent, type OutboxRow } from "@/outbox/outbox-db";

const fake = vi.hoisted(() => {
  const state: { result: { error: { message: string } | null; count: number | null } } = {
    result: { error: null, count: 1 },
  };
  const eqCalls: [string, unknown][] = [];
  const chain = {
    eq: vi.fn((column: string, value: unknown) => {
      eqCalls.push([column, value]);
      return eqCalls.length % 3 === 0 ? Promise.resolve(state.result) : chain;
    }),
  };
  const update = vi.fn(() => chain);
  const from = vi.fn(() => ({ update }));
  return { state, eqCalls, update, from };
});

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => ({ from: fake.from }),
}));

const row: OutboxRow = {
  id: "00000000-0000-0000-000c-000000000001",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_new_question",
  payload: {},
  attempts: 3,
  status: "sending",
};

describe("updateClaimed", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fake.eqCalls.length = 0;
    fake.update.mockClear();
    fake.from.mockClear();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("logs a lost lease with the outbox id when no row was updated", async () => {
    fake.state.result = { error: null, count: 0 };
    await expect(markSent(row, "re_123")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("lease lost");
    expect(warn.mock.calls[0]?.[0]).toContain(row.id);

    warn.mockClear();
    await expect(markFailed(row, "boom")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(
      `[outbox] markFailed updated no row, lease lost: outbox ${row.id}`,
    );
  });

  it("does not warn when the guarded update matched the row", async () => {
    fake.state.result = { error: null, count: 1 };
    await markSent(row, "re_123");
    expect(warn).not.toHaveBeenCalled();
  });

  it("throws on an update error", async () => {
    fake.state.result = { error: { message: "boom" }, count: null };
    await expect(markSent(row, "re_123")).rejects.toThrow("[outbox] markSent failed: boom");
    expect(warn).not.toHaveBeenCalled();
  });

  it("counts exactly and guards on id, status and attempts", async () => {
    fake.state.result = { error: null, count: 1 };
    await markSent(row, "re_123");
    expect(fake.from).toHaveBeenCalledWith("outbox");
    expect(fake.update).toHaveBeenCalledWith(expect.objectContaining({ status: "sent" }), {
      count: "exact",
    });
    expect(fake.eqCalls).toEqual([
      ["id", row.id],
      ["status", "sending"],
      ["attempts", row.attempts],
    ]);
  });
});
