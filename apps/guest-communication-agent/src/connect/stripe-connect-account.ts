import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import type Stripe from "stripe";
import {
  CONNECT_ACCOUNT_LINK,
  CONNECT_ACCOUNT_REFRESH,
  CONNECT_ACCOUNT_UPDATED,
  connectAccountLinkDataSchema,
  connectAccountRefreshDataSchema,
  connectAccountUpdatedDataSchema,
} from "@/connect/events";
import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { agentStripe } from "@/stripe/client";

// Keeps tenant.stripe_account_id and its readiness current (issue #161). apps/web creates the
// Express account and verifies the Connect webhook; this job reads the account from Stripe (after
// onboarding, on "Refresh status" and on a signed account.updated), and the database
// applies it in one transaction, idempotent and order safe (public.apply_stripe_account_state).
// Service role because Connect is a cross-tenant system job (docs/design/multi-tenant.md D4).

type ApplyOutcome = "applied" | "duplicate" | "stale" | "unknown_account";

// not_linked: a refresh of a tenant with no account; nothing is read or written.
export type ConnectOutcome = ApplyOutcome | "not_linked";

const OUTCOMES: readonly string[] = ["applied", "duplicate", "stale", "unknown_account"];

export type AccountReadiness = {
  transfers_active: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  disabled_reason: string | null;
};

// The named parameters of public.apply_stripe_account_state.
export interface ApplyStripeAccountStateArgs extends AccountReadiness {
  event_id: string | null;
  as_of: string;
  account_id: string;
  tenant_hint: string | null;
}

// What the retrieve step returns: serialisable, captured once so a replay keeps the same as_of.
export type RetrievedAccount = {
  metadataTenantId: string | null;
  readiness: AccountReadiness;
  retrievedAt: string;
};

type Apply = (args: ApplyStripeAccountStateArgs) => Promise<ApplyOutcome>;
type Log = (message: string, fields: Record<string, unknown>) => void;

const defaultLog: Log = (message, fields) => console.warn(message, fields);

// Same mapping as apps/web/src/lib/stripe-connect-webhook.ts (normalizeConnectEvent): only an
// active transfers capability counts.
export function accountReadiness(account: Stripe.Account): AccountReadiness {
  return {
    transfers_active: account.capabilities?.transfers === "active",
    payouts_enabled: account.payouts_enabled === true,
    details_submitted: account.details_submitted === true,
    disabled_reason: account.requirements?.disabled_reason ?? null,
  };
}

function logOutcome(log: Log, outcome: ConnectOutcome, fields: Record<string, unknown>): void {
  if (outcome === "unknown_account" || outcome === "stale") {
    log(`[connect] account state ${outcome}`, fields);
  }
}

// The link (after "Set up payouts") and refresh jobs: read the account from Stripe and apply it
// as an API read (no event id). An account whose metadata names another tenant is never linked.
export async function syncConnectAccount({
  data,
  kind,
  loadAccountId,
  retrieve,
  apply,
  log = defaultLog,
}: {
  data: unknown;
  kind: "link" | "refresh";
  loadAccountId: (tenantId: string) => Promise<string | null>;
  retrieve: (accountId: string) => Promise<RetrievedAccount>;
  apply: Apply;
  log?: Log;
}): Promise<ConnectOutcome> {
  let tenantId: string;
  let accountId: string | null;
  if (kind === "link") {
    const parsed = connectAccountLinkDataSchema.safeParse(data);
    if (!parsed.success) {
      throw new NonRetriableError(`[connect] invalid ${CONNECT_ACCOUNT_LINK} data`);
    }
    tenantId = parsed.data.tenant_id;
    accountId = parsed.data.account_id;
  } else {
    const parsed = connectAccountRefreshDataSchema.safeParse(data);
    if (!parsed.success) {
      throw new NonRetriableError(`[connect] invalid ${CONNECT_ACCOUNT_REFRESH} data`);
    }
    tenantId = parsed.data.tenant_id;
    accountId = await loadAccountId(tenantId);
  }
  if (!accountId) {
    return "not_linked";
  }

  const account = await retrieve(accountId);
  if (account.metadataTenantId !== tenantId) {
    log("[connect] account metadata mismatch", { tenant_id: tenantId, account_id: accountId });
    throw new NonRetriableError("[connect] account metadata mismatch");
  }
  const outcome = await apply({
    event_id: null,
    as_of: account.retrievedAt,
    account_id: accountId,
    tenant_hint: tenantId,
    ...account.readiness,
  });
  logOutcome(log, outcome, { tenant_id: tenantId, account_id: accountId });
  return outcome;
}

// LANDMINE: the event is a signal only. The account is read from Stripe and applied with the
// fetch time as as_of, because event.created has whole-second resolution and must never order
// states. Never apply the payload's flags.
export async function applyConnectEvent({
  data,
  retrieve,
  apply,
  log = defaultLog,
}: {
  data: unknown;
  retrieve: (accountId: string) => Promise<RetrievedAccount>;
  apply: Apply;
  log?: Log;
}): Promise<ConnectOutcome> {
  const parsed = connectAccountUpdatedDataSchema.safeParse(data);
  if (!parsed.success) {
    throw new NonRetriableError(`[connect] invalid ${CONNECT_ACCOUNT_UPDATED} data`);
  }
  const event = parsed.data;
  const account = await retrieve(event.account_id);
  if (event.tenant_hint !== null && account.metadataTenantId !== event.tenant_hint) {
    log("[connect] account metadata mismatch", {
      event_id: event.event_id,
      account_id: event.account_id,
    });
    throw new NonRetriableError("[connect] account metadata mismatch");
  }
  const outcome = await apply({
    event_id: event.event_id,
    as_of: account.retrievedAt,
    account_id: event.account_id,
    tenant_hint: event.tenant_hint,
    ...account.readiness,
  });
  logOutcome(log, outcome, { event_id: event.event_id, account_id: event.account_id });
  return outcome;
}

// Throws on a database error so Inngest retries; the whole call rolls back, so a retry is clean.
export async function applyStripeAccountStateRpc(
  client: SupabaseClient,
  args: ApplyStripeAccountStateArgs,
): Promise<ApplyOutcome> {
  const { data, error } = await client.rpc("apply_stripe_account_state", args);
  if (error) {
    throw new Error(`[connect] apply_stripe_account_state failed: ${error.message}`);
  }
  if (typeof data !== "string" || !OUTCOMES.includes(data)) {
    throw new Error(`[connect] apply_stripe_account_state returned ${JSON.stringify(data)}`);
  }
  return data as ApplyOutcome;
}

async function loadTenantAccountId(tenantId: string): Promise<string | null> {
  const { data, error } = await createAdminClient()
    .from("tenant")
    .select("stripe_account_id")
    .eq("id", tenantId)
    .maybeSingle();
  if (error) {
    throw new Error(`[connect] loading the tenant account failed: ${error.message}`);
  }
  return (data?.stripe_account_id as string | null | undefined) ?? null;
}

async function retrieveAccount(accountId: string): Promise<RetrievedAccount> {
  const account = await agentStripe().accounts.retrieve(accountId);
  return {
    metadataTenantId: account.metadata?.tenant_id ?? null,
    readiness: accountReadiness(account),
    retrievedAt: new Date().toISOString(),
  };
}

export const stripeConnectAccountFunction = inngest.createFunction(
  {
    id: "stripe-connect-account",
    triggers: [{ event: CONNECT_ACCOUNT_LINK }, { event: CONNECT_ACCOUNT_REFRESH }],
    concurrency: { limit: 1, key: "event.data.tenant_id" },
  },
  async ({ event, step }) =>
    syncConnectAccount({
      data: event.data,
      kind: event.name === CONNECT_ACCOUNT_LINK ? "link" : "refresh",
      loadAccountId: (tenantId) => step.run("load", () => loadTenantAccountId(tenantId)),
      retrieve: (accountId) => step.run("retrieve", () => retrieveAccount(accountId)),
      apply: (args) =>
        step.run("apply", () => applyStripeAccountStateRpc(createAdminClient(), args)),
    }),
);

export const stripeConnectEventFunction = inngest.createFunction(
  {
    id: "stripe-connect-event",
    triggers: [{ event: CONNECT_ACCOUNT_UPDATED }],
    concurrency: { limit: 1, key: "event.data.account_id" },
  },
  async ({ event, step }) =>
    applyConnectEvent({
      data: event.data,
      retrieve: (accountId) => step.run("retrieve", () => retrieveAccount(accountId)),
      apply: (args) =>
        step.run("apply", () => applyStripeAccountStateRpc(createAdminClient(), args)),
    }),
);
