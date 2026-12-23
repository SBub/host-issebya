import { failureOutcome } from "@/outbox/backoff";
import {
  type BookingConflictEmailContext,
  type BookingEmailContext,
  type BookingRefundEmailContext,
  type Email,
  type GuestAnswerContext,
  type HostIcalFeedFailingContext,
  type HostKbReviewContext,
  type HostPaymentCheckStuckContext,
  type HostRefundDisputedContext,
  type HostPayoutBlockedContext,
  type HostQuestionContext,
  type HostQuestionsWaitingContext,
  type HostQuotaContext,
  guestBookingCancelledEmail,
  guestBookingConfirmedEmail,
  guestBookingRefundedEmail,
  guestHostAnswerEmail,
  hostBookingConflictEmail,
  hostIcalFeedFailingEmail,
  hostKbReviewEmail,
  hostNewBookingEmail,
  hostNewQuestionEmail,
  hostPaymentCheckStuckEmail,
  hostRefundDisputedEmail,
  hostPayoutBlockedEmail,
  hostQuestionsWaitingEmail,
  hostQuotaWarningEmail,
} from "@/outbox/emails";
import type { OutboxRow } from "@/outbox/outbox-db";
import type { EmailProvider } from "@/outbox/providers";

export type OutboxOutcome = "sent" | "skipped" | "retry" | "failed";

export interface OutboxDeps {
  hostContext: (questionId: string) => Promise<HostQuestionContext | null>;
  guestContext: (messageId: string) => Promise<GuestAnswerContext | null>;
  quotaContext: (tenantId: string, periodStart: string) => Promise<HostQuotaContext | null>;
  icalFailingContext: (feedId: string) => Promise<HostIcalFeedFailingContext | null>;
  bookingContext: (bookingId: string) => Promise<BookingEmailContext | null>;
  bookingRefundContext: (bookingId: string) => Promise<BookingRefundEmailContext | null>;
  payoutBlockedContext: (tenantId: string) => Promise<HostPayoutBlockedContext | null>;
  paymentCheckStuckContext: (bookingId: string) => Promise<HostPaymentCheckStuckContext | null>;
  refundDisputedContext: (bookingId: string) => Promise<HostRefundDisputedContext | null>;
  questionsWaitingContext: (tenantId: string) => Promise<HostQuestionsWaitingContext | null>;
  kbReviewContext: (tenantId: string) => Promise<HostKbReviewContext | null>;
  bookingConflictContext: (ref: {
    bookingId: string;
    bookingConflictId: string | null;
    bookingEventId: number | null;
  }) => Promise<BookingConflictEmailContext | null>;
  provider: EmailProvider;
  webAppUrl: string;
  markSent: (row: OutboxRow, providerMessageId: string) => Promise<void>;
  markSkipped: (row: OutboxRow, reason: string) => Promise<void>;
  markRetry: (row: OutboxRow, retryInMinutes: number, error: string) => Promise<void>;
  markFailed: (row: OutboxRow, error: string) => Promise<void>;
}

type NoSend = { skip: string } | { fail: string };
type Plan = { email: Email } | NoSend;

function payloadId(row: OutboxRow, key: string): string | null {
  const value = row.payload?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function planHostNewQuestion(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const questionId = payloadId(row, "unanswered_question_id");
  if (!questionId) {
    return { fail: "payload has no unanswered_question_id" };
  }
  const ctx = await deps.hostContext(questionId);
  if (!ctx) {
    return { skip: "question_gone" };
  }
  if (ctx.questionStatus !== "open") {
    return { skip: "question_closed" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostNewQuestionEmail(ctx, deps.webAppUrl) };
}

async function planGuestHostAnswer(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const messageId = payloadId(row, "message_id");
  if (!messageId) {
    return { fail: "payload has no message_id" };
  }
  const ctx = await deps.guestContext(messageId);
  if (!ctx) {
    return { skip: "message_gone" };
  }
  if (ctx.readAt) {
    return { skip: "read" };
  }
  if (!ctx.recipient) {
    return { skip: "no_recipients" };
  }
  return { email: guestHostAnswerEmail({ ...ctx, recipient: ctx.recipient }, deps.webAppUrl) };
}

async function planHostQuotaWarning(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const tenantId = payloadId(row, "tenant_id");
  const periodStart = payloadId(row, "period_start");
  if (!tenantId || !periodStart) {
    return { fail: "payload has no tenant_id or period_start" };
  }
  const ctx = await deps.quotaContext(tenantId, periodStart);
  if (!ctx) {
    return { skip: "quota_gone" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostQuotaWarningEmail(ctx, deps.webAppUrl) };
}

async function planHostIcalFeedFailing(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const feedId = payloadId(row, "ical_feed_id");
  if (!feedId) {
    return { fail: "payload has no ical_feed_id" };
  }
  const ctx = await deps.icalFailingContext(feedId);
  if (!ctx) {
    return { skip: "feed_gone" };
  }
  // A degraded feed succeeds (no failures) yet still needs the email.
  if (ctx.consecutiveFailures === 0 && ctx.degradedSince === null) {
    return { skip: "recovered" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostIcalFeedFailingEmail(ctx, deps.webAppUrl) };
}

// The confirmed booking's context, or why no email goes out.
async function confirmedBooking(
  row: OutboxRow,
  deps: OutboxDeps,
): Promise<{ ctx: BookingEmailContext } | NoSend> {
  const bookingId = payloadId(row, "booking_id");
  if (!bookingId) {
    return { fail: "payload has no booking_id" };
  }
  const ctx = await deps.bookingContext(bookingId);
  if (!ctx) {
    return { skip: "booking_gone" };
  }
  if (ctx.bookingStatus !== "confirmed") {
    return { skip: "booking_not_confirmed" };
  }
  return { ctx };
}

async function planGuestBookingConfirmed(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const booking = await confirmedBooking(row, deps);
  if (!("ctx" in booking)) {
    return booking;
  }
  const { ctx } = booking;
  if (!ctx.guestEmail) {
    return { skip: "no_recipients" };
  }
  return {
    email: guestBookingConfirmedEmail({ ...ctx, guestEmail: ctx.guestEmail }, deps.webAppUrl),
  };
}

async function planHostNewBooking(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const booking = await confirmedBooking(row, deps);
  if (!("ctx" in booking)) {
    return booking;
  }
  if (booking.ctx.hostRecipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostNewBookingEmail(booking.ctx, deps.webAppUrl) };
}

// The refund email goes out only once the refund is recorded (payment refunded); the host cancel
// email goes out at once, whatever the payment status, so the guest learns of the cancel even when
// Stripe is down or the refund fails for good (issue #210).
async function planRefundEmail(
  row: OutboxRow,
  deps: OutboxDeps,
  build: typeof guestBookingRefundedEmail,
  waitForRefund: boolean,
): Promise<Plan> {
  const bookingId = payloadId(row, "booking_id");
  if (!bookingId) {
    return { fail: "payload has no booking_id" };
  }
  const ctx = await deps.bookingRefundContext(bookingId);
  if (!ctx) {
    return { skip: "booking_gone" };
  }
  if (waitForRefund && ctx.paymentStatus !== "refunded") {
    return { skip: "not_refunded" };
  }
  if (!ctx.guestEmail) {
    return { skip: "no_recipients" };
  }
  return { email: build({ ...ctx, guestEmail: ctx.guestEmail }, deps.webAppUrl) };
}

function eventId(row: OutboxRow): number | null {
  const value = row.payload?.booking_event_id;
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

async function planHostBookingConflict(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const bookingId = payloadId(row, "booking_id");
  const bookingConflictId = payloadId(row, "booking_conflict_id");
  const bookingEventId = eventId(row);
  if (!bookingId || (!bookingConflictId && bookingEventId === null)) {
    return { fail: "payload has no booking_id, booking_conflict_id or booking_event_id" };
  }
  const ctx = await deps.bookingConflictContext({ bookingId, bookingConflictId, bookingEventId });
  if (!ctx) {
    return { skip: "booking_gone" };
  }
  if (!ctx.conflictOpen) {
    return { skip: "conflict_resolved" };
  }
  if (ctx.booking.hostRecipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostBookingConflictEmail(ctx, deps.webAppUrl) };
}

async function planHostPayoutBlocked(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const tenantId = payloadId(row, "tenant_id");
  if (!tenantId) {
    return { fail: "payload has no tenant_id" };
  }
  const ctx = await deps.payoutBlockedContext(tenantId);
  if (!ctx) {
    return { skip: "tenant_gone" };
  }
  if (ctx.accountReady) {
    return { skip: "account_ready" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostPayoutBlockedEmail(ctx, deps.webAppUrl) };
}

async function planHostPaymentCheckStuck(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const bookingId = payloadId(row, "booking_id");
  if (!bookingId) {
    return { fail: "payload has no booking_id" };
  }
  const ctx = await deps.paymentCheckStuckContext(bookingId);
  if (!ctx) {
    return { skip: "booking_gone" };
  }
  if (!ctx.stillStuck) {
    return { skip: "resolved" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostPaymentCheckStuckEmail(ctx, deps.webAppUrl) };
}

async function planHostRefundDisputed(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const bookingId = payloadId(row, "booking_id");
  if (!bookingId) {
    return { fail: "payload has no booking_id" };
  }
  const ctx = await deps.refundDisputedContext(bookingId);
  if (!ctx) {
    return { skip: "booking_gone" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostRefundDisputedEmail(ctx, deps.webAppUrl) };
}

async function planHostQuestionsWaiting(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const tenantId = payloadId(row, "tenant_id");
  if (!tenantId) {
    return { fail: "payload has no tenant_id" };
  }
  const ctx = await deps.questionsWaitingContext(tenantId);
  if (!ctx) {
    return { skip: "tenant_gone" };
  }
  if (ctx.questions.length === 0) {
    return { skip: "no_open_questions" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostQuestionsWaitingEmail(ctx, deps.webAppUrl) };
}

async function planHostKbReview(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  const tenantId = payloadId(row, "tenant_id");
  if (!tenantId) {
    return { fail: "payload has no tenant_id" };
  }
  const ctx = await deps.kbReviewContext(tenantId);
  if (!ctx) {
    return { skip: "tenant_gone" };
  }
  if (ctx.dueCount === 0) {
    return { skip: "nothing_to_review" };
  }
  if (ctx.recipients.length === 0) {
    return { skip: "no_recipients" };
  }
  return { email: hostKbReviewEmail(ctx, deps.webAppUrl) };
}

function planFor(row: OutboxRow, deps: OutboxDeps): Promise<Plan> {
  switch (row.kind) {
    case "host_new_question":
      return planHostNewQuestion(row, deps);
    case "guest_host_answer":
      return planGuestHostAnswer(row, deps);
    case "host_quota_warning":
      return planHostQuotaWarning(row, deps);
    case "host_ical_feed_failing":
      return planHostIcalFeedFailing(row, deps);
    case "guest_booking_confirmed":
      return planGuestBookingConfirmed(row, deps);
    case "host_new_booking":
      return planHostNewBooking(row, deps);
    case "guest_booking_refunded":
      return planRefundEmail(row, deps, guestBookingRefundedEmail, true);
    case "guest_booking_cancelled":
      return planRefundEmail(row, deps, guestBookingCancelledEmail, false);
    case "host_booking_conflict":
      return planHostBookingConflict(row, deps);
    case "host_payout_blocked":
      return planHostPayoutBlocked(row, deps);
    case "host_payment_check_stuck":
      return planHostPaymentCheckStuck(row, deps);
    case "host_refund_disputed":
      return planHostRefundDisputed(row, deps);
    case "host_questions_waiting":
      return planHostQuestionsWaiting(row, deps);
    case "host_kb_review":
      return planHostKbReview(row, deps);
    default:
      return Promise.resolve({ fail: `unknown outbox kind: ${row.kind}` });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Context and provider errors are recorded on the row (retry or failed), never thrown. Errors of
// the mark* calls propagate so the Inngest step retries; the idempotency key (the row id) covers a
// second send.
export async function processOutboxRow(row: OutboxRow, deps: OutboxDeps): Promise<OutboxOutcome> {
  let result: { noSend: NoSend } | { providerMessageId: string } | { error: unknown };
  try {
    const plan = await planFor(row, deps);
    result =
      "email" in plan
        ? await deps.provider.send({ ...plan.email, idempotencyKey: row.id })
        : { noSend: plan };
  } catch (error) {
    result = { error };
  }

  if ("providerMessageId" in result) {
    await deps.markSent(row, result.providerMessageId);
    return "sent";
  }
  if ("noSend" in result) {
    if ("skip" in result.noSend) {
      await deps.markSkipped(row, result.noSend.skip);
      return "skipped";
    }
    await deps.markFailed(row, result.noSend.fail);
    return "failed";
  }
  const outcome = failureOutcome(row.attempts);
  if (outcome.status === "failed") {
    await deps.markFailed(row, errorMessage(result.error));
    return "failed";
  }
  await deps.markRetry(row, outcome.retryInMinutes, errorMessage(result.error));
  return "retry";
}

export async function processOutboxBatch(
  rows: OutboxRow[],
  runRow: (row: OutboxRow) => Promise<OutboxOutcome>,
): Promise<Record<OutboxOutcome, number>> {
  const counts: Record<OutboxOutcome, number> = { sent: 0, skipped: 0, retry: 0, failed: 0 };
  for (const row of rows) {
    counts[await runRow(row)] += 1;
  }
  return counts;
}
