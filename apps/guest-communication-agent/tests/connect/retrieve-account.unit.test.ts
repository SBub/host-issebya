import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retrieveAccount } from "@/connect/stripe-connect-account";
import { agentStripe } from "@/stripe/client";

// retrieveAccount (issue #200): as_of is stamped before the Stripe read, and an error a retry never
// fixes becomes { unavailable } inside the step.

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/stripe/client", () => ({ agentStripe: vi.fn() }));

const T0 = new Date("2026-12-18T10:00:00.000Z");
const T1 = new Date("2026-12-18T10:00:07.000Z");

function stripeRetrieving(retrieve: (accountId: string) => Promise<unknown>): void {
  vi.mocked(agentStripe).mockReturnValue({ accounts: { retrieve } } as unknown as Stripe);
}

describe("retrieveAccount", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(agentStripe).mockReset();
  });

  it("stamps retrievedAt before the Stripe call, not after it returns", async () => {
    stripeRetrieving(async () => {
      vi.setSystemTime(T1);
      return {
        metadata: { tenant_id: "00000000-0000-0000-0000-00000000000a" },
        capabilities: { transfers: "active" },
        payouts_enabled: true,
        details_submitted: true,
      };
    });
    await expect(retrieveAccount("acct_1")).resolves.toEqual({
      metadataTenantId: "00000000-0000-0000-0000-00000000000a",
      readiness: {
        transfers_active: true,
        payouts_enabled: true,
        details_submitted: true,
        disabled_reason: null,
      },
      retrievedAt: T0.toISOString(),
    });
  });

  it.each([
    [
      "a missing account",
      () =>
        new Stripe.errors.StripeInvalidRequestError({
          type: "invalid_request_error",
          code: "resource_missing",
          message: "No such account: 'acct_1'",
          statusCode: 404,
        }),
      "resource_missing",
    ],
    [
      "revoked access",
      () =>
        new Stripe.errors.StripePermissionError({
          type: "invalid_request_error",
          message: "The provided key does not have access to account 'acct_1'",
          statusCode: 403,
        }),
      "invalid_request_error",
    ],
  ])("maps %s to unavailable, without the message", async (_, error, code) => {
    stripeRetrieving(async () => {
      throw error();
    });
    const result = await retrieveAccount("acct_1");
    expect(result).toEqual({ unavailable: code });
    expect(JSON.stringify(result)).not.toMatch(/acct_|No such/);
  });

  it.each([
    [
      "an API error",
      () =>
        new Stripe.errors.StripeAPIError({ type: "api_error", message: "boom", statusCode: 500 }),
    ],
    ["a connection error", () => new Stripe.errors.StripeConnectionError({ message: "offline" })],
  ])("rethrows %s so the step retries", async (_, error) => {
    const thrown = error();
    stripeRetrieving(async () => {
      throw thrown;
    });
    await expect(retrieveAccount("acct_1")).rejects.toBe(thrown);
  });
});
