import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_WEBHOOK_SECRET, checkoutCompleted, sign } from "@/testing/stripe-events";

const sendBillingEvent = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/lib/billing-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing-events")>()),
  sendBillingEvent,
}));

const { POST } = await import("@/app/api/stripe/webhook/route");

function request(body: string, signature?: string): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature) {
    headers.set("stripe-signature", signature);
  }
  return new Request("http://localhost:3011/api/stripe/webhook", { method: "POST", body, headers });
}

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    sendBillingEvent.mockClear();
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", TEST_WEBHOOK_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hands a signed event to the billing job and answers 200", async () => {
    const body = checkoutCompleted();
    const response = await POST(request(body, sign(body)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(sendBillingEvent).toHaveBeenCalledTimes(1);
  });

  it("answers 400 to a bad signature", async () => {
    const body = checkoutCompleted();
    const response = await POST(request(body, sign(body, "whsec_other")));
    expect(response.status).toBe(400);
    expect(sendBillingEvent).not.toHaveBeenCalled();
  });

  it("answers 400 without a signature header", async () => {
    const response = await POST(request(checkoutCompleted()));
    expect(response.status).toBe(400);
    expect(sendBillingEvent).not.toHaveBeenCalled();
  });

  it("answers 500 without STRIPE_WEBHOOK_SECRET", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const body = checkoutCompleted();
    const response = await POST(request(body, sign(body)));
    expect(response.status).toBe(500);
    expect(sendBillingEvent).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
