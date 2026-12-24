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
// connected account and verifies the Connect webhook; this job reads the account from Stripe (after
// onboarding, on "Refresh status" and on a signed account.updated), and the database
// applies it in one transaction, idempotent and order safe (public.apply_stripe_account_state).
// An account.updated event id is recorded before the read (public.receive_stripe_connect_event),
// so a redelivered finished event never calls Stripe, and an account Stripe will never return
// ends the event as failed instead of failing every redelivery.
// Service role because Connect is a cross-tenant system job (docs/design/multi-tenant.md D4).

type ApplyOutcome = "applied" | "duplicate" | "stale" | "unknown_account";

// not_linked: a refresh of a tenant with no account; nothing is read or written. failed: an event
// whose account Stripe will never return (deleted, access revoked).
export type ConnectOutcome = ApplyOutcome | "not_linked" | "failed";

type ReceiveOutcome = "received" | "duplicate";

const OUTCOMES: readonly string[] = ["applied", "duplicate", "stale", "unknown_account"];
const RECEIVE_OUTCOMES: readonly string[] = ["received", "duplicate"];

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

// A Stripe error that a retry never fixes: Stripe's code or raw type, never its message.
export type AccountUnavailable = { unavailable: string };

type Retrieve = (accountId: string) => Promise<RetrievedAccount | AccountUnavailable>;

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
  retrieve: Retrieve;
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
  if ("unavailable" in account) {
    log("[connect] account unavailable", {
      tenant_id: tenantId,
      account_id: accountId,
      code: account.unavailable,
    });
    throw new NonRetriableError("[connect] account unavailable");
  }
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
// states. Never apply the payload's flags. The event id is recorded before the read.
export async function applyConnectEvent({
  data,
  receive,
  retrieve,
  apply,
  markFailed,
  log = defaultLog,
}: {
  data: unknown;
  receive: (eventId: string, accountId: string) => Promise<ReceiveOutcome>;
  retrieve: Retrieve;
  apply: Apply;
  markFailed: (eventId: string) => Promise<unknown>;
  log?: Log;
}): Promise<ConnectOutcome> {
  const parsed = connectAccountUpdatedDataSchema.safeParse(data);
  if (!parsed.success) {
    throw new NonRetriableError(`[connect] invalid ${CONNECT_ACCOUNT_UPDATED} data`);
  }
  const event = parsed.data;
  if ((await receive(event.event_id, event.account_id)) === "duplicate") {
    return "duplicate";
  }
  const account = await retrieve(event.account_id);
  if ("unavailable" in account) {
    await markFailed(event.event_id);
    log("[connect] account unavailable", {
      event_id: event.event_id,
      account_id: event.account_id,
      code: account.unavailable,
    });
    return "failed";
  }
  if (event.tenant_hint !== null && account.metadataTenantId !== event.tenant_hint) {
    await markFailed(event.event_id);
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

export async function receiveConnectEventRpc(
  client: SupabaseClient,
  eventId: string,
  accountId: string,
): Promise<ReceiveOutcome> {
  const { data, error } = await client.rpc("receive_stripe_connect_event", {
    event_id: eventId,
    account_id: accountId,
  });
  if (error) {
    throw new Error(`[connect] receive_stripe_connect_event failed: ${error.message}`);
  }
  if (typeof data !== "string" || !RECEIVE_OUTCOMES.includes(data)) {
    throw new Error(`[connect] receive_stripe_connect_event returned ${JSON.stringify(data)}`);
  }
  return data as ReceiveOutcome;
}

export async function failConnectEventRpc(
  client: SupabaseClient,
  eventId: string,
): Promise<boolean> {
  const { data, error } = await client.rpc("fail_stripe_connect_event", { event_id: eventId });
  if (error) {
    throw new Error(`[connect] fail_stripe_connect_event failed: ${error.message}`);
  }
  if (typeof data !== "boolean") {
    throw new Error(`[connect] fail_stripe_connect_event returned ${JSON.stringify(data)}`);
  }
  return data;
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

const PERMANENT_CODES: readonly string[] = ["resource_missing", "account_invalid"];

// Stripe's code or raw type of an error a retry never fixes (a deleted account, revoked access);
// null for anything else (rate limit, outage, network), which is retried.
function permanentStripeError(error: unknown): string | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const { statusCode, rawType, type, code } = error as Record<string, unknown>;
  const permanent =
    statusCode === 403 ||
    statusCode === 404 ||
    rawType === "permission_error" ||
    type === "StripePermissionError" ||
    (typeof code === "string" && PERMANENT_CODES.includes(code));
  if (!permanent) {
    return null;
  }
  if (typeof code === "string" && code) {
    return code;
  }
  return typeof rawType === "string" && rawType ? rawType : "permission_error";
}

// Classified here, inside the step, so the result survives Inngest's serialisation.
export async function retrieveAccount(
  accountId: string,
): Promise<RetrievedAccount | AccountUnavailable> {
  // LANDMINE: stamped before the call, so as_of is never later than the state it describes. The
  // link/refresh job and the event job run on different concurrency keys; a slow older read
  // stamped after the call would overwrite a newer state.
  const retrievedAt = new Date().toISOString();
  let account: Stripe.Account;
  try {
    account = await agentStripe().accounts.retrieve(accountId);
  } catch (error) {
    const unavailable = permanentStripeError(error);
    if (unavailable) {
      return { unavailable };
    }
    throw error;
  }
  return {
    metadataTenantId: account.metadata?.tenant_id ?? null,
    readiness: accountReadiness(account),
    retrievedAt,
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
      receive: (eventId, accountId) =>
        step.run("receive", () => receiveConnectEventRpc(createAdminClient(), eventId, accountId)),
      retrieve: (accountId) => step.run("retrieve", () => retrieveAccount(accountId)),
      apply: (args) =>
        step.run("apply", () => applyStripeAccountStateRpc(createAdminClient(), args)),
      markFailed: (eventId) =>
        step.run("fail", () => failConnectEventRpc(createAdminClient(), eventId)),
    }),
);
