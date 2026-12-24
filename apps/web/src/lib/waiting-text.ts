const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// How long a guest has waited since an ISO time, rounded down: "waiting 3 hours". A clock behind
// the server never gives a negative wait. The reminder email uses the same words
// (apps/guest-communication-agent/src/outbox/emails.ts).
export function waitingText(since: string, now: Date): string {
  const waited = Math.max(0, now.getTime() - Date.parse(since));
  if (waited < MINUTE_MS) {
    return "waiting less than a minute";
  }
  const [unit, unitMs] =
    waited < HOUR_MS
      ? (["minute", MINUTE_MS] as const)
      : waited < DAY_MS
        ? (["hour", HOUR_MS] as const)
        : (["day", DAY_MS] as const);
  const format = new Intl.NumberFormat("en-GB", { style: "unit", unit, unitDisplay: "long" });
  return `waiting ${format.format(Math.floor(waited / unitMs))}`;
}
