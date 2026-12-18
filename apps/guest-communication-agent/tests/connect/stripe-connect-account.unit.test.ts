import { NonRetriableError } from "inngest";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import {
  accountReadiness,
  applyConnectEvent,
  applyStripeAccountStateRpc,
  syncConnectAccount,
  type AccountReadiness,
  type ApplyStripeAccountStateArgs,
  type RetrievedAccount,
} from "@/connect/stripe-connect-account";

const TENANT = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";
const READINESS = {
  transfers_active: true,
  payouts_enabled: true,
  details_submitted: true,
  disabled_reason: null,
};

function retrieved(metadataTenantId: string | null): RetrievedAccount {
  return { metadataTenantId, readiness: READINESS, retrievedAt: "2026-12-18T09:00:00.000Z" };
}

function fakes(metadataTenantId: string | null = TENANT) {
  return {
    loadAccountId: vi.fn(async (_tenantId: string): Promise<string | null> => "acct_loaded"),
    retrieve: vi.fn(async (_accountId: string) => retrieved(metadataTenantId)),
    apply: vi.fn(async (_args: ApplyStripeAccountStateArgs) => "applied" as const),
    receive: vi.fn(
      async (_eventId: string, _accountId: string): Promise<"received" | "duplicate"> => "received",
    ),
    markFailed: vi.fn(async (_eventId: string) => true),
    log: vi.fn(),
  };
}

describe("accountReadiness", () => {
  it("counts only an active transfers capability", () => {
    const account = (transfers: string) =>
      ({
        capabilities: { transfers },
        payouts_enabled: true,
        details_submitted: false,
        requirements: { disabled_reason: "requirements.past_due" },
      }) as unknown as Stripe.Account;
    expect(accountReadiness(account("active"))).toEqual({
      transfers_active: true,
      payouts_enabled: true,
      details_submitted: false,
      disabled_reason: "requirements.past_due",
    });
    expect(accountReadiness(account("pending")).transfers_active).toBe(false);
    expect(accountReadiness({} as Stripe.Account)).toEqual({
      transfers_active: false,
      payouts_enabled: false,
      details_submitted: false,
      disabled_reason: null,
    });
  });
});

describe("syncConnectAccount", () => {
  it("links: applies the read account as an API read with the tenant as hint", async () => {
    const f = fakes();
    const outcome = await syncConnectAccount({
      data: { tenant_id: TENANT, account_id: "acct_1" },
      kind: "link",
      ...f,
    });
    expect(outcome).toBe("applied");
    expect(f.loadAccountId).not.toHaveBeenCalled();
    expect(f.retrieve).toHaveBeenCalledWith("acct_1");
    expect(f.apply).toHaveBeenCalledWith({
      event_id: null,
      as_of: "2026-12-18T09:00:00.000Z",
      account_id: "acct_1",
      tenant_hint: TENANT,
      ...READINESS,
    });
  });

  it("refreshes the tenant's stored account", async () => {
    const f = fakes();
    await syncConnectAccount({ data: { tenant_id: TENANT }, kind: "refresh", ...f });
    expect(f.loadAccountId).toHaveBeenCalledWith(TENANT);
    expect(f.retrieve).toHaveBeenCalledWith("acct_loaded");
  });

  it("returns not_linked for a refresh without an account and never calls Stripe", async () => {
    const f = fakes();
    f.loadAccountId.mockResolvedValueOnce(null);
    const outcome = await syncConnectAccount({
      data: { tenant_id: TENANT },
      kind: "refresh",
      ...f,
    });
    expect(outcome).toBe("not_linked");
    expect(f.retrieve).not.toHaveBeenCalled();
    expect(f.apply).not.toHaveBeenCalled();
  });

  it("refuses an account whose metadata names another tenant or none", async () => {
    for (const metadata of [OTHER, null]) {
      const f = fakes(metadata);
      await expect(
        syncConnectAccount({
          data: { tenant_id: TENANT, account_id: "acct_1" },
          kind: "link",
          ...f,
        }),
      ).rejects.toBeInstanceOf(NonRetriableError);
      expect(f.log).toHaveBeenCalledWith("[connect] account metadata mismatch", {
        tenant_id: TENANT,
        account_id: "acct_1",
      });
      expect(f.apply).not.toHaveBeenCalled();
    }
  });

  it("stops a link or refresh for an account Stripe will never return", async () => {
    const f = fakes();
    f.retrieve.mockResolvedValueOnce({ unavailable: "account_invalid" } as never);
    await expect(
      syncConnectAccount({ data: { tenant_id: TENANT }, kind: "refresh", ...f }),
    ).rejects.toBeInstanceOf(NonRetriableError);
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledWith("[connect] account unavailable", {
      tenant_id: TENANT,
      account_id: "acct_loaded",
      code: "account_invalid",
    });
  });

  it("refuses invalid data as non-retriable", async () => {
    const f = fakes();
    for (const data of [
      {},
      { tenant_id: "x", account_id: "acct_1" },
      { tenant_id: TENANT, account_id: "cus_1" },
    ]) {
      await expect(syncConnectAccount({ data, kind: "link", ...f })).rejects.toBeInstanceOf(
        NonRetriableError,
      );
    }
    await expect(syncConnectAccount({ data: {}, kind: "refresh", ...f })).rejects.toBeInstanceOf(
      NonRetriableError,
    );
  });

  it("lets a database error propagate as retriable", async () => {
    const f = fakes();
    f.apply.mockRejectedValueOnce(new Error("[connect] apply_stripe_account_state failed: x"));
    const result = syncConnectAccount({
      data: { tenant_id: TENANT, account_id: "acct_1" },
      kind: "link",
      ...f,
    });
    await expect(result).rejects.toThrow(/apply_stripe_account_state failed/);
    await expect(result).rejects.not.toBeInstanceOf(NonRetriableError);
  });

  it("logs unknown_account and stale with ids only", async () => {
    const f = fakes();
    f.apply.mockResolvedValueOnce("stale" as never);
    await syncConnectAccount({
      data: { tenant_id: TENANT, account_id: "acct_1" },
      kind: "link",
      ...f,
    });
    expect(f.log).toHaveBeenCalledWith("[connect] account state stale", {
      tenant_id: TENANT,
      account_id: "acct_1",
    });
    expect(JSON.stringify(f.log.mock.calls)).not.toMatch(/STRIPE_|sk_/);
  });
});

// The database rule of public.receive_stripe_connect_event and apply_stripe_account_state: an
// event id is duplicate once finished, stale when as_of < synced_at, else store the readiness with
// synced_at = as_of.
function memoryApply() {
  const seen = new Set<string>();
  const receive = vi.fn(async (eventId: string, _accountId: string) =>
    seen.has(eventId) ? ("duplicate" as const) : ("received" as const),
  );
  const markFailed = vi.fn(async (eventId: string) => {
    seen.add(eventId);
    return true;
  });
  const state: { syncedAt: string | null; readiness: AccountReadiness | null } = {
    syncedAt: null,
    readiness: null,
  };
  const apply = vi.fn(async (args: ApplyStripeAccountStateArgs) => {
    if (args.event_id !== null) {
      if (seen.has(args.event_id)) {
        return "duplicate" as const;
      }
      seen.add(args.event_id);
    }
    if (state.syncedAt !== null && Date.parse(args.as_of) < Date.parse(state.syncedAt)) {
      return "stale" as const;
    }
    state.syncedAt = args.as_of;
    state.readiness = {
      transfers_active: args.transfers_active,
      payouts_enabled: args.payouts_enabled,
      details_submitted: args.details_submitted,
      disabled_reason: args.disabled_reason,
    };
    return "applied" as const;
  });
  return { apply, receive, markFailed, state };
}

const NOT_READY: AccountReadiness = {
  transfers_active: false,
  payouts_enabled: false,
  details_submitted: false,
  disabled_reason: "requirements.past_due",
};

function eventData(eventId: string, created: string, flags: AccountReadiness = NOT_READY) {
  return { event_id: eventId, created, account_id: "acct_1", tenant_hint: TENANT, ...flags };
}

describe("applyConnectEvent", () => {
  it("applies the account as read from Stripe, not the payload", async () => {
    const f = fakes();
    f.retrieve.mockResolvedValueOnce({
      metadataTenantId: TENANT,
      readiness: READINESS,
      retrievedAt: "2026-12-18T08:00:01.234Z",
    });
    const outcome = await applyConnectEvent({
      data: eventData("evt_1", "2026-12-18T08:00:00.000Z"),
      ...f,
    });
    expect(outcome).toBe("applied");
    expect(f.receive).toHaveBeenCalledWith("evt_1", "acct_1");
    expect(f.receive.mock.invocationCallOrder[0]).toBeLessThan(
      f.retrieve.mock.invocationCallOrder[0]!,
    );
    expect(f.retrieve).toHaveBeenCalledWith("acct_1");
    expect(f.apply).toHaveBeenCalledWith({
      event_id: "evt_1",
      as_of: "2026-12-18T08:00:01.234Z",
      account_id: "acct_1",
      tenant_hint: TENANT,
      ...READINESS,
    });
  });

  it("applies a newer event created in the same second as an API read", async () => {
    const db = memoryApply();
    await syncConnectAccount({
      data: { tenant_id: TENANT, account_id: "acct_1" },
      kind: "link",
      loadAccountId: async () => null,
      retrieve: async () => ({
        metadataTenantId: TENANT,
        readiness: NOT_READY,
        retrievedAt: "2026-12-18T10:00:00.500Z",
      }),
      apply: db.apply,
    });
    const outcome = await applyConnectEvent({
      data: eventData("evt_1", "2026-12-18T10:00:00.000Z", READINESS),
      retrieve: async () => ({
        metadataTenantId: TENANT,
        readiness: READINESS,
        retrievedAt: "2026-12-18T10:00:00.900Z",
      }),
      apply: db.apply,
      receive: db.receive,
      markFailed: db.markFailed,
    });
    expect(outcome).toBe("applied");
    expect(db.state.readiness).toEqual(READINESS);
  });

  it("ends on Stripe's current state when two same-second events arrive in the wrong order", async () => {
    const db = memoryApply();
    let tick = 0;
    const retrieve = async (): Promise<RetrievedAccount> => {
      tick += 1;
      return {
        metadataTenantId: TENANT,
        readiness: READINESS,
        retrievedAt: `2026-12-18T10:00:01.${String(tick * 100).padStart(3, "0")}Z`,
      };
    };
    const created = "2026-12-18T10:00:00.000Z";
    await applyConnectEvent({
      data: eventData("evt_newer", created, READINESS),
      retrieve,
      apply: db.apply,
      receive: db.receive,
      markFailed: db.markFailed,
    });
    await applyConnectEvent({
      data: eventData("evt_older", created, NOT_READY),
      retrieve,
      apply: db.apply,
      receive: db.receive,
      markFailed: db.markFailed,
    });
    expect(db.state.readiness).toEqual(READINESS);
  });

  it("returns duplicate for a redelivered event id without calling Stripe", async () => {
    const db = memoryApply();
    const f = fakes();
    const run = () =>
      applyConnectEvent({
        data: eventData("evt_1", "2026-12-18T10:00:00.000Z"),
        retrieve: f.retrieve,
        apply: db.apply,
        receive: db.receive,
        markFailed: db.markFailed,
      });
    expect(await run()).toBe("applied");
    expect(await run()).toBe("duplicate");
    expect(f.retrieve).toHaveBeenCalledTimes(1);
    expect(db.apply).toHaveBeenCalledTimes(1);
  });

  it("never reads Stripe or applies when receive answers duplicate", async () => {
    const f = fakes();
    f.receive.mockResolvedValueOnce("duplicate");
    await expect(
      applyConnectEvent({ data: eventData("evt_1", "2026-12-18T10:00:00.000Z"), ...f }),
    ).resolves.toBe("duplicate");
    expect(f.retrieve).not.toHaveBeenCalled();
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.markFailed).not.toHaveBeenCalled();
  });

  it("marks the event failed and stops when Stripe will never return the account", async () => {
    const f = fakes();
    f.retrieve.mockResolvedValueOnce({ unavailable: "resource_missing" } as never);
    await expect(
      applyConnectEvent({ data: eventData("evt_1", "2026-12-18T10:00:00.000Z"), ...f }),
    ).resolves.toBe("failed");
    expect(f.markFailed).toHaveBeenCalledWith("evt_1");
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledWith("[connect] account unavailable", {
      event_id: "evt_1",
      account_id: "acct_1",
      code: "resource_missing",
    });
  });

  it("lets a retriable Stripe error propagate without marking the event", async () => {
    const f = fakes();
    f.retrieve.mockRejectedValueOnce(new Error("Stripe outage"));
    await expect(
      applyConnectEvent({ data: eventData("evt_1", "2026-12-18T10:00:00.000Z"), ...f }),
    ).rejects.toThrow("Stripe outage");
    expect(f.markFailed).not.toHaveBeenCalled();
  });

  it("refuses an account whose metadata names another tenant and marks the event failed", async () => {
    const f = fakes(OTHER);
    await expect(
      applyConnectEvent({ data: eventData("evt_1", "2026-12-18T10:00:00.000Z"), ...f }),
    ).rejects.toBeInstanceOf(NonRetriableError);
    expect(f.markFailed).toHaveBeenCalledWith("evt_1");
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.log).toHaveBeenCalledWith("[connect] account metadata mismatch", {
      event_id: "evt_1",
      account_id: "acct_1",
    });
  });

  it("refuses invalid data as non-retriable without calling Stripe", async () => {
    const f = fakes();
    await expect(applyConnectEvent({ data: { event_id: "nope" }, ...f })).rejects.toBeInstanceOf(
      NonRetriableError,
    );
    expect(f.receive).not.toHaveBeenCalled();
    expect(f.retrieve).not.toHaveBeenCalled();
  });
});

describe("applyStripeAccountStateRpc", () => {
  const ARGS: ApplyStripeAccountStateArgs = {
    event_id: null,
    as_of: "2026-12-18T09:00:00.000Z",
    account_id: "acct_1",
    tenant_hint: TENANT,
    ...READINESS,
  };

  function client(result: { data: unknown; error: { message: string } | null }) {
    const rpc = vi.fn(async () => result);
    return { client: { rpc } as never, rpc };
  }

  it("returns a known outcome", async () => {
    const { client: c, rpc } = client({ data: "duplicate", error: null });
    expect(await applyStripeAccountStateRpc(c, ARGS)).toBe("duplicate");
    expect(rpc).toHaveBeenCalledWith("apply_stripe_account_state", ARGS);
  });

  it("throws on a database error and on an unknown outcome", async () => {
    await expect(
      applyStripeAccountStateRpc(client({ data: null, error: { message: "boom" } }).client, ARGS),
    ).rejects.toThrow(/boom/);
    await expect(
      applyStripeAccountStateRpc(client({ data: "weird", error: null }).client, ARGS),
    ).rejects.toThrow(/returned "weird"/);
  });
});
