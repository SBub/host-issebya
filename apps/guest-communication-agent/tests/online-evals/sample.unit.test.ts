import { describe, expect, it } from "vitest";
import {
  type EvalBudget,
  inSample,
  planSample,
  type ReplyCandidate,
  sampleBucket,
} from "@/online-evals/sample";

// The same constant as the pgTAP test supabase/tests/eval_reply_candidates.test.sql.
const SAMPLE_BUCKET_FIXTURE = { id: "00000000-0000-0000-0005-0000000000aa", bucket: 45 };

const TENANT_A = "00000000-0000-0000-0000-00000000000a";
const TENANT_B = "00000000-0000-0000-0000-00000000000b";
const versions = { groundedness: "g1", escalation: "e1" };
const config = {
  samplePercent: 100,
  tenantDailyCap: 30,
  dailyUsdCap: 1,
  estCostPerJudgeUsd: 0.001,
};
const noBudget: EvalBudget = { spent_usd: 0, scored_by_tenant: {} };

function messageId(tenant: "a" | "b", index: number): string {
  return `00000000-0000-0000-0005-${tenant}${String(index).padStart(11, "0")}`;
}

function candidate(
  tenant: "a" | "b",
  index: number,
  missing: string[] = ["groundedness", "escalation"],
): ReplyCandidate {
  return {
    tenant_id: tenant === "a" ? TENANT_A : TENANT_B,
    conversation_id: `00000000-0000-0000-0004-00000000000${tenant}`,
    message_id: messageId(tenant, index),
    created_at: new Date(Date.UTC(2026, 11, 16, 0, index)).toISOString(),
    missing_judges: missing,
  };
}

function many(tenant: "a" | "b", count: number): ReplyCandidate[] {
  return Array.from({ length: count }, (_, index) => candidate(tenant, index));
}

describe("sampleBucket", () => {
  it("gives the fixed id the same bucket as private.eval_sample_bucket", () => {
    expect(sampleBucket(SAMPLE_BUCKET_FIXTURE.id)).toBe(SAMPLE_BUCKET_FIXTURE.bucket);
    expect(sampleBucket(SAMPLE_BUCKET_FIXTURE.id.toUpperCase())).toBe(SAMPLE_BUCKET_FIXTURE.bucket);
  });

  it("keeps a reply in the sample exactly when its bucket is below the percent", () => {
    expect(inSample(SAMPLE_BUCKET_FIXTURE.id, 46)).toBe(true);
    expect(inSample(SAMPLE_BUCKET_FIXTURE.id, 45)).toBe(false);
    expect(inSample(SAMPLE_BUCKET_FIXTURE.id, 0)).toBe(false);
    expect(inSample(SAMPLE_BUCKET_FIXTURE.id, 100)).toBe(true);
  });
});

describe("planSample", () => {
  it("returns identical events for the same input", () => {
    const input = { candidates: many("a", 5), budget: noBudget, config, versions };
    expect(planSample(input)).toEqual(planSample(input));
  });

  it("selects the same set whatever the order of the candidates", () => {
    const candidates = [...many("a", 5), ...many("b", 5)];
    const forward = planSample({ candidates, budget: noBudget, config, versions });
    const backward = planSample({
      candidates: [...candidates].reverse(),
      budget: noBudget,
      config,
      versions,
    });
    expect(backward.events).toEqual(forward.events);
  });

  it("keeps only the replies in the sample", () => {
    const candidates = many("a", 40);
    const plan = planSample({
      candidates,
      budget: noBudget,
      config: { ...config, samplePercent: 20, tenantDailyCap: 1000 },
      versions,
    });
    const expected = candidates.filter((row) => sampleBucket(row.message_id) < 20);
    expect(new Set(plan.events.map((event) => event.data.message_id))).toEqual(
      new Set(expected.map((row) => row.message_id)),
    );
  });

  it("stops tenant A at its daily cap while tenant B continues", () => {
    const plan = planSample({
      candidates: [...many("a", 35), ...many("b", 3)],
      budget: { spent_usd: 0, scored_by_tenant: { [TENANT_A]: 5 } },
      config,
      versions,
    });
    const replies = (tenant: string) =>
      new Set(
        plan.events
          .filter((event) => event.data.tenant_id === tenant)
          .map((e) => e.data.message_id),
      ).size;
    expect(replies(TENANT_A)).toBe(25);
    expect(replies(TENANT_B)).toBe(3);
    expect(plan.stopped).toEqual({ tenant: [TENANT_A], usd: false });
  });

  it("sends nothing once the USD cap is spent", () => {
    const plan = planSample({
      candidates: many("a", 3),
      budget: { spent_usd: 1, scored_by_tenant: {} },
      config,
      versions,
    });
    expect(plan.events).toEqual([]);
    expect(plan.stopped.usd).toBe(true);
  });

  it("limits the judge events to what the rest of the USD cap pays for", () => {
    const plan = planSample({
      candidates: many("a", 10),
      budget: { spent_usd: 0.995, scored_by_tenant: {} },
      config,
      versions,
    });
    // 0.005 left at 0.001 per judge call: 5 calls, so 2 replies with both judges.
    expect(plan.events).toHaveLength(4);
    expect(plan.stopped.usd).toBe(true);
  });

  it("sends one event per missing judge with the deterministic id", () => {
    const plan = planSample({
      candidates: [candidate("a", 1, ["escalation"]), candidate("a", 2)],
      budget: noBudget,
      config,
      versions,
    });
    expect(plan.events.map((event) => event.id)).toEqual([
      `eval-${messageId("a", 1)}-escalation-e1`,
      `eval-${messageId("a", 2)}-groundedness-g1`,
      `eval-${messageId("a", 2)}-escalation-e1`,
    ]);
    expect(plan.events[0]).toEqual({
      id: `eval-${messageId("a", 1)}-escalation-e1`,
      name: "online-eval/reply.sampled",
      data: {
        tenant_id: TENANT_A,
        conversation_id: "00000000-0000-0000-0004-00000000000a",
        message_id: messageId("a", 1),
        judge: "escalation",
        judge_version: "e1",
      },
    });
  });
});
