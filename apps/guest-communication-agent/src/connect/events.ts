import { z } from "zod";

// LANDMINE: apps/web/src/lib/connect-events.ts sends these events (names, id rules and data
// shapes): the link from the onboarding action, the refresh from the Payouts pages, and the
// verified account.updated webhook (id `stripe-<evt_id>`). Change both together.
export const CONNECT_ACCOUNT_LINK = "connect/account.link";
export const CONNECT_ACCOUNT_REFRESH = "connect/account.refresh";
export const CONNECT_ACCOUNT_UPDATED = "connect/account.updated";

const accountId = z.string().startsWith("acct_");

export const connectAccountLinkDataSchema = z.object({
  // z.guid(): any 8-4-4-4-12 hex id, as Postgres accepts.
  tenant_id: z.guid(),
  account_id: accountId,
});

export const connectAccountRefreshDataSchema = z.object({
  tenant_id: z.guid(),
});

export const connectAccountUpdatedDataSchema = z.object({
  event_id: z.string().startsWith("evt_"),
  created: z.iso.datetime(),
  account_id: accountId,
  tenant_hint: z.guid().nullable(),
  transfers_active: z.boolean(),
  payouts_enabled: z.boolean(),
  details_submitted: z.boolean(),
  disabled_reason: z.string().nullable(),
});
