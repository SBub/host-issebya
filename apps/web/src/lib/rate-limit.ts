// The database's rate limits: 20 guest messages (issue #267) and 20 host messages (issue #299) per
// conversation per hour, and 3 new conversations per guest per 24 hours. A refusal is SQLSTATE PT429 with the whole seconds to wait
// in details.
export const RATE_LIMIT_CODE = "PT429";

const FALLBACK_SECONDS = 3600;

export function retryAfterSeconds(error: { details?: string | null }): number {
  const details = error.details ?? "";
  return /^[1-9]\d*$/.test(details) ? Number(details) : FALLBACK_SECONDS;
}

function count(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

function minutesUp(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

export function messageLimitText(seconds: number): string {
  return `You have sent many messages in a short time. The host will see all of them. You can write again in ${count(minutesUp(seconds), "minute")}.`;
}

export function hostMessageLimitText(seconds: number): string {
  return `You have sent many messages in a short time. You can write again in ${count(minutesUp(seconds), "minute")}.`;
}

export function conversationLimitText(seconds: number): string {
  const minutes = minutesUp(seconds);
  const wait = minutes < 60 ? count(minutes, "minute") : count(Math.ceil(seconds / 3600), "hour");
  return `You have opened many chats in a short time. You can open a new one in ${wait}.`;
}
