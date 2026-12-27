import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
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
  {
    id: "waiting-questions-reminder",
    triggers: scheduledTriggers("waiting-questions-reminder", "*/15 * * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: () => anyDue("waiting_question_reminders_due"),
      idle: { queued: 0 },
      work: () =>
        queueWaitingQuestionReminders({
          queue: () => step.run("queue-reminders", queueWaitingQuestionRemindersRpc),
        }),
    }),
);
