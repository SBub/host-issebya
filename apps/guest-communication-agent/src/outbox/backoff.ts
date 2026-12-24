// Mirrored by the lease limit in claim_outbox (migration outbox_claim_lease_limit): change both.
export const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MINUTES = [1, 5, 15, 60] as const;

export type FailureOutcome = { status: "pending"; retryInMinutes: number } | { status: "failed" };

// attempts is the claimed count: claim_outbox has already added this attempt.
export function failureOutcome(attempts: number): FailureOutcome {
  if (attempts >= MAX_ATTEMPTS) {
    return { status: "failed" };
  }
  const index = Math.min(Math.max(attempts, 1), RETRY_DELAYS_MINUTES.length) - 1;
  return { status: "pending", retryInMinutes: RETRY_DELAYS_MINUTES[index] as number };
}
