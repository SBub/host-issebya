import type { BookingStripe } from "@/lib/booking-checkout";
import { stripeClient, stripeKeyEnv } from "@/lib/stripe";

// The real Stripe client (test mode keys only, stripeClient) and the return URL base, read at
// call time. The Pay and Pay now actions share it.
export function bookingStripe(): { stripe: BookingStripe; baseUrl: string } {
  const { secretKey, appUrl } = stripeKeyEnv();
  return { stripe: stripeClient(secretKey), baseUrl: appUrl };
}
