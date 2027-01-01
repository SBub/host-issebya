import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readExportCandidates } from "@/online-evals/candidate-export";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The eval candidate export against the local stack: it follows the tenant's current consent, and
// revoking consent deletes the candidates. The test owns its tenant (fixture-tenant.ts); the
// service role only sets up and tears down. Skips like escalate.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[eval-candidates.integration] skipped: ${skipReason}`);
}

describe.skipIf(skipReason !== null)("eval candidates against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const userIds: string[] = [];
  let admin: SupabaseClient;
  let fixture: FixtureTenant;
  let conversationId: string;
  let failedId: string;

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
      email: `eval-candidates-${randomUUID()}@test.local`,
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

    const sent = await guest.rpc("send_guest_message", {
      conversation_id: conversationId,
      client_message_id: randomUUID(),
      content: "And the parking?",
    });
    expect(sent.error).toBeNull();
    failedId = (sent.data as { id: string }).id;
  });

  afterAll(async () => {
    if (!fixture) {
      return;
    }
    const leftovers = await deleteFixture(admin, { tenantIds: [fixture.tenantId], userIds });
    expect(leftovers.message).toBe(0);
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
