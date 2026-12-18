import { describe, expect, it, vi } from "vitest";
import type { ConnectEvent } from "@/lib/connect-events";
import { handleStripeConnectWebhook } from "@/lib/stripe-connect-webhook";
import {
  TEST_TENANT,
  TEST_WEBHOOK_SECRET,
  accountUpdated,
  checkoutCompleted,
  sign,
} from "@/testing/stripe-events";

function fakeSend() {
  return vi.fn(async (event: ConnectEvent) => {
    void event;
    return undefined;
  });
}

function post(body: string, signature: string | null, send = fakeSend()) {
  return handleStripeConnectWebhook({ body, signature, secret: TEST_WEBHOOK_SECRET, send }).then(
    (result) => ({ result, send }),
  );
}

describe("handleStripeConnectWebhook", () => {
  it("sends a signed account.updated once with the Stripe event id and its readiness", async () => {
    const body = accountUpdated();
    const { result, send } = await post(body, sign(body));
    expect(result).toEqual({ status: 200, body: { received: true } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      id: "stripe-evt_account_1",
      name: "connect/account.updated",
      data: {
        event_id: "evt_account_1",
        created: new Date(1_796_000_200 * 1000).toISOString(),
        account_id: "acct_test_1",
        tenant_hint: TEST_TENANT,
        transfers_active: true,
        payouts_enabled: true,
        details_submitted: true,
        disabled_reason: null,
      },
    });
  });

  it("counts only an active transfers capability and keeps the disabled reason", async () => {
    const body = accountUpdated({
      transfers: "pending",
      payouts_enabled: false,
      details_submitted: false,
      disabled_reason: "requirements.past_due",
    });
    const { send } = await post(body, sign(body));
    expect(send.mock.calls[0]?.[0].data).toMatchObject({
      transfers_active: false,
      payouts_enabled: false,
      details_submitted: false,
      disabled_reason: "requirements.past_due",
    });
  });

  it("drops a tenant hint that is not a uuid", async () => {
    const body = accountUpdated({ metadata: { tenant_id: "not-a-uuid" } });
    const { send } = await post(body, sign(body));
    expect(send.mock.calls[0]?.[0].data).toMatchObject({ tenant_hint: null });
  });

  it("ignores other event types without sending", async () => {
    for (const body of [
      accountUpdated({ type: "account.application.deauthorized" }),
      checkoutCompleted(),
    ]) {
      const { result, send } = await post(body, sign(body));
      expect(result).toEqual({ status: 200, body: { received: true, message: "ignored" } });
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("refuses a bad or missing signature", async () => {
    const body = accountUpdated();
    expect((await post(body, sign(body, "whsec_other"))).result.status).toBe(400);
    const { result, send } = await post(body, null);
    expect(result.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("answers 500 without a secret, so Stripe retries", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = fakeSend();
    const body = accountUpdated();
    const result = await handleStripeConnectWebhook({
      body,
      signature: sign(body),
      secret: undefined,
      send,
    });
    expect(result.status).toBe(500);
    expect(send).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("answers 500 when the hand-off fails and logs only the event id and error name", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn(async () => {
      throw new TypeError("network down");
    });
    const body = accountUpdated();
    const { result } = await post(body, sign(body), send);
    expect(result).toEqual({ status: 500, body: { received: false, message: "retry" } });
    expect(errors).toHaveBeenCalledWith(
      "[stripe-connect-webhook] could not hand the event to the Connect job",
      { event_id: "evt_account_1", error: "TypeError" },
    );
    errors.mockRestore();
  });
});
