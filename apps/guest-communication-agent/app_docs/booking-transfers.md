# Host Transfers After Check-out

**Specifications:**

- specs/issue-165-adw-c209992a-sdlc_planner-host-transfers-after-checkout.md

## Overview

After a guest checks out, the host's share of the booking (`total_cents - platform_fee_cents`) is transferred once to the tenant's Stripe Connect account (design decision D5 in `docs/design/multi-tenant.md`). An hourly Inngest job claims the due bookings and transfers each one; the database computes the amount, the job does no money arithmetic.

## How it works

- `src/bookings/booking-transfers.ts`: Inngest cron `booking-transfers` (minute 17 of every hour, concurrency 1, 3 retries). `claim` takes up to 50 due bookings (`claim_due_transfers`), then `transferBooking` handles each in its own step:
  - account not ready (`transfers_active` false or no account): `release_transfer_claim` with a fixed error, which also queues the `host_payout_blocked` email (outcome `account_not_ready`).
  - amount 0: `skip_transfer` (`skipped_zero`).
  - otherwise it lists Stripe transfers by `transfer_group` (the booking id), ignoring reversed ones. A live transfer with another destination or amount throws a `NonRetriableError` (group mismatch). A matching one is reused (`found_existing`); else a transfer is created with `source_transaction` (the charge) and idempotency key `booking-transfer-<booking_id>`. The list guards later days (Stripe keeps idempotency keys 24 hours), the key guards a lost response.
  - `record_transfer` stores the transfer id (`transferred`, or `already_transferred` if already recorded).
- A failed booking is noted with `note_transfer_error` (Stripe ids redacted) and the batch continues; it stays pending and is claimed again once its claim is 1 hour old.
- `src/bookings/booking-db.ts`: RPC wrappers (`claimDueTransfersRpc`, `recordTransferRpc`, `releaseTransferClaimRpc`, `skipTransferRpc`, `noteTransferErrorRpc`).
- `src/app/api/inngest/route.ts`: registers the function.
- `src/outbox/*`: the `host_payout_blocked` email (see `outbox-email-notifications.md`).
- `supabase/migrations/20261218045805_booking_transfers.sql`: transfer columns on `booking` and the functions above (see `supabase/app_docs/booking-schema.md`).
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

## Notes

Reversals and refunds after a transfer are not handled here. The change also touched the web payouts UI, the outbox and the booking schema, documented in their own docs.
