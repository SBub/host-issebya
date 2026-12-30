import { parseArgs } from "node:util";
import { DEFAULT_JUDGE_MODEL } from "@/judges/groundedness";
import { createGenerateReply, REPLY_MODEL } from "@/tenant-agent/reply-model";
import { type LoadedDataset, loadDataset } from "./dataset";
import { createCachedEmbedText, keywordEmbedText } from "./embedding";
import { FIXTURES } from "./fixtures";
import { createJudge } from "./judge";
import { loadPrompt, PROMPT_NAMES } from "@/prompts/posthog-prompts";
import {
  BASELINE_PATH,
  baselineFromReport,
  formatDataset,
  formatReport,
  oldFormatWarning,
  readBaseline,
  writeBaseline,
  writeReport,
} from "./report";
import { EVAL_NOW, runSuite, validateCases } from "./runner";
import {
  ALPHA,
  checkPreconditionError,
  compareToBaseline,
  FLOOR_ALPHA,
  FLOOR_DROP,
  judgeErrorGate,
  MIN_RUNS,
} from "./scoring";
import type { Baseline, DatasetRef } from "./types";

// yarn workspace guest-communication-agent eval [options]. Costs money: real model calls.

const USAGE =
  "Usage: eval [--model <id>] [--case <id>]... [--repeat <1-20>] [--concurrency <1-16>] " +
  "[--judge-model <id>] [--dataset-revision <n>] [--check] [--allow-model-change] [--update-baseline]\n" +
  `--check fails a row whose drop is significant (one-sided two-proportion test, p < ${ALPHA}) ` +
  `or ${FLOOR_DROP} points or more with p < ${FLOOR_ALPHA}; rows under ${MIN_RUNS} runs are reported as too few runs`;

async function readCheckedBaseline(): Promise<Baseline> {
  try {
    return await readBaseline();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}

// Exit 2: bad usage or setup. Exit 1: the baseline check failed or too many judge calls errored.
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

function revisionOption(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    usageError("--dataset-revision must be a whole number >= 1");
  }
  return parsed;
}

// --dataset-revision wins. Otherwise --check (without --update-baseline) reads the revision the
// baseline was measured on, so the gate compares the same cases; every other run reads the current
// revision.
function chooseRevision(
  requested: number | undefined,
  baseline: Baseline | null,
  updateBaseline: boolean,
): number | undefined {
  if (requested !== undefined || !baseline?.dataset || updateBaseline) {
    return requested;
  }
  const datasetId = process.env.POSTHOG_EVAL_DATASET_ID?.trim();
  return baseline.dataset.id === datasetId ? baseline.dataset.revision : undefined;
}

function datasetMismatch(baseline: Baseline, dataset: DatasetRef): string | null {
  if (!baseline.dataset) {
    return "Warning: the baseline records no dataset revision; rewrite it with --update-baseline.";
  }
  if (baseline.dataset.id !== dataset.id || baseline.dataset.revision !== dataset.revision) {
    return `Warning: the baseline was measured on ${formatDataset(baseline.dataset)}, this run reads ${formatDataset(dataset)}`;
  }
  return null;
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
        "dataset-revision": { type: "string" },
        check: { type: "boolean", default: false },
        "allow-model-change": { type: "boolean", default: false },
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
  const requestedRevision = revisionOption(options["dataset-revision"]);

  if (options["update-baseline"] && (caseIds.length > 0 || offline)) {
    usageError(
      "--update-baseline needs a full run with real embeddings (no --case, no EVAL_OFFLINE)",
    );
  }
  if (options.check && caseIds.length > 0) {
    usageError("--check needs a full run (no --case)");
  }
  if (options["allow-model-change"] && !options.check) {
    usageError("--allow-model-change only applies with --check");
  }
  if (!process.env.OPENROUTER_API_KEY) {
    console.error("OPENROUTER_API_KEY is not set");
    process.exit(2);
  }
  const baseline = options.check ? await readCheckedBaseline() : null;
  if (baseline) {
    const refused = checkPreconditionError(
      { offline, repeat, model, allowModelChange: options["allow-model-change"] },
      baseline,
    );
    if (refused) {
      usageError(refused);
    }
    if (baseline.model && baseline.model !== model) {
      console.warn(`Warning: the baseline was made with ${baseline.model}, this run uses ${model}`);
    }
  }

  // The cases come from the PostHog dataset, the fixture tenants from this repository. A case that
  // names a fixture, unit or canary this commit does not have fails here, before any model call.
  let dataset: LoadedDataset;
  try {
    dataset = await loadDataset({
      revision: chooseRevision(requestedRevision, baseline, options["update-baseline"]),
    });
    validateCases(dataset.cases, FIXTURES);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  console.log(`Dataset: ${formatDataset(dataset.ref)}`);
  if (dataset.skipped.length > 0) {
    // A production item names a real tenant and unit; it runs once a fixture is written for it.
    console.warn(
      `Warning: skipped ${dataset.skipped.length} production item(s) with no fixture yet: ${dataset.skipped.join(", ")}`,
    );
  }
  if (baseline) {
    const mismatch = datasetMismatch(baseline, dataset.ref);
    if (mismatch) {
      console.warn(mismatch);
    }
  }
  const allCases = dataset.cases;
  const production = caseIds.filter((id) => dataset.skipped.includes(id));
  if (production.length > 0) {
    usageError(
      `Production item(s) cannot run until a fixture exists for them: ${production.join(", ")}`,
    );
  }
  const unknown = caseIds.filter((id) => !allCases.some((evalCase) => evalCase.id === id));
  if (unknown.length > 0) {
    usageError(`Unknown case id: ${unknown.join(", ")}`);
  }
  const cases =
    caseIds.length > 0 ? allCases.filter((evalCase) => caseIds.includes(evalCase.id)) : allCases;

  const judgeModel = offline ? null : options["judge-model"] || DEFAULT_JUDGE_MODEL;
  // Fetched once at the production label, so every case runs the same version.
  const replyPrompt = await loadPrompt(PROMPT_NAMES.guestReply);
  const judgePrompt = judgeModel ? await loadPrompt(PROMPT_NAMES.groundedness) : null;
  console.log(
    `Prompts: ${replyPrompt.name} v${replyPrompt.version}${judgePrompt ? `, ${judgePrompt.name} v${judgePrompt.version}` : ""}`,
  );
  const report = await runSuite({
    cases,
    fixtures: FIXTURES,
    repeat,
    concurrency,
    model,
    judgeModel,
    offline,
    dataset: dataset.ref,
    deps: {
      generateReply: createGenerateReply(model),
      embedText: offline ? keywordEmbedText : createCachedEmbedText(),
      judge: judgeModel && judgePrompt ? createJudge(judgeModel, judgePrompt.text) : null,
      replyPrompt,
      minSimilarity: offline ? 0.05 : 0.3,
      now: () => EVAL_NOW,
    },
    onProgress: (run, done, total) => {
      const status = run.passed ? "pass" : run.error ? `error: ${run.error}` : "fail";
      console.log(`[${done}/${total}] ${run.caseId} #${run.repeat + 1} ${status}`);
    },
  });

  let comparison;
  if (baseline) {
    comparison = compareToBaseline(report, baseline);
    if (comparison.rows.length === 0) {
      console.warn(
        "The baseline has no rows yet: every row is skipped. Set it with --update-baseline.",
      );
    }
    const warning = oldFormatWarning(comparison);
    if (warning) {
      console.warn(warning);
    }
  }

  console.log(`\n${formatReport(report, comparison)}`);
  console.log(`Report written to ${await writeReport(report)}`);

  const judgeGate = judgeErrorGate(report.usage);
  if (options["update-baseline"]) {
    if (judgeGate.ok) {
      await writeBaseline(BASELINE_PATH, baselineFromReport(report));
      console.log(`Baseline written to ${BASELINE_PATH}`);
    } else {
      console.error("Baseline not written: more than 10% of judge calls errored");
    }
  }
  if ((comparison && !comparison.ok) || !judgeGate.ok) {
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(2);
});
