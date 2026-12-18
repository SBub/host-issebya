import { createOpenAI } from "@ai-sdk/openai";

// OpenRouter exposes an OpenAI-compatible API, so this wraps it with
// @ai-sdk/openai's createOpenAI pointed at OpenRouter's base URL rather than
// using a dedicated OpenRouter SDK. run-model.ts, evals/executors.ts, and
// tool-calling.scorer.ts all import this one client: a fix here covers all
// three, no per-call-site changes needed.

// LANDMINE: StreamLake (an OpenRouter backend for deepseek/deepseek-v4-pro)
// returns degenerate near-empty completions for this model, confirmed via
// OpenRouter's own Activity dashboard cross-referenced against a real
// production incident (finishReason "stop", ~90 output tokens, empty
// text/toolCalls/content/reasoning/warnings, see run-model.ts's empty-
// completion diagnostics). @ai-sdk/openai's providerOptions.openai is a
// closed zod schema with no passthrough for unknown keys, so OpenRouter's
// own provider fields (https://openrouter.ai/docs/features/provider-routing)
// can only be injected via a fetch override, not providerOptions. This
// override injects provider.ignore.
const EXCLUDED_OPENROUTER_PROVIDERS = ["streamlake"];

export function injectProviderExclusions(
  init: RequestInit | undefined,
  requireParameters: boolean,
): RequestInit | undefined {
  if (typeof init?.body !== "string") return init;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(init.body);
  } catch {
    return init;
  }
  const existingIgnore = (body.provider as { ignore?: string[] } | undefined)?.ignore ?? [];
  body.provider = {
    ...(body.provider as Record<string, unknown> | undefined),
    ignore: [...new Set([...existingIgnore, ...EXCLUDED_OPENROUTER_PROVIDERS])],
    ...(requireParameters ? { require_parameters: true } : {}),
  };
  // OpenRouter usage accounting: the response's usage.cost is the call's cost in USD, recorded
  // in llm_call (issue #59). Same closed-schema reason as provider.ignore above.
  body.usage = { ...(body.usage as Record<string, unknown> | undefined), include: true };
  return { ...init, body: JSON.stringify(body) };
}

// The cost in USD of one OpenRouter response body, null when it is missing or not a valid amount.
export function openRouterCostUsd(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const usage = (body as { usage?: unknown }).usage;
  if (typeof usage !== "object" || usage === null) return null;
  const cost = (usage as { cost?: unknown }).cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null;
}

// LANDMINE: only the guest reply calls force a tool call (send_reply), so only
// openrouterToolChoice sends provider.require_parameters: OpenRouter then
// routes only to providers that honour every request parameter, tool_choice
// included. Embeddings, the M1 agent, judges and evals use the plain client.
function openRouterClient(requireParameters: boolean) {
  return createOpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: "https://openrouter.ai/api/v1",
    // Opt-in header that surfaces which backend provider served each request
    // under response.body.openrouter_metadata.endpoints
    // (https://openrouter.ai/docs/api-reference/chat-completion), without it
    // there's no way to tell AtlasCloud from StreamLake short of manually
    // cross-referencing OpenRouter's own dashboard by timestamp, which is how
    // the StreamLake issue above was originally diagnosed.
    headers: { "X-OpenRouter-Metadata": "enabled" },
    fetch: (input, init) => fetch(input, injectProviderExclusions(init, requireParameters)),
  });
}

export const openrouter = openRouterClient(false);
export const openrouterToolChoice = openRouterClient(true);
