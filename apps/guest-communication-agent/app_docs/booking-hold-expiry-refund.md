# Booking Hold Expiry Sweeper and Late Payment Refund

**Specifications:**

- specs/issue-164-adw-6ee6091c-sdlc_planner-hold-expiry-sweeper-late-payment-refund.md

## Overview

Unpaid booking holds free their nights within about a minute of `hold_expires_at`, and a guest's payment is never lost or kept without a booking. Two lanes can disagree about one booking (expiry: Stripe `checkout.session.expired` or the sweeper; payment: a possibly late `checkout.session.completed`). This slice makes them agree: a late payment reconfirms the booking when the nights are still free, otherwise it is refunded in full and the guest is emailed.

## How it works

- `src/bookings/hold-sweeper.ts`: Inngest cron `booking-hold-sweeper` (every minute, concurrency 1). Claims due holds and unsettled expired or cancelled bookings (batch of 50), asks Stripe about each Checkout session first: paid is confirmed or reconfirmed (or refunded), open is expired and then released, expired is released. Also confirms a hold whose M4.4 job never recorded the payment. No guest message on a plain expiry.
- `src/bookings/stripe-booking-event.ts`: the `stripe-booking-event` job now handles a union of `checkout.session.completed` and `checkout.session.expired` (events in `src/bookings/events.ts`). Expired releases the hold; a `refund_required` outcome sends `booking/refund.requested`.
- `src/bookings/booking-refund.ts`: Inngest function `booking-refund` (triggered by `booking/refund.requested`, concurrency keyed per booking, 4 retries, `onFailure` records the failure). Lists Stripe refunds before creating one, idempotency key `booking-refund-<payment_id>`, then records the result.
- `src/bookings/booking-db.ts`: RPC wrappers for the service-role functions below.
- `src/outbox/emails.ts`, `outbox-db.ts`, `process-outbox.ts`: new outbox kind `guest_booking_refunded`.
- `src/app/api/inngest/route.ts`: registers the new functions.
- `apps/web/src/lib/stripe-webhook.ts`, `booking-events.ts`: the webhook normalizer forwards a booking `checkout.session.expired` (mode `payment`, `metadata.booking_id`) under the same Inngest event name.
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql`: new outcomes and outbox kind, rewritten `private.confirm_booking_payment` (lock order unit, booking, payment; outcomes `confirmed`, `already_confirmed`, `reconfirmed`, `refund_required`, `already_refunded`), shared `private.apply_booking_payment`, and the service-role functions `confirm_booking_from_sweeper`, `claim_expired_holds`, `claim_unsettled_bookings`, `release_booking_hold_system`, `pending_booking_refund`, `record_booking_refund`, `record_booking_refund_failure`, `outbox_booking_refund_email`.

Late payment rules: an expired or cancelled booking with a paid payment is reconfirmed if the exclusion constraint and `blocked_date` allow it (a `blocked_date` overlap on an otherwise late confirmation is confirmed with a `conflict` event); otherwise the payment becomes `refund_pending` and is refunded. Legacy `payment_after_expiry` rows are settled by the sweeper the same way. An amount or currency mismatch on a paid session is refunded and flagged with `conflict {reason: payment_mismatch}`.

## How to Use

1. Set `BOOKINGS_ENABLED` for the pilot tenant in Stripe test mode (see `apps/web/app_docs/guest-booking.md`).
2. Create a hold and let it lapse: the sweeper releases it within about a minute.
3. To test a late payment, pay a session after its hold expired: the booking reconfirms if the nights are free, else the guest is refunded and receives `guest_booking_refunded`.

## Configuration

No new environment variables. Uses the agent's existing Stripe key and Supabase service role. The Inngest cron runs wherever the agent is served.

## Testing

- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` (unit: `hold-sweeper`, `booking-refund`, `stripe-booking-event`, `emails`, `process-outbox`).
- `booking-expiry.integration.test.ts` against local Supabase.
- `yarn supabase test db`: `booking_expiry.test.sql`, `booking_expiry_concurrent.test.sql`, `booking_payment.test.sql`.

## Notes

- Also touches the database (see `supabase/app_docs/booking-schema.md`) and `apps/web` (webhook normalizer); the agent holds the majority of the change.
- Host alerts for `conflict` events are left to M4.7.
