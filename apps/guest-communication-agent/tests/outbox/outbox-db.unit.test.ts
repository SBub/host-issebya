import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bookingConflictEmailContext,
  hostQuestionEmailContext,
  markFailed,
  markSent,
  type OutboxRow,
  payoutBlockedEmailContext,
  kbReviewEmailContext,
  questionsWaitingEmailContext,
} from "@/outbox/outbox-db";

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
  const rpcResult: { data: unknown; error: { message: string } | null } = {
    data: null,
    error: null,
  };
  const rpc = vi.fn(async () => rpcResult);
  return { state, eqCalls, update, from, rpc, rpcResult };
});

vi.mock("@/lib/supabase", () => ({
  createAdminClient: () => ({ from: fake.from, rpc: fake.rpc }),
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

describe("payout blocked email context", () => {
  afterEach(() => {
    fake.rpcResult.data = null;
    fake.rpcResult.error = null;
  });

  it("maps the row of outbox_payout_blocked_email", async () => {
    fake.rpcResult.data = [
      {
        recipients: ["owner@test.local"],
        tenant_name: "Tenant A",
        account_ready: false,
        waiting_count: 2,
      },
    ];
    await expect(payoutBlockedEmailContext("tenant-a")).resolves.toEqual({
      recipients: ["owner@test.local"],
      tenantName: "Tenant A",
      accountReady: false,
      waitingCount: 2,
    });
    expect(fake.rpc).toHaveBeenCalledWith("outbox_payout_blocked_email", {
      tenant_id: "tenant-a",
    });
  });

  it("returns null for an unknown tenant", async () => {
    fake.rpcResult.data = [];
    await expect(payoutBlockedEmailContext("tenant-x")).resolves.toBeNull();
  });

  it("throws on a database error", async () => {
    fake.rpcResult.error = { message: "boom" };
    await expect(payoutBlockedEmailContext("tenant-a")).rejects.toThrow(
      "[outbox] outbox_payout_blocked_email failed: boom",
    );
  });
});

describe("host question email context", () => {
  afterEach(() => {
    fake.rpcResult.data = null;
  });

  it("keeps a null question for a direct item without a guest message", async () => {
    fake.rpcResult.data = [
      {
        recipients: ["owner@test.local"],
        tenant_name: "Tenant A",
        question: null,
        unit_name: "Unit A",
        question_status: "open",
        direct: true,
      },
    ];
    await expect(hostQuestionEmailContext("question-1")).resolves.toEqual({
      recipients: ["owner@test.local"],
      tenantName: "Tenant A",
      question: null,
      unitName: "Unit A",
      questionStatus: "open",
      direct: true,
    });
  });
});

describe("questions waiting email context", () => {
  afterEach(() => {
    fake.rpcResult.data = null;
    fake.rpcResult.error = null;
  });

  it("maps the row of outbox_questions_waiting_email", async () => {
    fake.rpcResult.data = [
      {
        recipients: ["owner@test.local"],
        guest_count: 2,
        questions: [
          {
            question: "New message from the guest",
            unit_name: "Unit A",
            created_at: "2026-12-14T10:00:00+00:00",
            conversation_id: "conversation-1",
            guest_message: "Is there a crib?",
          },
          {
            question: "A pool?",
            unit_name: null,
            created_at: "2026-12-14T11:00:00+00:00",
            conversation_id: "conversation-2",
            guest_message: null,
          },
        ],
      },
    ];
    await expect(questionsWaitingEmailContext("tenant-a")).resolves.toEqual({
      recipients: ["owner@test.local"],
      guestCount: 2,
      questions: [
        {
          question: "New message from the guest",
          unitName: "Unit A",
          createdAt: "2026-12-14T10:00:00+00:00",
          conversationId: "conversation-1",
          guestMessage: "Is there a crib?",
        },
        {
          question: "A pool?",
          unitName: null,
          createdAt: "2026-12-14T11:00:00+00:00",
          conversationId: "conversation-2",
          guestMessage: null,
        },
      ],
    });
    expect(fake.rpc).toHaveBeenCalledWith("outbox_questions_waiting_email", {
      tenant_id: "tenant-a",
    });
  });

  it("returns null for an unknown tenant", async () => {
    fake.rpcResult.data = [];
    await expect(questionsWaitingEmailContext("tenant-x")).resolves.toBeNull();
  });

  it("throws on a database error", async () => {
    fake.rpcResult.error = { message: "boom" };
    await expect(questionsWaitingEmailContext("tenant-a")).rejects.toThrow(
      "[outbox] outbox_questions_waiting_email failed: boom",
    );
  });
});

describe("knowledge base review email context", () => {
  afterEach(() => {
    fake.rpcResult.data = null;
    fake.rpcResult.error = null;
  });

  it("maps the row of outbox_kb_review_email", async () => {
    fake.rpcResult.data = [
      {
        recipients: ["owner@test.local"],
        due_count: 12,
        entries: [{ title: "Parking", property_name: "Sea House" }],
      },
    ];
    await expect(kbReviewEmailContext("tenant-a")).resolves.toEqual({
      recipients: ["owner@test.local"],
      dueCount: 12,
      entries: [{ title: "Parking", propertyName: "Sea House" }],
    });
    expect(fake.rpc).toHaveBeenCalledWith("outbox_kb_review_email", { tenant_id: "tenant-a" });
  });

  it("returns null for an unknown tenant", async () => {
    fake.rpcResult.data = [];
    await expect(kbReviewEmailContext("tenant-x")).resolves.toBeNull();
  });

  it("throws on a database error", async () => {
    fake.rpcResult.error = { message: "boom" };
    await expect(kbReviewEmailContext("tenant-a")).rejects.toThrow(
      "[outbox] outbox_kb_review_email failed: boom",
    );
  });
});

describe("booking conflict email context", () => {
  const bookingRow = {
    booking_status: "confirmed",
    guest_email: "guest@test.local",
    guest_name: "Guest X",
    host_recipients: ["owner@test.local"],
    tenant_name: "Tenant A",
    unit_name: "Unit A",
    property_address: null,
    start_date: "2027-01-05",
    end_date: "2027-01-07",
    check_in_time: null,
    check_out_time: null,
    guests_count: 2,
    total_cents: 20000,
    currency: "EUR",
    booking_path: "/trips/b1",
  };

  beforeEach(() => {
    fake.rpc.mockClear();
  });

  afterEach(() => {
    fake.rpc.mockReset();
    fake.rpc.mockImplementation(async () => fake.rpcResult);
  });

  it("combines outbox_booking_conflict_email with the booking email context", async () => {
    fake.rpc
      .mockResolvedValueOnce({
        data: [
          {
            booking_status: "confirmed",
            conflict_open: true,
            source: "airbnb",
            block_start: "2027-01-06",
            block_end: "2027-01-09",
            reason: null,
            late_hold: false,
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({ data: [bookingRow], error: null });
    const ctx = await bookingConflictEmailContext({
      bookingId: "b1",
      bookingConflictId: "c1",
      bookingEventId: null,
    });
    expect(fake.rpc).toHaveBeenNthCalledWith(1, "outbox_booking_conflict_email", {
      booking_id: "b1",
      booking_conflict_id: "c1",
      booking_event_id: null,
    });
    expect(fake.rpc).toHaveBeenNthCalledWith(2, "outbox_booking_email", { booking_id: "b1" });
    expect(ctx).toMatchObject({
      bookingId: "b1",
      conflictOpen: true,
      source: "airbnb",
      blockStart: "2027-01-06",
      blockEnd: "2027-01-09",
      reason: null,
      lateHold: false,
      booking: { unitName: "Unit A", guestName: "Guest X", hostRecipients: ["owner@test.local"] },
    });
  });

  it("returns null when the booking is gone", async () => {
    fake.rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(
      bookingConflictEmailContext({ bookingId: "bx", bookingConflictId: null, bookingEventId: 7 }),
    ).resolves.toBeNull();
    expect(fake.rpc).toHaveBeenCalledTimes(1);
  });

  it("throws on a database error", async () => {
    fake.rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await expect(
      bookingConflictEmailContext({
        bookingId: "b1",
        bookingConflictId: "c1",
        bookingEventId: null,
      }),
    ).rejects.toThrow("[outbox] outbox_booking_conflict_email failed: boom");
  });
});
