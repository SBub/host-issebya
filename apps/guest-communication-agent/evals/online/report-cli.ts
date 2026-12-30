import { parseArgs } from "node:util";
import { readOnlineEvalConfig } from "@/online-evals/config";
import {
  formatOnlineReport,
  type OnlineReportRow,
  summariseOnlineReport,
} from "@/online-evals/report";
import { currentJudgeVersions } from "@/online-evals/versions";
import { loadPrompt } from "@/prompts/posthog-prompts";
import { runMain, serviceClient, usageError } from "./cli-common";

// yarn workspace guest-communication-agent eval:online-report [--days <1-90>]

const USAGE = "Usage: eval:online-report [--days <1-90>]";
const DAY_MS = 24 * 60 * 60 * 1000;

function parseDays(): number {
  let values: { days?: string };
  try {
    values = parseArgs({
      options: { days: { type: "string" } },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error), USAGE);
  }
  if (values.days === undefined) {
    return 7;
  }
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    usageError("--days must be an integer from 1 to 90", USAGE);
  }
  return days;
}

async function main(): Promise<void> {
  const days = parseDays();
  const client = serviceClient(USAGE);
  const config = readOnlineEvalConfig();
  const versions = await currentJudgeVersions(config.judgeModel, loadPrompt);
  const since = new Date(Date.now() - days * DAY_MS);
  const { data, error } = await client.rpc("eval_online_report", {
    since: since.toISOString(),
    groundedness_version: versions.groundedness,
    escalation_version: versions.escalation,
  });
  if (error) {
    throw new Error(`eval_online_report failed: ${error.message}`);
  }
  const thresholds = {
    minGroundedness: config.reportMinGroundedness,
    minScored: config.reportMinScored,
  };
  const summaries = summariseOnlineReport((data ?? []) as OnlineReportRow[], thresholds);
  console.log(formatOnlineReport(summaries, { days, versions, thresholds }));
}

runMain(main);
