import { parseArgs } from "node:util";
import { DEFAULT_JUDGE_MODEL } from "@/judges/groundedness";
import { createGenerateReply, REPLY_MODEL } from "@/tenant-agent/reply-model";
import { CASES } from "./cases";
import { createCachedEmbedText, keywordEmbedText } from "./embedding";
import { installEvalTracer } from "./eval-tracer";
import { FIXTURES } from "./fixtures";
import { createJudge } from "./judge";
import {
  BASELINE_PATH,
  baselineFromReport,
  formatReport,
  readBaseline,
  writeBaseline,
  writeReport,
} from "./report";
import { EVAL_NOW, runSuite, validateCases } from "./runner";
import { compareToBaseline } from "./scoring";

// yarn workspace guest-communication-agent eval [options]. Costs money: real model calls.

const USAGE =
  "Usage: eval [--model <id>] [--case <id>]... [--repeat <1-20>] [--concurrency <1-16>] " +
  "[--judge-model <id>] [--check] [--update-baseline]";

// Exit 2: bad usage or setup. Exit 1: the baseline check failed.
function usageError(message: string): never {
  console.error(message);
  console.error(USAGE);
  process.exit(2);
}

function intOption(value: string | undefined, name: string, fallback: number, max: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    usageError(`--${name} must be an integer from 1 to ${max}`);
  }
  return parsed;
}

function parseOptions() {
  try {
    return parseArgs({
      options: {
        model: { type: "string" },
        case: { type: "string", multiple: true },
        repeat: { type: "string" },
        concurrency: { type: "string" },
        "judge-model": { type: "string" },
        check: { type: "boolean", default: false },
        "update-baseline": { type: "boolean", default: false },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error));
  }
}

async function main(): Promise<void> {
  const options = parseOptions();
  const offline = process.env.EVAL_OFFLINE === "1";
  const model = options.model || REPLY_MODEL;
  const repeat = intOption(options.repeat, "repeat", 1, 20);
  const concurrency = intOption(options.concurrency, "concurrency", 4, 16);
  const caseIds = options.case ?? [];

  if (options["update-baseline"] && (caseIds.length > 0 || offline)) {
    usageError(
      "--update-baseline needs a full run with real embeddings (no --case, no EVAL_OFFLINE)",
    );
  }
  if (options.check && caseIds.length > 0) {
    usageError("--check needs a full run (no --case)");
  }
  if (!process.env.OPENROUTER_API_KEY) {
    console.error("OPENROUTER_API_KEY is not set");
    process.exit(2);
  }

  validateCases(CASES, FIXTURES);
  const unknown = caseIds.filter((id) => !CASES.some((evalCase) => evalCase.id === id));
  if (unknown.length > 0) {
    usageError(`Unknown case id: ${unknown.join(", ")}`);
  }
  const cases =
    caseIds.length > 0 ? CASES.filter((evalCase) => caseIds.includes(evalCase.id)) : CASES;

  installEvalTracer();
  const judgeModel = offline ? null : options["judge-model"] || DEFAULT_JUDGE_MODEL;
  const report = await runSuite({
    cases,
    fixtures: FIXTURES,
    repeat,
    concurrency,
    model,
    judgeModel,
    offline,
    deps: {
      generateReply: createGenerateReply(model),
      embedText: offline ? keywordEmbedText : createCachedEmbedText(),
      judge: judgeModel ? createJudge(judgeModel) : null,
      minSimilarity: offline ? 0.05 : 0.3,
      now: () => EVAL_NOW,
    },
    onProgress: (run, done, total) => {
      const status = run.passed ? "pass" : run.error ? `error: ${run.error}` : "fail";
      console.log(`[${done}/${total}] ${run.caseId} #${run.repeat + 1} ${status}`);
    },
  });

  let comparison;
  if (options.check) {
    const baseline = await readBaseline();
    comparison = compareToBaseline(report, baseline);
    if (baseline.model && baseline.model !== report.model) {
      console.warn(`Warning: the baseline was made with ${baseline.model}, this run uses ${model}`);
    }
    if (comparison.rows.length === 0) {
      console.warn(
        "The baseline has no rows yet: every row is skipped. Set it with --update-baseline.",
      );
    }
  }

  console.log(`\n${formatReport(report, comparison)}`);
  console.log(`Report written to ${await writeReport(report)}`);

  if (options["update-baseline"]) {
    await writeBaseline(BASELINE_PATH, baselineFromReport(report));
    console.log(`Baseline written to ${BASELINE_PATH}`);
  }
  if (comparison && !comparison.ok) {
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(2);
});
