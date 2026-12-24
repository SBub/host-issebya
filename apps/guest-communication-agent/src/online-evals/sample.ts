import { createHash } from "node:crypto";
import type { OnlineEvalConfig } from "@/online-evals/config";
import {
  JUDGES,
  type JudgeName,
  ONLINE_EVAL_REPLY_SAMPLED_EVENT,
  type OnlineEvalEventData,
  onlineEvalEventId,
} from "@/online-evals/events";

// The online eval sample plan: pure and deterministic, the same input always gives the same events.

// LANDMINE: private.eval_sample_bucket in supabase/migrations/*_online_evals.sql computes the same
// value (first 7 hex characters of the SHA-256 of the id, modulo 100); change both together.
export function sampleBucket(messageId: string): number {
  const hex = createHash("sha256").update(messageId.toLowerCase()).digest("hex").slice(0, 7);
  return Number.parseInt(hex, 16) % 100;
}

export function inSample(messageId: string, percent: number): boolean {
  return sampleBucket(messageId) < percent;
}

// A row of public.eval_reply_candidates.
export interface ReplyCandidate {
  tenant_id: string;
  conversation_id: string;
  message_id: string;
  created_at: string;
  missing_judges: string[];
}

// public.eval_budget_today.
export interface EvalBudget {
  spent_usd: number;
  scored_by_tenant: Record<string, number>;
}

export interface OnlineEvalEvent {
  id: string;
  name: typeof ONLINE_EVAL_REPLY_SAMPLED_EVENT;
  data: OnlineEvalEventData;
}

export interface SamplePlan {
  events: OnlineEvalEvent[];
  stopped: { tenant: string[]; usd: boolean };
}

export type JudgeVersions = Record<JudgeName, string>;

type PlanConfig = Pick<
  OnlineEvalConfig,
  "samplePercent" | "tenantDailyCap" | "dailyUsdCap" | "estCostPerJudgeUsd"
>;

function judgeEventBudget(budget: EvalBudget, config: PlanConfig): number {
  const left = config.dailyUsdCap - budget.spent_usd;
  if (left <= 0) {
    return 0;
  }
  if (config.estCostPerJudgeUsd <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  // The epsilon keeps 0.7 / 0.001 at 700, not 699.
  return Math.floor(left / config.estCostPerJudgeUsd + 1e-9);
}

function byAge(a: ReplyCandidate, b: ReplyCandidate): number {
  const time = Date.parse(a.created_at) - Date.parse(b.created_at);
  if (time !== 0) {
    return time;
  }
  return a.message_id < b.message_id ? -1 : a.message_id > b.message_id ? 1 : 0;
}

// Oldest first: per tenant at most tenantDailyCap - scored today replies, overall at most as many
// judge events as the rest of the daily USD cap pays for at the estimated cost per judge call.
export function planSample({
  candidates,
  budget,
  config,
  versions,
}: {
  candidates: ReplyCandidate[];
  budget: EvalBudget;
  config: PlanConfig;
  versions: JudgeVersions;
}): SamplePlan {
  const sampled = candidates
    .filter((candidate) => inSample(candidate.message_id, config.samplePercent))
    .sort(byAge);
  const maxEvents = judgeEventBudget(budget, config);
  const perTenant = new Map<string, number>();
  const stoppedTenants = new Set<string>();
  const events: OnlineEvalEvent[] = [];
  let usd = false;

  for (const candidate of sampled) {
    const judges = JUDGES.filter((judge) => candidate.missing_judges.includes(judge));
    if (judges.length === 0) {
      continue;
    }
    const tenant = candidate.tenant_id;
    const taken = perTenant.get(tenant) ?? 0;
    const scoredToday = budget.scored_by_tenant[tenant] ?? 0;
    if (scoredToday + taken >= config.tenantDailyCap) {
      stoppedTenants.add(tenant);
      continue;
    }
    if (events.length + judges.length > maxEvents) {
      usd = true;
      break;
    }
    perTenant.set(tenant, taken + 1);
    for (const judge of judges) {
      events.push({
        id: onlineEvalEventId(candidate.message_id, judge, versions[judge]),
        name: ONLINE_EVAL_REPLY_SAMPLED_EVENT,
        data: {
          tenant_id: tenant,
          conversation_id: candidate.conversation_id,
          message_id: candidate.message_id,
          judge,
          judge_version: versions[judge],
        },
      });
    }
  }

  return { events, stopped: { tenant: [...stoppedTenants].sort(), usd } };
}
