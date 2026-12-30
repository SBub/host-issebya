import { z } from "zod";

// The model prompts live in PostHog prompt management, not in this repository. A prompt is fetched
// by name at the label "production" in every environment (prod, staging, preview, CI evals):
// publishing a version and releasing it are separate steps, and moving the label back is the
// rollback. Experiments happen locally by editing the prompt in PostHog. Fetches are cached per
// name for CACHE_TTL_MS; when a refetch fails, the last good version is used. With nothing cached a
// failed fetch throws, so the caller's step retries (guest-reply's onFailure then sends the fallback
// reply).

export const PROMPT_NAMES = {
  guestReply: "guest-reply-agent",
  groundedness: "judge-groundedness",
  escalation: "judge-escalation",
} as const;

type PromptName = (typeof PROMPT_NAMES)[keyof typeof PROMPT_NAMES];

export interface PromptVersion {
  name: string;
  version: number;
  text: string;
  // The version's config object from PostHog, {} when it has none.
  config: Record<string, unknown>;
}

export type LoadPrompt = (name: PromptName) => Promise<PromptVersion>;

const DEFAULT_APP_HOST = "https://eu.posthog.com";
const PROMPT_LABEL = "production";
const CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;

const responseSchema = z.object({
  name: z.string(),
  version: z.number().int(),
  prompt: z.string(),
  config: z.record(z.string(), z.unknown()).nullish(),
});

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`[prompts] ${name} is not set`);
  }
  return value;
}

export function createPromptLoader({
  env = process.env,
  fetchImpl = fetch,
  now = () => Date.now(),
  warn = (message: string, fields: Record<string, unknown>) => console.warn(message, fields),
}: {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: () => number;
  warn?: (message: string, fields: Record<string, unknown>) => void;
} = {}): LoadPrompt {
  const cache = new Map<string, { value: PromptVersion; fetchedAt: number }>();

  async function fetchPrompt(name: PromptName): Promise<PromptVersion> {
    const key = required(env, "POSTHOG_API_KEY");
    const projectId = required(env, "POSTHOG_PROJECT_ID");
    const host = (env.POSTHOG_APP_HOST?.trim() || DEFAULT_APP_HOST).replace(/\/+$/, "");
    const url = `${host}/api/environments/${encodeURIComponent(projectId)}/llm_prompts/name/${encodeURIComponent(name)}/?label=${PROMPT_LABEL}`;
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`[prompts] ${name}@${PROMPT_LABEL}: PostHog answered ${response.status}`);
    }
    const body = responseSchema.parse(await response.json());
    return { name: body.name, version: body.version, text: body.prompt, config: body.config ?? {} };
  }

  return async (name) => {
    const cached = cache.get(name);
    if (cached && now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.value;
    }
    try {
      const value = await fetchPrompt(name);
      cache.set(name, { value, fetchedAt: now() });
      return value;
    } catch (error) {
      if (cached) {
        warn("[prompts] refetch failed, using the cached version", {
          name,
          version: cached.value.version,
          error: error instanceof Error ? error.message : String(error),
        });
        return cached.value;
      }
      throw error;
    }
  };
}

// The loader the app uses: one cache per process.
export const loadPrompt: LoadPrompt = createPromptLoader();

// Fills every {{variable}} of a prompt. A variable without a value throws: a prompt version that
// expects input the code does not give must fail loudly, not reach the model half filled.
export function compilePrompt(text: string, variables: Record<string, string>): string {
  return text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, name: string) => {
    const value = variables[name];
    if (value === undefined) {
      throw new Error(`[prompts] no value for the variable {{${name}}}`);
    }
    return value;
  });
}
