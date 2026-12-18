import { sendBillingEvent } from "@/lib/billing-events";
import { sendBookingEvent } from "@/lib/booking-events";
import { handleStripeWebhook } from "@/lib/stripe-webhook";

// The signature covers the exact bytes Stripe sent: read the raw text, never request.json().
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const result = await handleStripeWebhook({
    body: await request.text(),
    signature: request.headers.get("stripe-signature"),
    secret: process.env.STRIPE_WEBHOOK_SECRET,
    send: sendBillingEvent,
    sendBooking: sendBookingEvent,
  });
  return Response.json(result.body, { status: result.status });
}
