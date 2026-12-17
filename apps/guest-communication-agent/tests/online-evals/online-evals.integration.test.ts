import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ModelMessage } from "ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readExportCandidates } from "@/online-evals/candidate-export";
import { createEvalReadStore, createEvalScoreStore } from "@/online-evals/eval-db";
import { currentJudgeVersions } from "@/online-evals/versions";
import { createAgentStore, type ReplyTurn } from "@/tenant-agent/agent-db";
import { SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The online eval SQL, RLS and the conversation token together against the local stack: the
// sample function picks a normal reply and skips a fallback, the read store gets the judge inputs
// through the conversation token, a repeated score insert keeps one row, and a scored reply is not
// picked again; the candidate export follows the tenant's current consent. The test owns its tenant (fixture-tenant.ts); the service role only sets up, tears
// down and plays the scorer's service role store. Skips like escalate.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[online-evals.integration] skipped: ${skipReason}`);
}

const VERSIONS = currentJudgeVersions("judge-model");
const SEARCH_TEXT = "Wi-Fi: the network is CasaAzul, the password is sunny-day-42.";

describe.skipIf(skipReason !== null)("online evals against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const userIds: string[] = [];
  let admin: SupabaseClient;
  let fixture: FixtureTenant;
  let conversationId: string;
  let replyId: string;
  let fallbackId: string;
  let failedId: string;

  // The stack's own URL: vitest.config.ts points SUPABASE_URL at a placeholder.
  function agentClient(token: string): SupabaseClient {
    return createClient(ready.url, ready.anonKey, {
      accessToken: async () => token,
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function guestMessage(guest: SupabaseClient, content: string): Promise<string> {
    const sent = await guest.rpc("send_guest_message", {
      conversation_id: conversationId,
      client_message_id: randomUUID(),
      content,
    });
    expect(sent.error).toBeNull();
    return (sent.data as { id: string }).id;
  }

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    fixture = await createFixtureTenant(admin, ready);
    userIds.push(fixture.host.userId);

    const guest = createClient(ready.url, ready.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signedUp = await guest.auth.signUp({
      email: `online-evals-${randomUUID()}@test.local`,
      password: randomUUID(),
    });
    expect(signedUp.error).toBeNull();
    if (signedUp.data.user) {
      userIds.push(signedUp.data.user.id);
    }
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
    const conversation = await guest.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(conversation.error).toBeNull();
    conversationId = (conversation.data as { id: string }).id;

    const store = createAgentStore(
      { tenantId: fixture.tenantId, conversationId },
      ready.key,
      agentClient,
    );
    const messages: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: SEARCH_KNOWLEDGE_BASE,
            input: { query: "wifi" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: SEARCH_KNOWLEDGE_BASE,
            output: { type: "text", value: SEARCH_TEXT },
          },
        ],
      },
    ];
    const turn: ReplyTurn = {
      messages,
      model: "test-model",
      input_tokens: 10,
      output_tokens: 5,
      started_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
      fallback: false,
    };
    const asked = await guestMessage(guest, "What is the Wi-Fi password?");
    replyId = await store.saveReply(asked, "The password is sunny-day-42.", turn);

    failedId = await guestMessage(guest, "And the parking?");
    fallbackId = await store.saveReply(failedId, "Sorry, something went wrong.", {
      messages: [],
      model: null,
      input_tokens: null,
      output_tokens: null,
      started_at: null,
      finished_at: new Date().toISOString(),
      fallback: true,
    });
  });

  afterAll(async () => {
    if (!fixture) {
      return;
    }
    const leftovers = await deleteFixture(admin, { tenantIds: [fixture.tenantId], userIds });
    expect(leftovers.message).toBe(0);
    expect(leftovers.llm_call).toBe(0);
    const scores = await admin
      .from("eval_score")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", fixture.tenantId);
    expect(scores.count).toBe(0);
  });

  it("samples the reply, reads its inputs with the conversation token and scores it once", async () => {
    const scoreStore = createEvalScoreStore(() => admin);
    // 15 minutes ahead: the replies just saved are inside the 10 minute to 48 hour window.
    const asOf = new Date(Date.now() + 15 * 60 * 1000);
    const query = {
      versions: VERSIONS,
      samplePercent: 100,
      asOf,
      onlyTenant: fixture.tenantId,
    };

    const candidates = await scoreStore.candidates(query);
    expect(candidates.map((row) => row.message_id)).toEqual([replyId]);
    expect(candidates.map((row) => row.message_id)).not.toContain(fallbackId);
    expect(candidates[0]?.missing_judges).toEqual(["groundedness", "escalation"]);

    const readStore = createEvalReadStore(
      { tenantId: fixture.tenantId, conversationId },
      ready.key,
      agentClient,
    );
    const inputs = await readStore.loadJudgeInputs(replyId);
    expect(inputs).toMatchObject({
      reply: "The password is sunny-day-42.",
      guestMessage: "What is the Wi-Fi password?",
      hostMessages: [],
      searchResults: [SEARCH_TEXT],
      toolCalls: [{ name: SEARCH_KNOWLEDGE_BASE, input: { query: "wifi" } }],
      escalated: false,
    });
    expect(inputs?.facts.unitName).toMatch(/^Fixture Apartment/);
    expect(await readStore.loadJudgeInputs(fallbackId)).toBeNull();

    // Another conversation's token reads nothing of this reply.
    const otherStore = createEvalReadStore(
      { tenantId: fixture.tenantId, conversationId: randomUUID() },
      ready.key,
      agentClient,
    );
    expect(await otherStore.loadJudgeInputs(replyId)).toBeNull();

    const row = {
      tenantId: fixture.tenantId,
      conversationId,
      messageId: replyId,
      judge: "groundedness" as const,
      judgeVersion: VERSIONS.groundedness,
      verdict: "pass" as const,
      score: null,
      reason: "",
      model: "judge-model",
      llmCallId: null,
    };
    await scoreStore.insertScore(row);
    await scoreStore.insertScore({ ...row, verdict: "fail" });
    const saved = await admin.from("eval_score").select("verdict").eq("message_id", replyId);
    expect(saved.error).toBeNull();
    expect(saved.data).toEqual([{ verdict: "pass" }]);
    expect(await scoreStore.isScored(replyId, "groundedness", VERSIONS.groundedness)).toBe(true);
    // Global across tenants, so only the "after a score" side is stable on a shared stack.
    expect(await scoreStore.judgesWithoutScores(VERSIONS)).not.toContain("groundedness");

    const after = await scoreStore.candidates(query);
    expect(after[0]?.missing_judges).toEqual(["escalation"]);

    await scoreStore.insertScore({
      ...row,
      judge: "escalation",
      judgeVersion: VERSIONS.escalation,
    });
    expect(await scoreStore.judgesWithoutScores(VERSIONS)).toEqual([]);
    expect(await scoreStore.candidates(query)).toEqual([]);

    const budget = await scoreStore.budgetToday();
    expect(budget.scored_by_tenant[fixture.tenantId]).toBe(1);
  });

  it("exports candidates only while consent is on and deletes them when it is revoked", async () => {
    async function setConsent(consent: boolean) {
      const result = await admin.rpc("set_eval_consent", {
        p_tenant_id: fixture.tenantId,
        p_consent: consent,
      });
      expect(result.error).toBeNull();
      return (result.data as { eval_consent: boolean; deleted_candidates: number }[])[0];
    }
    async function candidateCount(): Promise<number | null> {
      const { count, error } = await admin
        .from("eval_candidate")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", fixture.tenantId);
      expect(error).toBeNull();
      return count;
    }

    expect(await setConsent(true)).toEqual({
      name: expect.any(String),
      eval_consent: true,
      deleted_candidates: 0,
    });
    const question = await admin
      .from("unanswered_question")
      .insert({
        tenant_id: fixture.tenantId,
        conversation_id: conversationId,
        message_id: failedId,
        question: "Is there parking?",
      })
      .select("id")
      .single();
    expect(question.error).toBeNull();
    async function insertCandidate(): Promise<string> {
      const inserted = await admin
        .from("eval_candidate")
        .insert({
          tenant_id: fixture.tenantId,
          unanswered_question_id: (question.data as { id: string }).id,
          question: "Is there parking?",
          guest_message: "And the parking?",
          answer: "Yes, in front of the house.",
        })
        .select("id")
        .single();
      expect(inserted.error).toBeNull();
      return (inserted.data as { id: string }).id;
    }
    const candidateId = await insertCandidate();

    const exported = await readExportCandidates(admin, { tenant: fixture.tenantId });
    expect(exported.map((row) => row.id)).toEqual([candidateId]);
    expect(exported[0]).not.toHaveProperty("tenant");

    // The flag off without the function still deletes the candidates (tenant_eval_consent_off).
    const off = await admin
      .from("tenant")
      .update({ eval_consent: false })
      .eq("id", fixture.tenantId);
    expect(off.error).toBeNull();
    expect(await candidateCount()).toBe(0);

    // The export filter alone: a row inserted while consent is off is kept but not exported.
    await insertCandidate();
    expect(await readExportCandidates(admin, { tenant: fixture.tenantId })).toEqual([]);
    expect(await candidateCount()).toBe(1);

    await setConsent(true);
    expect(await setConsent(false)).toMatchObject({ eval_consent: false, deleted_candidates: 1 });
    expect(await candidateCount()).toBe(0);
  });
});
