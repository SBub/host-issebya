import { NonRetriableError } from "inngest";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import {
  accountReadiness,
  applyConnectEvent,
  applyStripeAccountStateRpc,
  syncConnectAccount,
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

describe("applyConnectEvent", () => {
  it("applies the event with its id, created time and hint", async () => {
    const f = fakes();
    const outcome = await applyConnectEvent({
      data: {
        event_id: "evt_1",
        created: "2026-12-18T08:00:00.000Z",
        account_id: "acct_1",
        tenant_hint: null,
        transfers_active: false,
        payouts_enabled: true,
        details_submitted: true,
        disabled_reason: "requirements.pending_verification",
      },
      apply: f.apply,
      log: f.log,
    });
    expect(outcome).toBe("applied");
    expect(f.apply).toHaveBeenCalledWith({
      event_id: "evt_1",
      as_of: "2026-12-18T08:00:00.000Z",
      account_id: "acct_1",
      tenant_hint: null,
      transfers_active: false,
      payouts_enabled: true,
      details_submitted: true,
      disabled_reason: "requirements.pending_verification",
    });
  });

  it("refuses invalid data as non-retriable", async () => {
    const f = fakes();
    await expect(
      applyConnectEvent({ data: { event_id: "nope" }, apply: f.apply }),
    ).rejects.toBeInstanceOf(NonRetriableError);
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
