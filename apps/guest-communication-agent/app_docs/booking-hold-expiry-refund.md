# Booking Hold Expiry Sweeper and Late Payment Refund

**Specifications:**

- specs/issue-164-adw-6ee6091c-sdlc_planner-hold-expiry-sweeper-late-payment-refund.md
- specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md
- specs/issue-205-adw-ccd634bd-sdlc_planner-harden-hold-sweeper-refunds.md
- specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md
- specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md
- specs/patch/patch-adw-111dcee8-refund-disputed-docs.md

## Overview

The nights of an unpaid booking hold are bookable again at `hold_expires_at` (availability ignores an expired hold); the sweeper cleans the hold up within about 10 minutes. A guest's payment is never lost or kept without a booking. Two lanes can disagree about one booking (expiry: Stripe `checkout.session.expired` or the sweeper; payment: a possibly late `checkout.session.completed`). This slice makes them agree: a late payment reconfirms the booking when the nights are still free, otherwise it is refunded in full and the guest is emailed.

## How it works

- `src/bookings/hold-sweeper.ts`: Inngest cron `booking-hold-sweeper` (every 10 minutes, concurrency 1). A run stops when `booking_sweep_due` finds no cause (see `inngest-executions-budget.md`). Claims due holds and unsettled expired or cancelled bookings (batch of 50), asks Stripe about each Checkout session first: paid is confirmed or reconfirmed (or refunded), open is expired and then released, expired is released. Also confirms a hold whose M4.4 job never recorded the payment. No guest message on a plain expiry.
- `src/bookings/stripe-booking-event.ts`: the `stripe-booking-event` job now handles a union of `checkout.session.completed` and `checkout.session.expired` (events in `src/bookings/events.ts`). Expired releases the hold; a `refund_required` outcome sends `booking/refund.requested`.
- `src/bookings/booking-refund.ts`: Inngest function `booking-refund` (triggered by `booking/refund.requested`, concurrency keyed per booking, 4 retries, `onFailure` records the failure). Lists Stripe refunds before creating one, idempotency key `booking-refund-<payment_id>`, then records the result.
- `src/bookings/booking-db.ts`: RPC wrappers for the service-role functions below.
- `src/outbox/emails.ts`, `outbox-db.ts`, `process-outbox.ts`: new outbox kind `guest_booking_refunded`.
- `src/app/api/inngest/route.ts`: registers the new functions.
- `apps/web/src/lib/stripe-webhook.ts`, `booking-events.ts`: the webhook normalizer forwards a booking `checkout.session.expired` (mode `payment`, `metadata.booking_id`) under the same Inngest event name.
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql`: new outcomes and outbox kind, rewritten `private.confirm_booking_payment` (lock order unit, booking, payment; outcomes `confirmed`, `already_confirmed`, `reconfirmed`, `refund_required`, `already_refunded`), shared `private.apply_booking_payment`, and the service-role functions `confirm_booking_from_sweeper`, `claim_expired_holds`, `claim_unsettled_bookings`, `release_booking_hold_system`, `pending_booking_refund`, `record_booking_refund`, `record_booking_refund_failure`, `outbox_booking_refund_email`.

Refund re-send (issue #166): each sweep also calls `claim_stale_refunds(50)` (`claimStaleRefundsRpc` in `src/bookings/booking-db.ts`, step `claim-stale-refunds`): the bookings whose payment has waited in `refund_pending` for more than 10 minutes, oldest first, for example after a host cancel (`cancel_booking_by_host`) whose `booking/refund.requested` event from the web app was lost. The sweeper sends that event again with the same event id, `booking-refund-<booking_id>` (`bookingRefundEvent`, the id the web app and the late payment path use, so Inngest drops a duplicate), once per booking per sweep, skipping a booking it already requests a refund for in this sweep, and counts them as `refund_resent`. `booking-refund` then lists Stripe refunds first and creates one with the idempotency key `booking-refund-<payment_id>`, so a re-send never refunds twice. A refund that failed for good (`payment_failed {reason: refund_failed}`, recorded by `record_booking_refund_failure`) is never re-sent: it needs a manual refund. See `supabase/app_docs/booking-conflict.md`.

Charge already refunded or disputed (issue #225): `createOrReuseRefund` (`src/bookings/booking-refund.ts`) first reuses a live refund (not `failed` or `canceled`) carrying this booking's `booking_id` metadata, as before. Otherwise it reads the payment intent's latest charge (`RefundStripe.charge`: `paymentIntents.retrieve` with `expand: ["latest_charge"]`); no charge throws, so the step retries. A refund made in the Stripe dashboard or a dispute is only visible there, and Stripe refuses a full refund of such a charge.

- Fully refunded in Stripe (`amount_refunded >= amount`): no Stripe write. The newest live refund of the intent (any metadata, from the same list) is recorded with `record_booking_refund` and `amountCents = amount_refunded`, so the payment becomes `refunded` and the `guest_booking_refunded` email goes out once. No live refund listed throws, so the step retries.
- Disputed (and not fully refunded): no refund. `refundBooking` calls `recordDisputed` (step `record-refund-disputed`, `record_booking_refund_disputed`), logs `[bookings] refund disputed` with the booking and payment id only, and returns `{ status: "disputed" }`. The event is `payment_failed {reason: refund_failed, cause: disputed}`, so `claim_stale_refunds` never re-sends it, and one `host_refund_disputed` email goes to the tenant's owners (see `outbox-email-notifications.md`). The payment stays `refund_pending`.
- Partly refunded: creates a refund of the remainder (`amount - amount_refunded`) under the same idempotency key `booking-refund-<payment_id>` and records `amountCents = amount`. An untouched charge still creates a full refund with no `amount`.

Hardening (issue #205):

- One bad booking no longer stalls the sweep. `checkBooking` (`src/bookings/hold-sweeper.ts`) wraps `settleBooking` and catches its error: it calls `record_sweeper_failure(booking_id, error_type, error_code)` (`recordSweeperFailureRpc`), logs a warning with the booking id, `error_type`, `error_code` and the failure count, and returns `error`. Since issue #200 `sweeperErrorType` returns `{type, code}`: Stripe's API error type `rawType` (`invalid_request_error`; stripe-node's own `type` is the class name, `StripeInvalidRequestError`), else the error name, and Stripe's `code` (`resource_missing`) or null. Never the message. `sweepHolds` also catches a throwing check, so the loop goes on and the sweep counts `error`. A success clears the failure row (`clear_sweeper_failure`) when the claim reported `sweeperFailures > 0`.
- After 5 failures in a row the claims (`claim_expired_holds`, `claim_unsettled_bookings`) skip the booking for 1 hour (`booking_sweeper_failure` table), then try it again.
- Stuck alert (issue #200): the 5th failure in a row also queues one `host_payment_check_stuck` email per booking (dedupe key `sweeper-stuck-<booking_id>`) to the tenant's owners. The outbox worker (`planHostPaymentCheckStuck` in `src/outbox/process-outbox.ts`, context from `outbox_payment_check_stuck_email`) sends `hostPaymentCheckStuckEmail` (`src/outbox/emails.ts`): subject "A payment could not be checked", the unit and stay dates (never a Stripe id), "Nothing was released or refunded automatically. We are looking into it." and a link to `/dashboard/bookings/<id>`. It is skipped as `resolved` when the booking is no longer stuck, `no_recipients` without an owner email, and `booking_gone` for an unknown booking. Nothing is released automatically.
- The refund event of a `refund_required` booking is sent right after its check (step `request-refund-<booking_id>`), not at the end of the sweep, so a later failure cannot lose it. If the send fails, the payment stays `refund_pending` and `claim_stale_refunds` re-sends it. The stale re-send stays one batched event (`resend-refunds`).
- `stripe-booking-event` resolves the refund target with `booking_of_checkout_session` (step `refund-target`): the booking that owns the session's payment, falling back to the metadata booking.
- `booking-refund` passes the refund's amount and currency (from Stripe's refund, currency upper-cased) to `record_booking_refund`, so the `guest_booking_refunded` email states the amount actually refunded.
- Database side (migration `20261218064328_booking_money_fixes.sql`, `settle_late_payment`, `expire_stale_unit_holds`): see `supabase/app_docs/booking-schema.md`.

Late payment rules: an expired or cancelled booking with a paid payment is reconfirmed if the exclusion constraint and `blocked_date` allow it (a `blocked_date` overlap on an otherwise late confirmation is confirmed with a `conflict` event); otherwise the payment becomes `refund_pending` and is refunded. Legacy `payment_after_expiry` rows are settled by the sweeper the same way. An amount or currency mismatch on a paid session is refunded and flagged with `conflict {reason: payment_mismatch}`.

## How to Use

1. Set `BOOKINGS_ENABLED` for the pilot tenant in Stripe test mode (see `apps/web/app_docs/guest-booking.md`).
2. Create a hold and let it lapse: the sweeper releases it within about 10 minutes.
3. To test a late payment, pay a session after its hold expired: the booking reconfirms if the nights are free, else the guest is refunded and receives `guest_booking_refunded`.

## Configuration

No new environment variables. Uses the agent's existing Stripe key and Supabase service role. The Inngest cron runs wherever the agent is served.

## Testing

- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` (unit: `hold-sweeper`, `booking-refund`, `stripe-booking-event`, `emails`, `process-outbox`).
- `booking-expiry.integration.test.ts` against local Supabase.
- `hold-sweeper.unit.test.ts` (issues #166, #205): stale refunds get the refund event again, once per booking; a failing check is isolated and counted as `error`; the refund event is sent right after the check.
- `booking_sweeper_failure.test.sql`, `booking_money_fixes.test.sql` (issue #205).
- Issue #200: `hold-sweeper.unit.test.ts` reads Stripe's raw type and code (not stripe-node's class name), falls back to the error name without a code, and records a failure with both; `process-outbox.unit.test.ts` sends the `host_payment_check_stuck` email to the owners with the stay and a booking link and fails a payload without `booking_id`; `booking-expiry.integration.test.ts` checks that the claims skip a hold after five failed checks with one alert; `booking_sweeper_stuck_alert.test.sql` covers the database side.
- Issue #225: `booking-refund.unit.test.ts` covers a charge fully refunded in Stripe (recorded, no create), partly refunded (remainder created, full amount recorded), disputed (no create, `recordDisputed` called, `disputed` returned) and the booking's own refund reused before the charge is read; `booking_refund_disputed.test.sql` covers the database side.
- `yarn supabase test db`: `booking_expiry.test.sql`, `booking_expiry_concurrent.test.sql`, `booking_payment.test.sql`.

## Notes

- Also touches the database (see `supabase/app_docs/booking-schema.md`) and `apps/web` (webhook normalizer); the agent holds the majority of the change.
- Host alerts for `conflict` events are built in M4.7 (issue #166): see `supabase/app_docs/booking-conflict.md`.
