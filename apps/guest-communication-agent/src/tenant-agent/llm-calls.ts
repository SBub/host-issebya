import type { SupabaseClient } from "@supabase/supabase-js";

// What we pay (issue #59, D8): one llm_call row per model or embedding call, failed calls and
// retries included, written by the step that made the call (agent token, RLS decides).

// eval_judge: an online eval judge call, platform cost, never charged to the tenant (issue #93).
type LlmPurpose = "guest_reply" | "embedding" | "eval_judge";

type LlmCallStatus = "ok" | "error" | "timeout";

export interface LlmCallRecord {
  conversationId: string | null;
  runId: string;
  purpose: LlmPurpose;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  status: LlmCallStatus;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

const ERROR_MAX = 1000;

export function llmCallStatus(error: unknown): "error" | "timeout" {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "error";
}

export function llmCallError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message || "unknown error").slice(0, ERROR_MAX);
}

// Without returning: the agent token may insert llm_call rows but not read them back. A caller that
// needs the row id passes its own.
export async function insertLlmCall(
  client: SupabaseClient,
  tenantId: string,
  record: LlmCallRecord,
  id?: string,
): Promise<void> {
  const { error } = await client.from("llm_call").insert({
    ...(id ? { id } : {}),
    tenant_id: tenantId,
    conversation_id: record.conversationId,
    run_id: record.runId,
    purpose: record.purpose,
    model: record.model,
    input_tokens: record.inputTokens,
    output_tokens: record.outputTokens,
    cost_usd: record.costUsd,
    status: record.status,
    error: record.error,
    started_at: record.startedAt,
    finished_at: record.finishedAt,
  });
  if (error) {
    throw new Error(`[tenant-agent] recording the llm_call failed: ${error.message}`);
  }
}

// LANDMINE: a failed cost insert must never fail the step that made the call, or its retry calls
// (and pays for) the model again. Logged and swallowed here; every call site goes through this.
export async function recordLlmCallSafely(record: () => Promise<void>): Promise<void> {
  try {
    await record();
  } catch (error) {
    console.error(`[tenant-agent] recording llm_call failed: ${llmCallError(error)}`);
  }
}

type LlmCallBase = Pick<LlmCallRecord, "conversationId" | "runId" | "purpose" | "model">;
export type LlmCallUsage = Pick<
  LlmCallRecord,
  "model" | "inputTokens" | "outputTokens" | "costUsd"
>;

// A call that got a paid response and still fails (an empty reply, an unparseable judge output):
// the error row keeps its usage.
export class PaidCallError extends Error {
  readonly usage: LlmCallUsage;

  constructor(message: string, usage: LlmCallUsage, options?: ErrorOptions) {
    super(message, options);
    this.name = "PaidCallError";
    this.usage = usage;
  }
}

// Makes one paid call and records it: an ok row with its usage, or on a throw an error/timeout row
// before rethrowing, so the step still retries. The error row has no tokens and no cost unless the
// call threw a PaidCallError. Call it inside the step that
// makes the call: a memoized step never runs again, so a replay writes no extra row.
export async function withLlmCallRecord<T>(
  base: LlmCallBase,
  record: (row: LlmCallRecord) => Promise<void>,
  call: () => Promise<T>,
  usage: (result: T) => LlmCallUsage,
  now: () => Date = () => new Date(),
): Promise<T> {
  const startedAt = now().toISOString();
  let result: T;
  try {
    result = await call();
  } catch (error) {
    const paid = error instanceof PaidCallError ? error.usage : null;
    const failed: LlmCallRecord = {
      ...base,
      ...(paid ?? { inputTokens: null, outputTokens: null, costUsd: null }),
      status: llmCallStatus(error),
      error: llmCallError(error),
      startedAt,
      finishedAt: now().toISOString(),
    };
    await recordLlmCallSafely(() => record(failed));
    throw error;
  }
  const ok: LlmCallRecord = {
    ...base,
    ...usage(result),
    status: "ok",
    error: null,
    startedAt,
    finishedAt: now().toISOString(),
  };
  await recordLlmCallSafely(() => record(ok));
  return result;
}
