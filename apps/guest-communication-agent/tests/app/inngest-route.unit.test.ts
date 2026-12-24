import type { InngestFunction } from "inngest";
import { expect, it, vi } from "vitest";
import "@/app/api/inngest/route";
import { INNGEST_PLAN_MAX_CONCURRENCY } from "@/lib/inngest";

const { serve } = vi.hoisted(() => ({
  serve: vi.fn((_options: { client: { id: string }; functions: InngestFunction.Any[] }) => ({
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  })),
}));
vi.mock("inngest/next", () => ({ serve }));

// A function missing from the route is never run by Inngest, and nothing else reports it.
it("registers exactly the app's Inngest functions", () => {
  const ids = serve.mock.calls[0]?.[0].functions.map((fn) => fn.id()).sort();

  expect(ids).toEqual(
    [
      "guest-reply",
      "guest-reply-sweeper",
      "reservation-sweeper",
      "embed-kb-entry",
      "kb-embedding-sweeper",
      "outbox-worker",
      "waiting-questions-reminder",
      "kb-review-email",
      "stripe-billing-event",
      "stripe-connect-account",
      "stripe-connect-event",
      "stripe-booking-event",
      "booking-hold-sweeper",
      "booking-refund",
      "booking-transfers",
      "online-eval-sampler",
      "online-eval-score",
      "ical-scheduler",
      "ical-feed-sync",
    ].sort(),
  );
});

// An app with the same id in the same Inngest environment replaces this one.
it("registers under the app id host-issebya-agent", () => {
  expect(serve.mock.calls[0]?.[0].client.id).toBe("host-issebya-agent");
});

function concurrencyLimits(fn: InngestFunction.Any): number[] {
  const { concurrency } = fn.opts;
  if (concurrency === undefined) {
    return [];
  }
  return [concurrency].flat().map((option) => (typeof option === "number" ? option : option.limit));
}

// Inngest Cloud rejects the whole app when one limit is above the plan's maximum.
it("keeps every concurrency limit within the Inngest plan", () => {
  const functions = serve.mock.calls[0]?.[0].functions ?? [];
  const limits = functions.flatMap((fn) =>
    concurrencyLimits(fn).map((limit) => ({ id: fn.id(), limit })),
  );

  // Proves the walk reads both the array and the object form.
  expect(limits).toContainEqual({ id: "guest-reply", limit: 5 });
  expect(limits).toContainEqual({ id: "booking-hold-sweeper", limit: 1 });
  expect(limits.filter(({ limit }) => limit > INNGEST_PLAN_MAX_CONCURRENCY)).toEqual([]);
});
