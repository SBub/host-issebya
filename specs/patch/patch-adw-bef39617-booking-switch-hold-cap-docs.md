# Patch: document the booking switch, the hold cap, the Checkout snapshot and the horizon (issue #197)

## Metadata

adw_id: `bef39617`
review_change_request: `Issue #1: Spec step 8 (Documentation) and the doc part of step 6 are not implemented. Only apps/web/AGENTS.md was updated. Missing: (a) supabase/app_docs/booking-schema.md, (b) supabase/app_docs/booking-conflict.md and supabase/app_docs/tenant-core-schema.md, (c) apps/web/app_docs/guest-booking.md, (d) apps/web/app_docs/integration-test-fixture.md, (e) apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md, (f) docs/design/multi-tenant.md D5, (g) docs/conditional-docs.md. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-197-adw-bef39617-sdlc_planner-booking-db-switch-hold-cap.md`
**Issue:** The code, migrations and tests of issue #197 are in place, but none of the feature docs,
the design doc D5 or the documentation index describe them. `git diff origin/develop --stat -- docs
supabase/app_docs apps/web/app_docs apps/guest-communication-agent/app_docs` is empty. Several docs
now state facts that are wrong (31 minutes, 60 seconds, 5 minute margin, the old refusal order, the
old lock order, a member-writable `property_unit`).
**Solution:** Documentation-only edits that follow the implemented facts in
`supabase/migrations/20261218083608_booking_switch_hold_cap.sql`,
`supabase/migrations/20261218083610_property_unit_column_update_grants.sql`,
`apps/web/src/lib/bookings.ts`, `apps/web/src/lib/booking-checkout.ts`,
`apps/web/tests/integration/fixture-tenant.ts` and
`apps/guest-communication-agent/src/tenant-agent/quote-tool.ts`. No code, migration or test
changes. Never write an em-dash (U+2014); use a colon, comma or parentheses.

## Files to Modify

- `supabase/app_docs/booking-schema.md`
- `supabase/app_docs/booking-conflict.md`
- `supabase/app_docs/tenant-core-schema.md`
- `apps/web/app_docs/guest-booking.md`
- `apps/web/app_docs/integration-test-fixture.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: `supabase/app_docs/booking-schema.md` (item a)

- Header: add `specs/issue-197-adw-bef39617-sdlc_planner-booking-db-switch-hold-cap.md` and
  `specs/patch/patch-adw-bef39617-booking-switch-hold-cap-docs.md` to **Specifications**. Add an
  overview paragraph "Issue #197 (`20261218083608_booking_switch_hold_cap.sql`,
  `20261218083610_property_unit_column_update_grants.sql`)" listing the nine parts of migration A
  (as numbered in its header comment) and the column grants of migration B.
- New section `## The database switch: public.platform_setting` (before `## RLS and privileges`):
  - one-row table (`id boolean primary key default true`, check `platform_setting_one_row_check`
    `(id)`), `bookings_enabled boolean not null default false`, `updated_at` (moddatetime);
    seeded with its single row, off. No `tenant_id` on purpose: platform-wide, not tenant data.
  - RLS on, no policies; no privilege for `anon` or `authenticated`; `service_role` may only
    `select` and `update (bookings_enabled)` (no insert, delete, truncate), so the row always exists.
  - `private.bookings_enabled()`: security definer, false when the row is missing; not executable
    by anon, authenticated or service_role.
  - While off: `create_booking_hold` raises P0001 `bookings_disabled`, `booking_page` returns
    reason `bookings_disabled`, `unit_bookable` is false, whatever the apps' `BOOKINGS_ENABLED` says.
  - How to flip it locally (after every `yarn supabase db reset` it is off again):
    `psql postgresql://postgres:postgres@127.0.0.1:54532/postgres -c "update public.platform_setting set bookings_enabled = true"`
    or the Studio SQL editor on 54533. Never on a hosted project from this repository.
- `### private.booking_refusal(...)`: replace the order with: `bookings_disabled`,
  `bookings_off_for_unit`, the `quote_stay_raw` error, `too_far_ahead_for_booking` (check-out after
  `private.booking_last_check_out(unit)`), `too_many_holds` (the caller's guest,
  `private.current_guest_id()`, already has 2 bookings with `status = 'hold'` and
  `hold_expires_at > now()`, across all units; an expired hold still in `hold` does not count),
  `calendar_not_confirmed`.
- Add `### private.booking_last_check_out(p_unit_id)` (the single horizon rule:
  `private.unit_local_today(unit) + 90`; internal) and `### public.unit_booking_horizon(unit_id)`
  (returns that date; `unit_bookable`'s access rule, `assert_unit_calendar_access`, 42501 otherwise;
  `execute` to `authenticated` only; used by the agent for the booking link).
- `### public.unit_bookable(unit_id)`: now `private.bookings_enabled() and
private.tenant_can_take_bookings(...)`.
- `### public.booking_page(...)`: add `own_hold_id` to the jsonb (the caller's own live hold of this
  unit overlapping `[check_in, check_out)`, else null; the page links to it instead of saying
  `unavailable`); mention `bookings_disabled` first and `too_many_holds` among the refusal codes.
- `### public.create_booking_hold(...)`: add `bookings_disabled` and `too_many_holds` to the P0001
  codes; it also locks the caller's guest row and writes the Checkout snapshot.
- New `### public.booking_checkout_snapshot` and `private.booking_checkout_item_name(...)`:
  columns `booking_id` (primary key), `tenant_id`, `item_name`, `customer_email` (nullable),
  `created_at`; composite foreign key `(tenant_id, booking_id)` to `booking` `on delete cascade`;
  RLS on, no policies, no privilege for anon or authenticated. Why not a `booking` column or
  `hold_created` data: members read `booking` and `booking_event` and hosts never see a guest email.
  `item_name` is `<unit name>, <N night|N nights>, <YYYY-MM-DD> to <YYYY-MM-DD>` (the helper),
  `customer_email` the caller's `auth.users.email`, written once by the hold, so Pay now replays
  byte-identical Checkout params under the same idempotency key even after a unit rename or a login
  email change. The migration backfilled a snapshot for every booking still on hold.
- `### public.guest_booking(booking_id)`: add `checkout_item_name` and `checkout_customer_email`
  (left join of the snapshot; null without one). Recreated with drop and create (result type
  changed), same access rule and grants.
- `## The hold transaction`: step 3 also locks the caller's guest row after the unit row (so two
  concurrent holds of one guest on different units cannot both pass the cap); step 8 also inserts
  the snapshot.
- `## Lock order`: `create_booking_hold` takes the unit row, then the caller's guest row, then
  booking rows, never a feed row; no function locks a guest row and then a unit row, so no cycle.
- `## Web error mapping`: add `bookings_disabled` and `too_many_holds` to the P0001 list.
- `## Tests`: add `supabase/tests/booking_switch_hold_cap.test.sql` (switch off refusals, the cap and
  expired holds, `own_hold_id`, the snapshot across a rename, `unit_booking_horizon` access,
  privileges and RLS of both new tables) and `supabase/tests/property_unit_column_grants.test.sql`;
  note `booking_hold.test.sql` and `booking_hold_concurrent.test.sql` turn the switch on.

### Step 2: `supabase/app_docs/booking-conflict.md` and `supabase/app_docs/tenant-core-schema.md` (item b)

- `booking-conflict.md`, section `## The echo rule`, after the evidence paragraph: since issue #197
  (`20261218083610_property_unit_column_update_grants.sql`) `property_unit` has column update
  grants, so members can no longer write `ical_export_last_fetched_at` (only `public.ical_export`,
  security definer, stamps it) and the echo evidence cannot be forged; `property_unit_column_grants.test.sql`
  asserts it.
- `tenant-core-schema.md`, section `## Invariants`: new bullet: members update `property_unit` only
  through column grants (`name`, `type`, `description`, `max_guests`, `nightly_price_cents`,
  `currency`, `check_in_time`, `check_out_time`, `amenities`, `house_rules`, `chat_enabled`,
  `cancellation_policy_type`, `cancellation_policy_text`, `tenant_id`, `property_id`); not
  `id`, `ical_export_token` (only `rotate_ical_export_token`), `ical_export_last_fetched_at`
  (only `ical_export`), `created_at`, `updated_at` (set by the moddatetime trigger). `tenant_id` and
  `property_id` stay granted so the immutability trigger and the composite foreign key refuse a
  move with their own errors (42501 `tenant_id is immutable`). The row policy
  `property_unit_update_member` still decides which rows. A new member-editable column needs its own
  `grant update (<column>)`.

### Step 3: `apps/web/app_docs/guest-booking.md` (item c)

- Header: add the issue #197 spec and this patch to the specifications.
- Booking page section: add table rows `bookings_disabled` ("Online booking is not open yet.
  Message the host instead.") and `too_many_holds` ("You already have dates on hold. Finish paying
  or wait until they are released."); add a bullet: when `own_hold_id` is set the page shows "You
  already hold these dates." and a link "Go to your booking" to `/trips/<own_hold_id>`
  (`OWN_HOLD_TEXT`, `OWN_HOLD_LINK_TEXT`, `tripPath`) instead of the Pay form or the reason.
- Pay flow step 5: line item name is `checkout_item_name` and `customer_email` is
  `checkout_customer_email` from `guest_booking` (the snapshot written by the hold; omitted when
  null); a hold without a snapshot cannot open Checkout (`openBookingCheckout` throws, "Payment
  could not start"); `expires_at` = floor of the hold's `created_at` + 33 minutes
  (`CHECKOUT_MINUTES_AFTER_HOLD`, `checkoutExpiresAt`). Add a sentence on the snapshot replay:
  the params depend only on the stored booking and snapshot, so a renamed unit or a changed login
  email never changes them under the same idempotency key.
- Failure paths: add `bookings_disabled` and `too_many_holds` to the codes; rename "The 60 second
  rule" to the 90 second rule (`isHoldTooOld`, `HOLD_MAX_AGE_SECONDS = 90`, hold creation + 33 min).
- `## Timing`: hold 36 minutes; session expires 33 minutes after the hold's creation; why: at the
  latest open (90 s) `expires_at` is at least 33 min - 90 s - 1 s (floor) = 31 min 29 s ahead, 89 s
  of slack above Stripe's 30 minute minimum; the hold outlives the session by 3 minutes; Pay now
  window: `isPayNowOpen` is true only while at least 45 seconds of the session remain.
- `/trips/[bookingId]`: in the held state Pay now shows only while `isPayNowOpen`; otherwise
  "Your payment window has closed. The dates are released at <HH:MM>." (`paymentWindowClosedText`
  with `formatHoldUntil` of `hold_expires_at`); `checkoutExistingHold` refuses with the same
  sentence without calling Stripe (a page loaded early, pressed late).
- `## The flag BOOKINGS_ENABLED`: add that the database switch `platform_setting.bookings_enabled`
  (see `supabase/app_docs/booking-schema.md`) also gates every hold, default off; both must be on.
- `## Tests`: mention the issue #197 cases (timing invariant, snapshot replay, Pay now window,
  own-hold link, too-many-holds, integration test turning the switch on and restoring it).
- `## Manual test steps`: new step after `yarn supabase start` (and after every
  `yarn supabase db reset`): flip the switch on with the psql command from Step 1; renumber.

### Step 4: `apps/web/app_docs/integration-test-fixture.md` (item d, spec step 6)

- In "What it is", the service client also sets the local database switch.
- Exports list: `setBookingsEnabled(service, enabled)`: reads `platform_setting.bookings_enabled`,
  sets it, returns the previous value; `booking.integration.test.ts` sets it true in `beforeAll` and
  restores the returned value in `afterAll`. Local-only like the rest, never imported from `src/`.

### Step 5: agent doc, design doc and index (items e, f, g)

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, booking link
  bullet: `unit_bookable` is also false while `platform_setting.bookings_enabled` is off (issue
  #197). When bookable, `runGetQuote` calls `store.bookingHorizon()` (RPC
  `public.unit_booking_horizon(unit_id)`, span attribute `gca.booking_horizon`); a `checkOut` on or
  before the horizon gets the link; after it, no link and the quote ends with
  `BOOKING_HORIZON_TEXT` ("Online booking opens 90 days ahead, so there is no booking link for these
  dates. Tell the guest they can book online closer to the stay or ask the host.") then
  `NOT_A_BOOKING_TEXT`. `bookingHorizon` is never called when the unit is not bookable or the flag
  is off. Testing: add the issue #197 cases of `quote-tool.unit.test.ts` and `agent-db.unit.test.ts`.
- `docs/design/multi-tenant.md` D5 "As built in M4.3": "31 minutes" -> "33 minutes", "60 seconds"
  -> "90 seconds", and the margin. Add after the M4.3 bullet an "As built in issue #197" bullet:
  the database switch `platform_setting.bookings_enabled` (default off, refusal `bookings_disabled`
  first, `unit_bookable` false), the per-guest cap of 2 live holds (`too_many_holds`, guest row lock,
  lock order unit, guest, booking rows), the Checkout snapshot, `own_hold_id`, the 45 s Pay now
  window, `unit_booking_horizon` for the agent link, and `property_unit` column update grants.
- `docs/conditional-docs.md`, `supabase/app_docs/booking-schema.md` entry: append the condition
  "When changing `platform_setting`, `private.bookings_enabled`, the per-guest hold cap or
  `booking_checkout_snapshot`".

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff origin/develop --stat -- docs supabase/app_docs apps/web/app_docs apps/guest-communication-agent/app_docs` lists all eight files.
- `yarn prettier --check .` (if it fails, `yarn prettier --write .` then re-check).
- `yarn check:em-dash`
- `yarn knip`
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` (docs-only patch, unchanged result expected)

## Patch Scope

**Lines of code to change:** about 180 lines of Markdown across 8 files, no code.
**Risk level:** low
**Testing required:** formatting and em-dash checks; the app test run confirms nothing else moved.
