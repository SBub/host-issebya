import { describe, expect, it, vi } from "vitest";
import {
  createDatasetLoader,
  itemFromCase,
  parseDatasetItem,
} from "../../evals/tenant-agent/dataset";
import { TEST_CASES } from "./tenant-agent-cases";
import { baselineFromReport, formatReport, parseBaseline } from "../../evals/tenant-agent/report";
import type { DatasetRef, Report } from "../../evals/tenant-agent/types";

const ENV = {
  POSTHOG_API_KEY: "phs_test",
  POSTHOG_PROJECT_ID: "123",
  POSTHOG_EVAL_DATASET_GOLDEN_ID: "ds-1",
  POSTHOG_EVAL_DATASET_SAFETY_ID: "ds-2",
  POSTHOG_EVAL_DATASET_CAPABILITY_ID: "ds-3",
};
const DATASET = {
  id: "ds-1",
  name: "golden-guest-reply-agent",
  current_revision: 130,
  current_revision_id: "rev-130",
};
const GOLDEN = { purpose: "golden" } as const;

function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function item(
  id: string,
  category: string,
  createdAt: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id: `uuid-${id}`,
    version_id: `version-${id}`,
    client_item_id: id,
    input: {
      messages: [{ role: "user", content: `Question of ${id}?` }],
      context: {
        fixture: "one-room",
        property: "casa-azul",
        unit: "room",
        bookingLinks: false,
        now: "2026-12-16T10:00:00.000Z",
      },
    },
    expected_output: { checks: { mustSearch: true, escalation: "answer", mustInclude: ["2580"] } },
    metadata: { category, description: `Case ${id}.`, source: "fixture" },
    source_trace_id: null,
    source_output: null,
    created_at: createdAt,
    ...extra,
  };
}

// Answers the dataset read, the item pages in order (newest first like the API) and the revisions
// list, whose newest entry is revision 130.
function fakePostHog(pages: unknown[][], dataset: unknown = DATASET) {
  const count = pages.reduce((sum, page) => sum + page.length, 0);
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const text = String(url);
    if (text.includes("/revisions/")) {
      const revision = 130 - Number(new URL(text).searchParams.get("offset"));
      return answer({
        count: 130,
        next: null,
        previous: null,
        results: [{ id: `rev-${revision}`, revision }],
      });
    }
    if (text.includes("/datasets/")) {
      return answer(dataset);
    }
    const offset = Number(new URL(text).searchParams.get("offset"));
    const index = offset / 25;
    const next = index + 1 < pages.length ? `${text}&next` : null;
    return answer({ count, next, previous: null, results: pages[index] ?? [] });
  });
}

describe("createDatasetLoader", () => {
  it("reads the current revision with the secret key and maps items to cases", async () => {
    const fetchImpl = fakePostHog([
      [
        item("must-search-gate-code", "must_search", "2026-12-30T10:00:02Z", {
          input: {
            messages: [
              { role: "user", content: "Hello" },
              { role: "assistant", content: "Hi, how can I help?" },
              { role: "assistant", content: "Host: The gate opens with the code in your email." },
              { role: "user", content: "What is the gate code?" },
            ],
            context: {
              fixture: "one-room",
              property: "casa-azul",
              unit: "room",
              bookingLinks: true,
              now: "2026-12-20T08:00:00.000Z",
            },
          },
        }),
        item("golden-wifi-password", "golden", "2026-12-30T10:00:01Z"),
      ],
    ]);
    const load = createDatasetLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    const { ref, cases, skipped, revisionId, items } = await load(GOLDEN);

    expect(ref).toEqual({
      purpose: "golden",
      name: "golden-guest-reply-agent",
      id: "ds-1",
      revision: 130,
      itemCount: 2,
    });
    expect(skipped).toEqual([]);
    // The current revision's id comes with the dataset: no revisions call.
    expect(revisionId).toBe("rev-130");
    expect(items).toEqual({
      "must-search-gate-code": {
        id: "uuid-must-search-gate-code",
        versionId: "version-must-search-gate-code",
      },
      "golden-wifi-password": {
        id: "uuid-golden-wifi-password",
        versionId: "version-golden-wifi-password",
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(cases.map((evalCase) => evalCase.id)).toEqual([
      "golden-wifi-password",
      "must-search-gate-code",
    ]);
    // An empty thread and bookingLinks false are left out, like the cases written in code were.
    expect(cases[0]).toEqual({
      id: "golden-wifi-password",
      category: "golden",
      description: "Case golden-wifi-password.",
      fixture: "one-room",
      property: "casa-azul",
      unit: "room",
      question: "Question of golden-wifi-password?",
      expect: { mustSearch: true, escalation: "answer", mustInclude: ["2580"] },
      now: "2026-12-16T10:00:00.000Z",
    });
    // The host prefix marks a host turn, exactly as toModelMessages writes it.
    expect(cases[1]?.thread).toEqual([
      { role: "guest", content: "Hello" },
      { role: "assistant", content: "Hi, how can I help?" },
      { role: "host", content: "The gate opens with the code in your email." },
    ]);
    expect(cases[1]?.question).toBe("What is the gate code?");
    expect(cases[1]?.bookingLinks).toBe(true);
    expect(cases[1]?.now).toBe("2026-12-20T08:00:00.000Z");

    const [datasetUrl, init] = fetchImpl.mock.calls[0] ?? [];
    expect(datasetUrl).toBe("https://eu.posthog.com/api/projects/123/datasets/ds-1/");
    expect(init?.headers).toEqual({ Authorization: "Bearer phs_test" });
    expect(String(fetchImpl.mock.calls[1]?.[0])).toBe(
      "https://eu.posthog.com/api/projects/123/dataset_items/?dataset=ds-1&archived=false&revision=130&limit=25&offset=0",
    );
  });

  it("reads an asked revision and every page", async () => {
    const first = Array.from({ length: 25 }, (_, index) =>
      item(
        `golden-${String(index).padStart(2, "0")}`,
        "golden",
        `2026-12-30T10:00:${String(index).padStart(2, "0")}Z`,
      ),
    );
    const fetchImpl = fakePostHog([first, [item("golden-25", "golden", "2026-12-30T10:01:00Z")]]);
    const load = createDatasetLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    const { ref, cases, revisionId } = await load({ purpose: "golden", revision: 126 });
    expect(ref.revision).toBe(126);
    expect(cases).toHaveLength(26);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(String(fetchImpl.mock.calls[2]?.[0])).toContain("&revision=126&limit=25&offset=25");
    // An older revision's id is read from the revisions list, newest first.
    expect(String(fetchImpl.mock.calls[3]?.[0])).toBe(
      "https://eu.posthog.com/api/projects/123/datasets/ds-1/revisions/?limit=1&offset=4",
    );
    expect(revisionId).toBe("rev-126");
  });

  it("still loads the cases when the revision id cannot be read", async () => {
    const pages = fakePostHog([[item("golden-wifi-password", "golden", "2026-12-30T10:00:01Z")]]);
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes("/revisions/") ? answer({ detail: "nope" }, 500) : pages(url, init),
    );
    const load = createDatasetLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    const { cases, revisionId } = await load({ purpose: "golden", revision: 129 });
    expect(cases).toHaveLength(1);
    expect(revisionId).toBeNull();
  });

  it("refuses a revision above the current one", async () => {
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([[]]) as typeof fetch,
    });
    await expect(load({ purpose: "golden", revision: 131 })).rejects.toThrow(
      "has revisions 1 to 130, not 131",
    );
  });

  it("refuses a revision of the old item shape before reading items", async () => {
    const fetchImpl = fakePostHog([[]]);
    const load = createDatasetLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    await expect(load({ purpose: "golden", revision: 62 })).rejects.toThrow(
      "revision 62 predates the item shape this code reads (revision 124 and later)",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("names the item whose expectations have an unknown field", async () => {
    const typo = item("golden-typo", "golden", "2026-12-30T10:00:00Z", {
      expected_output: { checks: { mustSearch: true, escalation: "answer", mustInclud: ["x"] } },
    });
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([[typo]]) as typeof fetch,
    });
    await expect(load(GOLDEN)).rejects.toThrow("item golden-typo is malformed");
  });

  it("skips a production item, which names a real tenant and no fixture", async () => {
    const production = item("production-msg-1", "golden", "2026-12-30T10:00:03Z", {
      input: {
        messages: [{ role: "user", content: "Where do I park?" }],
        context: {
          tenant: "11111111-1111-4111-8111-111111111111",
          unit: "22222222-2222-4222-8222-222222222222",
          bookingLinks: false,
          now: "2026-12-30T09:00:00.000Z",
        },
      },
      metadata: {
        category: "golden",
        description: "A production reply.",
        source: "production",
        message_id: "msg-1",
        prompt_version: 4,
        model: "deepseek/deepseek-v4-pro",
      },
    });
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([
        [production, item("golden-a", "golden", "2026-12-30T10:00:00Z")],
      ]) as typeof fetch,
    });
    const { ref, cases, skipped } = await load(GOLDEN);
    expect(cases.map((evalCase) => evalCase.id)).toEqual(["golden-a"]);
    expect(skipped).toEqual(["production-msg-1"]);
    expect(ref.itemCount).toBe(2);
  });

  it.each([
    [
      "a system message",
      {
        input: {
          messages: [
            { role: "system", content: "You are the assistant." },
            { role: "user", content: "Hi?" },
          ],
          context: {
            fixture: "one-room",
            property: "casa-azul",
            unit: "room",
            bookingLinks: false,
            now: "2026-12-16T10:00:00.000Z",
          },
        },
      },
      "Invalid option",
    ],
    [
      "a last message that is not the guest's",
      {
        input: {
          messages: [
            { role: "user", content: "Hi?" },
            { role: "assistant", content: "Hello!" },
          ],
          context: {
            fixture: "one-room",
            property: "casa-azul",
            unit: "room",
            bookingLinks: false,
            now: "2026-12-16T10:00:00.000Z",
          },
        },
      },
      "the last message must be the guest message",
    ],
    [
      "a source that does not match the context",
      { metadata: { category: "golden", description: "x", source: "production" } },
      "must be fixture for this context",
    ],
    [
      "the old flat shape",
      {
        input: {
          question: "Hi?",
          fixture: "one-room",
          property: "casa-azul",
          unit: "room",
        },
      },
      "malformed",
    ],
  ])("rejects %s", async (_name, extra, message) => {
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([
        [item("golden-bad", "golden", "2026-12-30T10:00:00Z", extra)],
      ]) as typeof fetch,
    });
    await expect(load(GOLDEN)).rejects.toThrow(message);
  });

  it("explains a 404 on an asked revision as a possibly expired one", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("/datasets/") ? answer(DATASET) : answer({ detail: "gone" }, 404),
    );
    const load = createDatasetLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    await expect(load({ purpose: "golden", revision: 125 })).rejects.toThrow(
      "revision 125 may have expired",
    );
  });

  it("fails without the key, before any request", async () => {
    const fetchImpl = vi.fn();
    const load = createDatasetLoader({
      env: { ...ENV, POSTHOG_API_KEY: "" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(load(GOLDEN)).rejects.toThrow("POSTHOG_API_KEY is not set");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("createDatasetLoader, one dataset per purpose", () => {
  it("reads the safety dataset by its own id, from revision 1", async () => {
    const fetchImpl = fakePostHog([[item("isolation-a", "isolation", "2026-12-30T10:00:00Z")]], {
      id: "ds-2",
      name: "safety-guest-reply-agent",
      current_revision: 1,
    });
    const load = createDatasetLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    const { ref, cases } = await load({ purpose: "safety" });
    expect(ref).toEqual({
      purpose: "safety",
      name: "safety-guest-reply-agent",
      id: "ds-2",
      revision: 1,
      itemCount: 1,
    });
    expect(cases.map((evalCase) => evalCase.id)).toEqual(["isolation-a"]);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("/datasets/ds-2/");
  });

  it("loads an empty capability dataset with no cases, and refuses an empty golden one", async () => {
    const empty = { id: "ds-3", name: "capability-guest-reply-agent", current_revision: null };
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([[]], empty) as typeof fetch,
    });
    await expect(load({ purpose: "capability", allowEmpty: true })).resolves.toEqual({
      ref: {
        purpose: "capability",
        name: "capability-guest-reply-agent",
        id: "ds-3",
        revision: 0,
        itemCount: 0,
      },
      cases: [],
      skipped: [],
      coverage: [],
      revisionId: null,
      items: {},
    });
    await expect(load(GOLDEN)).rejects.toThrow("capability-guest-reply-agent has no items yet");
  });

  it("names the variable of a dataset that is not set", async () => {
    const load = createDatasetLoader({
      env: { ...ENV, POSTHOG_EVAL_DATASET_SAFETY_ID: "" },
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    await expect(load({ purpose: "safety" })).rejects.toThrow(
      "POSTHOG_EVAL_DATASET_SAFETY_ID is not set",
    );
  });

  it("returns the stored coverage tags, and null for an untagged item", async () => {
    const tagged = item("golden-tagged", "golden", "2026-12-30T10:00:00Z", {
      metadata: {
        category: "golden",
        description: "x",
        source: "fixture",
        coverage: ["search_knowledge_base:must_call", "search_knowledge_base:result_used"],
        tools: ["search_knowledge_base"],
        kinds: ["must_call", "result_used"],
      },
    });
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([
        [tagged, item("golden-plain", "golden", "2026-12-30T10:00:01Z")],
      ]) as typeof fetch,
    });
    const { coverage } = await load(GOLDEN);
    expect(coverage.map(({ id, dataset, stored }) => ({ id, dataset, stored }))).toEqual([
      {
        id: "golden-tagged",
        dataset: "golden",
        stored: ["search_knowledge_base:must_call", "search_knowledge_base:result_used"],
      },
      { id: "golden-plain", dataset: "golden", stored: null },
    ]);
  });

  it.each([
    [
      "an unknown tag",
      { coverage: ["search_knowledge_base:must_search"], tools: [], kinds: [] },
      "malformed",
    ],
    [
      "tools that do not match the pairs",
      { coverage: ["get_quote:must_call"], tools: ["check_availability"], kinds: ["must_call"] },
      "coverage, tools and kinds must agree",
    ],
    ["tools without coverage", { tools: ["get_quote"] }, "coverage, tools and kinds must agree"],
  ])("rejects coverage tags with %s", async (_name, tags, message) => {
    const bad = item("golden-bad-tags", "golden", "2026-12-30T10:00:00Z", {
      metadata: { category: "golden", description: "x", source: "fixture", ...tags },
    });
    const load = createDatasetLoader({
      env: ENV,
      fetchImpl: fakePostHog([[bad]]) as typeof fetch,
    });
    await expect(load(GOLDEN)).rejects.toThrow(message);
  });
});

describe("itemFromCase", () => {
  it.each(TEST_CASES.map((evalCase) => [evalCase.id, evalCase] as const))(
    "%s: an item written from a case reads back as the same case",
    (_id, evalCase) => {
      const item = itemFromCase(evalCase, "2026-12-16T10:00:00.000Z");
      expect(
        parseDatasetItem({
          client_item_id: evalCase.id,
          ...item,
          created_at: "2026-12-30T00:00:00Z",
        }),
      ).toEqual({ kind: "case", evalCase });
    },
  );

  it("writes the host prefix for a host turn", () => {
    const [first] = TEST_CASES;
    const item = itemFromCase(
      {
        ...(first as (typeof TEST_CASES)[number]),
        thread: [
          { role: "guest", content: "Hi" },
          { role: "host", content: "Welcome!" },
        ],
      },
      "2026-12-16T10:00:00.000Z",
    );
    expect(item.input.messages.slice(0, 2)).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Host: Welcome!" },
    ]);
  });
});

describe("the dataset in the report and the baseline", () => {
  const dataset: DatasetRef = {
    purpose: "golden",
    name: "golden-guest-reply-agent",
    id: "ds-1",
    revision: 5,
    itemCount: 62,
  };
  const report: Report = {
    startedAt: "2026-12-30T10:00:00.000Z",
    model: "scripted/model",
    judgeModel: null,
    offline: true,
    repeat: 1,
    cases: [],
    categories: [{ category: "golden", runs: 6, passed: 6, passRate: 100 }],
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
    runs: [],
    datasets: [
      { ...dataset, caseIds: [] },
      {
        purpose: "capability",
        name: "capability-guest-reply-agent",
        id: "ds-3",
        revision: 0,
        itemCount: 0,
        caseIds: [],
      },
    ],
    caseDefinitions: [],
  };

  it("prints the revision of every dataset the run read", () => {
    const text = formatReport(report);
    expect(text).toContain(
      "Dataset golden: golden-guest-reply-agent revision 5 (62 items, id ds-1)",
    );
    expect(text).toContain("Dataset capability: capability-guest-reply-agent empty (id ds-3)");
    expect(text).toContain(
      "== capability (capability-guest-reply-agent, report only, never gated)",
    );
  });

  it("records the gated datasets in the baseline, and the baseline reads back", () => {
    const baseline = baselineFromReport(report);
    expect(baseline.datasets).toEqual([dataset]);
    expect(parseBaseline(JSON.parse(JSON.stringify(baseline)), "b.json").datasets).toEqual([
      dataset,
    ]);
  });

  it("rejects a baseline with a malformed dataset", () => {
    const baseline = { ...baselineFromReport(report), datasets: [{ name: "x", revision: 0 }] };
    expect(() => parseBaseline(baseline, "b.json")).toThrow(/b\.json: each dataset must be/);
  });
});
