import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadInboxConversations } from "@/app/dashboard/inbox/load-inbox";
import { sendGuestMessage } from "@/lib/guest-messages";
import { NEEDS_ANSWER_TEXT, type InboxConversation } from "@/lib/host-inbox";
import { dismissQuestion } from "@/lib/inbox";
import { loadMemberTenants } from "@/lib/profiles";
import {
  cleanupFixture,
  createFixtureTenant,
  localServiceClient,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { localSupabase, loginWithOtp, type LocalSupabase, skipOrFail } from "./local-supabase";

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping host inbox integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping host inbox integration test: no local service role key in yarn supabase status -o env",
  );
}

describe.skipIf(!env || !service)("the host inbox against local Supabase", () => {
  // On Free a guest message opens an inbox item by itself, so no agent is needed.
  let tenantA: FixtureTenant;
  let tenantB: FixtureTenant;
  const createdUsers: string[] = [];
  const createdEmails: string[] = [];
  const createdTenants: string[] = [];

  beforeAll(async () => {
    if (!env || !service) return;
    tenantA = await createFixtureTenant(service, env, { plan: "free" });
    createdTenants.push(tenantA.tenantId);
    createdUsers.push(tenantA.host.userId);
    tenantB = await createFixtureTenant(service, env, { plan: "free" });
    createdTenants.push(tenantB.tenantId);
    createdUsers.push(tenantB.host.userId);
  });

  afterAll(async () => {
    if (!service) return;
    const leftovers = await cleanupFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
      emails: createdEmails,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  async function freshGuest(stack: LocalSupabase): Promise<SupabaseClient> {
    const email = `host-inbox-guest-${randomUUID()}@test.local`;
    createdEmails.push(email);
    return loginWithOtp(stack, email);
  }

  // Opens the client's conversation about a unit, writes to it and returns its id.
  async function chat(client: SupabaseClient, unitId: string, texts: string[]): Promise<string> {
    expect((await client.rpc("ensure_guest", { name: null })).error).toBeNull();
    const conversation = await client.rpc("ensure_conversation", { property_unit_id: unitId });
    expect(conversation.error).toBeNull();
    const conversationId = conversation.data?.id as string;
    for (const content of texts) {
      const sent = await sendGuestMessage(client, {
        conversationId,
        clientMessageId: randomUUID(),
        content,
      });
      expect(sent.status).toBe("sent");
    }
    return conversationId;
  }

  async function inboxOf(client: SupabaseClient): Promise<InboxConversation[]> {
    return loadInboxConversations(client, await loadMemberTenants(client));
  }

  it("lists only the conversations of the caller's tenants, also after a dismissal", async () => {
    if (!env) return;
    const guest = await freshGuest(env);
    const atA = await chat(guest, tenantA.unitId, ["Is there parking?", "And a crib?"]);
    const atB = await chat(guest, tenantB.unitId, ["Is there a lift?"]);

    // Host A is also a guest of tenant B. RLS lets them read that thread, but as a guest.
    const hostA = await signedInClient(env, tenantA.host);
    const hostAsGuest = await chat(hostA, tenantB.unitId, ["A room for me?"]);
    const readable = await hostA.from("conversation").select("id").eq("id", hostAsGuest);
    expect(readable.data).toEqual([{ id: hostAsGuest }]);

    const inboxA = await inboxOf(hostA);
    expect(inboxA.map((row) => row.id)).toEqual([atA]);
    expect(inboxA[0]).toMatchObject({
      name: expect.stringMatching(/^Fixture Apartment /),
      preview: "Guest: And a crib?",
      badge: NEEDS_ANSWER_TEXT,
      unit: { id: tenantA.unitId },
    });
    expect(inboxA[0].questions).toHaveLength(1);

    const hostB = await signedInClient(env, tenantB.host);
    // Both wait: the one that asked first is on top.
    expect((await inboxOf(hostB)).map((row) => row.id)).toEqual([atB, hostAsGuest]);

    // A closed question leaves the row, the conversation stays.
    expect(await dismissQuestion(hostA, inboxA[0].questions[0].id)).toEqual({
      status: "dismissed",
    });
    const after = await inboxOf(hostA);
    expect(after.map((row) => row.id)).toEqual([atA]);
    expect(after[0].questions).toEqual([]);
    expect(after[0].badge).toBeUndefined();
  });
});
