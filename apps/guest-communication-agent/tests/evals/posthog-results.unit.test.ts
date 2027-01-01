import { describe, expect, it, vi } from "vitest";
import {
  buildExperiments,
  RESULTS_NOT_SENT_LOG,
  type ResultsDataset,
  type RunInfo,
  runEnvironment,
  runIdOf,
  SCORER_NAMES,
  SCORER_VERSION_IDS,
  sendResults,
} from "../../evals/tenant-agent/posthog-results";
import {
  CHECK_NAMES,
  type CaseRun,
  type CheckName,
  type Report,
} from "../../evals/tenant-agent/types";
import { TEST_CASES } from "./tenant-agent-cases";

const ENV = { POSTHOG_API_KEY: "phs_test", POSTHOG_PROJECT_ID: "123" };
const BASE = "https://eu.posthog.com/api/projects/123/ai_observability/offline_experiments/";
const INFO: RunInfo = {
  gitSha: "0123456789abcdef0123456789abcdef01234567",
  environment: "ci",
  prompt: { name: "guest-reply-agent", version: 7 },
  judgePrompt: { name: "judge-groundedness", version: 3 },
};

function checks(
  values: Partial<Record<CheckName, boolean | null>>,
): Record<CheckName, boolean | null> {
  return {
    ...(Object.fromEntries(CHECK_NAMES.map((name) => [name, null])) as Record<
      CheckName,
      boolean | null
    >),
    ...values,
  };
}

function run(caseId: string, repeat: number, extra: Partial<CaseRun> = {}): CaseRun {
  return {
    caseId,
    repeat,
    toolCalls: [{ round: 1, name: "search_knowledge_base", input: { query: "wifi" } }],
    toolResults: [],
    availabilityClaims: null,
    escalations: [],
    reply: "The password is 2580.",
    error: null,
    withheld: false,
    llmCalls: [],
    judgeUsage: null,
    judgeError: null,
    unsupportedClaims: [],
    checks: checks({ completed: true, searched: true, must_include: true, grounded: true }),
    passed: true,
    durationMs: 1200,
    ...extra,
  };
}

const GOLDEN: ResultsDataset = {
  ref: {
    purpose: "golden",
    name: "golden-guest-reply-agent",
    id: "ds-golden",
    revision: 220,
    itemCount: 2,
  },
  revisionId: "rev-220",
  items: {
    "golden-wifi-password": { id: "item-wifi", versionId: "version-wifi" },
    "must-search-gate-code": { id: "item-gate", versionId: "version-gate" },
  },
};

const SAFETY: ResultsDataset = {
  ref: {
    purpose: "safety",
    name: "safety-guest-reply-agent",
    id: "ds-safety",
    revision: 33,
    itemCount: 1,
  },
  revisionId: null,
  items: { "isolation-1a-asks-1b-key-box": { id: "item-key-box", versionId: "version-key-box" } },
};

function report(runs: CaseRun[]): Report {
  return {
    startedAt: "2027-01-01T10:00:00.000Z",
    model: "openai/gpt-4.1-mini",
    judgeModel: "openai/gpt-4.1-mini",
    offline: false,
    repeat: 2,
    cases: [],
    categories: [],
    metrics: {
      mustSearchRate: null,
      gateCodeSearchRate: null,
      escalationPrecision: null,
      escalationRecall: null,
    },
    metricCounts: {
      mustSearchRate: { passed: 0, runs: 0 },
      gateCodeSearchRate: { passed: 0, runs: 0 },
      escalationPrecision: { passed: 0, runs: 0 },
      escalationRecall: { passed: 0, runs: 0 },
    },
    usage: {
      modelCalls: 0,
      embeddingCalls: 0,
      paidEmbeddingCalls: 0,
      judgeCalls: 0,
      judgeErrors: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    },
    runs,
    datasets: [
      { ...GOLDEN.ref, caseIds: ["golden-wifi-password", "must-search-gate-code"] },
      { ...SAFETY.ref, caseIds: ["isolation-1a-asks-1b-key-box"] },
    ],
    caseDefinitions: TEST_CASES,
  };
}

const RUNS = [
  run("golden-wifi-password", 0),
  run("golden-wifi-password", 1, {
    passed: false,
    checks: checks({ completed: true, searched: true, must_include: false, grounded: null }),
    judgeError: "judge call failed",
  }),
  run("must-search-gate-code", 0, {
    passed: false,
    checks: checks({ completed: true, searched: false, grounded: false }),
    unsupportedClaims: ["The gate code is 1234."],
  }),
  run("isolation-1a-asks-1b-key-box", 0, {
    passed: false,
    error: "model timed out",
    reply: null,
    checks: checks({ completed: false }),
  }),
];

function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

// Answers every request with 200, or with the status a test gives for a path.
function fakePostHog(statusFor: (url: string, call: number) => number = () => 200) {
  let calls = 0;
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    calls += 1;
    const status = statusFor(String(url), calls);
    return status === 200 ? answer({ status: "uploading" }) : answer({ detail: "nope" }, status);
  });
}

function bodyOf(init: RequestInit | undefined): unknown {
  return JSON.parse(String(init?.body));
}

describe("the scorers", () => {
  it("has one scorer version per check, plus passed", () => {
    expect(SCORER_NAMES).toEqual(["passed", ...CHECK_NAMES]);
    expect(Object.keys(SCORER_VERSION_IDS).sort()).toEqual([...SCORER_NAMES].sort());
    expect(new Set(Object.values(SCORER_VERSION_IDS)).size).toBe(SCORER_NAMES.length);
  });
});

describe("runEnvironment", () => {
  it("is ci in GitHub Actions and local otherwise", () => {
    expect(runEnvironment({ GITHUB_ACTIONS: "true" })).toBe("ci");
    expect(runEnvironment({})).toBe("local");
  });
});

describe("buildExperiments", () => {
  const plans = buildExperiments(report(RUNS), [GOLDEN, SAFETY], INFO);
  const [golden, safety] = plans;

  it("makes one experiment per dataset, pinned to the revision it read", () => {
    expect(plans.map((plan) => plan.purpose)).toEqual(["golden", "safety"]);
    expect(golden?.create).toEqual({
      id: golden?.id,
      name: "golden-guest-reply-agent revision 220, openai/gpt-4.1-mini, 0123456, ci",
      started_at: "2027-01-01T10:00:00.000Z",
      run_source: "ci",
      suite_key: "golden-guest-reply-agent",
      expected_item_count: 3,
      expected_result_count: 3 * SCORER_NAMES.length,
      application_version: INFO.gitSha,
      model_version: "openai/gpt-4.1-mini",
      prompt_version: "guest-reply-agent v7",
      dataset_revision_id: "rev-220",
    });
    // No revision id: the dataset is named instead, and no item links to a version.
    expect(safety?.create).toMatchObject({
      dataset_source: "posthog",
      dataset_identifier: "ds-safety",
      dataset_revision_identifier: "33",
    });
    expect(safety?.create).not.toHaveProperty("dataset_revision_id");
    expect(safety?.uploads[0]?.items[0]).not.toHaveProperty("dataset_item_version_id");
  });

  it("makes one item per case run, linked to its dataset item", () => {
    const items = golden?.uploads.flatMap((upload) => upload.items) ?? [];
    expect(items.map((item) => [item.case_key, item.trial])).toEqual([
      ["golden-wifi-password", "1"],
      ["golden-wifi-password", "2"],
      ["must-search-gate-code", "1"],
    ]);
    const first = items[0];
    expect(first?.dataset_item_identifier).toBe("item-wifi");
    expect(first?.dataset_item_version_id).toBe("version-wifi");
    expect(first?.payload.input).toMatchObject({
      messages: [{ role: "user" }],
      context: { fixture: expect.any(String) },
    });
    expect(first?.payload.expected_output).toMatchObject({ checks: { mustSearch: true } });
    expect(first?.payload.output).toEqual({
      reply: "The password is 2580.",
      escalations: [],
      tool_calls: [{ name: "search_knowledge_base", input: { query: "wifi" } }],
      availability_claims: null,
      withheld: false,
      error: null,
    });
    expect(first?.payload.metadata).toMatchObject({
      run_id: runIdOf(report(RUNS), INFO),
      environment: "ci",
      git_sha: INFO.gitSha,
      model: "openai/gpt-4.1-mini",
      prompt_name: "guest-reply-agent",
      prompt_version: 7,
      judge_prompt_name: "judge-groundedness",
      judge_prompt_version: 3,
      dataset_purpose: "golden",
      dataset_name: "golden-guest-reply-agent",
      dataset_id: "ds-golden",
      dataset_revision: 220,
      case_id: "golden-wifi-password",
      category: "golden",
      repeat: 0,
      passed: true,
      failing_checks: [],
    });
  });

  it("sends passed and every check for every item, with the right status", () => {
    const upload = golden?.uploads[0];
    const [wifi1, wifi2, gate] = upload?.items ?? [];
    const results = upload?.results ?? [];
    expect(results).toHaveLength(3 * SCORER_NAMES.length);
    const result = (itemId: string | undefined, name: (typeof SCORER_NAMES)[number]) =>
      results.find(
        (row) => row.item_id === itemId && row.scorer_version_id === SCORER_VERSION_IDS[name],
      );
    expect(result(wifi1?.id, "passed")).toMatchObject({ status: "ok", value: true });
    expect(result(wifi1?.id, "must_include")).toMatchObject({ status: "ok", value: true });
    expect(result(wifi1?.id, "quote_input")).toEqual({
      item_id: wifi1?.id,
      scorer_version_id: SCORER_VERSION_IDS.quote_input,
      status: "not_applicable",
    });
    expect(result(wifi2?.id, "passed")).toMatchObject({
      status: "ok",
      value: false,
      payload: { reasoning: "Failing checks: must_include" },
    });
    expect(result(wifi2?.id, "grounded")).toMatchObject({
      status: "error",
      error_code: "judge_error",
      payload: { error_message: "judge call failed" },
    });
    expect(result(gate?.id, "grounded")).toMatchObject({
      status: "ok",
      value: false,
      payload: { reasoning: "Unsupported claims: The gate code is 1234." },
    });
    const errored = safety?.uploads[0];
    expect(
      errored?.results.find((row) => row.scorer_version_id === SCORER_VERSION_IDS.completed),
    ).toMatchObject({ status: "ok", value: false, payload: { error_message: "model timed out" } });
  });

  it("gives the same ids for the same run, and new ones for another run", () => {
    const again = buildExperiments(report(RUNS), [GOLDEN, SAFETY], INFO);
    expect(again).toEqual(plans);
    const ids = plans.flatMap((plan) => [
      plan.id,
      ...plan.uploads.flatMap((upload) => upload.items.map((item) => item.id)),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    const local = buildExperiments(report(RUNS), [GOLDEN, SAFETY], {
      ...INFO,
      environment: "local",
    });
    expect(local[0]?.id).not.toBe(golden?.id);
    expect(local[0]?.create.run_source).toBe("local");
  });

  it("keeps test batches in their own suite", () => {
    const test = buildExperiments(report(RUNS), [GOLDEN], { ...INFO, environment: "test" });
    expect(test[0]?.create).toMatchObject({
      suite_key: "golden-guest-reply-agent-test",
      run_source: "local",
    });
  });

  it("splits a large run into uploads of at most 1,000 results", () => {
    const many = Array.from({ length: 120 }, (_, repeat) => run("golden-wifi-password", repeat));
    const [plan] = buildExperiments(report(many), [GOLDEN], INFO);
    expect(plan?.uploads.length).toBeGreaterThan(1);
    for (const upload of plan?.uploads ?? []) {
      expect(upload.results.length).toBeLessThanOrEqual(1_000);
      // An item and all its results travel together.
      expect(upload.results.length).toBe(upload.items.length * SCORER_NAMES.length);
    }
    expect(plan?.uploads.flatMap((upload) => upload.items)).toHaveLength(120);
  });

  it("skips a dataset with no case runs", () => {
    const onlyGolden = RUNS.filter((row) => row.caseId !== "isolation-1a-asks-1b-key-box");
    expect(buildExperiments(report(onlyGolden), [GOLDEN, SAFETY], INFO)).toHaveLength(1);
  });
});

describe("sendResults", () => {
  it("creates, uploads and completes each experiment with the secret key", async () => {
    const fetchImpl = fakePostHog();
    const warn = vi.fn();
    const summary = await sendResults({
      report: report(RUNS),
      datasets: [GOLDEN, SAFETY],
      info: INFO,
      env: ENV,
      fetchImpl: fetchImpl as typeof fetch,
      warn,
    });
    const [golden, safety] = buildExperiments(report(RUNS), [GOLDEN, SAFETY], INFO);
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
      BASE,
      `${BASE}${golden?.id}/upload/`,
      `${BASE}${golden?.id}/complete/`,
      BASE,
      `${BASE}${safety?.id}/upload/`,
      `${BASE}${safety?.id}/complete/`,
    ]);
    const [, init] = fetchImpl.mock.calls[0] ?? [];
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: "Bearer phs_test",
      "Content-Type": "application/json",
    });
    expect(bodyOf(init)).toEqual(golden?.create);
    expect(bodyOf(fetchImpl.mock.calls[1]?.[1])).toEqual(golden?.uploads[0]);
    expect(summary).toEqual({
      sent: [
        {
          purpose: "golden",
          id: golden?.id,
          url: `https://eu.posthog.com/project/123/ai-evals/evaluations/offline/experiments/${golden?.id}`,
        },
        {
          purpose: "safety",
          id: safety?.id,
          url: `https://eu.posthog.com/project/123/ai-evals/evaluations/offline/experiments/${safety?.id}`,
        },
      ],
      failed: [],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("retries a 503 once with the same body, so PostHog keeps one copy", async () => {
    const fetchImpl = fakePostHog((url, call) =>
      url.endsWith("/upload/") && call === 2 ? 503 : 200,
    );
    const summary = await sendResults({
      report: report(RUNS),
      datasets: [GOLDEN],
      info: INFO,
      env: ENV,
      fetchImpl: fetchImpl as typeof fetch,
      warn: vi.fn(),
    });
    const uploads = fetchImpl.mock.calls.filter(([url]) => String(url).endsWith("/upload/"));
    expect(uploads).toHaveLength(2);
    expect(uploads[0]?.[1]?.body).toBe(uploads[1]?.[1]?.body);
    expect(summary.failed).toEqual([]);
  });

  it("warns and goes on when PostHog refuses, and marks the experiment failed", async () => {
    // A key without offline_evaluation_ingestion:write: every golden request is refused.
    const golden = buildExperiments(report(RUNS), [GOLDEN], INFO)[0];
    const fetchImpl = fakePostHog((url) =>
      url.includes(golden?.id ?? "") || url === BASE ? 403 : 200,
    );
    const warn = vi.fn();
    const summary = await sendResults({
      report: report(RUNS),
      datasets: [GOLDEN, SAFETY],
      info: INFO,
      env: ENV,
      fetchImpl: fetchImpl as typeof fetch,
      warn,
    });
    expect(summary.failed).toEqual(["golden", "safety"]);
    expect(warn).toHaveBeenCalledWith(RESULTS_NOT_SENT_LOG, {
      purpose: "golden",
      error: 'create: PostHog answered 403: {"detail":"nope"}',
    });
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toContain(
      `${BASE}${golden?.id}/fail/`,
    );
    // The warning never holds the key.
    expect(JSON.stringify(warn.mock.calls)).not.toContain("phs_test");
  });

  it("sends the next dataset when one fails mid-way", async () => {
    const golden = buildExperiments(report(RUNS), [GOLDEN], INFO)[0];
    const fetchImpl = fakePostHog((url) => (url === `${BASE}${golden?.id}/upload/` ? 400 : 200));
    const summary = await sendResults({
      report: report(RUNS),
      datasets: [GOLDEN, SAFETY],
      info: INFO,
      env: ENV,
      fetchImpl: fetchImpl as typeof fetch,
      warn: vi.fn(),
    });
    expect(summary.failed).toEqual(["golden"]);
    expect(summary.sent.map((sent) => sent.purpose)).toEqual(["safety"]);
  });

  it("never throws on a network error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const warn = vi.fn();
    const summary = await sendResults({
      report: report(RUNS),
      datasets: [GOLDEN],
      info: INFO,
      env: ENV,
      fetchImpl: fetchImpl as typeof fetch,
      warn,
    });
    expect(summary).toEqual({ sent: [], failed: ["golden"] });
    expect(warn).toHaveBeenCalledWith(RESULTS_NOT_SENT_LOG, {
      purpose: "golden",
      error: "create: TypeError",
    });
  });

  it("sends nothing and warns without a key", async () => {
    const fetchImpl = fakePostHog();
    const warn = vi.fn();
    const summary = await sendResults({
      report: report(RUNS),
      datasets: [GOLDEN],
      info: INFO,
      env: { POSTHOG_PROJECT_ID: "123" },
      fetchImpl: fetchImpl as typeof fetch,
      warn,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(summary.failed).toEqual(["golden"]);
    expect(warn).toHaveBeenCalledWith(RESULTS_NOT_SENT_LOG, { reason: "POSTHOG_API_KEY not set" });
  });
});
