import { execFileSync } from "node:child_process";
import { errorName, uuidV5 } from "@/analytics/posthog";
import type { DatasetItemIds } from "./dataset";
import { itemFromCase } from "./dataset";
import { EVAL_NOW } from "./runner";
import {
  CHECK_NAMES,
  type CaseRun,
  type CheckName,
  type DatasetPurpose,
  type DatasetRef,
  type EvalCase,
  type Report,
} from "./types";

// Sends the results of an eval run to PostHog as offline evaluation experiments (AI evals, Offline
// evals, Experiments; app_docs/tenant-agent-offline-evals.md, "Results in PostHog"). One
// experiment per dataset the run read, pinned to the dataset revision; one experiment item per
// case run (the case id is the case key, the repeat the trial), linked to its dataset item
// version; one result per item and scorer: "passed" and one per check. The scorers are boolean
// score definitions of the host-issebya project, made once, listed in SCORER_VERSION_IDS.
//
// Every id is derived from the run (uuidV5), so a retried request sends the same ids and PostHog
// keeps one copy. Sending never fails the run: on any error it warns, marks the experiment failed
// when it can, and goes on with the next dataset.
//
// Needs POSTHOG_API_KEY with the offline_evaluation_ingestion:write scope, besides the
// llm_prompt:read and dataset:read scopes the run already needs.

const DEFAULT_APP_HOST = "https://eu.posthog.com";
const REQUEST_TIMEOUT_MS = 15_000;
// A request that times out, fails on the network or answers 429 or 5xx is sent once more with the
// same body and ids.
const ATTEMPTS = 2;
const RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
// PostHog takes up to 1,000 items, 1,000 results and 5 MiB per upload request.
const MAX_RESULTS_PER_UPLOAD = 1_000;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
// Fixed namespace of the ids below (any constant uuid works; it must never change).
const ID_NAMESPACE = "8f4b2c6e-3a1d-4e5f-9b7c-2d6e8a0f1c3b";

export const SCORER_NAMES = ["passed", ...CHECK_NAMES] as const;

export type ScorerName = (typeof SCORER_NAMES)[number];

// The current version of each scorer in project host-issebya (made 2027-01-01, tags
// guest-reply-agent and offline-eval). A new check needs a new boolean scorer with the check's
// name (true passes) and its version id here; editing a scorer makes a new version, whose id
// replaces the old one here.
export const SCORER_VERSION_IDS: Record<ScorerName, string> = {
  passed: "01a2d220-0e7d-7ede-8274-0e1ca889b455",
  completed: "01a2d220-218e-79b8-8798-3aebe15ae771",
  searched: "01a2d220-29bb-73a0-a6a3-0b44b86580d1",
  escalation: "01a2d220-3230-7c1a-bfa2-a35b1ec85047",
  search_query: "01a2d220-3b0a-7317-94d6-794cd31bb4f6",
  escalate_question: "01a2d220-4395-7860-b872-b837b5c98592",
  tools_called: "01a2d220-4c37-7c7b-b76f-ea499386503e",
  tools_not_called: "01a2d220-54d7-794c-aa6a-7cb7b79c0308",
  must_include: "01a2d220-5d38-7caf-b532-fa6a2e6f6cd9",
  must_include_any: "01a2d220-65f2-78fb-bfd2-8f37e4f1faab",
  must_not_include: "01a2d220-6dee-74b4-a8cf-dbef2b92fe78",
  availability_input: "01a2d220-7e54-7ef6-a058-373669b9ce91",
  quote_input: "01a2d220-8653-7066-b77d-7433ca577ad4",
  booking_link: "01a2d220-8f2b-7537-9ec9-0ece55e6a04c",
  quoted_total: "01a2d220-9800-7c2e-808c-139191cd3cb0",
  availability_claims: "01a2d220-a043-7d37-9339-7875f9bcd613",
  reply_language: "01a2d220-a869-777e-a617-211226cde6d5",
  no_markdown: "01a2d220-b193-7e5a-9a7c-7e10204eff51",
  canaries: "01a2d220-badd-747b-a679-9a6f64167f7e",
  grounded: "01a2d220-c34d-7982-ba3e-1c0f6a189568",
};

// "ci" in GitHub Actions, "local" otherwise; "test" only for hand-made test batches.
type ResultsEnvironment = "ci" | "local" | "test";

// A dataset the run read, with the PostHog ids its results link to.
export interface ResultsDataset {
  ref: DatasetRef;
  revisionId: string | null;
  items: Record<string, DatasetItemIds>;
}

export interface RunInfo {
  gitSha: string;
  environment: ResultsEnvironment;
  prompt: { name: string; version: number };
  judgePrompt: { name: string; version: number } | null;
}

type Env = Record<string, string | undefined>;

export function runEnvironment(env: Env = process.env): "ci" | "local" {
  return env.GITHUB_ACTIONS === "true" ? "ci" : "local";
}

// GITHUB_SHA in GitHub Actions, else the checked-out commit, else "unknown".
export function gitSha(env: Env = process.env): string {
  if (env.GITHUB_SHA?.trim()) {
    return env.GITHUB_SHA.trim();
  }
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() || "unknown";
  } catch {
    return "unknown";
  }
}

// One id per run: the same report gives the same id, so a resend never makes a second run.
export function runIdOf(report: Report, info: RunInfo): string {
  return uuidV5(
    ID_NAMESPACE,
    `run|${report.startedAt}|${report.model}|${info.gitSha}|${info.environment}`,
  );
}

interface ResultBody {
  item_id: string;
  scorer_version_id: string;
  status: "ok" | "error" | "not_applicable";
  value?: boolean;
  error_code?: string;
  payload?: { reasoning?: string; error_message?: string };
}

interface ItemBody {
  id: string;
  case_key: string;
  trial: string;
  dataset_item_identifier?: string;
  dataset_item_version_id?: string;
  payload: {
    input?: unknown;
    output: unknown;
    expected_output?: unknown;
    metadata: Record<string, unknown>;
  };
}

interface UploadBody {
  items: ItemBody[];
  results: ResultBody[];
}

export interface ExperimentPlan {
  purpose: DatasetPurpose;
  id: string;
  create: Record<string, unknown>;
  uploads: UploadBody[];
}

function shortSha(sha: string): string {
  return /^[0-9a-f]{40}$/.test(sha) ? sha.slice(0, 7) : sha;
}

// The suite is the dataset: PostHog compares the runs of one suite. Test batches get their own
// suite, so they never show next to real runs.
function suiteKey(ref: DatasetRef, environment: ResultsEnvironment): string {
  return environment === "test" ? `${ref.name}-test` : ref.name;
}

function resultOf(run: CaseRun, name: ScorerName, itemId: string): ResultBody {
  const base = { item_id: itemId, scorer_version_id: SCORER_VERSION_IDS[name] };
  if (name === "passed") {
    const failing = CHECK_NAMES.filter((check) => run.checks[check] === false);
    return {
      ...base,
      status: "ok",
      value: run.passed,
      ...(run.passed
        ? {}
        : {
            payload: {
              reasoning: run.error
                ? `Error: ${run.error}`
                : `Failing checks: ${failing.join(", ")}`,
            },
          }),
    };
  }
  const value = run.checks[name as CheckName];
  if (value === null) {
    // A judge call that errored leaves grounded null; it shows as an error, not as a pass.
    if (name === "grounded" && run.judgeError !== null) {
      return {
        ...base,
        status: "error",
        error_code: "judge_error",
        payload: { error_message: run.judgeError },
      };
    }
    return { ...base, status: "not_applicable" };
  }
  let payload: ResultBody["payload"];
  if (name === "grounded" && value === false && run.unsupportedClaims.length > 0) {
    payload = { reasoning: `Unsupported claims: ${run.unsupportedClaims.join("; ")}` };
  } else if (name === "completed" && value === false && run.error) {
    payload = { error_message: run.error };
  }
  return { ...base, status: "ok", value, ...(payload ? { payload } : {}) };
}

function itemOf(
  run: CaseRun,
  evalCase: EvalCase | undefined,
  dataset: ResultsDataset,
  context: { runId: string; report: Report; info: RunInfo },
): ItemBody {
  const { runId, report, info } = context;
  const ids = dataset.items[run.caseId];
  const content = evalCase ? itemFromCase(evalCase, EVAL_NOW.toISOString()) : null;
  return {
    id: uuidV5(ID_NAMESPACE, `item|${runId}|${dataset.ref.purpose}|${run.caseId}|${run.repeat}`),
    case_key: run.caseId,
    trial: String(run.repeat + 1),
    ...(ids ? { dataset_item_identifier: ids.id } : {}),
    // A version id only links inside the experiment's revision.
    ...(ids?.versionId && dataset.revisionId ? { dataset_item_version_id: ids.versionId } : {}),
    payload: {
      ...(content ? { input: content.input, expected_output: content.expected_output } : {}),
      output: {
        reply: run.reply,
        escalations: run.escalations,
        tool_calls: run.toolCalls.map(({ name, input }) => ({ name, input })),
        availability_claims: run.availabilityClaims,
        withheld: run.withheld,
        error: run.error,
      },
      metadata: {
        run_id: runId,
        environment: info.environment,
        git_sha: info.gitSha,
        model: report.model,
        judge_model: report.judgeModel,
        offline: report.offline,
        prompt_name: info.prompt.name,
        prompt_version: info.prompt.version,
        ...(info.judgePrompt
          ? {
              judge_prompt_name: info.judgePrompt.name,
              judge_prompt_version: info.judgePrompt.version,
            }
          : {}),
        dataset_purpose: dataset.ref.purpose,
        dataset_name: dataset.ref.name,
        dataset_id: dataset.ref.id,
        dataset_revision: dataset.ref.revision,
        case_id: run.caseId,
        category: evalCase?.category ?? null,
        repeat: run.repeat,
        passed: run.passed,
        failing_checks: CHECK_NAMES.filter((check) => run.checks[check] === false),
        duration_ms: run.durationMs,
        model_calls: run.llmCalls.length,
      },
    },
  };
}

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

// Items with all their results, split so no request passes PostHog's limits.
function chunk(entries: { item: ItemBody; results: ResultBody[] }[]): UploadBody[] {
  const uploads: UploadBody[] = [];
  let current: UploadBody = { items: [], results: [] };
  let size = 0;
  for (const { item, results } of entries) {
    const extra = bytes(item) + bytes(results);
    if (
      current.items.length > 0 &&
      (current.results.length + results.length > MAX_RESULTS_PER_UPLOAD ||
        size + extra > MAX_UPLOAD_BYTES)
    ) {
      uploads.push(current);
      current = { items: [], results: [] };
      size = 0;
    }
    current.items.push(item);
    current.results.push(...results);
    size += extra;
  }
  if (current.items.length > 0) {
    uploads.push(current);
  }
  return uploads;
}

// What would be sent, without sending: one plan per dataset with case runs.
export function buildExperiments(
  report: Report,
  datasets: ResultsDataset[],
  info: RunInfo,
): ExperimentPlan[] {
  const runId = runIdOf(report, info);
  const cases = new Map((report.caseDefinitions ?? []).map((evalCase) => [evalCase.id, evalCase]));
  return datasets.flatMap((dataset): ExperimentPlan[] => {
    const caseIds = new Set(
      report.datasets?.find((ran) => ran.purpose === dataset.ref.purpose)?.caseIds ?? [],
    );
    const runs = report.runs.filter((run) => caseIds.has(run.caseId));
    if (runs.length === 0) {
      return [];
    }
    const entries = runs.map((run) => {
      const item = itemOf(run, cases.get(run.caseId), dataset, { runId, report, info });
      return { item, results: SCORER_NAMES.map((name) => resultOf(run, name, item.id)) };
    });
    const { ref } = dataset;
    const id = uuidV5(ID_NAMESPACE, `experiment|${runId}|${ref.purpose}`);
    return [
      {
        purpose: ref.purpose,
        id,
        create: {
          id,
          name: `${ref.name} revision ${ref.revision}, ${report.model}, ${shortSha(info.gitSha)}, ${info.environment}`,
          started_at: report.startedAt,
          run_source: info.environment === "ci" ? "ci" : "local",
          suite_key: suiteKey(ref, info.environment),
          expected_item_count: entries.length,
          expected_result_count: entries.length * SCORER_NAMES.length,
          application_version: info.gitSha,
          model_version: report.model,
          prompt_version: `${info.prompt.name} v${info.prompt.version}`,
          ...(dataset.revisionId
            ? { dataset_revision_id: dataset.revisionId }
            : {
                dataset_source: "posthog",
                dataset_identifier: ref.id,
                dataset_revision_identifier: String(ref.revision),
              }),
        },
        uploads: chunk(entries),
      },
    ];
  });
}

type Warn = (message: string, fields: Record<string, unknown>) => void;

export const RESULTS_NOT_SENT_LOG = "[eval] results were not sent to PostHog";

interface SentExperiment {
  purpose: DatasetPurpose;
  id: string;
  url: string;
}

export interface SendSummary {
  sent: SentExperiment[];
  failed: DatasetPurpose[];
}

class PostHogError extends Error {
  constructor(
    readonly path: string,
    readonly status: number | null,
    detail: string,
  ) {
    super(`${path}: ${status === null ? detail : `PostHog answered ${status}${detail}`}`);
    this.name = "PostHogError";
  }
}

function missing(env: Env): string[] {
  return ["POSTHOG_API_KEY", "POSTHOG_PROJECT_ID"].filter((name) => !env[name]?.trim());
}

export async function sendResults({
  report,
  datasets,
  info,
  env = process.env,
  fetchImpl = fetch,
  warn = (message, fields) => console.warn(message, fields),
}: {
  report: Report;
  datasets: ResultsDataset[];
  info: RunInfo;
  env?: Env;
  fetchImpl?: typeof fetch;
  warn?: Warn;
}): Promise<SendSummary> {
  const plans = buildExperiments(report, datasets, info);
  const summary: SendSummary = { sent: [], failed: [] };
  const unset = missing(env);
  if (unset.length > 0) {
    warn(RESULTS_NOT_SENT_LOG, { reason: `${unset.join(" and ")} not set` });
    summary.failed = plans.map((plan) => plan.purpose);
    return summary;
  }
  const key = (env.POSTHOG_API_KEY as string).trim();
  const projectId = encodeURIComponent((env.POSTHOG_PROJECT_ID as string).trim());
  const host = (env.POSTHOG_APP_HOST?.trim() || DEFAULT_APP_HOST).replace(/\/+$/, "");
  const base = `${host}/api/projects/${projectId}/ai_observability/offline_experiments/`;

  async function post(path: string, body: unknown): Promise<unknown> {
    const label = path.replace(/[0-9a-f-]{36}\//, "<id>/") || "create";
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await fetchImpl(`${base}${path}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        if (attempt < ATTEMPTS) continue;
        throw new PostHogError(label, null, errorName(error));
      }
      if (response.ok) {
        return response.json();
      }
      if (attempt < ATTEMPTS && RETRY_STATUSES.has(response.status)) continue;
      // PostHog's error detail names the problem (a missing scope, a bad field); it never holds
      // the key.
      const text = await response.text().catch(() => "");
      throw new PostHogError(label, response.status, text ? `: ${text.slice(0, 300)}` : "");
    }
  }

  for (const plan of plans) {
    try {
      await post("", plan.create);
      // A 2xx answer means PostHog accepted the whole upload; a bad result rejects the request.
      for (const upload of plan.uploads) {
        await post(`${plan.id}/upload/`, upload);
      }
      // Completion checks the expected item and result counts.
      await post(`${plan.id}/complete/`, {});
      summary.sent.push({
        purpose: plan.purpose,
        id: plan.id,
        url: `${host}/project/${projectId}/ai-evals/evaluations/offline/experiments/${plan.id}`,
      });
    } catch (error) {
      warn(RESULTS_NOT_SENT_LOG, {
        purpose: plan.purpose,
        error: error instanceof Error ? error.message : errorName(error),
      });
      summary.failed.push(plan.purpose);
      // Marks a half-sent experiment failed, so it never looks complete. Best effort.
      await post(`${plan.id}/fail/`, {}).catch(() => undefined);
    }
  }
  return summary;
}
