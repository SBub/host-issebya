import type { Middleware } from "inngest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ createAdminClient: () => ({ rpc }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  rpc.mockReset();
});

describe("scheduledTriggers", () => {
  it("registers only the event on Vercel Preview", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(scheduledTriggers("outbox-worker", "*/5 * * * *")).toEqual([
      { event: "cron/outbox-worker.run" },
    ]);
  });

  it.each(["production", "development", undefined])("registers only the cron on %s", (env) => {
    vi.stubEnv("VERCEL_ENV", env);
    expect(scheduledTriggers("outbox-worker", "*/5 * * * *")).toEqual([{ cron: "*/5 * * * *" }]);
  });
});

describe("ReplayMiddleware", () => {
  function isReplay(steps: Middleware.TransformFunctionInputArgs["steps"]): unknown {
    const arg = { ctx: { runId: "run" }, fn: {}, steps };
    const { ctx } = new ReplayMiddleware({ client: inngest }).transformFunctionInput(
      arg as unknown as Middleware.TransformFunctionInputArgs,
    );
    expect(ctx).toMatchObject({ runId: "run" });
    return ctx.isReplay;
  }

  it("is false on the first request and true once a step is memoized", () => {
    expect(isReplay({})).toBe(false);
    expect(isReplay({ hashed: { type: "data", data: [] } })).toBe(true);
  });
});

describe("runWhenDue", () => {
  it("returns idle without the work when nothing is due", async () => {
    const work = vi.fn(async () => "worked");
    const isDue = async () => false;
    await expect(runWhenDue({ isReplay: false, isDue, idle: "idle", work })).resolves.toBe("idle");
    expect(work).not.toHaveBeenCalled();
  });

  it("works when something is due", async () => {
    const args = { isReplay: false, isDue: async () => true, idle: "idle" };
    await expect(runWhenDue({ ...args, work: async () => "worked" })).resolves.toBe("worked");
  });

  it("works on a replay without asking", async () => {
    const isDue = vi.fn(async () => false);
    const args = { isReplay: true, isDue, idle: "idle" };
    await expect(runWhenDue({ ...args, work: async () => "worked" })).resolves.toBe("worked");
    expect(isDue).not.toHaveBeenCalled();
  });
});

describe("anyDue", () => {
  it.each([true, false])("returns the check's answer %s", async (data) => {
    rpc.mockResolvedValue({ data, error: null });
    await expect(anyDue("outbox_due")).resolves.toBe(data);
    expect(rpc).toHaveBeenCalledWith("outbox_due");
  });

  it("throws on a database error", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(anyDue("outbox_due")).rejects.toThrow("[scheduled] outbox_due failed: down");
  });
});
