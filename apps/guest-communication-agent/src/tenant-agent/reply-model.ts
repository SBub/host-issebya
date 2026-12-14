import { generateText, type ModelMessage } from "ai";
import { MODEL } from "@/agent/run-model";
import { openrouter } from "@/lib/openrouter";

// A reasoning model spends thinking tokens from the same budget (see run-model.ts).
const MAX_OUTPUT_TOKENS = 1000;

export interface GeneratedReply {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  startedAt: string;
  finishedAt: string;
}

// One model call, no tools. An empty reply throws so the Inngest step retries it.
export async function generateReply(
  system: string,
  messages: ModelMessage[],
): Promise<GeneratedReply> {
  const startedAt = new Date().toISOString();
  const result = await generateText({
    model: openrouter.chat(MODEL),
    system,
    messages,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    experimental_telemetry: { isEnabled: true, functionId: "tenant_agent.guest_reply" },
  });
  const text = result.text.trim();
  if (text.length === 0) {
    throw new Error(`[tenant-agent] empty model reply (finishReason ${result.finishReason})`);
  }
  return {
    text,
    model: MODEL,
    inputTokens: result.usage.inputTokens ?? null,
    outputTokens: result.usage.outputTokens ?? null,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}
