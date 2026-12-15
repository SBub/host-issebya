import { createAdminClient } from "@/lib/supabase";
import type { GuestAnswerContext, HostQuestionContext } from "@/outbox/emails";

// Service role (docs/design/multi-tenant.md D4): the outbox is a cross-tenant system job. Every
// call here touches the outbox row or one of the two email context functions, which return only
// what an email needs; all of them are executable by service_role alone.

type OutboxKind = "host_new_question" | "guest_host_answer";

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
          question: string;
          unit_name: string | null;
          question_status: string;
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
