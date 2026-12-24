import { sendConnectEvent } from "@/lib/connect-events";
import { handleStripeConnectWebhook } from "@/lib/stripe-connect-webhook";

// The signature covers the exact bytes Stripe sent: read the raw text, never request.json().
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const result = await handleStripeConnectWebhook({
    body: await request.text(),
    signature: request.headers.get("stripe-signature"),
    secret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
    send: sendConnectEvent,
  });
  return Response.json(result.body, { status: result.status });
}
