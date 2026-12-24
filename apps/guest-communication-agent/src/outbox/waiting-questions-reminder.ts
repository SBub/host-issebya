import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";

// Host reminders (docs/design/multi-tenant.md D6, D9): every 15 minutes the database decides which
// tenants with open questions are due a digest and queues at most one outbox row per tenant
// (private.queue_waiting_question_reminders holds the schedule); outbox-worker sends it. Service
// role for a count only.

interface WaitingQuestionsReminderResult {
  queued: number;
}

export async function queueWaitingQuestionReminders({
  queue,
}: {
  queue: () => Promise<number>;
}): Promise<WaitingQuestionsReminderResult> {
  return { queued: await queue() };
}

export async function queueWaitingQuestionRemindersRpc(): Promise<number> {
  const { data, error } = await createAdminClient().rpc("queue_waiting_question_reminders");
  if (error) {
    throw new Error(`[outbox] queue_waiting_question_reminders failed: ${error.message}`);
  }
  return (data as number | null) ?? 0;
}

export const waitingQuestionsReminderFunction = inngest.createFunction(
  { id: "waiting-questions-reminder", triggers: [{ cron: "*/15 * * * *" }] },
  async ({ step }) =>
    queueWaitingQuestionReminders({
      queue: () => step.run("queue-reminders", queueWaitingQuestionRemindersRpc),
    }),
);
