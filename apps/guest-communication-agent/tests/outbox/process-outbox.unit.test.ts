import { describe, expect, it, vi } from "vitest";
import type {
  BookingConflictEmailContext,
  BookingEmailContext,
  BookingRefundEmailContext,
  GuestAnswerContext,
  HostIcalFeedFailingContext,
  HostKbReviewContext,
  HostPaymentCheckStuckContext,
  HostRefundDisputedContext,
  HostPayoutBlockedContext,
  HostQuestionContext,
  HostQuestionsWaitingContext,
  HostQuotaContext,
} from "@/outbox/emails";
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
  direct: false,
};

const unreadAnswer: GuestAnswerContext = {
  recipient: "guest@test.local",
  hostName: "Tenant A",
  conversationId: "00000000-0000-0000-0004-00000000000a",
  unitId: "00000000-0000-0000-0002-00000000000a",
  unitName: "Unit A",
  readAt: null,
};

const quotaRow: OutboxRow = {
  id: "00000000-0000-0000-000c-000000000003",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_quota_warning",
  payload: { tenant_id: "00000000-0000-0000-0000-00000000000a", period_start: "2026-12-01" },
  attempts: 1,
  status: "sending",
};

const quotaWarning: HostQuotaContext = {
  recipients: ["owner@test.local"],
  tenantName: "Tenant A",
  used: 400,
  included: 500,
  overagePercent: 10,
};

const icalRow: OutboxRow = {
  id: "00000000-0000-0000-000c-000000000004",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_ical_feed_failing",
  payload: { ical_feed_id: "00000000-0000-0000-0009-00000000000a" },
  attempts: 1,
  status: "sending",
};

const failingFeed: HostIcalFeedFailingContext = {
  recipients: ["owner@test.local"],
  tenantName: "Tenant A",
  unitId: "00000000-0000-0000-0002-00000000000a",
  unitName: "Unit A",
  source: "airbnb",
  feedHost: "www.airbnb.com",
  lastError: "The calendar answered with HTTP 500.",
  failingSince: "2026-12-14T10:00:00Z",
  consecutiveFailures: 7,
  degradedSince: null,
};

const confirmedBooking: BookingEmailContext = {
  bookingStatus: "confirmed",
  guestEmail: "guest@test.local",
  guestName: "Guest X",
  hostRecipients: ["owner@test.local", "staff@test.local"],
  tenantName: "Tenant A",
  unitName: "Unit A",
  propertyAddress: "Rua A 1, Lisbon",
  startDate: "2027-01-05",
  endDate: "2027-01-07",
  checkInTime: "15:00:00",
  checkOutTime: "11:00:00",
  guestsCount: 2,
  totalCents: 40002,
  currency: "EUR",
  bookingPath: "/trips/00000000-0000-0000-000b-0000000000b1",
};

const refundedBooking: BookingRefundEmailContext = {
  paymentStatus: "refunded",
  guestEmail: "guest@test.local",
  guestName: "Guest X",
  unitName: "Unit A",
  startDate: "2027-01-05",
  endDate: "2027-01-07",
  amountCents: 40002,
  currency: "EUR",
  stayPath: "/stay/00000000-0000-0000-0002-00000000000a",
  reason: "nights_taken",
};

const refundRow: OutboxRow = {
  id: "00000000-0000-0000-000c-0000000000b3",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "guest_booking_refunded",
  payload: { booking_id: "00000000-0000-0000-000b-0000000000b1" },
  attempts: 1,
  status: "sending",
};

const payoutBlocked: HostPayoutBlockedContext = {
  recipients: ["owner@test.local"],
  tenantName: "Tenant A",
  accountReady: false,
  waitingCount: 2,
};

const payoutRow: OutboxRow = {
  id: "00000000-0000-0000-000c-0000000000c1",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_payout_blocked",
  payload: { tenant_id: "00000000-0000-0000-0000-00000000000a" },
  attempts: 1,
  status: "sending",
};

const paymentStuck: HostPaymentCheckStuckContext = {
  bookingId: "00000000-0000-0000-000b-0000000000b1",
  recipients: ["owner@test.local"],
  tenantName: "Tenant A",
  unitName: "Sea View",
  startDate: "2027-01-05",
  endDate: "2027-01-08",
  stillStuck: true,
};

const stuckRow: OutboxRow = {
  id: "00000000-0000-0000-000c-0000000000e1",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_payment_check_stuck",
  payload: {
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    booking_id: "00000000-0000-0000-000b-0000000000b1",
  },
  attempts: 1,
  status: "sending",
};

const refundDisputed: HostRefundDisputedContext = {
  bookingId: "00000000-0000-0000-000b-0000000000b1",
  recipients: ["owner@test.local"],
  tenantName: "Tenant A",
  unitName: "Sea View",
  startDate: "2027-01-05",
  endDate: "2027-01-08",
};

const disputedRow: OutboxRow = {
  ...stuckRow,
  id: "00000000-0000-0000-000c-0000000000e2",
  kind: "host_refund_disputed",
};

const questionsWaiting: HostQuestionsWaitingContext = {
  recipients: ["owner@test.local", "staff@test.local"],
  guestCount: 1,
  questions: [
    {
      question: "Is there a crib?",
      unitName: "Unit A",
      createdAt: "2026-12-14T10:00:00Z",
      conversationId: "00000000-0000-0000-0004-00000000000a",
      guestMessage: null,
    },
  ],
};

const waitingRow: OutboxRow = {
  id: "00000000-0000-0000-000c-0000000000f1",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_questions_waiting",
  payload: { tenant_id: "00000000-0000-0000-0000-00000000000a" },
  attempts: 1,
  status: "sending",
};

const kbReview: HostKbReviewContext = {
  recipients: ["owner@test.local", "staff@test.local"],
  dueCount: 1,
  entries: [{ title: "Parking", propertyName: "Sea House" }],
};

const kbReviewRow: OutboxRow = {
  id: "00000000-0000-0000-000c-0000000000f2",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_kb_review",
  payload: { tenant_id: "00000000-0000-0000-0000-00000000000a" },
  attempts: 1,
  status: "sending",
};

const icalConflict: BookingConflictEmailContext = {
  bookingId: "00000000-0000-0000-000b-0000000000b1",
  booking: confirmedBooking,
  conflictOpen: true,
  source: "airbnb",
  blockStart: "2027-01-06",
  blockEnd: "2027-01-09",
  reason: null,
  lateHold: false,
};

const conflictRow: OutboxRow = {
  id: "00000000-0000-0000-000c-0000000000d1",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  kind: "host_booking_conflict",
  payload: {
    booking_id: "00000000-0000-0000-000b-0000000000b1",
    booking_conflict_id: "00000000-0000-0000-000f-0000000000f1",
  },
  attempts: 1,
  status: "sending",
};

function bookingRow(kind: "guest_booking_confirmed" | "host_new_booking"): OutboxRow {
  return {
    id: `00000000-0000-0000-000c-0000000000${kind === "host_new_booking" ? "b2" : "b1"}`,
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    kind,
    payload: { booking_id: "00000000-0000-0000-000b-0000000000b1" },
    attempts: 1,
    status: "sending",
  };
}

function fakeDeps(overrides: Partial<OutboxDeps> = {}) {
  const send = vi.fn(async () => ({ providerMessageId: "provider-1" }));
  const deps = {
    hostContext: vi.fn(async () => openQuestion),
    guestContext: vi.fn(async () => unreadAnswer),
    quotaContext: vi.fn(async (): Promise<HostQuotaContext | null> => quotaWarning),
    icalFailingContext: vi.fn(async (): Promise<HostIcalFeedFailingContext | null> => failingFeed),
    bookingContext: vi.fn(async (): Promise<BookingEmailContext | null> => confirmedBooking),
    bookingRefundContext: vi.fn(
      async (): Promise<BookingRefundEmailContext | null> => refundedBooking,
    ),
    payoutBlockedContext: vi.fn(
      async (): Promise<HostPayoutBlockedContext | null> => payoutBlocked,
    ),
    paymentCheckStuckContext: vi.fn(
      async (): Promise<HostPaymentCheckStuckContext | null> => paymentStuck,
    ),
    refundDisputedContext: vi.fn(
      async (): Promise<HostRefundDisputedContext | null> => refundDisputed,
    ),
    questionsWaitingContext: vi.fn(
      async (): Promise<HostQuestionsWaitingContext | null> => questionsWaiting,
    ),
    kbReviewContext: vi.fn(async (): Promise<HostKbReviewContext | null> => kbReview),
    bookingConflictContext: vi.fn(
      async (): Promise<BookingConflictEmailContext | null> => icalConflict,
    ),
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
  it("sends the quota warning to the members of the tenant", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(quotaRow, deps)).resolves.toBe("sent");
    expect(deps.quotaContext).toHaveBeenCalledWith(
      "00000000-0000-0000-0000-00000000000a",
      "2026-12-01",
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: quotaRow.id, to: ["owner@test.local"] }),
    );
    expect(deps.markSent).toHaveBeenCalledWith(quotaRow, "provider-1");
  });

  it.each([
    ["quota_gone", null],
    ["no_recipients", { ...quotaWarning, recipients: [] }],
  ])("skips the quota warning: %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ quotaContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(quotaRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(quotaRow, reason);
    expect(send).not.toHaveBeenCalled();
  });

  it("fails a quota warning without a period in its payload", async () => {
    const { deps, send } = fakeDeps();
    const row = { ...quotaRow, payload: { tenant_id: quotaRow.tenant_id } };
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no tenant_id or period_start");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the waiting questions digest to every member", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(waitingRow, deps)).resolves.toBe("sent");
    expect(deps.questionsWaitingContext).toHaveBeenCalledWith(waitingRow.tenant_id);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: waitingRow.id,
        to: ["owner@test.local", "staff@test.local"],
        subject: "A guest is waiting for your answer",
      }),
    );
    expect(deps.markSent).toHaveBeenCalledWith(waitingRow, "provider-1");
  });

  it.each([
    ["tenant_gone", null],
    // Nothing open wins over a tenant without a member email.
    ["no_open_questions", { recipients: [], guestCount: 0, questions: [] }],
    ["no_recipients", { ...questionsWaiting, recipients: [] }],
  ])("skips the waiting questions digest: %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ questionsWaitingContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(waitingRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(waitingRow, reason);
    expect(send).not.toHaveBeenCalled();
  });

  it("fails a waiting questions digest without a tenant in its payload", async () => {
    const { deps, send } = fakeDeps();
    const row = { ...waitingRow, payload: {} };
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no tenant_id");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the knowledge base review to every member", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(kbReviewRow, deps)).resolves.toBe("sent");
    expect(deps.kbReviewContext).toHaveBeenCalledWith(kbReviewRow.tenant_id);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: kbReviewRow.id,
        to: ["owner@test.local", "staff@test.local"],
        subject: "1 knowledge base entry to review",
      }),
    );
    expect(deps.markSent).toHaveBeenCalledWith(kbReviewRow, "provider-1");
  });

  it.each([
    ["tenant_gone", null],
    // Nothing due wins over a tenant without a member email.
    ["nothing_to_review", { recipients: [], dueCount: 0, entries: [] }],
    ["no_recipients", { ...kbReview, recipients: [] }],
  ])("skips the knowledge base review: %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ kbReviewContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(kbReviewRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(kbReviewRow, reason);
    expect(send).not.toHaveBeenCalled();
  });

  it("fails a knowledge base review without a tenant in its payload", async () => {
    const { deps, send } = fakeDeps();
    const row = { ...kbReviewRow, payload: {} };
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no tenant_id");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the failing calendar email to the owners", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(icalRow, deps)).resolves.toBe("sent");
    expect(deps.icalFailingContext).toHaveBeenCalledWith("00000000-0000-0000-0009-00000000000a");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: icalRow.id, to: ["owner@test.local"] }),
    );
    expect(deps.markSent).toHaveBeenCalledWith(icalRow, "provider-1");
  });

  it("sends the email for a degraded feed without failures", async () => {
    const { deps, send } = fakeDeps({
      icalFailingContext: vi.fn(async () => ({
        ...failingFeed,
        consecutiveFailures: 0,
        degradedSince: "2026-12-14T10:00:00Z",
      })),
    });
    await expect(processOutboxRow(icalRow, deps)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Some events in a calendar for Unit A could not be read for 24 hours",
      }),
    );
  });

  it.each([
    ["feed_gone", null],
    ["recovered", { ...failingFeed, consecutiveFailures: 0 }],
    ["no_recipients", { ...failingFeed, recipients: [] }],
  ])("skips the failing calendar email: %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ icalFailingContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(icalRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(icalRow, reason);
    expect(send).not.toHaveBeenCalled();
  });

  it("fails a failing calendar email without a feed id", async () => {
    const { deps, send } = fakeDeps();
    const row = { ...icalRow, payload: {} };
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no ical_feed_id");
    expect(send).not.toHaveBeenCalled();
  });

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

describe.each([
  ["guest_booking_confirmed", ["guest@test.local"], "Your stay at Unit A is confirmed"],
  [
    "host_new_booking",
    ["owner@test.local", "staff@test.local"],
    "New booking: Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027",
  ],
] as const)("processOutboxRow %s", (kind, recipients, subject) => {
  it("sends the email to its recipients", async () => {
    const row = bookingRow(kind);
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("sent");
    expect(deps.bookingContext).toHaveBeenCalledWith("00000000-0000-0000-000b-0000000000b1");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: row.id, to: recipients, subject }),
    );
    expect(deps.markSent).toHaveBeenCalledWith(row, "provider-1");
  });

  it("skips a booking that is gone", async () => {
    const row = bookingRow(kind);
    const { deps, send } = fakeDeps({ bookingContext: vi.fn(async () => null) });
    await expect(processOutboxRow(row, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(row, "booking_gone");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a booking that is no longer confirmed", async () => {
    const row = bookingRow(kind);
    const { deps, send } = fakeDeps({
      bookingContext: vi.fn(async () => ({ ...confirmedBooking, bookingStatus: "cancelled" })),
    });
    await expect(processOutboxRow(row, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(row, "booking_not_confirmed");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips without a recipient", async () => {
    const row = bookingRow(kind);
    const { deps, send } = fakeDeps({
      bookingContext: vi.fn(async () => ({
        ...confirmedBooking,
        guestEmail: null,
        hostRecipients: [],
      })),
    });
    await expect(processOutboxRow(row, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(row, "no_recipients");
    expect(send).not.toHaveBeenCalled();
  });

  it("fails a payload without booking_id", async () => {
    const row = { ...bookingRow(kind), payload: {} };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no booking_id");
    expect(deps.bookingContext).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("processOutboxRow guest_booking_refunded", () => {
  it("sends the refund email to the guest once refunded", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(refundRow, deps)).resolves.toBe("sent");
    expect(deps.bookingRefundContext).toHaveBeenCalledWith("00000000-0000-0000-000b-0000000000b1");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["guest@test.local"],
        subject: "Your booking for Unit A could not be kept",
        idempotencyKey: refundRow.id,
      }),
    );
  });

  it("fails a payload without booking_id", async () => {
    const row = { ...refundRow, payload: {} };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no booking_id");
    expect(deps.bookingRefundContext).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a booking that is gone", async () => {
    const { deps, send } = fakeDeps({ bookingRefundContext: vi.fn(async () => null) });
    await expect(processOutboxRow(refundRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(refundRow, "booking_gone");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a payment that is not refunded yet", async () => {
    const { deps, send } = fakeDeps({
      bookingRefundContext: vi.fn(async () => ({
        ...refundedBooking,
        paymentStatus: "refund_pending",
      })),
    });
    await expect(processOutboxRow(refundRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(refundRow, "not_refunded");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a guest without an email", async () => {
    const { deps, send } = fakeDeps({
      bookingRefundContext: vi.fn(async () => ({ ...refundedBooking, guestEmail: null })),
    });
    await expect(processOutboxRow(refundRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(refundRow, "no_recipients");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("processOutboxRow guest_booking_cancelled", () => {
  const cancelledRow: OutboxRow = { ...refundRow, kind: "guest_booking_cancelled" };

  it("sends the cancellation email to the guest once refunded", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(cancelledRow, deps)).resolves.toBe("sent");
    expect(deps.bookingRefundContext).toHaveBeenCalledWith("00000000-0000-0000-000b-0000000000b1");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["guest@test.local"],
        subject: "Your stay at Unit A was cancelled",
        idempotencyKey: cancelledRow.id,
      }),
    );
  });

  it("sends at cancel time while the refund is still pending (issue #210)", async () => {
    const { deps, send } = fakeDeps({
      bookingRefundContext: vi.fn(async () => ({
        ...refundedBooking,
        paymentStatus: "refund_pending",
      })),
    });
    await expect(processOutboxRow(cancelledRow, deps)).resolves.toBe("sent");
    expect(deps.markSkipped).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("is on its way") }),
    );
    expect(send).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("has been refunded") }),
    );
  });

  it("skips a booking that is gone", async () => {
    const { deps, send } = fakeDeps({ bookingRefundContext: vi.fn(async () => null) });
    await expect(processOutboxRow(cancelledRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(cancelledRow, "booking_gone");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a guest without an email", async () => {
    const { deps, send } = fakeDeps({
      bookingRefundContext: vi.fn(async () => ({ ...refundedBooking, guestEmail: null })),
    });
    await expect(processOutboxRow(cancelledRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(cancelledRow, "no_recipients");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("processOutboxRow host_booking_conflict", () => {
  it("sends the iCal conflict email to every member", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(conflictRow, deps)).resolves.toBe("sent");
    expect(deps.bookingConflictContext).toHaveBeenCalledWith({
      bookingId: "00000000-0000-0000-000b-0000000000b1",
      bookingConflictId: "00000000-0000-0000-000f-0000000000f1",
      bookingEventId: null,
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["owner@test.local", "staff@test.local"],
        subject: "Possible double booking at Unit A",
        idempotencyKey: conflictRow.id,
      }),
    );
  });

  it("reads a payment conflict by its event id", async () => {
    const row = {
      ...conflictRow,
      payload: { booking_id: "00000000-0000-0000-000b-0000000000b1", booking_event_id: 42 },
    };
    const { deps } = fakeDeps({
      bookingConflictContext: vi.fn(async () => ({
        ...icalConflict,
        source: null,
        blockStart: null,
        blockEnd: null,
        reason: "payment_mismatch",
      })),
    });
    await expect(processOutboxRow(row, deps)).resolves.toBe("sent");
    expect(deps.bookingConflictContext).toHaveBeenCalledWith({
      bookingId: "00000000-0000-0000-000b-0000000000b1",
      bookingConflictId: null,
      bookingEventId: 42,
    });
  });

  it("skips a conflict resolved before the email went out", async () => {
    const { deps, send } = fakeDeps({
      bookingConflictContext: vi.fn(async () => ({ ...icalConflict, conflictOpen: false })),
    });
    await expect(processOutboxRow(conflictRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(conflictRow, "conflict_resolved");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a booking that is gone", async () => {
    const { deps, send } = fakeDeps({ bookingConflictContext: vi.fn(async () => null) });
    await expect(processOutboxRow(conflictRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(conflictRow, "booking_gone");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips without a member email", async () => {
    const { deps, send } = fakeDeps({
      bookingConflictContext: vi.fn(async () => ({
        ...icalConflict,
        booking: { ...confirmedBooking, hostRecipients: [] },
      })),
    });
    await expect(processOutboxRow(conflictRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(conflictRow, "no_recipients");
    expect(send).not.toHaveBeenCalled();
  });

  it("fails a payload without a conflict or event id", async () => {
    const row = { ...conflictRow, payload: { booking_id: "00000000-0000-0000-000b-0000000000b1" } };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.bookingConflictContext).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("processOutboxRow host_payout_blocked", () => {
  it("sends the Stripe setup email to the owners", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(payoutRow, deps)).resolves.toBe("sent");
    expect(deps.payoutBlockedContext).toHaveBeenCalledWith("00000000-0000-0000-0000-00000000000a");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["owner@test.local"],
        subject: "Finish your Stripe setup to receive payouts",
        idempotencyKey: payoutRow.id,
      }),
    );
  });

  it("fails a payload without tenant_id", async () => {
    const row = { ...payoutRow, payload: {} };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no tenant_id");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a tenant that is gone", async () => {
    const { deps, send } = fakeDeps({ payoutBlockedContext: vi.fn(async () => null) });
    await expect(processOutboxRow(payoutRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(payoutRow, "tenant_gone");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips once the account is ready", async () => {
    const { deps, send } = fakeDeps({
      payoutBlockedContext: vi.fn(async () => ({ ...payoutBlocked, accountReady: true })),
    });
    await expect(processOutboxRow(payoutRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(payoutRow, "account_ready");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips a tenant without owner emails", async () => {
    const { deps, send } = fakeDeps({
      payoutBlockedContext: vi.fn(async () => ({ ...payoutBlocked, recipients: [] })),
    });
    await expect(processOutboxRow(payoutRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(payoutRow, "no_recipients");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("processOutboxRow host_payment_check_stuck", () => {
  it("sends the stuck payment email to the owners with the stay and a booking link", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(stuckRow, deps)).resolves.toBe("sent");
    expect(deps.paymentCheckStuckContext).toHaveBeenCalledWith(
      "00000000-0000-0000-000b-0000000000b1",
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["owner@test.local"],
        subject: "A payment could not be checked",
        idempotencyKey: stuckRow.id,
      }),
    );
    const email = JSON.stringify(send.mock.calls);
    expect(email).toContain("Sea View");
    expect(email).toContain("Nothing was released or refunded automatically");
    expect(email).toContain(
      "https://app.test/dashboard/bookings/00000000-0000-0000-000b-0000000000b1",
    );
    expect(email).not.toMatch(/\b(cs|pi|ch|acct)_/);
  });

  it("fails a payload without booking_id", async () => {
    const row = { ...stuckRow, payload: { tenant_id: stuckRow.tenant_id } };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no booking_id");
    expect(send).not.toHaveBeenCalled();
  });

  it.each<[string, HostPaymentCheckStuckContext | null]>([
    ["booking_gone", null],
    ["resolved", { ...paymentStuck, stillStuck: false }],
    ["no_recipients", { ...paymentStuck, recipients: [] }],
  ])("skips with %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ paymentCheckStuckContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(stuckRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(stuckRow, reason);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("processOutboxRow host_refund_disputed", () => {
  it("sends the disputed payment email to the owners with the stay and a booking link", async () => {
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(disputedRow, deps)).resolves.toBe("sent");
    expect(deps.refundDisputedContext).toHaveBeenCalledWith("00000000-0000-0000-000b-0000000000b1");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["owner@test.local"],
        subject: "A booking's payment is disputed",
        idempotencyKey: disputedRow.id,
      }),
    );
    const [[sent]] = send.mock.calls as unknown as [[{ text: string }]];
    expect(sent.text).toContain(
      "Sea View, Tue, 5 Jan 2027 to Fri, 8 Jan 2027: This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard.",
    );
    expect(sent.text).toContain(
      "https://app.test/dashboard/bookings/00000000-0000-0000-000b-0000000000b1",
    );
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/\b(cs|pi|ch|re|acct)_/);
  });

  it("fails a payload without booking_id", async () => {
    const row = { ...disputedRow, payload: { tenant_id: disputedRow.tenant_id } };
    const { deps, send } = fakeDeps();
    await expect(processOutboxRow(row, deps)).resolves.toBe("failed");
    expect(deps.markFailed).toHaveBeenCalledWith(row, "payload has no booking_id");
    expect(send).not.toHaveBeenCalled();
  });

  it.each<[string, HostRefundDisputedContext | null]>([
    ["booking_gone", null],
    ["no_recipients", { ...refundDisputed, recipients: [] }],
  ])("skips with %s", async (reason, ctx) => {
    const { deps, send } = fakeDeps({ refundDisputedContext: vi.fn(async () => ctx) });
    await expect(processOutboxRow(disputedRow, deps)).resolves.toBe("skipped");
    expect(deps.markSkipped).toHaveBeenCalledWith(disputedRow, reason);
    expect(send).not.toHaveBeenCalled();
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
