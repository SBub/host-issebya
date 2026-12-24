# Bug: Booking switch follow-ups (concurrent test leaves the switch on, guest lock deadlock, refresh ignores the switch, table-wide INSERT, host cancel of a Stripe-refunded booking, transfer order and final failure, #213 docs)

## Metadata

issue_number: `217`
adw_id: `2159bb3e`
issue_json: `{"number":217,"title":"Booking switch follow-ups: concurrent test restores the switch, no-key-update guest lock, refresh respects the switch, column INSERT grants", "body": "(see GitHub issue #217: the finding from the review of PR #216 plus owner items 1 to 7)"}`

## Bug Description

Issue #217 has the finding from the ADW review of PR #216 (issue #197), plus seven "must do" items the owner added. Each one is a small bug in code that is already merged:

0. **The concurrent test leaves the database switch on.** `supabase/tests/booking_hold_concurrent.test.sql` reads `platform_setting.bookings_enabled` into `saved_bookings_enabled`, then commits `true` through the dblink `setup` session. At the end it writes back the value it saved. If a run aborts after the commit, the switch stays `true`. The next run then saves `true` and "restores" `true`. `booking_switch_hold_cap.test.sql` (which runs after it in alphabetical order) then fails its first assertion, `bookings are disabled by default`, until someone runs `yarn supabase db reset`. Expected: the switch is back at its default `false` after every run, aborted or not.
1. **A hold can deadlock with a guest's first chat message.** `create_booking_hold` (`20261218083608_booking_switch_hold_cap.sql:269`) locks the unit row and then takes `for update` on the guest row. `FOR UPDATE` conflicts with the `FOR KEY SHARE` lock a foreign key check takes. `ensure_conversation` takes KEY SHARE on the guest (conversation FK) and then waits for the unit. So the two can deadlock with `40P01`. Expected: the hold takes `for no key update`. That still serializes two holds of one guest, but it never conflicts with KEY SHARE.
2. **`request_booking_calendar_refresh` ignores the switch** (`20261218020029_booking_hold_checkout.sql:388-413`). Any signed-in user can make every iCal feed of any unit due every minute, even while bookings are off. Expected: it returns no rows and changes nothing while `platform_setting.bookings_enabled` is false. It also lets at most one refresh request per unit per minute through, whoever the caller is.
3. **INSERT on `property_unit` is still table-wide for `authenticated`.** An owner can insert a unit with `ical_export_token` or `ical_export_last_fetched_at` already set. A forged stamp is evidence for the echo rule, and a chosen token is a bearer secret. Expected: INSERT is granted only on the same columns as the UPDATE grant from `20261218083610_property_unit_column_update_grants.sql`.
4. **A host can cancel a booking that was already refunded or disputed in Stripe** (folded in from #219). When the transfer job finds that the charge was refunded or disputed outside the app, it moves the booking to `transfer_status = 'skipped'` with `transfer_last_error` `refunded_outside_app` or `disputed`. `cancel_booking_by_host` allows `skipped` and then asks Stripe for a second refund. Expected: it raises P0001 `refunded_outside_app` for such a booking. `canCancel` hides the cancel action, and the page says "This booking was refunded or disputed in Stripe. Handle it in the Stripe dashboard."
5. **The transfer job releases a not-ready host's claim before it checks the charge** (`booking-transfers.ts:146-150` before `:160`). A stay refunded in Stripe goes back to `none` and is claimed again every hour. The daily "payout waiting" email then keeps coming until the host finishes Stripe setup. Expected: the charge check (refunded or disputed: skip) runs before the not-ready release.
6. **A transfer that exists at Stripe can end as `failed`.** If `transfers.create` succeeds but `record_transfer` keeps failing, `note_transfer_error` (`20261218091552_m4_follow_up_hardening.sql:185-194`) moves the booking to the final `failed` status on the 3rd failure, even though the host was paid. Expected: before a failure is noted, the job looks up the transfer group at Stripe. If a live transfer with the right destination and amount exists, the job records it (`record_transfer`) and does not note a failure. If recording still fails, the booking stays `pending` and is never counted toward `failed`.
7. **Docs from #213 (folded in from #221).** Three of the four app_docs updates for #213 were not made: `apps/web/app_docs/unit-calendars.md`, `supabase/app_docs/booking-schema.md` and `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`. `supabase/app_docs/booking-conflict.md` already explains the `record_fetch` evidence (lines 125-137), so only a check is needed there.

## Problem Statement

Seven small defects, spread over one pgTAP test, four database functions, one table grant, one web helper and the transfer job, plus missing docs. Each needs the smallest fix that removes its root cause, and a test that fails before the fix.

## Solution Statement

- **One new migration** (`yarn supabase migration new booking_switch_follow_ups`; never edit an applied one) that:
  - recreates `public.create_booking_hold` (same signature, result, body and grants) with `for no key update` on the guest row, and updates the lock-order comment;
  - adds `public.ical_feed.booking_refresh_requested_at timestamptz null` and recreates `public.request_booking_calendar_refresh` so that it (a) keeps the existing 42501 checks, (b) returns no rows while `private.bookings_enabled()` is false, (c) updates and returns only the unit's feeds whose `booking_refresh_requested_at` is null or before the current minute, and stamps them with `now()`. Only feed rows are locked, never the unit row, as before. Under READ COMMITTED a concurrent second caller waits on the feed rows, re-checks the WHERE clause, and gets no rows. So at most one refresh per unit per minute gets through, whoever the callers are;
  - revokes INSERT on `public.property_unit` from `authenticated` and grants INSERT on exactly the UPDATE column list;
  - recreates `public.cancel_booking_by_host` (same signature, body and grants) with one more refusal: a `skipped` booking whose `transfer_last_error` is `refunded_outside_app` or `disputed` raises P0001 `refunded_outside_app`.
- **pgTAP**: make the concurrent test reset the switch to `false` at the start and the end. Add a guest lock case to the same dblink test, and add one new test file for items 2, 3 and 4.
- **apps/web**: `canCancel` returns false for such a booking. `cancelErrorText` maps the new error, and the booking page shows the Stripe text.
- **apps/guest-communication-agent**: in `transferBooking`, move the charge check before the not-ready release. Add `reconcileTransfer`, which `runBookingTransfers` calls before `noteError`.
- **Docs**: the #213 updates from item 7, plus short notes on the changed functions in the docs that describe them.

## Steps to Reproduce

On the local stack only (`project_id = "host-issebya"`, ports 5453x):

1. Item 0: `yarn supabase start && yarn supabase db reset`. Simulate an aborted concurrent run:
   `docker exec supabase_db_host-issebya psql -U postgres -c "update public.platform_setting set bookings_enabled = true"`.
   Then `yarn supabase test db`: `booking_hold_concurrent.test.sql` passes and restores `true`, and `booking_switch_hold_cap.test.sql` fails `bookings are disabled by default`. Running `yarn supabase test db` again fails the same way.
2. Item 1: in two psql sessions, session A runs `begin; select 1 from public.guest where id = '<g>' for key share;`. Session B, as that guest's user, calls `create_booking_hold` on any unit with `set lock_timeout = '2s'`. B fails with 55P03 (lock timeout) on the guest row. The new dblink case in Step 3 automates this.
3. Item 2: as any authenticated user, with `bookings_enabled = false`, call `select * from public.request_booking_calendar_refresh('<unit>')`. It returns one row per feed and moves `next_sync_at` to the current minute. A second call in the same minute returns the rows again.
4. Item 3: `select has_column_privilege('authenticated', 'public.property_unit', 'ical_export_token', 'INSERT')` returns true. As an owner, `insert into public.property_unit (..., ical_export_token, ical_export_last_fetched_at) values (..., 'forged', now())` succeeds.
5. Item 4: a confirmed, paid booking with `transfer_status = 'skipped'` and `transfer_last_error = 'refunded_outside_app'`. `cancel_booking_by_host` succeeds and queues a `refund_requested` event.
6. Item 5: in the unit test, a due row with `transfers_active: false` and a charge with `amountRefunded > 0` returns `account_not_ready` and calls `release`. It does not call `skip`.
7. Item 6: in the unit test, `create` succeeds and `record` always rejects. Three runs of `runBookingTransfers` call `noteError` three times, and the third returns `failed`.

## Root Cause Analysis

0. The cleanup trusts the current value as the default. Only `yarn supabase db reset` (the migration's `default false`) knows the real default. Once one run aborts between the commit and the cleanup, every later run saves and "restores" the wrong value.
1. `FOR UPDATE` on a row conflicts with `FOR KEY SHARE`, which every foreign key check on that row takes. The hold only needs to serialize with other holds of the same guest. `FOR NO KEY UPDATE` conflicts with itself and with FOR UPDATE, but not with KEY SHARE, so the cap still holds and the cycle with `ensure_conversation` is gone.
2. The function was written before the switch existed (#162 came before #197). Its only rate limit is the per-minute slot, which still returns rows (and the web page still sends events) on every call.
3. The #212 fix (`20261218083610`) revoked only UPDATE. INSERT stayed table-wide from the core schema.
4. `cancel_booking_by_host` treats every `skipped` booking as "nothing was paid out, refund is fine". #200 added two new `skipped` meanings (`refunded_outside_app`, `disputed`), where the money already went back through Stripe, and the function never learned about them.
5. #200 put the not-ready release (step c) before the charge check (step d). The release returns the booking to `none`, so the refund is never noticed until the host is ready.
6. `runBookingTransfers` notes every failure blindly. It never checks the transfer group first, so the count of noted failures, not Stripe, decides `failed`.
7. The document phase of #213 updated only `booking-conflict.md`.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: conventions, commands and Protected rules (no em-dash, new migration only, local Supabase only).
- `docs/design/multi-tenant.md`: D5 (bookings, holds, transfers) and D7 (iCal), the testing plan.
- `docs/conditional-docs.md`: entries for `booking-schema.md`, `booking-conflict.md`, `unit-calendars.md`, `guest-booking.md`, `host-payouts-connect.md`, `outbox-email-notifications.md` and `booking-transfers.md`.
- `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: workspace rules (comments only for landmines, integration test rules).
- `supabase/tests/booking_hold_concurrent.test.sql`: item 0 (switch cleanup), and the dblink fixture for the item 1 case.
- `supabase/tests/booking_switch_hold_cap.test.sql`: the assertion that fails after an aborted run. Read only, no change.
- `supabase/migrations/20261218083608_booking_switch_hold_cap.sql`: the current `create_booking_hold` (lines 206-381) and the lock-order comment (lines 25-26). Copy it into the new migration.
- `supabase/migrations/20261218020029_booking_hold_checkout.sql`: the current `request_booking_calendar_refresh` (lines 382-415).
- `supabase/migrations/20261216194421_ical_import_sync.sql`: `ical_feed` and its grants (select, delete and a column INSERT only for authenticated, so a new column is not writable by members).
- `supabase/migrations/20261218083610_property_unit_column_update_grants.sql`: the UPDATE column list to mirror for INSERT.
- `supabase/migrations/20261218071851_booking_conflict_follow_ups.sql`: the current `cancel_booking_by_host` (lines 678-791). Copy it into the new migration.
- `supabase/migrations/20261218091552_m4_follow_up_hardening.sql`: `skip_transfer` reasons and `note_transfer_error`. Read only.
- `supabase/tests/booking_hold.test.sql`: lines 477-503 assert "two refreshes in one minute return the same slot". This must change to the new rate limit.
- `supabase/tests/property_unit_column_grants.test.sql`, `supabase/tests/booking_transfer_follow_ups.test.sql`, `supabase/tests/booking_conflict.test.sql`: fixture style for the new test file (cancel errors are pinned in `booking_conflict.test.sql`).
- `apps/web/src/lib/booking-detail.ts`: `canCancel`, `cancelErrorText` and the cancel text constants.
- `apps/web/src/lib/booking-detail.unit.test.ts`: `canCancel` and `cancelErrorText` tests.
- `apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx`: where the paid-out text is rendered. The new Stripe text goes next to it.
- `apps/web/src/lib/host-content.ts`: `createUnit` and `unitPatch`, the columns the unit form inserts (all inside the grant list).
- `apps/web/src/app/book/[unitId]/page.tsx`: the refresh caller. It already handles an empty result, so no change.
- `apps/web/tests/integration/fixture-tenant.ts`: `setBookingsEnabled`. Read only (see Notes).
- `apps/guest-communication-agent/src/bookings/booking-transfers.ts`: `transferBooking`, `runBookingTransfers` and the Inngest function.
- `apps/guest-communication-agent/tests/bookings/booking-transfers.unit.test.ts`: unit tests for items 5 and 6.
- `apps/guest-communication-agent/tests/bookings/booking-transfers.integration.test.ts`: calls `runBookingTransfers` (line ~172), so it needs the new `reconcile` argument.
- Docs to update: `apps/web/app_docs/unit-calendars.md`, `supabase/app_docs/booking-schema.md`, `supabase/app_docs/booking-conflict.md`, `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `apps/guest-communication-agent/app_docs/booking-transfers.md`, `apps/web/app_docs/guest-booking.md`, `apps/web/app_docs/host-payouts-connect.md`, `docs/conditional-docs.md`.

### New Files

- `supabase/migrations/<timestamp>_booking_switch_follow_ups.sql` (created by `yarn supabase migration new booking_switch_follow_ups`; the timestamp must be after `20261218100417`).
- `supabase/tests/booking_switch_follow_ups.test.sql`: pgTAP for items 2, 3 and 4.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Reproduce item 0 before any change

- `yarn supabase start`, `yarn supabase db reset`, then
  `docker exec supabase_db_host-issebya psql -U postgres -c "update public.platform_setting set bookings_enabled = true"`,
  then `yarn supabase test db`. Confirm `booking_switch_hold_cap.test.sql` fails `bookings are disabled by default`. Then `yarn supabase db reset` to clean up.

### 2. Fix the concurrent test's switch cleanup (item 0)

- In `supabase/tests/booking_hold_concurrent.test.sql`:
  - Remove `select bookings_enabled as saved_bookings_enabled from public.platform_setting \gset`.
  - Keep `update public.platform_setting set bookings_enabled = true` through `setup` after the start-of-test fixture delete. This test needs the switch on, and the delete block plus the update are the start-of-test cleanup.
  - In the end-of-test cleanup, replace the `format(... %L, :'saved_bookings_enabled')` statement with `update public.platform_setting set bookings_enabled = false` (the migration's default).
  - Update the header LANDMINE comment. The switch is turned on through `setup` and always set back to its default `false` at the end. An aborted run leaves it on, but the next run of this file turns it off at its end, so it never stays on across runs. `yarn supabase db reset` also restores it.
- Rule: no other test commits the switch (`booking_hold.test.sql` and `booking_switch_hold_cap.test.sql` change it inside their own rolled-back transaction).

### 3. Add the guest lock case to the concurrent test (item 1, test first)

- In the same file, add case 4 before the cleanup, using the existing `holder`, `racer` and `setup` connections and fixture:
  - Expire guest 2's live holds through `setup` (as the file already does for guest 1 before case 3a), so the cap does not interfere.
  - `holder`: `begin`, then `select 1 from public.guest where id = '00000000-0000-0000-0003-0000000c8002' for key share` (the lock a conversation insert's foreign key check takes).
  - `racer`: `set lock_timeout = '3s'` via `dblink_exec`, then `select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 70, 72)` synchronously through `extensions.dblink`. Record the result in `outcome` as `case4`.
  - `holder`: `rollback`. `racer`: `reset lock_timeout`.
  - Assert `is(result, 'created', 'case 4: a hold never waits on a key share lock of its guest (no deadlock with a first chat message)')`. Against the unfixed function this returns `55P03 ...` (lock timeout).
  - Optional, if cheap: case 5. `holder` begins and creates a hold for guest 2 on days 74 to 75 (keeping its guest lock). `racer` runs `try_hold` for guest 2 on days 76 to 77 via `dblink_send_query`, and `pg_temp.wait_for_lock` on the racer pid proves the racer waits on the holder. Commit the holder, then read the racer's result. This proves two holds of one guest still serialize with NO KEY UPDATE. Assert `ok(true, ...)` after `wait_for_lock`.
- Raise `select plan(13)` by the number of added assertions.

### 4. Write the new migration

- `yarn supabase migration new booking_switch_follow_ups`. Header comment: issue #217, the four parts below, and the lock order.
- **4a. `create_booking_hold`**: `create or replace` with the exact signature, result, body, comment, revoke and grant of `20261218083608` lines 206-381. Change only `for update` on `public.guest` to `for no key update`. Update the function comment's lock-order sentence to "unit row, guest row (for no key update: never conflicts with the key share lock of a foreign key check, so a first chat message cannot deadlock with a hold), then booking rows". In the header comment, restate the lock order: the unit row, then the guest row `for no key update`. `ensure_conversation` takes a KEY SHARE lock on the guest before it waits on the unit, and NO KEY UPDATE does not conflict with KEY SHARE.
- **4b. `request_booking_calendar_refresh`**:
  - `alter table public.ical_feed add column booking_refresh_requested_at timestamptz null;` with a column comment: "When the booking page last made this feed due (public.request_booking_calendar_refresh); at most once per unit per minute (issue #217)." No grant change: authenticated has no UPDATE on ical_feed, and INSERT is column-limited.
  - `create or replace function public.request_booking_calendar_refresh(unit_id uuid)` with the same signature and result:
    ```sql
    if (select auth.uid()) is null or not exists (...) then raise 42501 'not allowed'; end if;
    if not private.bookings_enabled() then return; end if;
    return query
      update public.ical_feed f
        set next_sync_at = least(f.next_sync_at, pg_catalog.date_trunc('minute', now())),
          booking_refresh_requested_at = now()
        where f.property_unit_id = request_booking_calendar_refresh.unit_id
          and (f.booking_refresh_requested_at is null
            or f.booking_refresh_requested_at < pg_catalog.date_trunc('minute', now()))
        returning f.id, f.source, private.ical_sync_slot(f.next_sync_at), f.sync_version;
    ```
  - Comment: returns nothing while the switch is off. At most one refresh per unit per minute whoever the caller is (a second call in the same minute returns no rows and changes nothing; a concurrent one waits on the feed rows and then returns none). Locks feed rows only, never the unit row. Re-apply `revoke all ... from public, anon` and `grant execute ... to authenticated`.
- **4c. `property_unit` INSERT**: `revoke insert on table public.property_unit from authenticated;` then `grant insert (name, type, description, max_guests, nightly_price_cents, currency, check_in_time, check_out_time, amenities, house_rules, chat_enabled, cancellation_policy_type, cancellation_policy_text, tenant_id, property_id) on table public.property_unit to authenticated;` (the UPDATE list exactly). Comment: `id`, `ical_export_token`, `ical_export_last_fetched_at`, `created_at` and `updated_at` take their defaults. The policy for member inserts still decides which rows.
- **4d. `cancel_booking_by_host`**: `create or replace` with the exact body, comment, revoke and grant of `20261218071851` lines 678-791. After the `booking_transferred` check, add:
  ```sql
  -- The charge was refunded or disputed in Stripe (skip_transfer): a second refund is never asked.
  if v_booking.transfer_status = 'skipped'
    and v_booking.transfer_last_error in ('refunded_outside_app', 'disputed') then
    raise exception 'refunded_outside_app' using errcode = 'P0001';
  end if;
  ```
  Extend the comment's error list: "P0001 refunded_outside_app when the payout was skipped because the charge was refunded or disputed in Stripe (issue #217)."
- No em-dash anywhere. `search_path = ''` and fully qualified names, as in the copied bodies.

### 5. pgTAP for items 2, 3 and 4

- Create `supabase/tests/booking_switch_follow_ups.test.sql` (`begin; select plan(N); select tests.seed_two_tenants(); ... select * from finish(); rollback;`). Model the fixtures on `booking_hold.test.sql` (feed on unit A, guest user) and `booking_transfer_follow_ups.test.sql` (confirmed, paid bookings).
  - Item 2: `has_column('public', 'ical_feed', 'booking_refresh_requested_at', ...)`. With the switch at its default `false`, as a guest user: `is_empty(select * from request_booking_calendar_refresh(unit A))`, and `next_sync_at` and `booking_refresh_requested_at` of the feed are unchanged (compare with values read before). The unknown unit still throws 42501. Then `update public.platform_setting set bookings_enabled = true` (inside this transaction). The first call returns one row per feed. A second call returns no rows (`is_empty`). After `update public.ical_feed set booking_refresh_requested_at = now() - interval '2 minutes'` (as postgres), a call returns the row again.
  - Item 3: `has_column_privilege('authenticated', 'public.property_unit', 'ical_export_token', 'INSERT')` is false, and the same for `ical_export_last_fetched_at` and `id`. `has_table_privilege('authenticated', 'public.property_unit', 'INSERT')` is false. As owner A, `throws_ok(insert ... ical_export_token = 'forged' ..., '42501')` and `throws_ok(insert ... ical_export_last_fetched_at = now() ..., '42501')`. `lives_ok` for an insert with exactly the `unitPatch` columns plus `tenant_id` and `property_id`, followed by `returning id` (the web's `.select("id")`).
  - Item 4: insert (as postgres) confirmed bookings of unit A with a paid payment and `transfer_status = 'skipped'`. One has `transfer_last_error = 'refunded_outside_app'`, one `'disputed'`, and one has `transfer_last_error = 'Nothing to pay out.'` (zero payout). As owner A, `throws_ok(cancel_booking_by_host(first), 'P0001', 'refunded_outside_app')` and the same for the disputed one. The booking stays `confirmed`, no `refund_requested` event, and the payment stays `paid`. The plain skipped one still cancels (`lives_ok`, status `cancelled`).
- In `supabase/tests/booking_hold.test.sql` (lines ~490-495), replace "two refreshes in one minute return the same slot" with `is_empty($$select * from public.request_booking_calendar_refresh('...000a')$$, 'a second refresh in the same minute returns no rows')`. Keep the plan count, or adjust it if the earlier `results_eq` / `to_jsonb ? 'url'` calls now consume the minute's slot. The first call (`results_eq ... one row per feed`) must stay the first refresh of the unit in that test. Make the URL check use the row from that first call, or reset `booking_refresh_requested_at` to null as postgres between checks.
- Grep `supabase/tests/*.test.sql` for inserts into `public.property_unit` made after `tests.authenticate_as` (an authenticated role). Any such insert that names `id` or another column outside the grant must move to the postgres role (before `authenticate_as`) or drop that column. Never widen the grant to make a test pass.

### 6. apps/web: host cancel of a Stripe-refunded booking (item 4)

- In `apps/web/src/lib/booking-detail.ts`:
  - Add `export function isRefundedOutsideApp(row: HostBookingRow): boolean`: `row.status === "confirmed" && row.transfer_status === "skipped" && (row.transfer_last_error === "refunded_outside_app" || row.transfer_last_error === "disputed")`.
  - `canCancel`: also `&& !isRefundedOutsideApp(row)`.
  - Add `export const REFUNDED_OUTSIDE_APP_TEXT = "This booking was refunded or disputed in Stripe. Handle it in the Stripe dashboard.";`
  - `cancelErrorText`: `P0001` with message including `refunded_outside_app` returns `REFUNDED_OUTSIDE_APP_TEXT`. Check it before `booking_not_confirmed`, and update the comment listing the raised errors.
- In `apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx`, next to the `isPaidOut` paragraph, render `{isRefundedOutsideApp(booking) ? <p>{REFUNDED_OUTSIDE_APP_TEXT}</p> : null}`.
- In `apps/web/src/lib/booking-detail.unit.test.ts`: `canCancel` is false for `skipped` + `refunded_outside_app` and for `skipped` + `disputed`, and stays true for `skipped` with `null` or `Nothing to pay out.`. `isRefundedOutsideApp` covers the same cases. `cancelErrorText({ code: "P0001", message: "refunded_outside_app" })` returns the new text.
- If `apps/web/src/app/dashboard/bookings/[bookingId]/actions.unit.test.ts` maps errors through `cancelErrorText`, add the `refunded_outside_app` case next to its `booking_transferred` case.

### 7. Transfers: the charge check before the not-ready release (item 5)

- In `transferBooking` (`booking-transfers.ts`), the new order is:
  (a) zero amount: skip, as now.
  (b) `findLiveTransfer`, then record, as now.
  (c) resolve the charge id (`row.stripe_charge_id`, else `latestChargeId`). If there is none and the host is not ready (`!row.transfers_active || !row.stripe_account_id`), `release` and return `account_not_ready`, as before. If there is none and the host is ready, throw as now.
  (d) `retrieveCharge`. Refunded or disputed: `skip`, then warn, then return `skipped_refunded` / `skipped_disputed`, whether or not the host is ready.
  (e) not ready: `release`, return `account_not_ready`.
  (f) create, then record.
- Update the function's LANDMINE comment so it states the order: group lookup, then charge check, then not-ready release.
- Unit tests in `booking-transfers.unit.test.ts`:
  - Change "releases the claim when %s and the group is empty, without a charge read" to "... after a clean charge read". `retrieveCharge` is called, `release` is called, and `skip` and `create` are not.
  - New `it.each` over not-ready variants (`transfers_active: false`, `stripe_account_id: null`): a charge with `amountRefunded: 500` returns `skipped_refunded`, calls `skip(BOOKING, REFUNDED_OUTSIDE_APP)` and never `release`. A disputed charge returns `skipped_disputed`. Fails against today's order.
  - New: not ready and `latestChargeId` resolves `null` (no `stripe_charge_id`): `release` is called and the result is `account_not_ready`, with no throw.
- In `booking-transfers.integration.test.ts`, check the two `account_not_ready` cases (~lines 245 and 260): the fake Stripe's `retrieveCharge` returns a clean charge, so they still resolve `{ account_not_ready: 1 }`. Adjust the fake only if it throws for those rows.

### 8. Transfers: a sent transfer never ends as `failed` (item 6)

- In `booking-transfers.ts`, add:
  ```ts
  export type ReconcileOutcome = TransferOutcome | "sent_not_recorded" | null;
  // Before a failure is counted: a live transfer of the right account and amount in the group is
  // recorded; if recording fails again, the booking must stay pending, never move to failed.
  export async function reconcileTransfer(
    row: DueTransfer,
    deps: TransferDeps,
  ): Promise<ReconcileOutcome>;
  ```
  It returns `null` for a zero amount and when `findLiveTransfer` finds nothing. A mismatch still throws `NonRetriableError`, and the caller treats that as `null`. Otherwise it tries `recordedOutcome(deps, row.booking_id, id, true)` and returns `"sent_not_recorded"` if that throws.
- `runBookingTransfers` takes a new required `reconcile: (row: DueTransfer) => Promise<ReconcileOutcome>`. In the catch, before `noteError`:
  - `let found: ReconcileOutcome = null; try { found = await reconcile(row); } catch { found = null; }`
  - If `found` is a `TransferOutcome`, count that outcome instead of `failed`, log `[transfers] recorded a sent transfer after an error` with `booking_id`, and do not call `noteError`.
  - If `found === "sent_not_recorded"`, count `failed`, call `logError("[transfers] transfer sent but not recorded", { booking_id })`, and do not call `noteError`. The booking stays pending and is claimed again once its claim is 1 hour old.
  - Otherwise, keep today's `noteError` path.
- Wire it in `bookingTransfersFunction`: `reconcile: (row) => step.run(\`transfer-reconcile-${row.booking_id}\`, () => reconcileTransfer(row, liveTransferDeps()))`. Update the LANDMINE comment above the function in one sentence. Logs carry `booking_id` only, never an account or charge id.
- Unit tests in `booking-transfers.unit.test.ts`. Add `reconcile: async () => null` to the existing `runBookingTransfers` calls.
  - "created, then record failed 3 times never ends as failed": `fakeDeps()` with `record` always rejecting and `listByGroup` returning `[]` until `create` ran, then `[{ id: "tr_new", destination: ACCOUNT, amount: 17777, reversed: false }]`. Run `runBookingTransfers({ claim: async () => [due()], runOne: (row) => transferBooking(row, deps), reconcile: (row) => reconcileTransfer(row, deps), noteError, log, error })` three times. `stripe.create` is called once, `noteError` is never called, and `error` is called 3 times with `"[transfers] transfer sent but not recorded"`. Fails today: `noteError` is called 3 times.
  - "records a sent transfer after a failed record": `record` rejects once, then resolves `"recorded"`. One run counts `{ found_existing: 1 }` and never calls `noteError`.
  - "still notes the error when the group is empty": `runOne` throws, and `reconcile` returns `null`. `noteError` is called once (today's behaviour). The same holds when `reconcile` throws.
- In `booking-transfers.integration.test.ts`, pass `reconcile: (row) => reconcileTransfer(row, deps)` (or `async () => null` where the test is about noting) in `runJob`.

### 9. Docs (item 7 and the changed behaviour)

- `apps/web/app_docs/unit-calendars.md`, Fetch stamp bullet (~line 84): the route passes `record_fetch: false` when the trimmed User-Agent is exactly `host-issebya-ical-sync` (our own sync agent fetching a sibling unit's export), so only external platforms' fetches stamp `ical_export_last_fetched_at` (issue #213). `OWN_ICAL_SYNC_USER_AGENT` in `src/lib/ical-export.ts` must equal the User-Agent in `apps/guest-communication-agent/src/ical/fetch-feed.ts`.
- `supabase/app_docs/booking-conflict.md`: the evidence paragraph (lines 125-137) already says this. Check that it says the stamp counts only other platforms' fetches and that `record_fetch = false` never stamps, and add that sentence only if it is missing. Add one line to the host cancel section: P0001 `refunded_outside_app` for a payout skipped as `refunded_outside_app` or `disputed` (issue #217).
- `supabase/app_docs/booking-schema.md`:
  - The `public.ical_export` section (~line 368 and the list at line 32): signature `public.ical_export(token text, record_fetch boolean default true)`. False or null skips the stamp (migration 20261218100417).
  - `request_booking_calendar_refresh`: returns no rows while the switch is off, at most one refresh per unit per minute, and the new `ical_feed.booking_refresh_requested_at` column.
  - `create_booking_hold`: the guest row lock is `for no key update`.
  - `property_unit` grants: column INSERT with the same list as UPDATE.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `guest_booking_refunded` (~line 145): the subject is `Your refund for <unit> has been sent` when the reason is `host_cancelled`, otherwise `Your booking for <unit> could not be kept`. Check against the email builder before writing.
- `apps/guest-communication-agent/app_docs/booking-transfers.md`, `## How it works`: the new order (zero, group lookup, charge check, not-ready release, create), and the reconcile step before `note_transfer_error` (a sent but unrecorded transfer stays pending and is never counted toward `failed`).
- `apps/web/app_docs/guest-booking.md`, Refresh on open (~line 40): no rows while bookings are off, and at most one refresh per unit per minute.
- `apps/web/app_docs/host-payouts-connect.md`: next to the `refunded_outside_app` payout row (~line 203), the cancel action is hidden and the page shows "This booking was refunded or disputed in Stripe. Handle it in the Stripe dashboard."
- `docs/conditional-docs.md`, the apps/web `ical_export_last_fetched_at` condition (~line 187): append "or the own-sync User-Agent check".

### 10. Run the Validation Commands

- Run every command below in order. Then repeat the item 0 reproduction from Step 1 and confirm that `booking_switch_hold_cap.test.sql` now passes on two runs in a row after forcing the switch on.

## Test Coverage

- **Item 0**, pgTAP (`booking_hold_concurrent.test.sql` + `booking_switch_hold_cap.test.sql`): after forcing `bookings_enabled = true` (a simulated aborted run), `yarn supabase test db` passes on two runs in a row. Before the fix, `bookings are disabled by default` fails on both.
- **Item 1**, pgTAP dblink, case 4 in `booking_hold_concurrent.test.sql`: a hold completes while another session holds KEY SHARE on its guest. It times out with 55P03 against the `for update` code.
- **Items 2, 3, 4**, pgTAP `supabase/tests/booking_switch_follow_ups.test.sql`: the refresh is empty while the switch is off and on a second call in the same minute; an owner cannot insert a unit with `ical_export_token` or `ical_export_last_fetched_at`; `cancel_booking_by_host` refuses a `refunded_outside_app` or `disputed` skipped booking. Each assertion fails on today's schema.
- **Item 4 (web)**, Vitest unit `apps/web/src/lib/booking-detail.unit.test.ts`: `canCancel` is false and `cancelErrorText` returns the Stripe text for a booking refunded or disputed outside the app.
- **Items 5 and 6**, Vitest unit `apps/guest-communication-agent/tests/bookings/booking-transfers.unit.test.ts`: a not-ready host with a refunded charge is skipped, not released; "created, then record failed 3 times" never calls `noteError` and never ends `failed`.
- **Item 7**: no test needed. It is documentation only.
- Browser coverage: none. E2E is `none` in the profile. The only UI change is one paragraph and a hidden button on `/dashboard/bookings/<id>`, fully decided by `canCancel` / `isRefundedOutsideApp`, which the unit test covers. Per the profile's Review section, the reviewer checks it from the diff.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start`: local stack (idempotent).
- `docker exec supabase_db_host-issebya psql -U postgres -c "update public.platform_setting set bookings_enabled = true"` then `yarn supabase test db`: before the fix, `booking_switch_hold_cap.test.sql` fails. After the fix (and after `yarn supabase db reset` applies the new migration), it passes.
- `yarn supabase db reset`: applies the new migration from scratch.
- `yarn supabase test db`: all pgTAP, including the new file and the new concurrent cases.
- `yarn supabase test db`: a second run in a row, to prove the switch cleanup.
- `docker exec supabase_db_host-issebya psql -U postgres -c "update public.platform_setting set bookings_enabled = true"` then `yarn supabase test db`: a simulated aborted run. Passes after the fix.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent`: types of the new exports and the `reconcile` argument.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`: lint.
- `yarn prettier --check .`: format (SQL, TS, Markdown).
- `yarn knip`: no unused export (`isRefundedOutsideApp`, `REFUNDED_OUTSIDE_APP_TEXT`, `reconcileTransfer` and `ReconcileOutcome` are all used).
- `yarn check:em-dash`: no em-dash in any tracked file.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent`: unit and integration tests (the integration tests run against the local stack).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent`: build.
- Leave the local Supabase running at the end.

## Notes

- No new dependency.
- One migration covers items 1 to 4. Item 6 is fixed in the job, not in `note_transfer_error`. The issue names `note_transfer_error` only as the place where a sent transfer ends as `failed`. The database cannot see Stripe, and if `record_transfer` itself keeps failing, no database function could record it either. Keeping such a booking `pending` (it blocks host cancel just like `failed`) plus an error log is the safe outcome.
- Item 2 uses a column on `ical_feed`, not a new table, so the lock stays on feed rows only (`sync_blocked_dates` locks the feed and then the unit; touching the unit row here would add a cycle). The column adds no grant: members cannot update `ical_feed`. The second call in a minute now returns no rows instead of the same slots. `apps/web/src/app/book/[unitId]/page.tsx` already handles an empty array, and its unit test needs no change unless it asserts the second-call rows.
- Item 5 adds one `charges.retrieve` per not-ready claim. This is acceptable: the job runs hourly, and a not-ready claim is released and claimed again.
- Same pattern outside this issue's scope: `setBookingsEnabled` in `apps/web/tests/integration/fixture-tenant.ts` also restores the previous value. A vitest run killed between its set and its `afterAll` could leave the switch on in the same way. Not changed here (the issue names only the pgTAP file). Item 0's fix still recovers on the next `yarn supabase test db`, because the concurrent test now always ends with `false`.
- Commits: per the profile, a change spanning several workspaces gets no scope (`fix: ...`). If split per workspace, use `fix(db): ...`, `fix(web): ...`, `fix(guest-communication-agent): ...` and `docs: ...`.
- Never touch a hosted project, and never edit an applied migration. `20261218083608`, `20261218020029` and `20261218071851` stay as they are, and the new migration redefines the functions.
