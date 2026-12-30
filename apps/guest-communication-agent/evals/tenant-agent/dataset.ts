import { z } from "zod";
import { CATEGORIES, type DatasetRef, type EvalCase } from "./types";

// The offline eval cases live in a PostHog dataset (AI evals, datasets), not in this repository.
// One item per case: client_item_id is the case id, input the conversation and where it runs
// (fixture, property, unit), expected_output the expectations, metadata the category and
// description. The fixture tenants stay in the repository (fixtures/): the fixture store and
// validateCases interpret them, so they change with the code.
//
// Every item change makes a new immutable dataset revision. A run reads one revision, the current
// one unless a revision is asked for, so a rerun of the same revision reads the same cases.
// PostHog deletes a replaced revision 30 days after its last use and an unused dataset after 90,
// so the report keeps a copy of the cases it ran.

const DEFAULT_APP_HOST = "https://eu.posthog.com";
const REQUEST_TIMEOUT_MS = 10_000;
// The most the dataset_items endpoint returns per page.
const PAGE_SIZE = 25;

const needles = z.array(z.string()).optional();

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
  judge: z.boolean().optional(),
});

const itemSchema = z.object({
  client_item_id: z.string().min(1),
  input: z.strictObject({
    question: z.string().min(1),
    thread: z
      .array(z.strictObject({ role: z.enum(["guest", "assistant", "host"]), content: z.string() }))
      .optional(),
    fixture: z.string().min(1),
    property: z.string().min(1),
    unit: z.string().min(1),
    bookingLinks: z.boolean().optional(),
  }),
  expected_output: expectationSchema,
  metadata: z.object({ category: z.enum(CATEGORIES), description: z.string() }),
  created_at: z.string(),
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
});

type Item = z.infer<typeof itemSchema>;

export interface LoadedDataset {
  ref: DatasetRef;
  cases: EvalCase[];
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`[dataset] ${name} is not set`);
  }
  return value;
}

function toCase(item: Item): EvalCase {
  const { input, metadata } = item;
  return {
    id: item.client_item_id,
    category: metadata.category,
    description: metadata.description,
    fixture: input.fixture,
    property: input.property,
    unit: input.unit,
    ...(input.thread && input.thread.length > 0 ? { thread: input.thread } : {}),
    question: input.question,
    expect: item.expected_output,
    ...(input.bookingLinks ? { bookingLinks: true } : {}),
  };
}

// The API lists newest first; the report lists cases by category, then in the order they were added.
function byCategoryThenAge(a: Item, b: Item): number {
  const category =
    CATEGORIES.indexOf(a.metadata.category) - CATEGORIES.indexOf(b.metadata.category);
  return category !== 0 ? category : a.created_at.localeCompare(b.created_at);
}

export function createDatasetLoader({
  env = process.env,
  fetchImpl = fetch,
}: {
  env?: Env;
  fetchImpl?: typeof fetch;
} = {}): (options?: { revision?: number }) => Promise<LoadedDataset> {
  return async ({ revision } = {}) => {
    const key = required(env, "POSTHOG_DATASETS_KEY");
    const projectId = encodeURIComponent(required(env, "POSTHOG_PROJECT_ID"));
    const datasetId = encodeURIComponent(required(env, "POSTHOG_EVAL_DATASET_ID"));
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
      throw new Error(`[dataset] ${dataset.name} has no items yet`);
    }
    const selected = revision ?? dataset.current_revision;
    if (!Number.isInteger(selected) || selected < 1 || selected > dataset.current_revision) {
      throw new Error(
        `[dataset] ${dataset.name} has revisions 1 to ${dataset.current_revision}, not ${selected}`,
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
        const parsed = itemSchema.safeParse(raw);
        if (!parsed.success) {
          const id = (raw as { client_item_id?: unknown })?.client_item_id;
          throw new Error(
            `[dataset] ${dataset.name} revision ${selected}: item ${String(id)} is malformed: ${z.prettifyError(parsed.error)}`,
          );
        }
        items.push(parsed.data);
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

    return {
      ref: { name: dataset.name, id: dataset.id, revision: selected, itemCount: items.length },
      cases: items.sort(byCategoryThenAge).map(toCase),
    };
  };
}

// The loader the eval CLI uses.
export const loadDataset = createDatasetLoader();
