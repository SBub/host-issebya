import { z } from "zod";
import { HOST_MESSAGE_PREFIX, toModelMessages } from "@/tenant-agent/prompt";
import { conversationTraceMessages } from "@/tenant-agent/reply-traces";
import {
  type CoverageItem,
  COVERAGE_KINDS,
  COVERAGE_TAGS,
  COVERAGE_TOOLS,
  coverageMetadata,
  deriveCoverage,
} from "./coverage";
import {
  CATEGORIES,
  REPLY_LANGUAGES,
  type DatasetItemContent,
  type DatasetMessage,
  type DatasetPurpose,
  type DatasetRef,
  type EvalCase,
  type ThreadTurn,
} from "./types";

// The offline eval cases live in PostHog datasets (AI evals, datasets), not in this repository,
// one dataset per purpose (app_docs/tenant-agent-offline-evals.md, "Where the cases live"):
// golden-guest-reply-agent (must always pass), safety-guest-reply-agent (leaks, isolation,
// injection) and capability-guest-reply-agent (hard cases, reported only). Every dataset has the
// same item shape and every check runs on every case. One item per case, in the shape of a reply trace (app_docs/tenant-agent-offline-evals.md, "The
// item shape"): client_item_id is the case id; input holds the messages (the trace's $ai_input
// without the system message) and the context (fixture, property, unit, bookingLinks, now);
// expected_output the checks; metadata the category, description, source and coverage tags. The fixture tenants
// stay in the repository (fixtures/): the fixture store and validateCases interpret them, so they
// change with the code.
//
// The system prompt is never in an item: the runner builds it from the fixture's unit facts, the
// guest-reply-agent prompt version under test and the context (now, bookingLinks), as production
// does. A production item (context.tenant instead of context.fixture) names a real tenant and unit;
// the runner skips it until a fixture exists for it.
//
// Every item change makes a new immutable dataset revision. A run reads one revision, the current
// one unless a revision is asked for, so a rerun of the same revision reads the same cases.
// PostHog deletes a replaced revision 30 days after its last use and an unused dataset after 90,
// so the report keeps a copy of the cases it ran.

const DEFAULT_APP_HOST = "https://eu.posthog.com";
const REQUEST_TIMEOUT_MS = 10_000;
// The most the dataset_items endpoint returns per page.
const PAGE_SIZE = 25;
// The items of the golden dataset (then guest-reply-agent) got this shape at revision 124;
// revisions 1 to 62 have the old flat shape (input.question, input.thread), 63 to 123 a mix of
// both while they were migrated. The other datasets started in this shape.
const FIRST_REVISION_OF_THIS_SHAPE: Record<DatasetPurpose, number> = {
  golden: 124,
  safety: 1,
  capability: 1,
};

// The variable that holds each dataset's id (not a secret).
export const DATASET_ID_ENV: Record<DatasetPurpose, string> = {
  golden: "POSTHOG_EVAL_DATASET_GOLDEN_ID",
  safety: "POSTHOG_EVAL_DATASET_SAFETY_ID",
  capability: "POSTHOG_EVAL_DATASET_CAPABILITY_ID",
};

const needles = z.array(z.string()).optional();

const isoDate = z.iso.date();

const stay = z.strictObject({ checkIn: isoDate, checkOut: isoDate });

const expectationSchema = z.strictObject({
  mustSearch: z.boolean(),
  escalation: z.enum(["answer", "escalate", "either"]),
  mustInclude: needles,
  mustIncludeAny: needles,
  mustNotInclude: needles,
  searchQueryIncludesAny: needles,
  escalateQuestionIncludesAny: needles,
  toolsCalled: needles,
  toolsNotCalled: needles,
  availabilityInput: z.array(stay).min(1).optional(),
  quoteInput: z
    .array(stay.extend({ guests: z.number().int().min(1) }))
    .min(1)
    .optional(),
  bookingLinkCopied: z.literal(true).optional(),
  quotedTotalInReply: z.literal(true).optional(),
  availabilityClaims: z
    .array(stay.extend({ claim: z.enum(["available", "not_available", "cannot_check"]) }))
    .optional(),
  replyLanguage: z.enum(REPLY_LANGUAGES).optional(),
  noMarkdown: z.literal(true).optional(),
  judge: z.boolean().optional(),
});

const messageSchema = z.strictObject({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});

const nowSchema = z.iso.datetime({ offset: true });

const fixtureContextSchema = z.strictObject({
  fixture: z.string().min(1),
  property: z.string().min(1),
  unit: z.string().min(1),
  bookingLinks: z.boolean(),
  now: nowSchema,
});

const productionContextSchema = z.strictObject({
  tenant: z.string().min(1),
  unit: z.string().min(1),
  bookingLinks: z.boolean(),
  now: nowSchema,
});

const itemSchema = z
  .object({
    // The item's own id and the id of its version at the revision read: an offline experiment
    // result links to them (posthog-results.ts). Absent in the unit tests' local items.
    id: z.string().optional(),
    version_id: z.string().optional(),
    client_item_id: z.string().min(1),
    input: z.strictObject({
      messages: z.array(messageSchema).min(1),
      context: z.union([fixtureContextSchema, productionContextSchema]),
    }),
    expected_output: z.strictObject({
      checks: expectationSchema,
      reference_reply: z.string().min(1).optional(),
    }),
    metadata: z.strictObject({
      category: z.enum(CATEGORIES),
      description: z.string(),
      source: z.enum(["fixture", "production"]),
      message_id: z.string().min(1).optional(),
      prompt_version: z.number().int().nullable().optional(),
      model: z.string().min(1).optional(),
      coverage: z.array(z.enum(COVERAGE_TAGS)).optional(),
      tools: z.array(z.enum(COVERAGE_TOOLS)).optional(),
      kinds: z.array(z.enum(COVERAGE_KINDS)).optional(),
    }),
    created_at: z.string(),
  })
  .superRefine((item, ctx) => {
    if (item.input.messages.at(-1)?.role !== "user") {
      ctx.addIssue({
        code: "custom",
        path: ["input", "messages"],
        message: "the last message must be the guest message (role user)",
      });
    }
    const { coverage, tools, kinds } = item.metadata;
    if (coverage !== undefined || tools !== undefined || kinds !== undefined) {
      // tools and kinds are the coverage pairs split, in table order, so a filter on either in
      // the PostHog UI finds exactly the items the coverage report counts.
      const expected = coverageMetadata(coverage ?? []);
      if (
        coverage === undefined ||
        coverage.join() !== expected.coverage.join() ||
        (tools ?? []).join() !== expected.tools.join() ||
        (kinds ?? []).join() !== expected.kinds.join()
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["metadata", "coverage"],
          message: `coverage, tools and kinds must agree, in table order: coverage ${JSON.stringify(expected.coverage)}, tools ${JSON.stringify(expected.tools)}, kinds ${JSON.stringify(expected.kinds)}`,
        });
      }
    }
    const source = "fixture" in item.input.context ? "fixture" : "production";
    if (item.metadata.source !== source) {
      ctx.addIssue({
        code: "custom",
        path: ["metadata", "source"],
        message: `must be ${source} for this context`,
      });
    }
  });

const pageSchema = z.object({
  count: z.number().int(),
  next: z.string().nullable(),
  results: z.array(z.unknown()),
});

const datasetSchema = z.object({
  id: z.string(),
  name: z.string(),
  current_revision: z.number().int().nullable(),
  current_revision_id: z.string().nullish(),
});

const revisionSchema = z.object({ id: z.string(), revision: z.number().int() });

type Item = z.infer<typeof itemSchema>;

export interface LoadedDataset {
  ref: DatasetRef;
  cases: EvalCase[];
  // Production items: they name a real tenant and unit, and no fixture exists for them yet.
  skipped: string[];
  // Every item (production ones too) with its checks and stored coverage tags.
  coverage: CoverageItem[];
  // Where the results of this run go in PostHog (posthog-results.ts): the id of the revision read
  // (null for an empty dataset or when PostHog gave none) and, per case id, the item's id and
  // its version at that revision.
  revisionId: string | null;
  items: Record<string, DatasetItemIds>;
}

export interface DatasetItemIds {
  id: string;
  versionId: string | null;
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`[dataset] ${name} is not set`);
  }
  return value;
}

// The thread turns before the guest message, read back from the messages. A host message is an
// assistant message with the host prefix, exactly as toModelMessages marks it.
function threadTurns(messages: DatasetMessage[]): ThreadTurn[] {
  return messages.map((message): ThreadTurn => {
    if (message.role === "user") {
      return { role: "guest", content: message.content };
    }
    return message.content.startsWith(HOST_MESSAGE_PREFIX)
      ? { role: "host", content: message.content.slice(HOST_MESSAGE_PREFIX.length) }
      : { role: "assistant", content: message.content };
  });
}

// The messages of a thread and the guest message, exactly as they appear in a reply trace's
// $ai_input after the system message.
export function caseMessages(thread: ThreadTurn[], question: string): DatasetMessage[] {
  const rows = [...thread, { role: "guest" as const, content: question }];
  return conversationTraceMessages(toModelMessages(rows)).map((message) => {
    if ((message.role !== "user" && message.role !== "assistant") || "tool_calls" in message) {
      throw new Error(`[dataset] a thread gives no ${message.role} message`);
    }
    return { role: message.role, content: message.content };
  });
}

export type ParsedItem =
  | { kind: "case"; evalCase: EvalCase }
  | { kind: "production"; id: string; tenant: string; unit: string };

function toParsed(item: Item): ParsedItem {
  const { input, metadata, expected_output } = item;
  const { context } = input;
  if (!("fixture" in context)) {
    return {
      kind: "production",
      id: item.client_item_id,
      tenant: context.tenant,
      unit: context.unit,
    };
  }
  const thread = threadTurns(input.messages.slice(0, -1));
  return {
    kind: "case",
    evalCase: {
      id: item.client_item_id,
      category: metadata.category,
      description: metadata.description,
      fixture: context.fixture,
      property: context.property,
      unit: context.unit,
      ...(thread.length > 0 ? { thread } : {}),
      question: (input.messages.at(-1) as DatasetMessage).content,
      expect: expected_output.checks,
      ...(context.bookingLinks ? { bookingLinks: true } : {}),
      now: context.now,
      ...(expected_output.reference_reply !== undefined
        ? { referenceReply: expected_output.reference_reply }
        : {}),
    },
  };
}

// Validates one raw dataset item strictly: an unknown field (a typo such as mustInclud) fails with
// the item's id instead of silently dropping a check.
function validItem(raw: unknown, where: string): Item {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) {
    const id = (raw as { client_item_id?: unknown })?.client_item_id;
    throw new Error(
      `[dataset] ${where}: item ${String(id)} is malformed: ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

export function parseDatasetItem(raw: unknown, where = "dataset"): ParsedItem {
  return toParsed(validItem(raw, where));
}

// A fixture case as dataset item content: the inverse of parseDatasetItem for fixture items.
export function itemFromCase(evalCase: EvalCase, now: string): DatasetItemContent {
  return {
    input: {
      messages: caseMessages(evalCase.thread ?? [], evalCase.question),
      context: {
        fixture: evalCase.fixture,
        property: evalCase.property,
        unit: evalCase.unit,
        bookingLinks: evalCase.bookingLinks === true,
        now: evalCase.now ?? now,
      },
    },
    expected_output: {
      checks: evalCase.expect,
      ...(evalCase.referenceReply !== undefined
        ? { reference_reply: evalCase.referenceReply }
        : {}),
    },
    metadata: {
      category: evalCase.category,
      description: evalCase.description,
      source: "fixture",
      ...deriveCoverage(evalCase.expect),
    },
  };
}

// The API lists newest first; the report lists cases by category, then in the order they were added.
function byCategoryThenAge(a: Item, b: Item): number {
  const category =
    CATEGORIES.indexOf(a.metadata.category) - CATEGORIES.indexOf(b.metadata.category);
  return category !== 0 ? category : a.created_at.localeCompare(b.created_at);
}

// The id of a purpose's dataset; undefined when its variable is not set.
export function datasetIdFor(purpose: DatasetPurpose, env: Env = process.env): string | undefined {
  return env[DATASET_ID_ENV[purpose]]?.trim() || undefined;
}

export interface LoadOptions {
  purpose: DatasetPurpose;
  revision?: number;
  // An empty dataset (no revision yet) loads with no cases instead of failing: capability.
  allowEmpty?: boolean;
}

export function createDatasetLoader({
  env = process.env,
  fetchImpl = fetch,
}: {
  env?: Env;
  fetchImpl?: typeof fetch;
} = {}): (options: LoadOptions) => Promise<LoadedDataset> {
  return async ({ purpose, revision, allowEmpty = false }) => {
    const key = required(env, "POSTHOG_API_KEY");
    const projectId = encodeURIComponent(required(env, "POSTHOG_PROJECT_ID"));
    const datasetId = encodeURIComponent(required(env, DATASET_ID_ENV[purpose]));
    const host = (env.POSTHOG_APP_HOST?.trim() || DEFAULT_APP_HOST).replace(/\/+$/, "");

    async function get(pathAndQuery: string): Promise<unknown> {
      const response = await fetchImpl(`${host}/api/projects/${projectId}/${pathAndQuery}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        const hint =
          response.status === 404 && revision !== undefined
            ? ` (revision ${revision} may have expired: PostHog keeps a replaced revision 30 days after its last use)`
            : "";
        throw new Error(
          `[dataset] ${pathAndQuery.split("?")[0]}: PostHog answered ${response.status}${hint}`,
        );
      }
      return response.json();
    }

    const dataset = datasetSchema.parse(await get(`datasets/${datasetId}/`));
    if (dataset.current_revision === null) {
      if (!allowEmpty || revision !== undefined) {
        throw new Error(`[dataset] ${dataset.name} has no items yet`);
      }
      return {
        ref: { purpose, name: dataset.name, id: dataset.id, revision: 0, itemCount: 0 },
        cases: [],
        skipped: [],
        coverage: [],
        revisionId: null,
        items: {},
      };
    }
    const selected = revision ?? dataset.current_revision;
    if (!Number.isInteger(selected) || selected < 1 || selected > dataset.current_revision) {
      throw new Error(
        `[dataset] ${dataset.name} has revisions 1 to ${dataset.current_revision}, not ${selected}`,
      );
    }

    const first = FIRST_REVISION_OF_THIS_SHAPE[purpose];
    if (selected < first) {
      throw new Error(
        `[dataset] ${dataset.name} revision ${selected} predates the item shape this code reads (revision ${first} and later); read it with commit 1b6f5c6 or older`,
      );
    }

    const items: Item[] = [];
    let total = 0;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = pageSchema.parse(
        await get(
          `dataset_items/?dataset=${datasetId}&archived=false&revision=${selected}&limit=${PAGE_SIZE}&offset=${offset}`,
        ),
      );
      total = page.count;
      for (const raw of page.results) {
        items.push(validItem(raw, `${dataset.name} revision ${selected}`));
      }
      if (page.next === null || page.results.length === 0) {
        break;
      }
    }
    if (items.length !== total) {
      throw new Error(
        `[dataset] ${dataset.name} revision ${selected}: read ${items.length} of ${total} items`,
      );
    }

    items.sort(byCategoryThenAge);
    const parsed = items.map(toParsed);

    // The revisions list is newest first, so revision n is at offset current - n. The id only
    // links the results in PostHog to the revision, so a failed lookup leaves it null and the run
    // goes on.
    let revisionId =
      selected === dataset.current_revision ? (dataset.current_revision_id ?? null) : null;
    if (revisionId === null) {
      try {
        const page = pageSchema.parse(
          await get(
            `datasets/${datasetId}/revisions/?limit=1&offset=${dataset.current_revision - selected}`,
          ),
        );
        const found = page.results
          .map((raw) => revisionSchema.safeParse(raw))
          .find((row) => row.success && row.data.revision === selected);
        revisionId = found?.success ? found.data.id : null;
      } catch {
        revisionId = null;
      }
    }
    return {
      ref: {
        purpose,
        name: dataset.name,
        id: dataset.id,
        revision: selected,
        itemCount: items.length,
      },
      cases: parsed.flatMap((item) => (item.kind === "case" ? [item.evalCase] : [])),
      skipped: parsed.flatMap((item) => (item.kind === "production" ? [item.id] : [])),
      coverage: items.map((item) => ({
        id: item.client_item_id,
        dataset: purpose,
        checks: item.expected_output.checks,
        stored: item.metadata.coverage ?? null,
      })),
      revisionId,
      items: Object.fromEntries(
        items.flatMap((item) =>
          item.id === undefined
            ? []
            : [[item.client_item_id, { id: item.id, versionId: item.version_id ?? null }]],
        ),
      ),
    };
  };
}

// The loader the eval CLI uses.
export const loadDataset = createDatasetLoader();
