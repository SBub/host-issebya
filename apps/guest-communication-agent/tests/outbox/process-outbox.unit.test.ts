import { describe, expect, it, vi } from "vitest";
import type { GuestAnswerContext, HostQuestionContext } from "@/outbox/emails";
import type { OutboxRow } from "@/outbox/outbox-db";
import { type OutboxDeps, processOutboxBatch, processOutboxRow } from "@/outbox/process-outbox";

const hostRow: OutboxRow = {
  id: "00000000-0000-0000-000c-000000000001",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_new_question",
  payload: {
    unanswered_question_id: "00000000-0000-0000-0008-00000000000a",
    conversation_id: "00000000-0000-0000-0004-00000000000a",
  },
  attempts: 1,
  status: "sending",
};

const guestRow: OutboxRow = {
  id: "00000000-0000-0000-000c-000000000002",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "guest_host_answer",
  payload: {
    message_id: "00000000-0000-0000-0005-000000000a91",
    conversation_id: "00000000-0000-0000-0004-00000000000a",
  },
  attempts: 1,
  status: "sending",
};

const openQuestion: HostQuestionContext = {
  recipients: ["owner@test.local", "staff@test.local"],
  tenantName: "Tenant A",
  question: "Is there a crib?",
  unitName: "Unit A",
  questionStatus: "open",
};

const unreadAnswer: GuestAnswerContext = {
  recipient: "guest@test.local",
  hostName: "Tenant A",
  conversationId: "00000000-0000-0000-0004-00000000000a",
  unitId: "00000000-0000-0000-0002-00000000000a",
  unitName: "Unit A",
  readAt: null,
};

function fakeDeps(overrides: Partial<OutboxDeps> = {}) {
  const send = vi.fn(async () => ({ providerMessageId: "provider-1" }));
  const deps = {
    hostContext: vi.fn(async () => openQuestion),
    guestContext: vi.fn(async () => unreadAnswer),
    provider: { send },
    webAppUrl: "https://app.test",
    markSent: vi.fn(async () => undefined),
    markSkipped: vi.fn(async () => undefined),
    markRetry: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
    ...overrides,
  };
  return { deps, send: deps.provider.send as typeof send };
}

function throwingProvider() {
  return {
    send: vi.fn(async (): Promise<{ providerMessageId: string }> => {
      throw new Error("resend 503: unavailable");
    }),
  };
}

describe("processOutboxRow", () => {
  it("sends the host email once with the row id as idempotency key and marks it sent", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(hostRow, deps)).resolves.toBe("sent");
    expect(deps.hostContext).toHaveBeenCalledWith("00000000-0000-0000-0008-00000000000a");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: hostRow.id,
        to: ["owner@test.local", "staff@test.local"],
      }),
    );
    expect(deps.markSent).toHaveBeenCalledWith(hostRow, "provider-1");
  });

  it("sends the guest email to the guest", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(guestRow, deps)).resolves.toBe("sent");
    expect(deps.guestContext).toHaveBeenCalledWith("00000000-0000-0000-0005-000000000a91");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: guestRow.id, to: ["guest@test.local"] }),
    );
  });

  it.each([
    [1, 1],
    [2, 5],
    [3, 15],
    [4, 60],
  ])("retries a failed send on attempt %i after %i minutes", async (attempts, minutes) => {
    const { deps } = fakeDeps({ provider: throwingProvider() });
    const row = { ...hostRow, attempts };
    await expect(processOutboxRow(row, deps)).resolves.toBe("retry");
    expect(deps.markRetry).toHaveBeenCalledWith(row, minutes, "resend 503: unavailable");
    expect(deps.markSent).not.toHaveBeenCalled();
  });

  it("fails after 5 attempts", async () => {
    const { deps } = fakeDeps({ provider: throwingProvider() });
    const row = { ...hostRow, attempts: 5 };
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "resend 503: unavailable");
    expect(deps.markRetry).not.toHaveBeenCalled();
  });

  it("skips a guest answer that was already read", async () => {
    const { deps, send } = fakeDeps({
      guestContext: vi.fn(async () => ({ ...unreadAnswer, readAt: "2026-12-15T10:00:00Z" })),
    });
    await expect(processOutboxRow(guestRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(guestRow, "read");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a guest answer whose message is gone", async () => {
    const { deps, send } = fakeDeps({ guestContext: vi.fn(async () => null) });
    await expect(processOutboxRow(guestRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(guestRow, "message_gone");
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["question_gone", null],
    ["question_closed", { ...openQuestion, questionStatus: "answered" }],
    ["no_recipients", { ...openQuestion, recipients: [] }],
  ])("skips the host email: %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ hostContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(hostRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(hostRow, reason);
    expect(send).not.toHaveBeenCalled();
  });

  it("processes a row reclaimed after its lease like any other", async () => {
    const reclaimed = { ...hostRow, status: "sending", attempts: 2 };
    const { deps } = fakeDeps();
    await expect(processOutboxRow(reclaimed, deps)).resolves.toBe("sent");

    const failing = fakeDeps({ provider: throwingProvider() }).deps;
    await expect(processOutboxRow(reclaimed, failing)).resolves.toBe("retry");
    expect(failing.markRetry).toHaveBeenCalledWith(reclaimed, 5, "resend 503: unavailable");
  });

  it("treats a context read error like a send failure", async () => {
    const { deps, send } = fakeDeps({
      hostContext: vi.fn(async () => {
        throw new Error("[outbox] outbox_host_question_email failed: timeout");
      }),
    });
    await expect(processOutboxRow(hostRow, deps)).resolves.toBe("retry");
    expect(deps.markRetry).toHaveBeenCalledWith(
      hostRow,
      1,
      "[outbox] outbox_host_question_email failed: timeout",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("marks an unknown kind failed without retrying", async () => {
    const row = { ...hostRow, kind: "booking_confirmation" };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "unknown outbox kind: booking_confirmation");
    expect(deps.markRetry).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("lets an error of the outcome update propagate", async () => {
    const { deps } = fakeDeps({
      markSent: vi.fn(async () => {
        throw new Error("[outbox] markSent failed: timeout");
      }),
    });
    await expect(processOutboxRow(hostRow, deps)).rejects.toThrow("markSent failed");
    expect(deps.markRetry).not.toHaveBeenCalled();
  });
});

describe("processOutboxBatch", () => {
  it("runs each row through runRow and counts the outcomes", async () => {
    const outcomes = ["sent", "skipped", "sent", "retry"] as const;
    const rows = outcomes.map((_, index) => ({ ...hostRow, id: `row-${index}` }));
    const runRow = vi.fn(async (row: OutboxRow) => outcomes[Number(row.id.slice(4))]!);
    await expect(processOutboxBatch(rows, runRow)).resolves.toEqual({
      sent: 2,
      skipped: 1,
      retry: 1,
      failed: 0,
    });
    expect(runRow).toHaveBeenCalledTimes(4);
  });
});
