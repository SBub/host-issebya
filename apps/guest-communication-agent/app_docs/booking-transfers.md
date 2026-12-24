# Host Transfers After Check-out

**Specifications:**

- specs/issue-165-adw-c209992a-sdlc_planner-host-transfers-after-checkout.md
- specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md
- specs/issue-217-adw-2159bb3e-sdlc_planner-booking-switch-follow-ups.md
- specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md
- specs/patch/patch-adw-111dcee8-refund-disputed-docs.md

## Overview

After a guest checks out, the host's share of the booking (`total_cents - platform_fee_cents`) is transferred once to the tenant's Stripe Connect account (design decision D5 in `docs/design/multi-tenant.md`). An hourly Inngest job claims the due bookings and transfers each one; the database computes the amount, the job does no money arithmetic.

## How it works

- `src/bookings/booking-transfers.ts`: Inngest cron `booking-transfers` (minute 17 of every hour, concurrency 1, 3 retries). `claim` takes up to 50 due bookings (`claim_due_transfers`), then `transferBooking` handles each in its own step, in this order (issues #200, #217):
  1. amount 0: `skip_transfer` with `Nothing to pay out.` (`skipped_zero`).
  2. it lists Stripe transfers by `transfer_group` (the booking id), ignoring reversed ones. A live transfer with another destination or amount, or any live transfer while the booking has no account, throws a `NonRetriableError` (group mismatch). A matching one is recorded with `record_transfer` (`found_existing`, or `already_transferred` if already recorded). LANDMINE: this lookup comes before the not-ready release, so a transfer already sent (whose record failed) is recorded, never released back to `none`, where a host cancel could refund the guest after the host was paid.
  3. the charge (the payment's `stripe_charge_id`, else the payment intent's latest charge) is read with `retrieveCharge` (`charges.retrieve`), whether or not the host is ready. `amount_refunded > 0` (a refund made in the Stripe dashboard, even a partial one) is skipped with `skip_transfer(booking_id, "refunded_outside_app")` (`skipped_refunded`); a `disputed` charge with `"disputed"` (`skipped_disputed`). Either logs one warning, `[transfers] charge refunded or disputed outside the app, not paid out`, with `booking_id` and `reason` only. Since issue #217 this check comes before the not-ready release, so a stay refunded in Stripe is skipped at once instead of being released and claimed again every hour (and the daily `host_payout_blocked` email stops). With no charge yet, a host who is not ready is released (step 4); a ready one throws (retry).
  4. account not ready (`transfers_active` false or no account) and the group empty: `release_transfer_claim` with a fixed error, which also queues the `host_payout_blocked` email (outcome `account_not_ready`).
  5. otherwise a transfer is created with `source_transaction` (the charge) and idempotency key `booking-transfer-<booking_id>`, then recorded with `record_transfer` (`transferred`, or `already_transferred` if already recorded). The list guards later days (Stripe keeps idempotency keys 24 hours), the key guards a lost response.
- Before a failure is noted, `reconcileTransfer` (its own step, `transfer-reconcile-<booking_id>`) looks up the transfer group again (issue #217). A live transfer of the right account and amount is recorded and counted as its outcome (`found_existing` or `already_transferred`), logged as `[transfers] recorded a sent transfer after an error`, with no note. If recording fails again, the run logs `[transfers] transfer sent but not recorded` (error, `booking_id` only), counts it as `failed` but never calls `note_transfer_error`: the booking stays `pending` and is never counted toward the final `failed`. Since issue #225 only an empty group or a group mismatch keeps the note below. A mismatch is any error whose `name` is `NonRetriableError`: a direct `NonRetriableError`, or the Inngest `StepError` of a failed reconcile step, which keeps the original `name` but is not an `instanceof` (`isGroupMismatch`). Any other reconcile error (a Stripe outage, a database error) logs `[transfers] reconcile failed, left pending` (error, `booking_id` and the redacted error), calls no `note_transfer_error` and counts the run outcome as `failed`: the booking stays `pending`, is claimed again once its claim is 1 hour old, and never moves toward the final `failed`.
- A failed booking is noted with `note_transfer_error` (Stripe ids redacted) and the batch continues. It returns `noted` (the booking stays pending and is claimed again once its claim is 1 hour old), `failed` (the 3rd failure moved it to the final `transfer_status` `failed`; the run logs one `[transfers] payout failed for good` error with `booking_id` and `failures: 3`; an owner settles it by hand) or `not_pending`.
- `src/bookings/booking-db.ts`: RPC wrappers (`claimDueTransfersRpc`, `recordTransferRpc`, `releaseTransferClaimRpc`, `skipTransferRpc`, `noteTransferErrorRpc`, which returns `NoteTransferOutcome`).
- `src/app/api/inngest/route.ts`: registers the function.
- `src/outbox/*`: the `host_payout_blocked` email (see `outbox-email-notifications.md`).
- `supabase/migrations/20261218045805_booking_transfers.sql`: transfer columns on `booking` and the functions above; `20261218091552_m4_follow_up_hardening.sql` (issue #200) adds `transfer_failures`, the `failed` status and the two skip reasons (see `supabase/app_docs/booking-schema.md`).
- `apps/web`: the Payout column on `/dashboard/bookings` and the Recent payouts list (see `apps/web/app_docs/host-payouts-connect.md`).

Logs carry counts and booking ids only, never an account or charge id.

## How to Use

1. Finish Stripe Connect onboarding for the tenant (`/dashboard/payouts`).
2. Confirm a paid booking; once its check-out day has come in the property's time zone, the next hourly run transfers the host share.
3. If setup is unfinished, the host gets at most one `host_payout_blocked` email per day and the payout waits.

## Configuration

Uses the agent's existing Stripe key (`agentStripe()`) and Inngest setup. No new variables.

## Testing

`yarn turbo run test --filter=./apps/guest-communication-agent` runs `tests/bookings/booking-transfers.unit.test.ts` and the integration test (needs local Supabase). Database side: `yarn supabase test db` (`booking_transfer*.test.sql`).

Issue #200 cases: the unit test lists the group and checks the charge before creating, records a transfer already sent when the account is no longer ready (never releasing), refuses a live transfer in the group of a booking without an account, and checks the intent's latest charge when the payment has none. The integration test skips a booking whose charge was refunded outside the app (no transfer) and moves a booking that fails 3 times to `failed`, never claimed again. `booking_transfer_follow_ups.test.sql` covers the database side.

Issue #225 cases: a transient reconcile error is never noted; a `NonRetriableError` and the `StepError` shape (an `Error` named `NonRetriableError`) are each noted once.

## Notes

Reversals and refunds after a transfer are not handled here. The change also touched the web payouts UI, the outbox and the booking schema, documented in their own docs.

Issue #200:

- A partial refund made outside the app skips the whole payout, not only the refunded part.
- A `failed` booking blocks a host cancel (`cancel_booking_by_host` accepts only `none` or `skipped`).
- A not-ready claim costs one extra `transfers.list` call per run, the price of looking up the group before the release.
