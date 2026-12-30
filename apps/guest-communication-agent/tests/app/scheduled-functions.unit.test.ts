import type { InngestFunction } from "inngest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/app/api/inngest/route";

const { rpc, serve } = vi.hoisted(() => ({
  rpc: vi.fn(),
  serve: vi.fn((_options: { functions: InngestFunction.Any[] }) => ({
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  })),
}));
vi.mock("inngest/next", () => ({ serve }));
vi.mock("@/lib/supabase", () => ({ createAdminClient: () => ({ rpc }) }));
// The sampler fetches the judge prompts before its first step: serve stand-ins, never PostHog.
vi.mock("@/prompts/posthog-prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/prompts/posthog-prompts")>()),
  loadPrompt: async (name: string) => ({ name, version: 1, text: `Test ${name}.`, config: {} }),
}));

const SCHEDULED = [
  {
    id: "outbox-worker",
    cron: "*/5 * * * *",
    check: "outbox_due",
    firstStep: "claim",
    idle: { sent: 0, skipped: 0, retry: 0, failed: 0 },
  },
  {
    id: "booking-hold-sweeper",
    cron: "*/10 * * * *",
    check: "booking_sweep_due",
    firstStep: "claim",
    idle: {},
  },
  {
    id: "guest-reply-sweeper",
    cron: "*/10 * * * *",
    check: "unanswered_guest_messages",
    lists: true,
    firstStep: "find-unanswered",
    idle: { resent: 0 },
  },
  {
    id: "ical-scheduler",
    cron: "*/15 * * * *",
    check: "ical_feeds_due",
    firstStep: "claim",
    idle: { sent: 0 },
  },
  {
    id: "waiting-questions-reminder",
    cron: "*/15 * * * *",
    check: "waiting_question_reminders_due",
    firstStep: "queue-reminders",
    idle: { queued: 0 },
  },
  {
    id: "reservation-sweeper",
    cron: "15 * * * *",
    check: "stale_reservations_due",
    firstStep: "sweep-reservations",
    idle: { released: 0, charged: 0 },
  },
  {
    id: "kb-embedding-sweeper",
    cron: "0 * * * *",
    check: "stale_kb_documents",
    lists: true,
    firstStep: "sweep-hour",
    idle: { resent: 0 },
  },
  {
    id: "booking-transfers",
    cron: "17 * * * *",
    check: "transfers_due",
    firstStep: "claim",
    idle: {},
  },
  {
    id: "online-eval-sampler",
    cron: "40 * * * *",
    check: "eval_reply_candidates",
    lists: true,
    firstStep: "has-current-scores",
    idle: { candidates: 0, sent: 0, stoppedTenants: [], usdCapReached: false },
  },
  {
    id: "kb-review-email",
    cron: "0 8 * * *",
    check: "kb_review_emails_due",
    firstStep: "queue-emails",
    idle: { queued: 0 },
  },
];

const registered = serve.mock.calls[0]?.[0].functions ?? [];

function triggersOf(functions: InngestFunction.Any[]) {
  return functions.map((fn) => ({
    id: fn.id(),
    triggers: (fn.opts.triggers ?? []) as { cron?: string; event?: unknown }[],
  }));
}

// Every step tool stops the run with the step's id, so a rejection names the first step.
function startRun(id: string, isReplay: boolean) {
  const fn = registered.find((candidate) => candidate.id() === id);
  if (!fn) {
    throw new Error(`${id} is not registered`);
  }
  const stopAt = vi.fn(async (stepId: string) => {
    throw new Error(`step ${stepId}`);
  });
  const handler = fn["fn"] as (ctx: unknown) => Promise<unknown>;
  return { stopAt, result: handler({ step: { run: stopAt, sendEvent: stopAt }, isReplay }) };
}

beforeEach(() => {
  rpc.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(SCHEDULED)("$id", ({ id, cron, check, lists, firstStep, idle }) => {
  function answer(due: boolean) {
    const rows = due ? [{}] : [];
    rpc.mockResolvedValue({ data: lists ? rows : due, error: null });
  }

  it("runs on its cron", () => {
    expect(triggersOf(registered)).toContainEqual({ id, triggers: [{ cron }] });
  });

  it("calls no step when nothing is due", async () => {
    answer(false);
    const { stopAt, result } = startRun(id, false);
    await expect(result).resolves.toEqual(idle);
    expect(stopAt).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]?.[0]).toBe(check);
    if (lists) {
      expect(rpc.mock.calls[0]?.[1]).toMatchObject({ max_rows: 1 });
    }
  });

  it("runs its first step when something is due", async () => {
    answer(true);
    await expect(startRun(id, false).result).rejects.toThrow(`step ${firstStep}`);
  });

  it("keeps its steps on a replay, when the claim has made the check false", async () => {
    answer(false);
    await expect(startRun(id, true).result).rejects.toThrow(`step ${firstStep}`);
    expect(rpc).not.toHaveBeenCalled();
  });
});

function scheduledIds(functions: InngestFunction.Any[]): string[] {
  return triggersOf(functions)
    .filter(({ triggers }) => triggers.some((trigger) => trigger.cron !== undefined))
    .map(({ id }) => id)
    .sort();
}

it("knows every scheduled function", () => {
  expect(scheduledIds(registered)).toEqual(SCHEDULED.map(({ id }) => id).sort());
});

it("registers no cron on Vercel Preview, only the events cron/<id>.run", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.resetModules();
  await import("@/app/api/inngest/route");
  const preview = serve.mock.lastCall?.[0].functions ?? [];

  expect(preview).toHaveLength(registered.length);
  expect(scheduledIds(preview)).toEqual([]);
  for (const { id } of SCHEDULED) {
    expect(triggersOf(preview)).toContainEqual({ id, triggers: [{ event: `cron/${id}.run` }] });
  }
});
