// Stripe Connect onboarding for the Payouts page (issue #161): the allowed countries, the status
// sentence and the form messages. Whether the tenant can take bookings is the database's answer
// (public.tenant_bookings_ready), never recomputed here.

export const CONNECT_COUNTRIES = ["DE", "FR", "IT", "ES", "NL", "AT", "PT", "IE", "BE"] as const;

export type ConnectCountry = (typeof CONNECT_COUNTRIES)[number];

export const CONNECT_COUNTRY_NAMES: Record<ConnectCountry, string> = {
  DE: "Germany",
  FR: "France",
  IT: "Italy",
  ES: "Spain",
  NL: "Netherlands",
  AT: "Austria",
  PT: "Portugal",
  IE: "Ireland",
  BE: "Belgium",
};

export function isConnectCountry(value: unknown): value is ConnectCountry {
  return typeof value === "string" && (CONNECT_COUNTRIES as readonly string[]).includes(value);
}

export type PayoutsState = {
  linked: boolean;
  transfersActive: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  disabledReason: string | null;
  // public.tenant_bookings_ready: null when the database gave no answer.
  bookingsReady: boolean | null;
};

const DISABLED_REASONS: Record<string, string> = {
  "requirements.past_due": "some required information is overdue, finish the setup in Stripe",
  "requirements.pending_verification": "Stripe is verifying your information",
  listed: "Stripe is reviewing the account",
  under_review: "Stripe is reviewing the account",
  platform_paused: "payouts are paused by the platform",
  other: "Stripe has paused the account, open Stripe for details",
};

// Plain words for Stripe's requirements.disabled_reason, never the raw code alone.
export function disabledReasonText(code: string | null): string {
  if (!code) {
    return "finish the setup in Stripe";
  }
  const known = DISABLED_REASONS[code];
  if (known) {
    return known;
  }
  if (code.startsWith("rejected.")) {
    return "Stripe rejected the account, contact Stripe support";
  }
  return "Stripe has paused the account, open Stripe for details";
}

export function payoutsStatusText(state: PayoutsState): string {
  if (!state.linked) {
    return "Not set up";
  }
  if (state.bookingsReady === true) {
    return "Ready to receive payouts";
  }
  return `Stripe needs more information: ${disabledReasonText(state.disabledReason)}`;
}

// The Callout colour of the Payouts status; matches the three payoutsStatusText branches.
export function payoutsStatusColor(state: PayoutsState): "gray" | "green" | "amber" {
  if (!state.linked) {
    return "gray";
  }
  return state.bookingsReady === true ? "green" : "amber";
}

export type ConnectErrorLog = {
  error: string;
  code?: string;
  message?: string;
  request_id?: string;
};

// The fields a [connect] error log carries (issue #240): the error type as before, plus Stripe's
// code, message and request id for a Stripe error. Never headers, raw or the request params.
export function connectErrorLog(err: unknown): ConnectErrorLog {
  if (!err || typeof err !== "object") {
    return { error: "unknown" };
  }
  const fields = err as Record<string, unknown>;
  const type = fields.type;
  if (typeof type === "string" && type.startsWith("Stripe")) {
    const log: ConnectErrorLog = { error: type };
    if (typeof fields.code === "string") {
      log.code = fields.code;
    }
    if (typeof fields.message === "string") {
      log.message = fields.message;
    }
    if (typeof fields.requestId === "string") {
      log.request_id = fields.requestId;
    }
    return log;
  }
  if ("type" in fields) {
    return { error: String(type) };
  }
  return { error: err instanceof Error ? err.name : "unknown" };
}

// The Payouts page's messages.
export const CONNECT_FAILED_TEXT = "Could not finish, try again";
export const CONNECT_COUNTRY_TEXT = "Choose the country of your bank account.";
export const REFRESH_SENT_TEXT = "Checking with Stripe. Reload the page in a moment.";
export const REFRESH_FAILED_TEXT = "Could not check with Stripe, try again";
export const NO_ACCOUNT_TEXT = "Finish setting up payouts first.";
export const LINK_EXPIRED_TEXT = "The setup link expired. Continue the setup to get a new one.";
