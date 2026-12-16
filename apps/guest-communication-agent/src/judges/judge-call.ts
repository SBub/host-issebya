import { generateText, Output } from "ai";
import type { z } from "zod";
import { openRouterCostUsd, openrouter } from "@/lib/openrouter";

export interface JudgeCallResult<T> {
  output: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// One structured judge call. Throws on any error (also invalid JSON), so withLlmCallRecord writes
// an error row and the Inngest step retries.
export async function callJudge<T>({
  model,
  system,
  prompt,
  schema,
}: {
  model: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
}): Promise<JudgeCallResult<T>> {
  const result = await generateText({
    model: openrouter.chat(model),
    system,
    prompt,
    output: Output.object({ schema }),
    maxRetries: 1,
  });
  return {
    output: result.output as T,
    model: result.response.modelId || model,
    inputTokens: result.usage.inputTokens ?? 0,
    outputTokens: result.usage.outputTokens ?? 0,
    costUsd: openRouterCostUsd(result.response.body) ?? 0,
  };
}
