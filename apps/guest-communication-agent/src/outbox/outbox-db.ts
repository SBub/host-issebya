import { createAdminClient } from "@/lib/supabase";
import type {
  BookingConflictEmailContext,
  BookingEmailContext,
  BookingRefundEmailContext,
  GuestAnswerContext,
  HostIcalFeedFailingContext,
  HostKbReviewContext,
  HostPaymentCheckStuckContext,
  HostPayoutBlockedContext,
  HostQuestionContext,
  HostQuestionsWaitingContext,
  HostQuotaContext,
  HostRefundDisputedContext,
} from "@/outbox/emails";

// Service role (docs/design/multi-tenant.md D4): the outbox is a cross-tenant system job. Every
// call here touches the outbox row or one of the email context functions, which return only
// what an email needs; all of them are executable by service_role alone.

type OutboxKind =
  | "host_new_question"
  | "guest_host_answer"
  | "host_quota_warning"
  | "host_ical_feed_failing"
  | "guest_booking_confirmed"
  | "host_new_booking"
  | "guest_booking_refunded"
  | "host_payout_blocked"
  | "host_booking_conflict"
  | "guest_booking_cancelled"
  | "host_payment_check_stuck"
  | "host_refund_disputed"
  | "host_questions_waiting"
  | "host_kb_review";

export interface OutboxRow {
  id: string;
  tenant_id: string;
  kind: OutboxKind | (string & {});
  payload: Record<string, unknown>;
  attempts: number;
  status: string;
}

const LAST_ERROR_MAX = 1000;

function truncateError(error: string): string {
  return error.slice(0, LAST_ERROR_MAX);
}

export async function claimOutbox(batchSize: number): Promise<OutboxRow[]> {
  const { data, error } = await createAdminClient().rpc("claim_outbox", { batch_size: batchSize });
  if (error) {
    throw new Error(`[outbox] claim_outbox failed: ${error.message}`);
  }
  return ((data ?? []) as OutboxRow[]).map((row) => ({
    id: row.id,
    tenant_id: row.tenant_id,
    kind: row.kind,
    payload: row.payload,
    attempts: row.attempts,
    status: row.status,
  }));
}

export async function hostQuestionEmailContext(
  questionId: string,
): Promise<HostQuestionContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_host_question_email", {
    question_id: questionId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_host_question_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          tenant_name: string;
          question: string | null;
          unit_name: string | null;
          question_status: string;
          direct: boolean;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipients: row.recipients ?? [],
    tenantName: row.tenant_name,
    question: row.question,
    unitName: row.unit_name,
    questionStatus: row.question_status,
    direct: row.direct,
  };
}

export async function guestAnswerEmailContext(
  messageId: string,
): Promise<GuestAnswerContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_guest_answer_email", {
    message_id: messageId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_guest_answer_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipient: string | null;
          host_name: string;
          conversation_id: string;
          unit_id: string | null;
          unit_name: string | null;
          read_at: string | null;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipient: row.recipient,
    hostName: row.host_name,
    conversationId: row.conversation_id,
    unitId: row.unit_id,
    unitName: row.unit_name,
    readAt: row.read_at,
  };
}

export async function hostQuotaEmailContext(
  tenantId: string,
  periodStart: string,
): Promise<HostQuotaContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_host_quota_email", {
    tenant_id: tenantId,
    period_start: periodStart,
  });
  if (error) {
    throw new Error(`[outbox] outbox_host_quota_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          tenant_name: string;
          used: number;
          included: number;
          overage_percent: number;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipients: row.recipients ?? [],
    tenantName: row.tenant_name,
    used: row.used,
    included: row.included,
    overagePercent: row.overage_percent,
  };
}

export async function hostIcalFeedFailingEmailContext(
  feedId: string,
): Promise<HostIcalFeedFailingContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_ical_feed_failing_email", {
    ical_feed_id: feedId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_ical_feed_failing_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          tenant_name: string;
          unit_id: string;
          unit_name: string;
          source: string;
          feed_host: string | null;
          last_error: string | null;
          failing_since: string;
          consecutive_failures: number;
          degraded_since: string | null;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipients: row.recipients ?? [],
    tenantName: row.tenant_name,
    unitId: row.unit_id,
    unitName: row.unit_name,
    source: row.source,
    feedHost: row.feed_host,
    lastError: row.last_error,
    failingSince: row.failing_since,
    consecutiveFailures: row.consecutive_failures,
    degradedSince: row.degraded_since,
  };
}

export async function bookingEmailContext(bookingId: string): Promise<BookingEmailContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_booking_email", {
    booking_id: bookingId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_booking_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          booking_status: string;
          guest_email: string | null;
          guest_name: string | null;
          host_recipients: string[] | null;
          tenant_name: string;
          unit_name: string;
          property_address: string | null;
          start_date: string;
          end_date: string;
          check_in_time: string | null;
          check_out_time: string | null;
          guests_count: number;
          total_cents: number;
          currency: string;
          booking_path: string;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    bookingStatus: row.booking_status,
    guestEmail: row.guest_email,
    guestName: row.guest_name,
    hostRecipients: row.host_recipients ?? [],
    tenantName: row.tenant_name,
    unitName: row.unit_name,
    propertyAddress: row.property_address,
    startDate: row.start_date,
    endDate: row.end_date,
    checkInTime: row.check_in_time,
    checkOutTime: row.check_out_time,
    guestsCount: row.guests_count,
    totalCents: row.total_cents,
    currency: row.currency,
    bookingPath: row.booking_path,
  };
}

export async function bookingRefundContext(
  bookingId: string,
): Promise<BookingRefundEmailContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_booking_refund_email", {
    booking_id: bookingId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_booking_refund_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          payment_status: string;
          guest_email: string | null;
          guest_name: string | null;
          unit_name: string;
          start_date: string;
          end_date: string;
          amount_cents: number;
          currency: string;
          stay_path: string;
          reason: string | null;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    paymentStatus: row.payment_status,
    guestEmail: row.guest_email,
    guestName: row.guest_name,
    unitName: row.unit_name,
    startDate: row.start_date,
    endDate: row.end_date,
    amountCents: row.amount_cents,
    currency: row.currency,
    stayPath: row.stay_path,
    reason: row.reason ?? null,
  };
}

// The conflict (booking_conflict_id) or payment conflict event (booking_event_id) of one booking,
// with the booking email context; null when the booking is gone.
export async function bookingConflictEmailContext(ref: {
  bookingId: string;
  bookingConflictId: string | null;
  bookingEventId: number | null;
}): Promise<BookingConflictEmailContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_booking_conflict_email", {
    booking_id: ref.bookingId,
    booking_conflict_id: ref.bookingConflictId,
    booking_event_id: ref.bookingEventId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_booking_conflict_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          booking_status: string;
          conflict_open: boolean | null;
          source: string | null;
          block_start: string | null;
          block_end: string | null;
          reason: string | null;
          late_hold: boolean | null;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  const booking = await bookingEmailContext(ref.bookingId);
  if (!booking) {
    return null;
  }
  return {
    bookingId: ref.bookingId,
    booking,
    conflictOpen: row.conflict_open === true,
    source: row.source,
    blockStart: row.block_start,
    blockEnd: row.block_end,
    reason: row.reason,
    lateHold: row.late_hold === true,
  };
}

export async function payoutBlockedEmailContext(
  tenantId: string,
): Promise<HostPayoutBlockedContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_payout_blocked_email", {
    tenant_id: tenantId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_payout_blocked_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          tenant_name: string;
          account_ready: boolean;
          waiting_count: number;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipients: row.recipients ?? [],
    tenantName: row.tenant_name,
    accountReady: row.account_ready,
    waitingCount: row.waiting_count,
  };
}

export async function paymentCheckStuckEmailContext(
  bookingId: string,
): Promise<HostPaymentCheckStuckContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_payment_check_stuck_email", {
    booking_id: bookingId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_payment_check_stuck_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          tenant_name: string;
          unit_name: string;
          start_date: string;
          end_date: string;
          still_stuck: boolean;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    bookingId,
    recipients: row.recipients ?? [],
    tenantName: row.tenant_name,
    unitName: row.unit_name,
    startDate: row.start_date,
    endDate: row.end_date,
    stillStuck: row.still_stuck === true,
  };
}

// Guarded by status and attempts: a worker whose lease expired and whose row was claimed again
// changes nothing. A lost lease is logged and otherwise ignored.
async function updateClaimed(
  row: OutboxRow,
  values: Record<string, unknown>,
  what: string,
): Promise<void> {
  const { error, count } = await createAdminClient()
    .from("outbox")
    .update(values, { count: "exact" })
    .eq("id", row.id)
    .eq("status", "sending")
    .eq("attempts", row.attempts);
  if (error) {
    throw new Error(`[outbox] ${what} failed: ${error.message}`);
  }
  if (count === 0) {
    console.warn(`[outbox] ${what} updated no row, lease lost: outbox ${row.id}`);
  }
}

export function markSent(row: OutboxRow, providerMessageId: string, now = new Date()) {
  return updateClaimed(
    row,
    {
      status: "sent",
      sent_at: now.toISOString(),
      provider_message_id: providerMessageId,
      locked_until: null,
      last_error: null,
    },
    "markSent",
  );
}

export function markSkipped(row: OutboxRow, reason: string) {
  return updateClaimed(
    row,
    { status: "skipped", locked_until: null, last_error: truncateError(reason) },
    "markSkipped",
  );
}

export function markRetry(row: OutboxRow, retryInMinutes: number, error: string, now = new Date()) {
  return updateClaimed(
    row,
    {
      status: "pending",
      send_after: new Date(now.getTime() + retryInMinutes * 60_000).toISOString(),
      locked_until: null,
      last_error: truncateError(error),
    },
    "markRetry",
  );
}

export function markFailed(row: OutboxRow, error: string) {
  return updateClaimed(
    row,
    { status: "failed", locked_until: null, last_error: truncateError(error) },
    "markFailed",
  );
}

export async function refundDisputedEmailContext(
  bookingId: string,
): Promise<HostRefundDisputedContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_refund_disputed_email", {
    booking_id: bookingId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_refund_disputed_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          tenant_name: string;
          unit_name: string;
          start_date: string;
          end_date: string;
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    bookingId,
    recipients: row.recipients ?? [],
    tenantName: row.tenant_name,
    unitName: row.unit_name,
    startDate: row.start_date,
    endDate: row.end_date,
  };
}

export async function questionsWaitingEmailContext(
  tenantId: string,
): Promise<HostQuestionsWaitingContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_questions_waiting_email", {
    tenant_id: tenantId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_questions_waiting_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          guest_count: number;
          questions: {
            question: string;
            unit_name: string | null;
            created_at: string;
            conversation_id: string;
            guest_message: string | null;
          }[];
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipients: row.recipients ?? [],
    guestCount: row.guest_count,
    questions: row.questions.map((item) => ({
      question: item.question,
      unitName: item.unit_name,
      createdAt: item.created_at,
      conversationId: item.conversation_id,
      guestMessage: item.guest_message,
    })),
  };
}

export async function kbReviewEmailContext(tenantId: string): Promise<HostKbReviewContext | null> {
  const { data, error } = await createAdminClient().rpc("outbox_kb_review_email", {
    tenant_id: tenantId,
  });
  if (error) {
    throw new Error(`[outbox] outbox_kb_review_email failed: ${error.message}`);
  }
  const row = (
    data as
      | {
          recipients: string[] | null;
          due_count: number;
          entries: { title: string; property_name: string }[];
        }[]
      | null
  )?.[0];
  if (!row) {
    return null;
  }
  return {
    recipients: row.recipients ?? [],
    dueCount: row.due_count,
    entries: row.entries.map((entry) => ({
      title: entry.title,
      propertyName: entry.property_name,
    })),
  };
}
