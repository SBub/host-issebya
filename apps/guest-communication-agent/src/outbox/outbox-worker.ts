import { inngest } from "@/lib/inngest";
import {
  bookingConflictEmailContext,
  bookingEmailContext,
  bookingRefundContext,
  claimOutbox,
  guestAnswerEmailContext,
  hostIcalFeedFailingEmailContext,
  hostQuestionEmailContext,
  hostQuotaEmailContext,
  kbReviewEmailContext,
  markFailed,
  markRetry,
  markSent,
  markSkipped,
  paymentCheckStuckEmailContext,
  payoutBlockedEmailContext,
  questionsWaitingEmailContext,
  refundDisputedEmailContext,
} from "@/outbox/outbox-db";
import { type OutboxDeps, processOutboxBatch, processOutboxRow } from "@/outbox/process-outbox";
import { emailProviderFromEnv, webAppUrlFromEnv } from "@/outbox/providers";

const OUTBOX_BATCH_SIZE = 20;

// Env is read per call, never at module top level, so next build passes without it.
function liveOutboxDeps(): OutboxDeps {
  return {
    hostContext: hostQuestionEmailContext,
    guestContext: guestAnswerEmailContext,
    quotaContext: hostQuotaEmailContext,
    icalFailingContext: hostIcalFeedFailingEmailContext,
    bookingContext: bookingEmailContext,
    bookingRefundContext,
    payoutBlockedContext: payoutBlockedEmailContext,
    paymentCheckStuckContext: paymentCheckStuckEmailContext,
    refundDisputedContext: refundDisputedEmailContext,
    questionsWaitingContext: questionsWaitingEmailContext,
    kbReviewContext: kbReviewEmailContext,
    bookingConflictContext: bookingConflictEmailContext,
    provider: emailProviderFromEnv(),
    webAppUrl: webAppUrlFromEnv(),
    markSent,
    markSkipped,
    markRetry,
    markFailed,
  };
}

// Rows claimed by a run that dies stay sending until their lease (locked_until) expires; a later
// run claims them again.
export const outboxWorkerFunction = inngest.createFunction(
  { id: "outbox-worker", triggers: [{ cron: "* * * * *" }] },
  async ({ step }) => {
    const rows = await step.run("claim", () => claimOutbox(OUTBOX_BATCH_SIZE));
    return processOutboxBatch(rows, (row) =>
      step.run(`send-${row.id}`, () => processOutboxRow(row, liveOutboxDeps())),
    );
  },
);
