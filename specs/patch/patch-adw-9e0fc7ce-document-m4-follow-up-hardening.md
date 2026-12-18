# Patch: Document the M4 follow-up hardening (spec step 10)

## Metadata

adw_id: `9e0fc7ce`
review_change_request: `Issue #1: Step 10 (Documentation) of the spec was not implemented. Update supabase/app_docs/booking-schema.md, apps/guest-communication-agent/app_docs/booking-transfers.md, apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md, apps/web/app_docs/host-payouts-connect.md and apps/web/app_docs/guest-booking.md with the new behaviour, and add "when to read" conditions to docs/conditional-docs.md. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md`
**Issue:** The code, migration (`supabase/migrations/20261218091552_m4_follow_up_hardening.sql`) and tests of issue #200 landed, but none of the five feature docs nor `docs/conditional-docs.md` changed. They still describe the old transfer order, a boolean `note_transfer_error`, Connect events recorded only inside `apply_stripe_account_state`, a sweeper with no stuck alert, and lists that show "Waiting for payment" for a past hold.
**Solution:** Documentation only. Edit the existing sections of the five docs to match the shipped code (read the migration and the changed source files as the source of truth, not the spec), and append "when to read" conditions to the five existing entries in `docs/conditional-docs.md`. No code, migration or test change. No em-dash.

## Files to Modify

- `supabase/app_docs/booking-schema.md`
- `apps/guest-communication-agent/app_docs/booking-transfers.md`
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`
- `apps/web/app_docs/host-payouts-connect.md`
- `apps/web/app_docs/guest-booking.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Read the shipped behaviour

- Read `supabase/migrations/20261218091552_m4_follow_up_hardening.sql` (header and every function), `apps/guest-communication-agent/src/bookings/booking-transfers.ts`, `src/bookings/hold-sweeper.ts`, `src/connect/stripe-connect-account.ts`, `src/outbox/emails.ts` (`hostPaymentCheckStuckEmail`), `src/outbox/process-outbox.ts`, `apps/web/src/lib/booking-lists.ts`, `apps/web/src/lib/bookings.ts` (`holdIsPast`) and `apps/web/src/lib/booking-detail.ts`, so every name, outcome string and user-facing text in the docs matches the code exactly.

### Step 2: `supabase/app_docs/booking-schema.md`

- Overview (around line 65): mention issue #200 and the new migration among the transfer functions, plus `receive_stripe_connect_event`, `fail_stripe_connect_event` and `outbox_payment_check_stuck_email`.
- `## booking` columns table: `transfer_status` gains `failed` (issue #200); add a `transfer_failures` row (`integer`, default 0, `>= 0`, counted by `note_transfer_error`, 3 move the booking to `failed`). Constraints table: `booking_transfer_status_check` lists `failed`; add `booking_transfer_failures_check`. Transfer moves table (around line 195): add `pending -> failed` (`note_transfer_error`, 3rd failure, final), and `none`/`pending -> skipped` via `skip_transfer` with reason `refunded_outside_app` or `disputed` (positive amount kept, reason in `transfer_last_error`).
- `## booking_event`: the type list gains `transfer_skipped` (`{reason, amount_cents}`) and `transfer_failed` (`{failures}`, never the error text).
- `### public.claim_due_transfers`: never claims `failed` or `skipped`; never checks Stripe (the job does).
- `### public.skip_transfer`: the two Stripe reasons for a positive amount and the event; any other reason on a positive amount still raises 23514; zero amount unchanged (no event).
- `### public.note_transfer_error`: now returns `text`: `noted`, `failed` (3rd failure, one `transfer_failed` event) or `not_pending`; increments `transfer_failures`.
- New subsections after `public.outbox_payout_blocked_email`: `public.receive_stripe_connect_event(event_id, account_id)` (`received` / `duplicate`, a row with null outcome is received again), `public.fail_stripe_connect_event(event_id)` (outcome `failed`, `stripe_event_outcome_check` gains `failed`), and `apply_stripe_account_state` replaced so a pre-received row is applied (duplicate only when its outcome is set). All service role only.
- `### Sweeper failures and refund fixes (issue #205)`: add `last_error_code` (Stripe code, at most 100 characters); `record_sweeper_failure(booking_id, error_type, error_code default null)`, the 5th failure queues one `host_payment_check_stuck` outbox row (dedupe key `sweeper-stuck-<booking_id>`, never released automatically); `last_error_type` holds Stripe's `rawType`; `outbox_kind_check` gains `host_payment_check_stuck`; `public.outbox_payment_check_stuck_email(booking_id)` (recipients, tenant_name, unit_name, start_date, end_date, still_stuck; service role only, no Stripe id).
- `## Lock order`: add the new functions (one `booking`, `booking_sweeper_failure` or `stripe_event` row, then `booking_event` or `outbox`).
- `## Tests`: list `booking_transfer_follow_ups.test.sql`, `stripe_connect_event_receive.test.sql`, `booking_sweeper_stuck_alert.test.sql`, and the `unanswered_guest_messages.test.sql` isolation fix (chat off on other tenants inside its transaction).

### Step 3: The two agent docs

- `apps/guest-communication-agent/app_docs/booking-transfers.md`, `## How it works`: replace the order with (1) zero amount: `skip_transfer` (`skipped_zero`); (2) look up the `transfer_group`, record a live matching transfer (`already_transferred` / `found_existing`), mismatch is non-retriable; (3) host not ready and group empty: `release_transfer_claim` (`account_not_ready`); (4) `retrieveCharge`: `amount_refunded > 0` skips with `refunded_outside_app` (`skipped_refunded`), `disputed` with `disputed` (`skipped_disputed`), a warning with `booking_id` and reason only; (5) create with the same idempotency key, record. Replace the "stays pending forever" line: `note_transfer_error` returns `noted`/`failed`/`not_pending`; on `failed` (3rd failure) the run logs one `[transfers] payout failed for good` error. Add to Testing and Notes (partial refund skips the whole payout; `failed` blocks host cancel; one extra `transfers.list` per not-ready claim).
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`, line 28 bullet and Testing: `checkBooking` calls `record_sweeper_failure(booking_id, error_type, error_code)` with Stripe's `rawType` and `code` (stripe-node's `type` is the class name), logs `error_type` and `error_code`, never the message; the 5th failure queues one `host_payment_check_stuck` email to the tenant owners ("A payment could not be checked", link to `/dashboard/bookings/<id>`, skipped when no longer stuck or no recipients); nothing is released automatically.

### Step 4: The two web docs

- `apps/web/app_docs/host-payouts-connect.md`: in `## apply_stripe_account_state` and `## Flows`, the event job now runs `receive` first (`duplicate` returns without a Stripe call), stamps `retrievedAt` before `accounts.retrieve`, then reads and applies; a permanent Stripe error (403/404, permission error, `resource_missing`, `account_invalid`) calls `fail_stripe_connect_event` and returns `failed`; the refresh job throws `NonRetriableError` for it. Add the `receive` and `fail` steps to `## Inngest events and ids`. Payout column table: add `skipped` + `refunded_outside_app` "Not paid out (refunded)", `skipped` + `disputed` "Not paid out (disputed)", `failed` "Payout problem, we are looking into it" (copy the exact strings from `payoutText`). Mention the two new booking-detail event texts.
- `apps/web/app_docs/guest-booking.md`, `## Booking lists` (line 200) and `## The host booking page`: a hold past `hold_expires_at` shows "Expired" on `/trips`, `/dashboard/bookings` and `/dashboard/bookings/<id>` through the shared `holdIsPast` rule (`bookingStatusText(status, holdExpiresAt, now)`), same as `/trips/<id>`; the host loader selects `hold_expires_at`. Add the new unit cases to `## Tests`.

### Step 5: `docs/conditional-docs.md`

- Append conditions (no new entries) to the existing entries:
  - `supabase/app_docs/booking-schema.md` (line 99): "When changing `transfer_failures`, the `failed` transfer status, the `skip_transfer` reasons or `note_transfer_error` outcomes"; "When changing `receive_stripe_connect_event`, `fail_stripe_connect_event` or the `host_payment_check_stuck` outbox kind".
  - `apps/web/app_docs/host-payouts-connect.md` (line 171): "When changing the Connect event order (record first, `failed` outcome) or the `failed` / refund / dispute payout texts".
  - `apps/web/app_docs/guest-booking.md` (line 191): "When changing how a hold past its time reads on `/trips` or `/dashboard/bookings`".
  - `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md` (line 300): "When changing the `host_payment_check_stuck` alert or the sweeper's `rawType`/`code` logging".
  - `apps/guest-communication-agent/app_docs/booking-transfers.md` (line 308): "When changing the charge check before a transfer, the group lookup order or the `failed` state after 3 attempts".

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (fix with `yarn prettier --write .` and re-check)
- `yarn check:em-dash`
- `git diff --name-only` lists exactly the six files above, and `grep -c -E 'receive_stripe_connect_event|transfer_failures|host_payment_check_stuck|refunded_outside_app' supabase/app_docs/booking-schema.md apps/guest-communication-agent/app_docs/booking-transfers.md apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md apps/web/app_docs/host-payouts-connect.md` shows a match in each relevant file, and `grep -n Expired apps/web/app_docs/guest-booking.md` shows the list rule.
- `yarn knip` (unchanged, docs only; confirms the tree still passes the pre-commit checks)

## Patch Scope

**Lines of code to change:** about 120 to 160 lines of Markdown across six files, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code, migration or test changes, so no build, unit or pgTAP rerun is needed.
