import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyConnectEvent,
  applyStripeAccountStateRpc,
  failConnectEventRpc,
  receiveConnectEventRpc,
  syncConnectAccount,
  type RetrievedAccount,
} from "@/connect/stripe-connect-account";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The Connect job and public.apply_stripe_account_state together (issue #161): a link stores the
// account and its readiness, a redelivered event changes nothing, an event older than the API read
// is stale, a mismatched metadata link links nothing, and a linked tenant is never relinked. An
// event is recorded before the Stripe read (issue #200): received then applied, received then
// failed (a later delivery is a duplicate without a read). Stripe
// is a mocked retrieve, never the real API. The test owns its tenants and random acct_/evt_ ids
// and deletes its stripe_event rows. Skips like stripe-billing-event.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[stripe-connect-account.integration] skipped: ${skipReason}`);
}

type TenantAccount = {
  stripe_account_id: string | null;
  stripe_account_transfers_active: boolean;
  stripe_account_payouts_enabled: boolean;
  stripe_account_details_submitted: boolean;
  stripe_account_disabled_reason: string | null;
};

describe.skipIf(skipReason !== null)("stripe connect account against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const run = randomUUID().slice(0, 8);
  const accountId = `acct_it_${run}`;
  const eventIds: string[] = [];
  let admin: SupabaseClient;
  let fixture: FixtureTenant;
  let other: FixtureTenant;

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    fixture = await createFixtureTenant(admin, ready);
    other = await createFixtureTenant(admin, ready);
  });

  afterAll(async () => {
    if (eventIds.length > 0) {
      await admin.from("stripe_event").delete().in("event_id", eventIds);
      const { count } = await admin
        .from("stripe_event")
        .select("event_id", { count: "exact", head: true })
        .in("event_id", eventIds);
      expect(count).toBe(0);
    }
    const created = [fixture, other].filter(Boolean);
    if (created.length === 0) {
      return;
    }
    const leftovers = await deleteFixture(admin, {
      tenantIds: created.map((tenant) => tenant.tenantId),
      userIds: created.map((tenant) => tenant.host.userId),
    });
    expect(Object.values(leftovers).every((count) => count === 0)).toBe(true);
  });

  const apply = (args: Parameters<typeof applyStripeAccountStateRpc>[1]) =>
    applyStripeAccountStateRpc(admin, args);

  function link(tenantId: string, metadataTenantId: string, retrievedAt: string) {
    const account: RetrievedAccount = {
      metadataTenantId,
      readiness: {
        transfers_active: true,
        payouts_enabled: true,
        details_submitted: true,
        disabled_reason: null,
      },
      retrievedAt,
    };
    return syncConnectAccount({
      data: { tenant_id: tenantId, account_id: accountId },
      kind: "link",
      loadAccountId: async () => null,
      retrieve: async () => account,
      apply,
      log: () => undefined,
    });
  }

  let reads = 0;

  function eventIdOf(name: string): string {
    const eventId = `evt_it_${run}_${name}`;
    if (!eventIds.includes(eventId)) {
      eventIds.push(eventId);
    }
    return eventId;
  }

  function deliver(name: string, created: string, payoutsEnabled: boolean, unavailable = false) {
    const eventId = eventIdOf(name);
    return applyConnectEvent({
      data: {
        event_id: eventId,
        created,
        account_id: accountId,
        tenant_hint: fixture.tenantId,
        transfers_active: false,
        payouts_enabled: payoutsEnabled,
        details_submitted: true,
        disabled_reason: "requirements.past_due",
      },
      receive: (id, account) => receiveConnectEventRpc(admin, id, account),
      retrieve: async () => {
        reads += 1;
        if (unavailable) {
          return { unavailable: "resource_missing" };
        }
        return {
          metadataTenantId: fixture.tenantId,
          readiness: {
            transfers_active: false,
            payouts_enabled: payoutsEnabled,
            details_submitted: true,
            disabled_reason: "requirements.past_due",
          },
          retrievedAt: created,
        };
      },
      apply,
      markFailed: (id) => failConnectEventRpc(admin, id),
      log: () => undefined,
    });
  }

  async function eventOutcome(name: string): Promise<string | null> {
    const { data, error } = await admin
      .from("stripe_event")
      .select("outcome")
      .eq("event_id", eventIdOf(name))
      .single();
    if (error) {
      throw new Error(error.message);
    }
    return (data as { outcome: string | null }).outcome;
  }

  async function tenantAccount(tenantId: string): Promise<TenantAccount> {
    const { data, error } = await admin
      .from("tenant")
      .select(
        "stripe_account_id, stripe_account_transfers_active, stripe_account_payouts_enabled, stripe_account_details_submitted, stripe_account_disabled_reason",
      )
      .eq("id", tenantId)
      .single();
    if (error) {
      throw new Error(error.message);
    }
    return data as TenantAccount;
  }

  it("refuses a link whose metadata names another tenant", async () => {
    await expect(
      link(fixture.tenantId, other.tenantId, "2026-12-01T10:00:00.000Z"),
    ).rejects.toThrow(/metadata mismatch/);
    expect((await tenantAccount(fixture.tenantId)).stripe_account_id).toBeNull();
  });

  it("links, dedupes a redelivery, keeps order and never relinks", async () => {
    await expect(
      link(fixture.tenantId, fixture.tenantId, "2026-12-01T10:00:00.000Z"),
    ).resolves.toBe("applied");
    expect(await tenantAccount(fixture.tenantId)).toEqual({
      stripe_account_id: accountId,
      stripe_account_transfers_active: true,
      stripe_account_payouts_enabled: true,
      stripe_account_details_submitted: true,
      stripe_account_disabled_reason: null,
    });

    await expect(deliver("older", "2026-12-01T09:59:00.000Z", false)).resolves.toBe("stale");
    expect((await tenantAccount(fixture.tenantId)).stripe_account_payouts_enabled).toBe(true);

    await expect(deliver("newer", "2026-12-01T10:01:00.000Z", false)).resolves.toBe("applied");
    const afterEvent = await tenantAccount(fixture.tenantId);
    expect(afterEvent).toMatchObject({
      stripe_account_transfers_active: false,
      stripe_account_payouts_enabled: false,
      stripe_account_disabled_reason: "requirements.past_due",
    });
    expect(await eventOutcome("newer")).toBe("applied");
    const readsBefore = reads;
    await expect(deliver("newer", "2026-12-01T10:01:00.000Z", true)).resolves.toBe("duplicate");
    expect(reads).toBe(readsBefore);
    expect(await tenantAccount(fixture.tenantId)).toEqual(afterEvent);

    // The other tenant hinting the same account: applied on the linked tenant, never relinked.
    await expect(link(other.tenantId, other.tenantId, "2026-12-01T10:02:00.000Z")).resolves.toBe(
      "applied",
    );
    expect((await tenantAccount(other.tenantId)).stripe_account_id).toBeNull();
    expect(await tenantAccount(fixture.tenantId)).toMatchObject({
      stripe_account_id: accountId,
      stripe_account_payouts_enabled: true,
    });
  });

  it("applies an event received by an earlier attempt that did not finish", async () => {
    await expect(receiveConnectEventRpc(admin, eventIdOf("unfinished"), accountId)).resolves.toBe(
      "received",
    );
    await expect(deliver("unfinished", "2026-12-01T10:05:00.000Z", true)).resolves.toBe("applied");
    expect(await eventOutcome("unfinished")).toBe("applied");
  });

  it("ends an event whose account Stripe will never return as failed, then a duplicate", async () => {
    await expect(deliver("gone", "2026-12-01T10:06:00.000Z", true, true)).resolves.toBe("failed");
    expect(await eventOutcome("gone")).toBe("failed");
    const readsBefore = reads;
    await expect(deliver("gone", "2026-12-01T10:06:00.000Z", true, true)).resolves.toBe(
      "duplicate",
    );
    expect(reads).toBe(readsBefore);
  });
});
