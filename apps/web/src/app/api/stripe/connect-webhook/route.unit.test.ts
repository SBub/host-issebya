import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_WEBHOOK_SECRET, accountUpdated, sign } from "@/testing/stripe-events";

const sendConnectEvent = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/lib/connect-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connect-events")>()),
  sendConnectEvent,
}));

const { POST } = await import("@/app/api/stripe/connect-webhook/route");

function request(body: string, signature?: string): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature) {
    headers.set("stripe-signature", signature);
  }
  return new Request("http://localhost:3011/api/stripe/connect-webhook", {
    method: "POST",
    body,
    headers,
  });
}

describe("POST /api/stripe/connect-webhook", () => {
  beforeEach(() => {
    sendConnectEvent.mockClear();
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", TEST_WEBHOOK_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hands a signed account.updated to the Connect job and answers 200", async () => {
    const body = accountUpdated();
    const response = await POST(request(body, sign(body)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    expect(sendConnectEvent).toHaveBeenCalledTimes(1);
  });

  it("answers 400 to a bad signature", async () => {
    const body = accountUpdated();
    const response = await POST(request(body, sign(body, "whsec_other")));
    expect(response.status).toBe(400);
    expect(sendConnectEvent).not.toHaveBeenCalled();
  });

  it("answers 400 without a signature header", async () => {
    const response = await POST(request(accountUpdated()));
    expect(response.status).toBe(400);
    expect(sendConnectEvent).not.toHaveBeenCalled();
  });

  it("answers 500 without STRIPE_CONNECT_WEBHOOK_SECRET", async () => {
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const body = accountUpdated();
    const response = await POST(request(body, sign(body)));
    expect(response.status).toBe(500);
    expect(sendConnectEvent).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
