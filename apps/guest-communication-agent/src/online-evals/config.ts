import { z } from "zod";
import { DEFAULT_JUDGE_MODEL } from "@/judges/groundedness";

// Online eval settings from the environment. An invalid value logs a warning and falls back to its
// default: the hourly cron never fails on configuration.

export interface OnlineEvalConfig {
  samplePercent: number;
  tenantDailyCap: number;
  dailyUsdCap: number;
  judgeModel: string;
  estCostPerJudgeUsd: number;
  reportMinGroundedness: number;
  reportMinScored: number;
}

type Env = Record<string, string | undefined>;

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const amount = z.coerce.number().finite().min(0);

function read<T>(env: Env, name: string, schema: z.ZodType<T>, fallback: T): T {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = schema.safeParse(raw.trim());
  if (!parsed.success) {
    console.warn(`[online-evals] ${name} is invalid, using the default ${String(fallback)}`);
    return fallback;
  }
  return parsed.data;
}

export function readOnlineEvalConfig(env: Env = process.env): OnlineEvalConfig {
  return {
    samplePercent: read(env, "ONLINE_EVAL_SAMPLE_PERCENT", integer(0, 100), 100),
    tenantDailyCap: read(env, "ONLINE_EVAL_TENANT_DAILY_CAP", integer(0, 10_000), 30),
    dailyUsdCap: read(env, "ONLINE_EVAL_DAILY_USD_CAP", amount, 1),
    judgeModel: read(
      env,
      "ONLINE_EVAL_JUDGE_MODEL",
      z.string().min(1).max(200),
      DEFAULT_JUDGE_MODEL,
    ),
    estCostPerJudgeUsd: read(env, "ONLINE_EVAL_EST_COST_PER_JUDGE_USD", amount, 0.001),
    reportMinGroundedness: read(env, "ONLINE_EVAL_REPORT_MIN_GROUNDEDNESS", integer(0, 100), 80),
    reportMinScored: read(env, "ONLINE_EVAL_REPORT_MIN_SCORED", integer(0, 100_000), 10),
  };
}
