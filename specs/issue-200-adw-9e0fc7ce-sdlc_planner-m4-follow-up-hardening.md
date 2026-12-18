# Bug: M4 follow-ups: transfers skip refunded or disputed charges, lookup before release, stop permanent failures; lists, connect read order; flaky pgTAP test

## Metadata

issue_number: `200`
adw_id: `9e0fc7ce`
issue_json: `{"number":200,"title":"M4 follow-ups: transfers skip refunded or disputed charges, lookup before release, stop permanent failures; lists, connect read order; flaky pgTAP test"}` (full body in GitHub issue #200; its eight numbered items are restated below)

## Bug Description

Eight small defects found in the owner's reviews of PR #198 (M4.4), PR #199 (#194), PR #204 (#165, transfers) and PR #209 (#205, sweeper):

1. **Lists vs trip page.** `/trips` and `/dashboard/bookings` (and the host booking page) show "Waiting for payment" for a `hold` whose `hold_expires_at` has passed, while `/trips/<id>` shows "Expired" (`tripView` in `apps/web/src/lib/bookings.ts:354`). Expected: every surface shows "Expired" once the hold time has passed.
2. **Connect read timestamp.** `retrieveAccount` (`apps/guest-communication-agent/src/connect/stripe-connect-account.ts:192-198`) stamps `retrievedAt` after `accounts.retrieve` returns. The refresh job (concurrency key `tenant_id`) and the event job (key `account_id`) can run at the same time, so a slow, older read gets a later `as_of` and overwrites a newer state. Expected: the stamp is taken before the Stripe call, so `as_of` is never later than the state it describes.
3. **Connect event order.** `applyConnectEvent` (`:146`) reads the account from Stripe before the event id is recorded (the record happens inside `apply_stripe_account_state`). A resent event costs a Stripe call, and a read that always fails (deleted test account, revoked access) fails every redelivery forever. Expected: record the event id first, answer `duplicate` for a finished id without calling Stripe, then read and apply; a permanent Stripe error marks the event `failed` and stops.
4. **Transfers pay out refunded or disputed charges (main item).** `claim_due_transfers` (`20261218045805_booking_transfers.sql:177-178`) and `transferBooking` trust only `booking.status = 'confirmed'` and `payment.status = 'paid'`. A refund in the Stripe dashboard or a dispute leaves both unchanged, and on check-out day the host gets the full amount: the platform pays twice. Expected: before `transfers.create`, the charge is retrieved; if `amount_refunded > 0` or `disputed`, no transfer is made, the booking is `skipped` with reason `refunded_outside_app` or `disputed`, a `booking_event` is written and a warning logged.
5. **Release before lookup.** `transferBooking` (`booking-transfers.ts:123-126`) releases a re-claimed booking to `none` when the host account is not ready, before the lookup by `transfer_group` (`:86`). If a transfer was already created (and `record_transfer` failed), the host sees "Waiting for your Stripe setup" although the money was sent, and `cancel_booking_by_host` (accepts `none`) can refund the guest after the host was paid. Expected: look up first, record an existing transfer, release only when the group is empty.
6. **Permanent transfer failures loop forever.** A `NonRetriableError` (group mismatch) or a repeating Stripe error re-claims every hour forever (`note_transfer_error` keeps the row `pending`), and the host sees "After check-out" for an ended stay. Expected: after 3 failed attempts the booking moves to a terminal `failed` transfer status, `payoutText` shows "Payout problem, we are looking into it", and one error is logged.
7. **Flaky pgTAP test.** `supabase/tests/unanswered_guest_messages.test.sql` asserts on `unanswered_guest_messages()` across every tenant. Messages left in the seed tenant `5eed0000-0000-4000-8000-000000000001` by an earlier test run (1 minute to 1 hour old, on chat-enabled seed units) make 5 of 9 assertions fail when the app test suites run before `yarn supabase test db` without a reset.
8. **Sweeper stuck bookings and error type.** After 5 failures `record_sweeper_failure` (`20261218064328_booking_money_fixes.sql:95`) only defers the booking by 1 hour, forever, with a log warning; nobody is told (for example with mismatched Stripe keys a paid session is never confirmed nor refunded). Expected: on the 5th failure one ops alert email is queued to the tenant owners (dedupe key `sweeper-stuck-<booking_id>`); nothing is released automatically. Also `sweeperErrorType` (`hold-sweeper.ts:116-127`) stores `error.type`, which stripe-node sets to the class name (`StripeInvalidRequestError`); expected: store and log Stripe's `rawType` and `code` (`invalid_request_error` / `resource_missing`), and the unit tests use a real Stripe error object.

## Problem Statement

The M4 money paths trust local state where Stripe is the source of truth (items 4, 5), have no terminal state or human signal for permanent failures (items 3, 6, 8), stamp reads in the wrong order (item 2), and two read surfaces disagree with the trip page (item 1). One pgTAP test depends on data outside its fixture (item 7).

## Solution Statement

One new migration (`yarn supabase migration new m4_follow_up_hardening`), never editing an applied one, plus targeted TypeScript changes in `apps/guest-communication-agent` and `apps/web`, each with a test that fails before the fix:

- **SQL (new migration):**
  - `booking`: new column `transfer_failures integer not null default 0` (check `>= 0`); `booking_transfer_status_check` gains `failed`; `private.booking_check_transfer_move` (create or replace) allows `pending -> failed`; `failed` is final.
  - `booking_event_type_check` gains `transfer_skipped` and `transfer_failed`.
  - `skip_transfer(uuid, text)` (create or replace, same signature and return type): a positive amount may be skipped only with reason `refunded_outside_app` or `disputed`; then `transfer_amount_cents` is left as claimed, `transfer_last_error = reason`, and one `booking_event transfer_skipped {reason, amount_cents}` is written. The zero-amount behaviour is unchanged (no event).
  - `note_transfer_error`: drop and recreate returning `text`: `noted` (pending, count below 3), `failed` (the 3rd failure moved it to `failed`, one `booking_event transfer_failed {failures}` written) or `not_pending`. Increments `transfer_failures` on every call on a pending row.
  - `stripe_event_outcome_check` gains `failed`. New `public.receive_stripe_connect_event(event_id text, account_id text) returns text`: inserts the `stripe_event` row (type `account.updated`, outcome null, `received_at` default) and returns `received`; for a known id locks the row and returns `received` when its outcome is still null (an unfinished earlier attempt) or `duplicate` otherwise. New `public.fail_stripe_connect_event(event_id text) returns boolean`: sets `outcome = 'failed'`, `processed_at = now()` where the outcome is still null. `apply_stripe_account_state` (create or replace, same signature, body copied from `20261218011712_stripe_connect_account.sql` with one change): after the `insert ... on conflict do nothing`, select the row's outcome `for update` and return `duplicate` only when it is not null, so a row pre-recorded by `receive_stripe_connect_event` is applied. All three service role only.
  - `booking_sweeper_failure` gains `last_error_code text null`. `record_sweeper_failure`: drop the 2-argument version and create `record_sweeper_failure(booking_id uuid, error_type text, error_code text default null)` (two-argument calls keep working through the default, so `booking_sweeper_failure.test.sql` keeps passing), storing `error_code` cut to 100 characters; when the new count reaches 5 or more it inserts one `outbox` row of new kind `host_payment_check_stuck` (payload `{tenant_id, booking_id}`, dedupe key `'sweeper-stuck-' || booking_id`, `on conflict on constraint outbox_dedupe_key_key do nothing`). Release is never automatic. `outbox_kind_check` gains `host_payment_check_stuck` (restate the full list from `20261218054936_booking_conflict_host_cancel.sql`). New security definer `public.outbox_payment_check_stuck_email(booking_id uuid)` returning `recipients text[]` (owner emails, as `outbox_payout_blocked_email` does), `tenant_name`, `unit_name`, `start_date`, `end_date`, `still_stuck boolean` (`booking_sweeper_failure.failures >= 5` for the booking); service role only, never a Stripe id.
  - Update the comments of every changed table, column and function.
- **Agent (`apps/guest-communication-agent`):** reorder `transferBooking` (zero skip, then group lookup and record, then release when not ready, then charge check, then create); add `retrieveCharge` to `TransferStripe`; use `noteTransferErrorRpc`'s new outcome to log one error; `retrieveAccount` stamps before the call and returns a typed "unavailable" result for permanent Stripe errors; `applyConnectEvent` records first; `sweeperErrorType` reads `rawType`/`code`; the outbox worker renders the new email.
- **Web (`apps/web`):** one shared "hold past its time" rule used by `tripView`, `bookingStatusText` and the loaders; `payoutText` handles `failed` and the two skip reasons; `booking-detail.ts` names the two new event types.
- **pgTAP:** `unanswered_guest_messages.test.sql` turns chat off on every unit outside its fixture tenant inside its rolled-back transaction.

## Steps to Reproduce

1. Item 1: as a guest with a `hold` whose `hold_expires_at` is in the past and that the sweeper has not yet processed, open `/trips` ("Waiting for payment") and `/trips/<id>` ("Expired"). Unit level: `bookingStatusText("hold")` returns "Waiting for payment" with no knowledge of the time.
2. Item 2: unit level: mock `agentStripe().accounts.retrieve` to resolve after the system clock moves from T0 to T1; `retrievedAt` is T1, not T0.
3. Item 3: call `applyConnectEvent` twice with the same `event_id` (fake `apply` returning `duplicate` the second time): `retrieve` is called twice. With `retrieve` throwing a Stripe `resource_missing` error, the job throws a retriable error on every redelivery.
4. Item 4: create a booking, pay in Stripe test mode, refund it in the dashboard, let check-out day pass, run `booking-transfers`: `transfers.create` is called with the full amount. Unit level: `transferBooking` never asks Stripe for the charge.
5. Item 5: unit level: a row with `transfers_active: false` and a live transfer in its group: `deps.release` is called and `deps.record` is not.
6. Item 6: unit level: `stripe.listByGroup` returns a mismatching transfer on every run: the row is `failed` in the run counts every hour, `note_transfer_error` keeps it `pending`; `payoutText` of that row says "After check-out".
7. Item 7: `yarn supabase db reset`, then `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`, then within the hour `yarn supabase test db`: `unanswered_guest_messages.test.sql` fails (extra rows from tenant `5eed0000-...0001`). Alternatively insert a 2-minute-old guest message on seed unit `5eed0000-0000-4000-8000-000000000021` and run `yarn supabase test db`.
8. Item 8: call `record_sweeper_failure` 5 times for one booking: no `outbox` row. Unit level: `sweeperErrorType(new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "resource_missing", message: "x" }))` returns `StripeInvalidRequestError`.

## Root Cause Analysis

1. `bookingStatusText` (`booking-lists.ts:17`) maps the stored status only; the hold expiry check lives only in `tripView` (`bookings.ts:354-356`), and the host loaders do not even select `hold_expires_at`.
2. `retrieveAccount` calls `new Date()` after `await accounts.retrieve(...)`; the read time is the end of the call, not the moment Stripe's state was observed at the latest. With two jobs on different concurrency keys, a slow read finishing later than a fast newer read gets the larger `as_of`, and `apply_stripe_account_state` (stale only when `as_of < synced_at`) applies it.
3. The event id is inserted only inside `apply_stripe_account_state`, which runs after the Stripe read; there is no separate record step and no `failed` outcome, so neither the duplicate check nor a permanent stop can happen before the read.
4. The transfer path never asks Stripe about the charge; out-of-band refunds and disputes do not change our `payment.status`, and `skip_transfer` refuses any positive amount (23514), so there is not even a way to record the skip.
5. `transferBooking` checks `transfers_active` first and returns before `createOrReuseTransfer`, whose first act is the group lookup.
6. There is no failure counter and no terminal error state: `note_transfer_error` only writes the text and the 1-hour re-claim in `claim_due_transfers` retries forever; `payoutText` has no branch for it.
7. The test asserts on a cross-tenant function's full output while sharing the database with integration suites that leave seed-tenant rows; its fixture does not exclude other tenants.
8. `record_sweeper_failure` only sets `retry_at` and nothing writes the outbox; `sweeperErrorType` reads `error.type`, which stripe-node fills with the class name (the API type is `rawType`), and the unit tests fake the wrong shape so they pass.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repository rules (yarn only, new migrations only, no em-dash, lefthook).
- `docs/design/multi-tenant.md`: D2 (constraints), D4 (service role jobs), D5 (money, transfers), D6 (emails).
- `docs/conditional-docs.md`: index; add or update entries for the docs below.
- `supabase/app_docs/booking-schema.md`: documents the transfer columns, `skip_transfer`, `note_transfer_error`, `booking_sweeper_failure`, `record_sweeper_failure`; update.
- `apps/guest-communication-agent/AGENTS.md`: comment and step conventions.
- `apps/guest-communication-agent/app_docs/booking-transfers.md`: transfer job doc; update (charge check, lookup order, `failed`).
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`: sweeper doc; update (stuck alert, `rawType`/`code`).
- `apps/web/app_docs/host-payouts-connect.md`: Connect jobs and Payout column; update (record-first, `failed` outcome, new payout texts).
- `apps/web/app_docs/guest-booking.md`: `/trips` and `/dashboard/bookings`; update (expired hold text).
- `apps/web/AGENTS.md`: `@/` imports, `failOnDbError`, no tenant filters.
- `supabase/migrations/20261218045805_booking_transfers.sql`: current `claim_due_transfers`, `skip_transfer`, `note_transfer_error`, `booking_check_transfer_move`, status check (read only; changed by the new migration).
- `supabase/migrations/20261218011712_stripe_connect_account.sql`: current `apply_stripe_account_state` (body to copy into the new migration).
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql`: latest `stripe_event_outcome_check` list.
- `supabase/migrations/20261218054936_booking_conflict_host_cancel.sql`: latest `outbox_kind_check` list; `cancel_booking_by_host` rejects any `transfer_status` outside `none`/`skipped` (so `failed` blocks a host cancel, as intended).
- `supabase/migrations/20261218003505_booking_ical_export.sql`: `booking_event_type_check` list.
- `supabase/migrations/20261218064328_booking_money_fixes.sql`: current `record_sweeper_failure` and `booking_sweeper_failure`.
- `supabase/tests/unanswered_guest_messages.test.sql`: item 7.
- `supabase/tests/booking_transfer.test.sql`: asserts `note_transfer_error` returns booleans; update to the new text outcomes.
- `supabase/tests/booking_sweeper_failure.test.sql`, `supabase/tests/stripe_connect.test.sql`, `supabase/tests/stripe_connect_concurrent.test.sql`: must keep passing.
- `apps/guest-communication-agent/src/bookings/booking-transfers.ts`: items 4, 5, 6.
- `apps/guest-communication-agent/src/bookings/booking-db.ts`: `noteTransferErrorRpc`, `skipTransferRpc`, `recordSweeperFailureRpc`.
- `apps/guest-communication-agent/src/bookings/hold-sweeper.ts`: item 8.
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts`: items 2, 3.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts`, `process-outbox.ts`, `emails.ts`: new `host_payment_check_stuck` kind (model: `host_payout_blocked`).
- `apps/guest-communication-agent/tests/bookings/booking-transfers.unit.test.ts`, `booking-transfers.integration.test.ts`, `hold-sweeper.unit.test.ts`, `booking-expiry.integration.test.ts`, `tests/connect/stripe-connect-account.unit.test.ts`, `stripe-connect-account.integration.test.ts`, and the outbox unit tests (`tests/outbox/`): update and extend.
- `apps/web/src/lib/booking-lists.ts`, `apps/web/src/lib/bookings.ts`, `apps/web/src/lib/booking-detail.ts`: items 1, 4, 6.
- `apps/web/src/app/trips/page.tsx`, `apps/web/src/app/dashboard/bookings/page.tsx`, `apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx`: pass the hold expiry and `now`.
- `apps/web/src/lib/booking-lists.unit.test.ts`, `apps/web/src/lib/booking-detail.unit.test.ts` (if present), `apps/web/src/lib/bookings.unit.test.ts`: tests.

### New Files

- `supabase/migrations/<timestamp>_m4_follow_up_hardening.sql` (created with `yarn supabase migration new m4_follow_up_hardening`).
- `supabase/tests/booking_transfer_follow_ups.test.sql`: pgTAP for the skip reasons, `failed` after 3, the move trigger and the two event types.
- `supabase/tests/stripe_connect_event_receive.test.sql`: pgTAP for `receive_stripe_connect_event`, `fail_stripe_connect_event` and `apply_stripe_account_state` after a pre-recorded event.
- `supabase/tests/booking_sweeper_stuck_alert.test.sql`: pgTAP for the 5th-failure outbox row, its dedupe, `last_error_code` and `outbox_payment_check_stuck_email`.
- `apps/guest-communication-agent/tests/connect/retrieve-account.unit.test.ts` (or a new `describe` in the existing connect unit test file): the stamp-before-call test, with `vi.mock("@/stripe/client")`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing

- Read `docs/design/multi-tenant.md` D2, D4, D5, D6; the target workspaces' `AGENTS.md`; the five app docs listed above; and the migrations listed under Relevant Files, so the new migration restates the current constraint lists exactly.

### 2. Write the migration

- `yarn supabase migration new m4_follow_up_hardening`. Header comment listing every change (style of `20261218045805_booking_transfers.sql`), with its lock order: every changed function still locks one booking row (or one `booking_sweeper_failure` / `stripe_event` row) and then inserts into `booking_event` or `outbox`; no new cycle with issue #164's order (unit, booking, payment).
- Transfers:
  - `alter table public.booking add column transfer_failures integer not null default 0, add constraint booking_transfer_failures_check check (transfer_failures >= 0)`; drop and re-add `booking_transfer_status_check` with `('none', 'pending', 'transferred', 'skipped', 'failed')`. Comment the column (failed payout attempts counted by `note_transfer_error`; 3 move the booking to `failed`).
  - `create or replace function private.booking_check_transfer_move()`: same body plus `('pending', 'failed')` in the allowed moves. `failed` has no way out.
  - Drop and re-add `booking_event_type_check` with the existing list plus `transfer_skipped`, `transfer_failed`.
  - `create or replace function public.skip_transfer(booking_id uuid, reason text) returns boolean`: as now, but the 23514 "a positive transfer is never skipped" applies only when `reason not in ('refunded_outside_app', 'disputed')`. For those two reasons: `update ... set transfer_status = 'skipped', transfer_last_error = reason` (leave `transfer_amount_cents` as is; the trigger forbids changing a set amount, and from `none` it stays null) and insert `booking_event (tenant_id, booking_id, 'transfer_skipped', {reason, amount_cents: total_cents - platform_fee_cents})`. For a zero amount, keep today's update (amount 0) and no event. Re-apply revoke and grant.
  - `drop function public.note_transfer_error(uuid, text)` and recreate returning `text`: 22004 on a null argument; `update ... set transfer_last_error = left(error, 500), transfer_failures = transfer_failures + 1, transfer_status = case when transfer_failures + 1 >= 3 then 'failed' else transfer_status end where id = booking_id and transfer_status = 'pending' returning ...`; no row: `not_pending`; moved to `failed`: insert `booking_event transfer_failed {failures}` (never the error text, which may still name a Stripe object type) and return `failed`; else `noted`. Revoke from public, anon, authenticated; grant to service_role.
  - Update comments on `booking.transfer_status`, `public.booking` (transfer moves now include `pending -> failed`, final), `skip_transfer`, `note_transfer_error`, `claim_due_transfers` (unchanged body; still only `none`/`pending`, so `failed` and `skipped` are never claimed; also say it never checks Stripe, the job does).
- Connect:
  - Drop and re-add `stripe_event_outcome_check` with the list from `20261218042318_booking_hold_expiry_refund.sql` plus `failed`; update the `stripe_event` table comment.
  - `public.receive_stripe_connect_event(event_id text, account_id text) returns text`, security invoker, `set search_path = ''`: 22004 on null; insert `(event_id, 'account.updated', account_id)` on conflict `stripe_event_pkey` do nothing; if inserted return `received`; else `select outcome ... for update` and return `received` when null, `duplicate` otherwise. Service role only.
  - `public.fail_stripe_connect_event(event_id text) returns boolean`: update `outcome = 'failed', processed_at = now()` where `outcome is null`; return found. Service role only.
  - `create or replace function public.apply_stripe_account_state(...)` with the identical signature and body from `20261218011712_stripe_connect_account.sql`, except the event block becomes: insert on conflict do nothing; `select e.outcome into v_prev from public.stripe_event e where e.event_id = ... for update; if v_prev is not null then return 'duplicate'; end if;`. Update its comment. Re-apply revoke and grant.
- Sweeper:
  - `alter table public.booking_sweeper_failure add column last_error_code text null`; comment it (Stripe's error code, at most 100 characters, never a message). Update `last_error_type`'s comment: Stripe's raw error type (`invalid_request_error`), else the error name.
  - Drop and re-add `outbox_kind_check` with the list from `20261218054936_booking_conflict_host_cancel.sql` plus `host_payment_check_stuck`.
  - `drop function public.record_sweeper_failure(uuid, text)`; create `public.record_sweeper_failure(booking_id uuid, error_type text, error_code text default null) returns integer`: same upsert, also writing `last_error_code = left(error_code, 100)`; when the returned count is `>= 5`, insert `outbox (tenant_id, kind, payload, dedupe_key)` `('host_payment_check_stuck', {tenant_id, booking_id}, 'sweeper-stuck-' || booking_id)` on conflict `outbox_dedupe_key_key` do nothing. Revoke and grant (new signature). Comment it.
  - `public.outbox_payment_check_stuck_email(booking_id uuid)` returns `(recipients text[], tenant_name text, unit_name text, start_date date, end_date date, still_stuck boolean)`, `language sql stable security definer set search_path = ''`, modelled on `outbox_payout_blocked_email`; no row for an unknown booking. Revoke from public, anon, authenticated; grant to service_role.

### 3. pgTAP tests for the migration

- `supabase/tests/booking_transfer_follow_ups.test.sql` (fixture style of `booking_transfer.test.sql`): `skip_transfer` with `refunded_outside_app` and `disputed` on a pending positive booking moves it to `skipped`, keeps `transfer_amount_cents`, stores the reason and writes one `transfer_skipped` event each; any other reason on a positive amount still raises 23514; `note_transfer_error` returns `noted`, `noted`, `failed` on three calls, `transfer_failures` is 3, status `failed`, one `transfer_failed` event; a fourth call returns `not_pending`; `claim_due_transfers(only_tenant => ...)` never returns a `failed` booking; a direct `update` from `failed` to `pending` raises 23514; anon and authenticated cannot execute the functions.
- `supabase/tests/stripe_connect_event_receive.test.sql`: first `receive_stripe_connect_event` returns `received`, a second while the outcome is null returns `received`; after `apply_stripe_account_state` with that event id the outcome is `applied` (not `duplicate`) and a third receive returns `duplicate`; `fail_stripe_connect_event` sets `failed` and a later receive returns `duplicate`; `fail_stripe_connect_event` on an applied event returns false; `apply_stripe_account_state` without a prior receive still behaves as before (applied, then duplicate); permissions.
- `supabase/tests/booking_sweeper_stuck_alert.test.sql`: four calls write no outbox row; the 5th writes exactly one `host_payment_check_stuck` row with dedupe key `sweeper-stuck-<booking_id>`; the 6th writes none; the three-argument call stores `last_error_code`; the two-argument call still works; `outbox_payment_check_stuck_email` returns the owner emails and `still_stuck` true, false after `clear_sweeper_failure`; permissions.
- Update `supabase/tests/booking_transfer.test.sql` where it asserts `note_transfer_error` returned `true`/`false`, to `'noted'`/`'not_pending'` (same meaning, new type).

### 4. Fix the flaky pgTAP test (item 7)

- In `supabase/tests/unanswered_guest_messages.test.sql`, right after `tests.seed_two_tenants()`, add `update public.property_unit set chat_enabled = false where tenant_id <> '00000000-0000-0000-0000-00000000000a';` with a comment: rows other suites left on other tenants (the seed tenant) must not reach this cross-tenant function's output; the transaction rolls it back. Keep all 9 assertions and their expected values unchanged.

### 5. Agent: transfers (items 4, 5, 6)

- `booking-db.ts`: `noteTransferErrorRpc` returns `"noted" | "failed" | "not_pending"` (validate the string, throw on anything else).
- `booking-transfers.ts`:
  - Add `retrieveCharge: (chargeId: string) => Promise<{ amountRefunded: number; disputed: boolean }>` to `TransferStripe`; live version `agentStripe().charges.retrieve(chargeId)` through `stripeCall`, mapping `amount_refunded` and `disputed`.
  - Export `REFUNDED_OUTSIDE_APP = "refunded_outside_app"` and `DISPUTED = "disputed"`; add outcomes `skipped_refunded`, `skipped_disputed` to `TransferOutcome`.
  - Split `createOrReuseTransfer` into `findLiveTransfer(stripe, row)` (list, drop reversed, mismatch check against `row.stripe_account_id` (a null account with any live transfer is a mismatch), return the first id or null) and the create.
  - New `transferBooking` order: (a) zero amount: skip as now; (b) `findLiveTransfer`; if found, `record` and return `already_transferred` / `found_existing`; (c) not `transfers_active` or no account: `release`, return `account_not_ready`; (d) resolve `chargeId()`, `retrieveCharge`; if `amountRefunded > 0` skip with `refunded_outside_app`, else if `disputed` skip with `disputed`; `log.warn` `[transfers] charge refunded or disputed outside the app, not paid out` with `booking_id` and reason only; return the matching outcome; (e) create with the same idempotency key, record.
  - `runBookingTransfers`: take `error?: Log` (default `console.error`); when `noteError` resolves `failed`, call `error("[transfers] payout failed for good", { booking_id, failures: 3 })` once. `noteError`'s type becomes `Promise<NoteOutcome>`.
  - Update the header comment (charge check, `failed` after 3); keep comments to landmines only.
- Unit tests in `tests/bookings/booking-transfers.unit.test.ts`:
  - charge with `amountRefunded > 0`: `skip(bookingId, "refunded_outside_app")`, no `create`, warning logged without `ch_`/`acct_`.
  - charge `disputed: true`: `skip(..., "disputed")`, no `create`.
  - normal charge: `retrieveCharge` called before `create`, `create` called with the claimed amount.
  - not ready with a live transfer to the same account: `record` called, `release` not called, outcome `found_existing`.
  - not ready with an empty group: `release` called, `retrieveCharge` and `create` not called.
  - `runBookingTransfers` where `noteError` returns `failed`: one `error` log call with the booking id; with `noted`: none.
  - Update existing fakes to provide `retrieveCharge` (a clean charge).
- `tests/bookings/booking-transfers.integration.test.ts`: update any `note_transfer_error` boolean expectation; add one case that three `noteTransferErrorRpc` calls on a claimed booking end in `failed`.

### 6. Agent: Connect (items 2, 3)

- `stripe-connect-account.ts`:
  - Export `retrieveAccount`. Take `const retrievedAt = new Date().toISOString()` before `await agentStripe().accounts.retrieve(accountId)` (landmine comment: the stamp must not be later than the state read, the two jobs run on different concurrency keys).
  - Return type `RetrievedAccount | { unavailable: string }`: catch the Stripe error; when it is permanent (`statusCode` 403 or 404, `rawType`/`type` permission error, or `code` in `resource_missing`, `account_invalid`), return `{ unavailable: <code or rawType> }`; rethrow anything else (retriable). Classify inside the step so the result survives Inngest serialisation. Never put the message in the result.
  - `applyConnectEvent` gets `receive: (eventId, accountId) => Promise<"received" | "duplicate">` and `markFailed: (eventId) => Promise<unknown>`. Order: parse; `receive`; `duplicate` returns `duplicate` without calling `retrieve`; `retrieve`; `unavailable` calls `markFailed`, logs `[connect] account unavailable` with `event_id`, `account_id` and the code, returns new outcome `failed`; metadata mismatch calls `markFailed` then throws `NonRetriableError` as now; else `apply` as now.
  - `syncConnectAccount`: an `unavailable` result logs and throws `NonRetriableError("[connect] account unavailable")`.
  - Add `"failed"` to `ConnectOutcome`. Add `receiveConnectEventRpc` and `failConnectEventRpc` (throw on a database error; validate the outcome string). Wire them in `stripeConnectEventFunction` as `step.run("receive", ...)` before `retrieve` and `step.run("fail", ...)`.
- Unit tests in `tests/connect/stripe-connect-account.unit.test.ts` (and the new retrieve test file):
  - `retrieveAccount` with `vi.mock("@/stripe/client")` and fake timers: the system time moves from T0 to T1 inside the mocked `retrieve`; `retrievedAt` is T0.
  - `retrieveAccount` maps a real `Stripe.errors.StripeInvalidRequestError` with `code: "resource_missing"` and a `StripePermissionError` to `{ unavailable }`, and rethrows a `StripeAPIError` / `StripeConnectionError`.
  - `applyConnectEvent`: `receive` returning `duplicate` never calls `retrieve` or `apply`; `receive` is called before `retrieve`; an `unavailable` read calls `markFailed` and returns `failed` without `apply`; a metadata mismatch calls `markFailed` and throws `NonRetriableError`.
  - Update existing `applyConnectEvent` tests to pass `receive`/`markFailed` fakes; the existing "returns duplicate for a redelivered event id" test now asserts no Stripe call.
- `tests/connect/stripe-connect-account.integration.test.ts`: update to call `receive_stripe_connect_event` before applying where it applies with an event id; add a case that an event received then applied is `applied`, and a received then failed event answers `duplicate`.

### 7. Agent: sweeper and the alert email (item 8)

- `hold-sweeper.ts`: `sweeperErrorType` returns `{ type, code }`: `type` from `rawType` (string), else the error `name`, else `unknown`; `code` from `code` (string) or null. Update its comment (stripe-node's `type` is the class name; `rawType` is the API type). `checkBooking` passes both to `recordFailure(bookingId, type, code)` and logs `error_type` and `error_code`. Never the message.
- `booking-db.ts`: `recordSweeperFailureRpc(client, bookingId, errorType, errorCode)` sends `error_code`.
- Outbox: add `host_payment_check_stuck` to `OutboxKind`; `paymentCheckStuckEmailContext(bookingId)` in `outbox-db.ts` (model: `payoutBlockedEmailContext`); `planHostPaymentCheckStuck` in `process-outbox.ts` (fail without `booking_id`; skip `booking_gone`, `resolved` when not `still_stuck`, `no_recipients`); `hostPaymentCheckStuckEmail(ctx, webAppUrl)` in `emails.ts`: subject "A payment could not be checked", text naming the unit and stay dates, saying the payment could not be checked with Stripe after several tries, that nothing was released or refunded automatically and that we are looking into it, with a link to `/dashboard/bookings/<booking_id>`; no Stripe id. Add the dependency to `OutboxDeps` and its live wiring.
- Tests:
  - `tests/bookings/hold-sweeper.unit.test.ts`: replace the fakes `{ type: "invalid_request_error" }` with `new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", code: "resource_missing", message: "No such checkout.session: cs_test_1" })` (import `Stripe` from `stripe`); assert `sweeperErrorType` gives `{ type: "invalid_request_error", code: "resource_missing" }`, `recordFailure` is called with both and the warning carries both and no `cs_`/`sk_`/message text; a plain `TypeError` gives `{ type: "TypeError", code: null }`.
  - Outbox unit tests (in `tests/outbox/`, next to the `host_payout_blocked` cases): the new kind sends to the owners, skips `resolved` and `no_recipients`, fails without `booking_id`, and the email text has no `cs_`/`pi_`/`ch_`/`acct_`.
  - `tests/bookings/booking-expiry.integration.test.ts`: update the `record_sweeper_failure` call if its argument shape changes; add one case that five failures queue exactly one `host_payment_check_stuck` outbox row.

### 8. Web: lists and payout text (items 1, 4, 6)

- `bookings.ts`: export `holdIsPast(holdExpiresAt: string | null, now: Date): boolean` (`holdExpiresAt !== null && Date.parse(holdExpiresAt) <= now.getTime()`) and use it in `tripView` (no behaviour change there).
- `booking-lists.ts`:
  - `bookingStatusText(status, holdExpiresAt, now)`: `hold` with `holdIsPast` returns "Expired"; otherwise as now.
  - `HostBookingRow` gains `hold_expires_at: string | null`; `parseHostBookings` parses it; `loadHostBookings` selects `hold_expires_at`.
  - `payoutText`: after the cancelled branch: `skipped` with `transfer_last_error` `refunded_outside_app` returns "Not paid out (refunded)", with `disputed` returns "Not paid out (disputed)", other `skipped` stays "Nothing to pay out"; `failed` returns "Payout problem, we are looking into it".
- `booking-detail.ts`: select `hold_expires_at`; event texts `transfer_skipped` ("Not paid out: refunded or disputed in Stripe") and `transfer_failed` ("Payout problem, we are looking into it").
- Pages: `trips/page.tsx`, `dashboard/bookings/page.tsx` and `dashboard/bookings/[bookingId]/page.tsx` call `bookingStatusText(row.status, row.hold_expires_at, now)` with one `const now = new Date()` per render.
- Unit tests in `booking-lists.unit.test.ts`: a `hold` past `hold_expires_at` is "Expired", one in the future "Waiting for payment", a `hold` without expiry "Waiting for payment"; `parseHostBookings` keeps `hold_expires_at`; `payoutText` for `failed`, `skipped` with each reason, and plain `skipped`. `bookings.unit.test.ts`: `holdIsPast` at, before and after the boundary. `booking-detail` unit test (if the file exists): the two new event texts.

### 9. Browser review

- E2E is `none` in the profile, so the review phase checks from the diff and tests. Paths to inspect when E2E exists: `/trips` and `/dashboard/bookings` with a hold past its time (status "Expired", same as `/trips/<id>`), and a booking with `transfer_status = 'failed'` on `/dashboard/bookings` and `/dashboard/bookings/<id>` (Payout "Payout problem, we are looking into it"); desktop viewport is enough (text only, no layout change). No `e2e/*.md` journey: unit tests cover the text rules deterministically.

### 10. Documentation

- Update `supabase/app_docs/booking-schema.md`, `apps/guest-communication-agent/app_docs/booking-transfers.md`, `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`, `apps/web/app_docs/host-payouts-connect.md` and `apps/web/app_docs/guest-booking.md` with the new behaviour; add "when to read" conditions in `docs/conditional-docs.md` to the existing entries (for example "When changing `receive_stripe_connect_event` or `fail_stripe_connect_event`", "When changing `transfer_failures`, the `failed` transfer status or the charge check before a transfer", "When changing the `host_payment_check_stuck` alert"). No em-dash anywhere.

### 11. Validate

- Run every command under Validation Commands, in order.

## Test Coverage

- `apps/web/src/lib/booking-lists.unit.test.ts` (Vitest unit): a hold past `hold_expires_at` reads "Expired" in the lists, and `payoutText` shows the `failed` and refund/dispute skip texts; fails today (no time input, no branches).
- `apps/guest-communication-agent/tests/bookings/booking-transfers.unit.test.ts` (Vitest unit): refunded and disputed charges are skipped with the right reason and never transferred, the normal path checks the charge then creates, a not-ready booking with an existing transfer is recorded not released, a third failure logs one error; each fails today.
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.unit.test.ts` (Vitest unit): `retrievedAt` is taken before the Stripe call; a known event id never calls Stripe; a `resource_missing`/permission read marks the event `failed`; each fails today.
- `apps/guest-communication-agent/tests/bookings/hold-sweeper.unit.test.ts` (Vitest unit): a real `StripeInvalidRequestError` yields `invalid_request_error` / `resource_missing`; fails today (returns the class name).
- Outbox unit test (Vitest unit): the `host_payment_check_stuck` email is planned, skipped when resolved; fails today (unknown kind).
- `*.integration.test.ts` in the agent (Vitest integration, local Supabase): `note_transfer_error` reaches `failed`, five sweeper failures queue one alert, a received Connect event applies; fail today (functions and kind missing).
- `supabase/tests/booking_transfer_follow_ups.test.sql`, `stripe_connect_event_receive.test.sql`, `booking_sweeper_stuck_alert.test.sql` (pgTAP): the new constraints, moves, functions, outbox row, dedupe and permissions; fail today (objects missing).
- `supabase/tests/unanswered_guest_messages.test.sql` (pgTAP): passes even when other tenants hold qualifying messages; proven by running the app suites, then `yarn supabase test db` without a reset (fails today).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local stack for the integration and pgTAP tests (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch (local only).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the changed deps and RPC results.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting, specs and migration included.
- `yarn knip` - no dead export (for example `retrieveAccount` must be used by its test and the job, the old 2-argument RPC helper gone).
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit and integration tests; also leaves seed-tenant rows the way item 7 describes.
- `yarn supabase test db` - right after the previous command with no reset in between: every pgTAP file passes, including `unanswered_guest_messages.test.sql` (reproduces item 7 before the fix, passes after) and the three new files.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.

## Notes

- New migration only; no applied migration is edited. `apply_stripe_account_state`, `skip_transfer`, `booking_check_transfer_move` keep their signatures (create or replace); `note_transfer_error` (return type) and `record_sweeper_failure` (new optional argument) are dropped and recreated, so their grants are re-applied.
- A `failed` transfer blocks `cancel_booking_by_host` (it accepts only `none`/`skipped`) and `canCancel` on the web, on purpose: money may already be at the host. Recovery is a manual step for the owner; no unfreeze function is added here (out of scope).
- A partial out-of-band refund (`amount_refunded > 0`) skips the whole payout, as the issue asks; the owner settles it by hand.
- The group lookup now runs before the not-ready release, so a booking waiting for the host's Stripe setup costs one `transfers.list` call per hourly claim; acceptable for correctness.
- The Connect event row stays outcome null while it is only received (the existing "received, not processed" state with `received_at`); a redelivery of an unfinished event reads Stripe again, a finished one (`applied`, `stale`, `unknown_account`, `failed`) answers `duplicate`.
- The stuck-sweeper email is queued once per booking ever (`sweeper-stuck-<booking_id>`); a booking that recovers and gets stuck again later is not mailed again.
- No new library: `stripe` (already a dependency) provides `Stripe.errors.*` for the test fakes. Stripe test mode only.
- Commits: `db` scope for the migration and pgTAP files, `guest-communication-agent` and `web` scopes for app code, no scope for `specs/` and `docs/`; never `--no-verify`.
