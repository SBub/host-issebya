import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type TurnEvidence, turnEvidence } from "@/judges/inputs";
import { createAdminClient } from "@/lib/supabase";
import { JUDGES, type JudgeName } from "@/online-evals/events";
import type { EvalBudget, JudgeVersions, ReplyCandidate } from "@/online-evals/sample";
import { createAgentClient, failOn, readUnitFacts, type UnitFacts } from "@/tenant-agent/agent-db";
import { type AgentSigningKey, mintAgentToken } from "@/tenant-agent/agent-token";
import { insertLlmCall, type LlmCallRecord } from "@/tenant-agent/llm-calls";

// Two stores, two kinds of access (issue #93, D10). Message content is read only with the
// conversation agent token of the scored reply's conversation, the same isolation the reply had.
// The service role reads ids, counts and sums only (eval_reply_candidates, eval_budget_today, the
// eval_score UNIQUE key) and writes eval_score and the eval_judge llm_call rows.

export interface JudgeInputs extends TurnEvidence {
  reply: string;
  guestMessage: string;
  hostMessages: string[];
  facts: UnitFacts;
  escalated: boolean;
}

export interface EvalReadStore {
  // null when the reply cannot be judged: missing, not an assistant reply, no turn, a fallback or
  // an old turn without messages, no guest message, or a conversation without a unit.
  loadJudgeInputs(messageId: string): Promise<JudgeInputs | null>;
}

function storedTurn(value: unknown): { messages: unknown[] } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const turn = value as { messages?: unknown; fallback?: unknown };
  return turn.fallback === false && Array.isArray(turn.messages)
    ? { messages: turn.messages }
    : null;
}

export function createEvalReadStore(
  ids: { tenantId: string; conversationId: string },
  key: AgentSigningKey,
  makeClient: (token: string) => SupabaseClient = createAgentClient,
): EvalReadStore {
  async function loadJudgeInputs(messageId: string): Promise<JudgeInputs | null> {
    const db = makeClient(mintAgentToken(ids, key));

    const reply = await db
      .from("message")
      .select("id, role, content, reply_to_message_id, created_at")
      .eq("id", messageId)
      .eq("conversation_id", ids.conversationId)
      .maybeSingle();
    failOn(reply.error, "reading the reply");
    const replyRow = reply.data as {
      role: string;
      content: string;
      reply_to_message_id: string | null;
      created_at: string;
    } | null;
    if (!replyRow || replyRow.role !== "assistant" || !replyRow.reply_to_message_id) {
      return null;
    }

    const [turn, guest, conversation] = await Promise.all([
      db.from("message_turn").select("turn_messages").eq("message_id", messageId).maybeSingle(),
      db
        .from("message")
        .select("role, content")
        .eq("id", replyRow.reply_to_message_id)
        .eq("conversation_id", ids.conversationId)
        .maybeSingle(),
      db.from("conversation").select("property_unit_id").eq("id", ids.conversationId).maybeSingle(),
    ]);
    failOn(turn.error, "reading the turn");
    failOn(guest.error, "reading the guest message");
    failOn(conversation.error, "reading the conversation");
    const stored = storedTurn((turn.data as { turn_messages?: unknown } | null)?.turn_messages);
    const guestRow = guest.data as { role: string; content: string } | null;
    const unitId = (conversation.data as { property_unit_id: string | null } | null)
      ?.property_unit_id;
    if (!stored || guestRow?.role !== "guest" || !unitId) {
      return null;
    }

    const [hosts, question, facts] = await Promise.all([
      db
        .from("message")
        .select("content")
        .eq("conversation_id", ids.conversationId)
        .eq("role", "host")
        .lt("created_at", replyRow.created_at)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
      db
        .from("unanswered_question")
        .select("id")
        .eq("message_id", replyRow.reply_to_message_id)
        .maybeSingle(),
      readUnitFacts(db, ids.conversationId),
    ]);
    failOn(hosts.error, "reading the host messages");
    failOn(question.error, "reading the escalation");

    return {
      reply: replyRow.content,
      guestMessage: guestRow.content,
      hostMessages: ((hosts.data ?? []) as { content: string }[]).map((row) => row.content),
      facts,
      ...turnEvidence(stored.messages),
      escalated: question.data !== null,
    };
  }

  return { loadJudgeInputs };
}

export interface EvalScoreRow {
  tenantId: string;
  conversationId: string;
  messageId: string;
  judge: JudgeName;
  judgeVersion: string;
  verdict: "pass" | "fail" | "unsure";
  score: number | null;
  reason: string;
  model: string;
  llmCallId: string | null;
}

interface CandidateQuery {
  versions: JudgeVersions;
  samplePercent: number;
  maxRows?: number;
  asOf?: Date;
  onlyTenant?: string;
}

export interface EvalScoreStore {
  candidates(query: CandidateQuery): Promise<ReplyCandidate[]>;
  budgetToday(asOf?: Date): Promise<EvalBudget>;
  isScored(messageId: string, judge: JudgeName, version: string): Promise<boolean>;
  // The judges with no eval_score row at their current version (a version change), in JUDGES order.
  judgesWithoutScores(versions: JudgeVersions): Promise<JudgeName[]>;
  insertScore(row: EvalScoreRow): Promise<void>;
  recordJudgeCall(tenantId: string, record: LlmCallRecord): Promise<string>;
}

export function createEvalScoreStore(
  makeClient: () => SupabaseClient = createAdminClient,
): EvalScoreStore {
  async function candidates(query: CandidateQuery): Promise<ReplyCandidate[]> {
    const { data, error } = await makeClient().rpc("eval_reply_candidates", {
      groundedness_version: query.versions.groundedness,
      escalation_version: query.versions.escalation,
      sample_percent: query.samplePercent,
      ...(query.maxRows === undefined ? {} : { max_rows: query.maxRows }),
      ...(query.asOf ? { as_of: query.asOf.toISOString() } : {}),
      ...(query.onlyTenant ? { only_tenant: query.onlyTenant } : {}),
    });
    failOn(error, "eval_reply_candidates");
    return (data ?? []) as ReplyCandidate[];
  }

  async function budgetToday(asOf?: Date): Promise<EvalBudget> {
    const { data, error } = await makeClient().rpc(
      "eval_budget_today",
      asOf ? { as_of: asOf.toISOString() } : {},
    );
    failOn(error, "eval_budget_today");
    const row = (data ?? {}) as { spent_usd?: unknown; scored_by_tenant?: unknown };
    const scored: Record<string, number> = {};
    if (typeof row.scored_by_tenant === "object" && row.scored_by_tenant !== null) {
      for (const [tenant, count] of Object.entries(row.scored_by_tenant)) {
        scored[tenant] = Number(count) || 0;
      }
    }
    return { spent_usd: Number(row.spent_usd) || 0, scored_by_tenant: scored };
  }

  async function isScored(messageId: string, judge: JudgeName, version: string): Promise<boolean> {
    const { data, error } = await makeClient()
      .from("eval_score")
      .select("id")
      .eq("message_id", messageId)
      .eq("judge", judge)
      .eq("judge_version", version)
      .maybeSingle();
    failOn(error, "reading the eval score");
    return data !== null;
  }

  async function judgesWithoutScores(versions: JudgeVersions): Promise<JudgeName[]> {
    const db = makeClient();
    const found = await Promise.all(
      JUDGES.map(async (judge) => {
        const { data, error } = await db
          .from("eval_score")
          .select("id")
          .eq("judge", judge)
          .eq("judge_version", versions[judge])
          .limit(1);
        failOn(error, "reading the eval scores of the current judge versions");
        return (data ?? []).length > 0;
      }),
    );
    return JUDGES.filter((_judge, index) => !found[index]);
  }

  // ON CONFLICT DO NOTHING on the UNIQUE (message_id, judge, judge_version): a repeat keeps the
  // first verdict.
  async function insertScore(row: EvalScoreRow): Promise<void> {
    const { error } = await makeClient().from("eval_score").upsert(
      {
        tenant_id: row.tenantId,
        conversation_id: row.conversationId,
        message_id: row.messageId,
        judge: row.judge,
        judge_version: row.judgeVersion,
        verdict: row.verdict,
        score: row.score,
        reason: row.reason,
        model: row.model,
        llm_call_id: row.llmCallId,
      },
      { onConflict: "message_id,judge,judge_version", ignoreDuplicates: true },
    );
    failOn(error, "saving the eval score");
  }

  async function recordJudgeCall(tenantId: string, record: LlmCallRecord): Promise<string> {
    const id = randomUUID();
    await insertLlmCall(makeClient(), tenantId, record, id);
    return id;
  }

  return { candidates, budgetToday, isScored, judgesWithoutScores, insertScore, recordJudgeCall };
}
