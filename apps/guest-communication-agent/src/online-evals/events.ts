import { z } from "zod";

export const ONLINE_EVAL_REPLY_SAMPLED_EVENT = "online-eval/reply.sampled";

export const JUDGES = ["groundedness", "escalation"] as const;

export type JudgeName = (typeof JUDGES)[number];

// One event per (reply, judge, judge version): a second sampler run before the score is saved
// sends the same id, and Inngest drops it.
export function onlineEvalEventId(messageId: string, judge: JudgeName, version: string): string {
  return `eval-${messageId}-${judge}-${version}`;
}

// z.guid(): any 8-4-4-4-12 hex id, as Postgres accepts (see tenant-agent/events.ts).
export const onlineEvalEventDataSchema = z.object({
  tenant_id: z.guid(),
  conversation_id: z.guid(),
  message_id: z.guid(),
  judge: z.enum(JUDGES),
  judge_version: z.string().min(1).max(100),
});

export type OnlineEvalEventData = z.infer<typeof onlineEvalEventDataSchema>;
