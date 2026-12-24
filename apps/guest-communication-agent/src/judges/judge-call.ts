import { generateText, Output } from "ai";
import type { z } from "zod";
import { openRouterCostUsd, openrouter } from "@/lib/openrouter";
import { type LlmCallUsage, llmCallError, PaidCallError } from "@/tenant-agent/llm-calls";

export interface JudgeCallResult<T> {
  output: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// One structured judge call. Throws on any error, so withLlmCallRecord writes an error row and the
// Inngest step retries. LANDMINE: the SDK throws on invalid or off-schema JSON after the response
// was paid for, and its error carries no OpenRouter cost; the usage captured in onFinish (which runs
// before the output is parsed) goes on a PaidCallError so the error row keeps the cost.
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
  let paid: LlmCallUsage | null = null;
  try {
    const result = await generateText({
      model: openrouter.chat(model),
      system,
      prompt,
      output: Output.object({ schema }),
      maxRetries: 1,
      onFinish: (event) => {
        paid = {
          model: event.response.modelId || model,
          inputTokens: event.usage.inputTokens ?? 0,
          outputTokens: event.usage.outputTokens ?? 0,
          costUsd: openRouterCostUsd(event.response.body) ?? 0,
        };
      },
    });
    return {
      output: result.output as T,
      model: result.response.modelId || model,
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
      costUsd: openRouterCostUsd(result.response.body) ?? 0,
    };
  } catch (error) {
    if (paid && !(error instanceof PaidCallError)) {
      throw new PaidCallError(llmCallError(error), paid, { cause: error });
    }
    throw error;
  }
}
