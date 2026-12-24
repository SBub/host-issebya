import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/connect/events.ts receives these events (names, id
// rules and data shapes) and applies them with apply_stripe_account_state. Change both together.
export const CONNECT_ACCOUNT_LINK = "connect/account.link";
export const CONNECT_ACCOUNT_REFRESH = "connect/account.refresh";
export const CONNECT_ACCOUNT_UPDATED = "connect/account.updated";

// One link event per tenant and account: a double "Set up payouts" is one job run.
export function connectLinkEventId(tenantId: string, accountId: string): string {
  return `connect-link-${tenantId}-${accountId}`;
}

// A minute bucket (UTC) for dedupe of repeated refreshes, not a business date.
export function connectRefreshEventId(tenantId: string, now: Date): string {
  const minute = now.toISOString().slice(0, 16).replace(/[-T:]/g, "");
  return `connect-refresh-${tenantId}-${minute}`;
}

type ConnectAccountLinkData = { tenant_id: string; account_id: string };

type ConnectAccountRefreshData = { tenant_id: string };

// Ids and readiness only: never the raw payload, never bank or identity data.
export type ConnectAccountUpdatedData = {
  event_id: string;
  // ISO 8601, from Stripe's event.created (one second resolution).
  created: string;
  account_id: string;
  tenant_hint: string | null;
  transfers_active: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  disabled_reason: string | null;
};

export type ConnectEvent =
  | { id: string; name: typeof CONNECT_ACCOUNT_LINK; data: ConnectAccountLinkData }
  | { id: string; name: typeof CONNECT_ACCOUNT_REFRESH; data: ConnectAccountRefreshData }
  | { id: string; name: typeof CONNECT_ACCOUNT_UPDATED; data: ConnectAccountUpdatedData };

export type SendConnectEvent = (event: ConnectEvent) => Promise<unknown>;

// Built at call time so env is read per call and `next build` passes without env.
export async function sendConnectEvent(event: ConnectEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}
