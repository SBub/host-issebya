import { parseArgs } from "node:util";
import { DEFAULT_JUDGE_MODEL } from "@/judges/groundedness";
import { createGenerateReply, REPLY_MODEL } from "@/tenant-agent/reply-model";
import { coverageReport, formatCoverage } from "./coverage";
import { DATASET_ID_ENV, datasetIdFor, type LoadedDataset, loadDataset } from "./dataset";
import { createCachedEmbedText, keywordEmbedText } from "./embedding";
import { FIXTURES } from "./fixtures";
import { createJudge } from "./judge";
import { loadPrompt, PROMPT_NAMES } from "@/prompts/posthog-prompts";
import { gitSha, runEnvironment, sendResults } from "./posthog-results";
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
import {
  type Baseline,
  DATASET_PURPOSES,
  type DatasetPurpose,
  type DatasetRef,
  GATED_PURPOSES,
  type ReportDataset,
} from "./types";

// yarn workspace guest-communication-agent eval [options]. Costs money: real model calls.

const USAGE =
  "Usage: eval [--model <id>] [--case <id>]... [--repeat <1-20>] [--concurrency <1-16>] " +
  "[--judge-model <id>] [--dataset-revision <dataset>=<n>]... [--check] [--allow-model-change] " +
  "[--update-baseline] [--coverage] [--no-posthog]\n" +
  `<dataset> is ${DATASET_PURPOSES.join(", ")}. --coverage prints the tool by kind coverage of golden and safety and runs nothing\n` +
  "--no-posthog keeps the results out of PostHog (by default every run sends them as offline experiments)\n" +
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

// --dataset-revision golden=130 --dataset-revision safety=19: one revision per dataset.
function revisionOptions(values: string[] | undefined): Partial<Record<DatasetPurpose, number>> {
  const revisions: Partial<Record<DatasetPurpose, number>> = {};
  for (const value of values ?? []) {
    const [purpose, number] = value.split("=");
    const parsed = Number(number);
    if (
      !DATASET_PURPOSES.includes(purpose as DatasetPurpose) ||
      !Number.isInteger(parsed) ||
      parsed < 1
    ) {
      usageError(
        `--dataset-revision must be <dataset>=<n> with <dataset> one of ${DATASET_PURPOSES.join(", ")} and a whole n >= 1, got ${value}`,
      );
    }
    revisions[purpose as DatasetPurpose] = parsed;
  }
  return revisions;
}

// --dataset-revision wins. Otherwise --check (without --update-baseline) reads the revision of the
// same dataset that the baseline was measured on, so the gate compares the same cases; every other
// run reads the current revision.
function chooseRevision(
  purpose: DatasetPurpose,
  requested: number | undefined,
  baseline: Baseline | null,
  updateBaseline: boolean,
): number | undefined {
  if (requested !== undefined || !baseline?.datasets || updateBaseline) {
    return requested;
  }
  const measured = baseline.datasets.find(
    (dataset) => dataset.purpose === purpose && dataset.id === datasetIdFor(purpose),
  );
  return measured?.revision;
}

function datasetMismatches(baseline: Baseline, refs: DatasetRef[]): string[] {
  if (!baseline.datasets) {
    return [
      "Warning: the baseline records no dataset revisions; rewrite it with --update-baseline.",
    ];
  }
  const recorded = baseline.datasets;
  return refs
    .filter((ref) => GATED_PURPOSES.includes(ref.purpose))
    .flatMap((ref) => {
      const measured = recorded.find((dataset) => dataset.purpose === ref.purpose);
      if (!measured) {
        return [
          `Warning: the baseline records no ${ref.purpose} dataset, this run reads ${formatDataset(ref)}`,
        ];
      }
      return measured.id !== ref.id || measured.revision !== ref.revision
        ? [
            `Warning: the baseline was measured on ${formatDataset(measured)}, this run reads ${formatDataset(ref)}`,
          ]
        : [];
    });
}

// golden and safety must be set and hold items; capability is read when its variable is set and
// may be empty. A dataset that cannot be read exits 2.
async function loadDatasets(
  revisions: Partial<Record<DatasetPurpose, number>>,
  baseline: Baseline | null,
  updateBaseline: boolean,
  purposes: readonly DatasetPurpose[] = DATASET_PURPOSES,
): Promise<LoadedDataset[]> {
  const loaded: LoadedDataset[] = [];
  for (const purpose of purposes) {
    if (purpose === "capability" && datasetIdFor(purpose) === undefined) {
      if (revisions.capability !== undefined) {
        usageError(`--dataset-revision capability=... needs ${DATASET_ID_ENV.capability}`);
      }
      console.warn(
        `Note: ${DATASET_ID_ENV.capability} is not set; the capability cases are skipped.`,
      );
      continue;
    }
    loaded.push(
      await loadDataset({
        purpose,
        revision: chooseRevision(purpose, revisions[purpose], baseline, updateBaseline),
        allowEmpty: purpose === "capability",
      }),
    );
  }
  return loaded;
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
        "dataset-revision": { type: "string", multiple: true },
        check: { type: "boolean", default: false },
        coverage: { type: "boolean", default: false },
        "allow-model-change": { type: "boolean", default: false },
        "update-baseline": { type: "boolean", default: false },
        "no-posthog": { type: "boolean", default: false },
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
  const revisions = revisionOptions(options["dataset-revision"]);

  if (options.coverage) {
    if (options.check || options["update-baseline"] || caseIds.length > 0) {
      usageError(
        "--coverage runs nothing; it cannot be combined with --check, --update-baseline or --case",
      );
    }
    try {
      const gated = await loadDatasets(revisions, null, false, GATED_PURPOSES);
      for (const dataset of gated) console.log(`Dataset ${formatDataset(dataset.ref)}`);
      const report = coverageReport(
        gated.flatMap((dataset) => dataset.coverage),
        gated.map((dataset) => dataset.ref.purpose),
      );
      console.log(`\n${formatCoverage(report)}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
    return;
  }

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

  // The cases come from the PostHog datasets, the fixture tenants from this repository. A case that
  // names a fixture, unit or canary this commit does not have, or a case id found in two datasets,
  // fails here, before any model call.
  let datasets: LoadedDataset[];
  try {
    datasets = await loadDatasets(revisions, baseline, options["update-baseline"]);
    validateCases(
      datasets.flatMap((dataset) => dataset.cases),
      FIXTURES,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  for (const dataset of datasets) {
    console.log(`Dataset ${formatDataset(dataset.ref)}`);
  }
  const skipped = datasets.flatMap((dataset) => dataset.skipped);
  if (skipped.length > 0) {
    // A production item names a real tenant and unit; it runs once a fixture is written for it.
    console.warn(
      `Warning: skipped ${skipped.length} production item(s) with no fixture yet: ${skipped.join(", ")}`,
    );
  }
  if (baseline) {
    for (const mismatch of datasetMismatches(
      baseline,
      datasets.map((dataset) => dataset.ref),
    )) {
      console.warn(mismatch);
    }
  }
  const allCases = datasets.flatMap((dataset) => dataset.cases);
  const production = caseIds.filter((id) => skipped.includes(id));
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
    datasets: datasets.map((dataset): ReportDataset => ({
      ...dataset.ref,
      caseIds: dataset.cases
        .filter((evalCase) => cases.includes(evalCase))
        .map((evalCase) => evalCase.id),
    })),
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

  // The results go to PostHog as offline experiments, one per dataset. A PostHog error only warns:
  // it never changes the exit code.
  if (options["no-posthog"]) {
    console.log("PostHog: not sent (--no-posthog)");
  } else {
    const { sent, failed } = await sendResults({
      report,
      datasets,
      info: {
        gitSha: gitSha(),
        environment: runEnvironment(),
        prompt: { name: replyPrompt.name, version: replyPrompt.version },
        judgePrompt: judgePrompt ? { name: judgePrompt.name, version: judgePrompt.version } : null,
      },
    });
    for (const experiment of sent) {
      console.log(`PostHog: ${experiment.purpose} results sent, ${experiment.url}`);
    }
    if (failed.length > 0) {
      console.warn(`PostHog: ${failed.join(", ")} results not sent (see the warning above)`);
    }
  }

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
