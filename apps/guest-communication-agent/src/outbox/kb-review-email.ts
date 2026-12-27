import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { createAdminClient } from "@/lib/supabase";

// Knowledge base review (docs/design/multi-tenant.md D6, issue #279): every day the database finds
// the tenants with entries due for review and queues at most one outbox row per tenant and UTC month
// (private.queue_kb_review_emails); outbox-worker sends it. Service role for a count only.

interface KbReviewEmailResult {
  queued: number;
}

export async function queueKbReviewEmails({
  queue,
}: {
  queue: () => Promise<number>;
}): Promise<KbReviewEmailResult> {
  return { queued: await queue() };
}

export async function queueKbReviewEmailsRpc(): Promise<number> {
  const { data, error } = await createAdminClient().rpc("queue_kb_review_emails");
  if (error) {
    throw new Error(`[outbox] queue_kb_review_emails failed: ${error.message}`);
  }
  return (data as number | null) ?? 0;
}

// 08:00 UTC.
export const kbReviewEmailFunction = inngest.createFunction(
  {
    id: "kb-review-email",
    triggers: scheduledTriggers("kb-review-email", "0 8 * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: () => anyDue("kb_review_emails_due"),
      idle: { queued: 0 },
      work: () =>
        queueKbReviewEmails({
          queue: () => step.run("queue-emails", queueKbReviewEmailsRpc),
        }),
    }),
);
