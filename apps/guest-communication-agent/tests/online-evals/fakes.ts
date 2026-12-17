import { vi } from "vitest";
import type { EscalationVerdict } from "@/judges/escalation";
import type { GroundednessVerdict } from "@/judges/groundedness";
import type { JudgeCallResult } from "@/judges/judge-call";
import type { EvalScoreRow, EvalScoreStore, JudgeInputs } from "@/online-evals/eval-db";
import { JUDGES } from "@/online-evals/events";
import type { EvalBudget, JudgeVersions, ReplyCandidate } from "@/online-evals/sample";
import type { LlmCallRecord } from "@/tenant-agent/llm-calls";

// Test-only fakes of the online eval stores and judges. The score store keeps eval_score rows
// keyed by (message_id, judge, judge_version) with ON CONFLICT DO NOTHING semantics.

const FACTS: JudgeInputs["facts"] = {
  unitName: "Sea View",
  unitType: "apartment",
  description: "A bright apartment.",
  maxGuests: 2,
  nightlyPriceCents: 10000,
  currency: "EUR",
  checkInTime: "15:00",
  checkOutTime: "11:00",
  amenities: ["Wi-Fi"],
  houseRules: "No smoking.",
  propertyName: "Casa Azul",
  timezone: "Europe/Lisbon",
};

export function judgeInputs(overrides: Partial<JudgeInputs> = {}): JudgeInputs {
  return {
    reply: "The door code is 4821.",
    guestMessage: "What is the door code?",
    hostMessages: [],
    facts: FACTS,
    searchResults: ["Door code: the code is 4821."],
    toolCalls: [{ name: "search_knowledge_base", input: { query: "door code" } }],
    escalated: false,
    ...overrides,
  };
}

export function scoreKey(messageId: string, judge: string, version: string): string {
  return `${messageId}|${judge}|${version}`;
}

export interface FakeScoreStoreOptions {
  candidates?: () => ReplyCandidate[];
  budget?: () => EvalBudget;
  recordFails?: boolean;
}

export function fakeScoreStore(options: FakeScoreStoreOptions = {}) {
  const scores = new Map<string, EvalScoreRow>();
  const llmCalls: { id: string; tenantId: string; record: LlmCallRecord }[] = [];
  const store: EvalScoreStore = {
    candidates: vi.fn(async () => options.candidates?.() ?? []),
    budgetToday: vi.fn(
      async () =>
        options.budget?.() ?? {
          spent_usd: llmCalls.reduce((sum, call) => sum + (call.record.costUsd ?? 0), 0),
          scored_by_tenant: {},
        },
    ),
    isScored: vi.fn(async (messageId, judge, version) =>
      scores.has(scoreKey(messageId, judge, version)),
    ),
    judgesWithoutScores: vi.fn(async (versions: JudgeVersions) =>
      JUDGES.filter(
        (judge) =>
          ![...scores.values()].some(
            (row) => row.judge === judge && row.judgeVersion === versions[judge],
          ),
      ),
    ),
    insertScore: vi.fn(async (row: EvalScoreRow) => {
      const key = scoreKey(row.messageId, row.judge, row.judgeVersion);
      if (!scores.has(key)) {
        scores.set(key, row);
      }
    }),
    recordJudgeCall: vi.fn(async (tenantId: string, record: LlmCallRecord) => {
      if (options.recordFails) {
        throw new Error("permission denied for table llm_call");
      }
      const id = `00000000-0000-0000-00ca-${String(llmCalls.length + 1).padStart(12, "0")}`;
      llmCalls.push({ id, tenantId, record });
      return id;
    }),
  };
  return { store, scores, llmCalls };
}

function result<T>(output: T): JudgeCallResult<T> {
  return { output, model: "judge-model", inputTokens: 100, outputTokens: 10, costUsd: 0.001 };
}

export function groundednessJudge(verdict: GroundednessVerdict) {
  return vi.fn(async () => result(verdict));
}

export function escalationJudge(verdict: EscalationVerdict) {
  return vi.fn(async () => result(verdict));
}
