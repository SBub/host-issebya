import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  insertLlmCall,
  llmCallError,
  llmCallStatus,
  type LlmCallRecord,
  PaidCallError,
  recordLlmCallSafely,
  withLlmCallRecord,
} from "@/tenant-agent/llm-calls";

const base = {
  conversationId: "00000000-0000-0000-0004-00000000000a",
  runId: "run-1",
  purpose: "guest_reply" as const,
  model: "fallback-model",
};

function named(name: string, message = "boom"): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe("llmCallStatus", () => {
  it("maps timeouts and aborts to timeout, anything else to error", () => {
    expect(llmCallStatus(named("TimeoutError"))).toBe("timeout");
    expect(llmCallStatus(named("AbortError"))).toBe("timeout");
    expect(llmCallStatus(new Error("provider 502"))).toBe("error");
    expect(llmCallStatus("a string")).toBe("error");
  });
});

describe("llmCallError", () => {
  it("keeps the message and truncates it to 1000 characters", () => {
    expect(llmCallError(new Error("provider 502"))).toBe("provider 502");
    expect(llmCallError(new Error("x".repeat(1500)))).toHaveLength(1000);
    expect(llmCallError(new Error(""))).toBe("unknown error");
  });
});

describe("recordLlmCallSafely", () => {
  it("logs and swallows a failed insert", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      recordLlmCallSafely(async () => {
        throw new Error("permission denied");
      }),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      "[tenant-agent] recording llm_call failed: permission denied",
    );
    error.mockRestore();
  });
});

describe("withLlmCallRecord", () => {
  const now = () => new Date("2026-12-16T10:00:00.000Z");

  it("records an ok call with its usage and returns the result", async () => {
    const rows: LlmCallRecord[] = [];
    const result = await withLlmCallRecord(
      base,
      async (row) => {
        rows.push(row);
      },
      async () => ({ value: 42 }),
      () => ({ model: "real-model", inputTokens: 3, outputTokens: 2, costUsd: 0.001 }),
      now,
    );
    expect(result).toEqual({ value: 42 });
    expect(rows).toEqual([
      {
        ...base,
        model: "real-model",
        inputTokens: 3,
        outputTokens: 2,
        costUsd: 0.001,
        status: "ok",
        error: null,
        startedAt: "2026-12-16T10:00:00.000Z",
        finishedAt: "2026-12-16T10:00:00.000Z",
      },
    ]);
  });

  it("records a failed call without usage and rethrows", async () => {
    const rows: LlmCallRecord[] = [];
    await expect(
      withLlmCallRecord(
        base,
        async (row) => {
          rows.push(row);
        },
        async () => {
          throw named("TimeoutError", "timed out");
        },
        () => ({ model: "never", inputTokens: 1, outputTokens: 1, costUsd: 1 }),
        now,
      ),
    ).rejects.toThrow("timed out");
    expect(rows).toEqual([
      expect.objectContaining({
        model: "fallback-model",
        status: "timeout",
        error: "timed out",
        inputTokens: null,
        outputTokens: null,
        costUsd: null,
      }),
    ]);
  });

  it("records the usage of a paid call that threw a PaidCallError", async () => {
    const rows: LlmCallRecord[] = [];
    const usage = { model: "real-model", inputTokens: 120, outputTokens: 3, costUsd: 0.0004 };
    await expect(
      withLlmCallRecord(
        base,
        async (row) => {
          rows.push(row);
        },
        async () => {
          throw new PaidCallError("empty reply", usage);
        },
        () => ({ model: "never", inputTokens: 1, outputTokens: 1, costUsd: 1 }),
        now,
      ),
    ).rejects.toBeInstanceOf(PaidCallError);
    expect(rows).toEqual([
      {
        ...base,
        ...usage,
        status: "error",
        error: "empty reply",
        startedAt: "2026-12-16T10:00:00.000Z",
        finishedAt: "2026-12-16T10:00:00.000Z",
      },
    ]);
  });

  it("returns the result even when recording fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await withLlmCallRecord(
      base,
      async () => {
        throw new Error("insert failed");
      },
      async () => "reply",
      () => ({ model: "m", inputTokens: null, outputTokens: null, costUsd: null }),
    );
    expect(result).toBe("reply");
    error.mockRestore();
  });
});

describe("insertLlmCall", () => {
  const row: LlmCallRecord = {
    ...base,
    purpose: "eval_judge",
    inputTokens: 10,
    outputTokens: 2,
    costUsd: 0.001,
    status: "ok",
    error: null,
    startedAt: "2026-12-16T10:00:00.000Z",
    finishedAt: "2026-12-16T10:00:01.000Z",
  };

  function fakeClient() {
    const insert = vi.fn(async (_values: Record<string, unknown>) => ({ error: null }));
    const client = { from: vi.fn(() => ({ insert })) } as unknown as SupabaseClient;
    return { client, insert };
  }

  it("sends the given id, so the caller knows the row without reading it back", async () => {
    const { client, insert } = fakeClient();
    await insertLlmCall(client, "tenant-a", row, "00000000-0000-0000-0000-0000000000f1");
    expect(insert.mock.calls[0]?.[0]).toMatchObject({
      id: "00000000-0000-0000-0000-0000000000f1",
      tenant_id: "tenant-a",
      purpose: "eval_judge",
    });
  });

  it("sends no id when none is given, so the database default applies", async () => {
    const { client, insert } = fakeClient();
    await insertLlmCall(client, "tenant-a", row);
    expect(insert.mock.calls[0]?.[0]).not.toHaveProperty("id");
  });
});
