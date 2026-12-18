# Bug: booking RPCs ignore the bookings flag, holds are unlimited, and five M4.3 follow-ups

## Metadata

issue_number: `197`
adw_id: `bef39617`
issue_json: `{"number":197,"title":"M4.3 follow-ups: database switch and per-guest hold cap, own-hold page, Pay now window, snapshot replay params, agent horizon","body":"Follow-ups from the owner's review of PR #196 (issue #162, M4.3), items 1 to 6, plus the folded-in #212 (column-level update grants on property_unit, from #210 / PR #211). See the issue for the full text."}`

## Bug Description

Seven defects in the M4.3 booking flow (issue #162) and the M4.5 iCal echo column (issue #210):

1. **No database switch, no per-guest cap (main item).** `create_booking_hold`, `booking_page`,
   `request_booking_calendar_refresh`, `record_booking_checkout` and `release_booking_hold`
   (migration `20261218020029_booking_hold_checkout.sql`, grants around lines 573-576) are granted
   to every `authenticated` user and reachable through PostgREST with the public anon key.
   `BOOKINGS_ENABLED` lives only in the two apps. Any signed-up user can loop
   `rpc/create_booking_hold` with fresh `client_request_id`s over every 2-night window up to 90
   days, every 30 minutes: every night shows busy, the agent says "taken", and the iCal export
   blocks the nights on Airbnb. After launch the same attack works because a guest may hold any
   number of stays.
   Expected: a database switch (default off, controlled only by the service role) refuses with
   `bookings_disabled` first; a guest with 2 live holds is refused with `too_many_holds`.
2. **The guest's own hold blocks their own page.** After Pay, Back or reload renders
   `/book/[unitId]` with a fresh request id; `booking_page` counts the guest's own live hold as
   busy, so the page says "These dates are not available." with no way to the trip.
   Expected: "You already hold these dates." and a link **Go to your booking** to `/trips/<id>`.
3. **Pay now replays an expired Checkout session.** The trip page offers Pay now until
   `hold_expires_at` (36 minutes), but the Checkout session expires earlier (31 minutes after the
   hold). Pay now in that gap redirects to a dead Stripe session.
   Expected: Pay now only while the session's `expires_at` is at least 45 seconds away; otherwise
   "Your payment window has closed. The dates are released at <time>."
4. **Replayed Checkout parameters drift.** `bookingCheckoutParams` (`booking-checkout.ts`) uses
   the _current_ unit name (from `guest_booking.unit_name`) and the actions pass the _current_
   login email (`actions.ts`, `user.email`). A host rename (or an email change) between Pay and Pay
   now changes the parameters sent with the same idempotency key, and Stripe refuses the request.
   Expected: the line item name and the customer email are snapshotted at hold time and the replay
   is built only from the snapshot.
5. **Cutoff margin.** `HOLD_MAX_AGE_SECONDS = 60` with `expires_at = floor(created_at) + 31 min`
   leaves zero slack: a session opened at second 60 gets `expires_at` 30 minutes minus the floored
   fraction after Stripe's now, below Stripe's 30-minute minimum, and network time and clock skew
   make it worse. The owner asks for a 90-second cutoff with `expires_at` always at least 30
   minutes after Stripe's now.
6. **The agent links stays the page will refuse.** `quote-tool.ts` adds the `Book:` link whenever
   the unit is bookable, even when the check-out is beyond the 90-day booking horizon, so the guest
   lands on "Bookings open 90 days ahead. Please pick an earlier stay."
   Expected: the link only within the horizon (same SQL rule as the page); otherwise the agent says
   bookings open 90 days ahead and the host can be asked.
7. **(#212) Members can write `property_unit.ical_export_last_fetched_at`.** `property_unit` has a
   table-wide `UPDATE` grant for `authenticated` (noted in `20261214081135`), so
   `has_column_privilege('authenticated','public.property_unit','ical_export_last_fetched_at','UPDATE')`
   is true. A member can forge the echo rule's evidence (a future timestamp makes later imported
   blocks with a booking's exact dates count as echoes and never alert), and `ical_export_token`
   is writable too although only `rotate_ical_export_token` should write it.

## Problem Statement

The database trusts every authenticated caller to book, without a global switch or a per-guest
limit; the web pages and the agent do not reflect the guest's own hold, the real Checkout window,
the snapshot the idempotency key depends on, or the booking horizon; and `property_unit` grants
column writes that only security definer functions should make.

## Solution Statement

Two new migrations, then small app changes:

- Migration A (`booking_switch_hold_cap`):
  - `public.platform_setting`: a one-row table (`id boolean primary key default true check (id)`,
    `bookings_enabled boolean not null default false`, `updated_at`), RLS on, no policies, no
    privileges for `anon`/`authenticated`; `service_role` may only `select` and `update` (no
    insert, delete, truncate, so it stays one row). Seeded with its single row (off).
    `private.bookings_enabled()` reads it (false when the row is missing).
  - `private.booking_last_check_out(unit_id)`: `private.unit_local_today(unit) + 90`, the single
    horizon rule. `private.booking_refusal` (create or replace, same signature) checks, in order:
    `bookings_disabled`, `bookings_off_for_unit`, the quote error, `too_far_ahead_for_booking`
    (now `p_check_out > private.booking_last_check_out(p_unit_id)`), `too_many_holds` (the caller's
    guest, `private.current_guest_id()`, already has 2 or more bookings with `status = 'hold'` and
    `hold_expires_at > now()` across all units), `calendar_not_confirmed`.
  - `create_booking_hold` (create or replace, same signature): right after the unit row lock, also
    lock the caller's guest row (`select 1 from public.guest g where g.id = v_guest for update`) so
    two concurrent holds of one guest on different units cannot both pass the cap. Lock order
    becomes: unit row, guest row, booking rows (still never a feed row). After inserting the
    booking it inserts the checkout snapshot (below).
  - `public.booking_checkout_snapshot` (`booking_id uuid primary key`, `tenant_id uuid not null`,
    `item_name text not null`, `customer_email text null`, `created_at`; composite foreign key
    `(tenant_id, booking_id)` to `public.booking (tenant_id, id) on delete cascade`, like
    `payment`). RLS on, no policies, no privileges for `anon`/`authenticated`: members can read
    `booking` and `booking_event`, and hosts must never see a guest email (see
    `booking_guest_names`: "Names only, never an email"), so the snapshot is neither a `booking`
    column nor `hold_created` event data. `item_name` is built in SQL exactly like the web did:
    `<unit name>, <N night|N nights>, <YYYY-MM-DD> to <YYYY-MM-DD>`; `customer_email` is the
    caller's `auth.users.email`. The migration backfills a snapshot for every booking still in
    `hold` (current unit name and the guest's auth email), so a hold that spans the deploy can still
    Pay now.
  - `public.guest_booking`: drop and recreate (the result type changes) with two more columns,
    `checkout_item_name` and `checkout_customer_email` (left join of the snapshot), same access rule,
    same revoke/grant, updated comment.
  - `public.booking_page` (create or replace, same signature): adds `own_hold_id` to its jsonb:
    the id of the caller's own live hold (`status = 'hold'`, `hold_expires_at > now()`) of this
    unit overlapping `[check_in, check_out)`, else null.
  - `public.unit_bookable` (create or replace): `private.bookings_enabled() and
private.tenant_can_take_bookings(...)`, so the agent never links a page the database refuses.
  - `public.unit_booking_horizon(unit_id uuid) returns date`: `private.booking_last_check_out`,
    with `unit_bookable`'s access rule (`private.assert_unit_calendar_access`); granted to
    `authenticated` only.
- Migration B (`property_unit_column_update_grants`): `revoke update on public.property_unit from
authenticated`, then `grant update (name, type, description, max_guests, nightly_price_cents,
currency, check_in_time, check_out_time, amenities, house_rules, chat_enabled,
cancellation_policy_type, cancellation_policy_text, tenant_id, property_id)` to `authenticated`.
  Left out: `id`, `ical_export_token`, `ical_export_last_fetched_at`, `created_at`, `updated_at`
  (set by the `moddatetime` trigger, which needs no column privilege). `tenant_id` and
  `property_id` stay granted only so the existing immutability triggers keep raising their own
  `42501 'tenant_id is immutable'` (asserted in `tenant_invariants.test.sql`); the triggers and the
  composite foreign key are what refuse a move.
- Web (`apps/web`):
  - New reason texts: `bookings_disabled` ("Online booking is not open yet. Message the host
    instead.") and `too_many_holds` ("You already have dates on hold. Finish paying or wait until
    they are released."). `holdErrorText` already maps any P0001 code in `BOOKING_REASON_TEXT`.
  - `/book/[unitId]`: when `page.own_hold_id` is set, show "You already hold these dates." and a
    link "Go to your booking" to `tripPath(own_hold_id)` instead of Pay or the reason.
  - Checkout timing: `HOLD_MAX_AGE_SECONDS = 90`; the session expires 33 minutes after the hold
    (`CHECKOUT_MINUTES_AFTER_HOLD = 33`), so at the latest open (age 90 s) `expires_at` is at
    least 33 min - 90 s - 1 s (floor) = 31 min 29 s after the server's now, 89 s of slack for
    network time and clock skew above Stripe's 30-minute minimum. The hold (36 minutes) still
    outlives the session by 3 minutes. One exported `checkoutExpiresAt(booking)` (seconds) is the
    single source for `expires_at` and the Pay now window.
  - Pay now window: `isPayNowOpen(booking, now)` is true while
    `checkoutExpiresAt(booking) * 1000 - now >= 45_000`. The trip page shows Pay now only then;
    otherwise "Your payment window has closed. The dates are released at <hold_expires_at in the
    property's time zone>." `checkoutExistingHold` refuses with the same sentence (a page loaded
    early and pressed late).
  - Snapshot: `GuestBooking` gains `checkout_item_name` and `checkout_customer_email`;
    `bookingCheckoutParams(booking, baseUrl)` takes no email argument and builds `product_data.name`
    from `checkout_item_name` and `customer_email` from `checkout_customer_email` only (omitted
    when null). A hold without a snapshot cannot open Checkout (`openBookingCheckout` throws, the
    existing failure path shows "Payment could not start"). `CheckoutDeps.guestEmail` and the
    `user.email` arguments in both actions go away.
- Agent (`apps/guest-communication-agent`): `AgentStore.bookingHorizon()` calls
  `unit_booking_horizon` for the conversation's unit. `runGetQuote` asks for it only when the unit
  is bookable; a `checkOut` after the horizon gets no link and the line
  `BOOKING_HORIZON_TEXT` ("Online booking opens 90 days ahead, so there is no booking link for
  these dates. Tell the guest they can book online closer to the stay or ask the host.") followed by
  `NOT_A_BOOKING_TEXT`.

The web and agent `BOOKINGS_ENABLED` flags stay as they are. Existing UI strings the M4 test guide
uses stay byte-identical: "Someone has just reserved some of these nights. Please pick other
dates.", "These dates are not available.", "Bookings open 90 days ahead. Please pick an earlier
stay.", "Pay now".

## Steps to Reproduce

On the local stack (`yarn supabase start`, `yarn supabase db reset`), before the fix:

1. Item 1: as any signed-up guest (a pgTAP `tests.authenticate_as` guest of a ready tenant, as in
   `supabase/tests/booking_hold.test.sql`) call `public.create_booking_hold` three times on
   non-overlapping stays with fresh request ids: all three succeed. No setting exists that refuses
   them while `BOOKINGS_ENABLED` is off in both apps.
2. Item 2: render `/book/[unitId]` for a stay the current guest already holds (the
   `page.unit.test.ts` fake returns `reason: 'unavailable'`): the page shows "These dates are not
   available." and no link to the trip.
3. Item 3: `tripView` of a hold created 32 minutes ago with `payment_status = 'open'` and
   `?checkout=cancelled` is `held`, so the trip page renders Pay now although the session expired
   at minute 31.
4. Item 4: `bookingCheckoutParams` for the same booking with `unit_name` "Unit A" and then
   "Unit A renamed" produce different `product_data.name` values for the same idempotency key.
5. Item 5: `bookingCheckoutParams` of a hold opened 60 s after `created_at` (fractional second)
   yields `expires_at - now < 1800`.
6. Item 6: `runGetQuote` for a bookable unit and a check-out 120 days ahead ends with `Book: ...`.
7. Item 7: `select has_column_privilege('authenticated','public.property_unit','ical_export_last_fetched_at','UPDATE')`
   returns true; as owner A, `update public.property_unit set ical_export_last_fetched_at = now() + interval '1 day'`
   succeeds.

## Root Cause Analysis

- Item 1: M4.3 put the launch gate only in app code (`bookingsEnabled()`, `bookingLinkBaseFromEnv`)
  and granted the RPCs to `authenticated`; PostgREST exposes them with the public anon key plus any
  session, so the gate is bypassable. `private.booking_refusal` has no global check and nothing
  counts a guest's live holds.
- Item 2: `booking_page` marks a stay `unavailable` whenever `private.unit_busy_rows` finds any
  live hold, including the caller's own, and returns no reference to it.
- Item 3: `tripView` decides "held" from `hold_expires_at` only; the Checkout session expiry
  (`created_at + 31 min`, computed in `booking-checkout.ts`) is never consulted.
- Item 4: `bookingCheckoutParams` reads mutable data (the unit's current name through
  `guest_booking`, the login's current email through the action) while Stripe's idempotency key
  requires identical parameters on every replay.
- Item 5: the 60-second cutoff and the 31-minute offset add up to exactly Stripe's 30-minute
  minimum, with no room for the floor of `created_at`, network time or clock skew. A larger cutoff
  alone (90 s with 31 min) would make it strictly worse, so the offset must grow with it.
- Item 6: `runGetQuote` checks `unit_bookable` (tenant ready) but not the 90-day horizon that
  `private.booking_refusal` enforces.
- Item 7: `property_unit` keeps the table-wide `UPDATE` from the core schema; adding
  `ical_export_last_fetched_at` in `20261218071851` without switching to column grants made it
  member-writable.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md` - conventions, test layers, protected actions.
- `docs/design/multi-tenant.md` - D2 (UNIQUEs, tenant_id), D5 (booking, hold, Checkout timing at
  lines ~550-560 to update: 31 minutes, 60 seconds), testing plan (isolation tests per table).
- `docs/conditional-docs.md` - index; matched entries below.
- `supabase/app_docs/booking-schema.md` - lock order, `create_booking_hold`, `booking_page`,
  `guest_booking`; document the switch, the cap, the snapshot table and how to flip the switch.
- `supabase/app_docs/booking-conflict.md` - the echo rule and `ical_export_last_fetched_at`;
  note the column is no longer member-writable.
- `supabase/app_docs/tenant-core-schema.md` - property_unit privileges.
- `apps/web/AGENTS.md`, `apps/web/app_docs/guest-booking.md` (timing section, Pay and Pay now,
  `BOOKINGS_ENABLED`, manual Stripe test steps), `apps/web/app_docs/integration-test-fixture.md`.
- `apps/guest-communication-agent/AGENTS.md`,
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (booking link at the
  end of `get_quote`, `unit_bookable`).
- `supabase/migrations/20261218020029_booking_hold_checkout.sql` - current definitions of
  `private.booking_refusal`, `public.unit_bookable`, `public.booking_page`,
  `public.create_booking_hold`, `public.guest_booking` (none is redefined by a later migration).
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property_unit` columns.
- `supabase/migrations/20261218071851_booking_conflict_follow_ups.sql` - adds
  `ical_export_last_fetched_at`.
- `supabase/tests/booking_hold.test.sql` - existing hold tests: must turn the switch on and must
  respect the cap (guest `d1` holds several stays); its grants list.
- `supabase/tests/booking_hold_concurrent.test.sql`, `supabase/tests/booking_expiry_concurrent.test.sql`
  - dblink racers call `create_booking_hold`; they need the switch committed on.
- `supabase/tests/tenant_invariants.test.sql`, `supabase/tests/property_unit.test.sql` - assert
  member updates of `property_unit` (must keep passing unchanged).
- `apps/web/src/lib/bookings.ts` - reason texts, `isHoldTooOld`, `parseBookingPage`,
  `parseGuestBooking`, `tripView`, `checkoutHold`, `checkoutExistingHold`.
- `apps/web/src/lib/booking-checkout.ts` - `bookingCheckoutParams`, the 31-minute offset.
- `apps/web/src/app/book/[unitId]/page.tsx`, `actions.ts` - booking page and Pay.
- `apps/web/src/app/trips/[bookingId]/page.tsx`, `actions.ts` - trip page and Pay now.
- `apps/web/src/lib/routes.ts` - `tripPath`.
- `apps/web/src/lib/bookings.unit.test.ts`, `apps/web/src/lib/booking-checkout.unit.test.ts`,
  `apps/web/src/app/book/[unitId]/page.unit.test.ts`, `apps/web/src/app/book/[unitId]/actions.unit.test.ts`,
  `apps/web/src/app/trips/[bookingId]/page.unit.test.ts` - existing tests to extend and whose
  `GuestBooking` fixtures gain the two snapshot fields.
- `apps/web/tests/integration/booking.integration.test.ts`, `apps/web/tests/integration/fixture-tenant.ts`
  - integration flow; needs the switch on.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts`, `booking-link.ts`,
  `agent-db.ts` (`AgentStore`, `unitBookable`).
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`,
  `tests/tenant-agent/agent-db.unit.test.ts`, `tests/tenant-agent/guest-reply.unit.test.ts`,
  `evals/tenant-agent/fixture-store.ts` - every `AgentStore` implementation and fake.

### New Files

- `supabase/migrations/<timestamp>_booking_switch_hold_cap.sql` (via `yarn supabase migration new booking_switch_hold_cap`).
- `supabase/migrations/<timestamp>_property_unit_column_update_grants.sql` (via `yarn supabase migration new property_unit_column_update_grants`).
- `supabase/tests/booking_switch_hold_cap.test.sql` - pgTAP for items 1, 2 (`own_hold_id`), 4 (snapshot), 6 (`unit_booking_horizon`).
- `supabase/tests/property_unit_column_grants.test.sql` - pgTAP for item 7.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing

- Read `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`,
  `supabase/app_docs/booking-schema.md`, `apps/web/app_docs/guest-booking.md`,
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` and D5 in
  `docs/design/multi-tenant.md`.
- Confirm with `grep -n "function private.booking_refusal\|function public.booking_page\|function public.create_booking_hold\|function public.guest_booking\|function public.unit_bookable" supabase/migrations/*.sql`
  that `20261218020029_booking_hold_checkout.sql` holds the only definitions; copy each body from
  there as the starting point. Never edit that migration.

### 2. Migration A: switch, cap, own hold, snapshot, horizon

- `yarn supabase migration new booking_switch_hold_cap`; check its timestamp sorts after
  `20261218071851`. Header comment in the house style: numbered list of what it does, the lock
  order, issue #197.
- `public.platform_setting`: as in the Solution Statement. `insert into public.platform_setting
default values;` `alter table ... enable row level security;` `revoke all ... from anon,
authenticated;` `revoke insert, delete, truncate ... from service_role;` Comments on the table
  and `bookings_enabled`, including how to flip it locally:
  `psql postgresql://postgres:postgres@127.0.0.1:54532/postgres -c "update public.platform_setting set bookings_enabled = true"`
  (or the Studio SQL editor on 54533). It has no `tenant_id` on purpose: it is platform-wide, not
  tenant data; say so in the comment.
- `private.bookings_enabled()`: `language sql stable security definer set search_path = ''`,
  `select coalesce((select s.bookings_enabled from public.platform_setting s where s.id), false)`;
  revoke from `public, anon, authenticated`.
- `private.booking_last_check_out(p_unit_id uuid) returns date`: `private.unit_local_today(p_unit_id) + 90`;
  revoke from `public, anon, authenticated`.
- `create or replace function private.booking_refusal(...)`: same signature and result; new order
  `bookings_disabled` (first, before anything else), `bookings_off_for_unit`, quote error,
  `too_far_ahead_for_booking` (via `private.booking_last_check_out`), `too_many_holds`,
  `calendar_not_confirmed`. The cap counts
  `public.booking k where k.guest_id = private.current_guest_id() and k.status = 'hold' and k.hold_expires_at > now()`
  and refuses at `>= 2`. Update its comment.
- `public.booking_checkout_snapshot`: table, constraint names in house style
  (`booking_checkout_snapshot_booking_fkey`), RLS on, `revoke all ... from anon, authenticated`,
  comments (why not a booking column: hosts read `booking` and `booking_event`, never a guest
  email). Backfill:
  `insert into public.booking_checkout_snapshot (booking_id, tenant_id, item_name, customer_email)
 select k.id, k.tenant_id, <item name expression from pu.name and k's dates>, u.email::text
 from public.booking k join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
 join public.guest g on g.id = k.guest_id left join auth.users u on u.id = g.user_id
 where k.status = 'hold';`
  Put the item name in one helper, `private.booking_checkout_item_name(p_unit_name text, p_start date, p_end date) returns text`
  (`immutable`, `to_char(d, 'YYYY-MM-DD')`, `1 night` / `N nights`), used by both the backfill and
  the hold; revoke from `public, anon, authenticated`.
- `create or replace function public.create_booking_hold(...)`: body from `20261218020029`, plus:
  after `perform 1 from public.property_unit ... for update`, `perform 1 from public.guest g where
g.id = v_guest for update`; after the `hold_created` event, insert the snapshot with
  `private.booking_checkout_item_name(<unit name read with the tenant>, check_in, check_out)` and
  `(select u.email::text from auth.users u where u.id = (select auth.uid()))`. Update the comment
  (refusal codes, lock order unit, guest, booking rows; the snapshot). Keep revoke/grant lines.
- `drop function public.guest_booking(uuid);` then recreate it with `checkout_item_name text` and
  `checkout_customer_email text` appended to the result (left join
  `public.booking_checkout_snapshot s on s.booking_id = k.id`); same `security definer`, same
  `where`, updated comment, `revoke all ... from public, anon;` `grant execute ... to authenticated;`.
- `create or replace function public.booking_page(...)`: add `'own_hold_id'` to the returned jsonb
  as described; update the comment (new key, new reason codes). Keep revoke/grant.
- `create or replace function public.unit_bookable(unit_id uuid)`: add `private.bookings_enabled() and`.
  Update its comment.
- `public.unit_booking_horizon(unit_id uuid) returns date`: `perform private.assert_unit_calendar_access(unit_id)`
  then `return private.booking_last_check_out(unit_id)`; `revoke all ... from public, anon, authenticated; grant execute ... to authenticated;`.

### 3. Migration B: property_unit column update grants

- `yarn supabase migration new property_unit_column_update_grants`.
- `revoke update on public.property_unit from authenticated;` then
  `grant update (name, type, description, max_guests, nightly_price_cents, currency, check_in_time, check_out_time, amenities, house_rules, chat_enabled, cancellation_policy_type, cancellation_policy_text, tenant_id, property_id) on public.property_unit to authenticated;`
- Before writing the list, re-check `apps/web/src` for every `property_unit` write
  (`unitPatch` in `src/lib/host-content.ts`, the `chat_enabled` toggle in
  `src/app/dashboard/actions.ts`, `updateWithVersion` filters only) and the agent (reads only).
  Comment the migration with the excluded columns and why `tenant_id`/`property_id` stay (their
  triggers refuse a cross-tenant move with their own message).

### 4. pgTAP: new and adapted tests

- `supabase/tests/booking_switch_hold_cap.test.sql` (`begin; select plan(n); select tests.seed_two_tenants();`,
  fixture like `booking_hold.test.sql`: tenant A ready, feed fresh, a guest row for the test guest):
  - With the setting off (default): `create_booking_hold` throws `P0001 'bookings_disabled'`;
    `booking_page(...) ->> 'reason'` is `bookings_disabled`; `unit_bookable` is false for owner A.
  - As postgres `update public.platform_setting set bookings_enabled = true` (rolled back with the
    transaction). Two holds of one guest on non-overlapping stays (two units) succeed; a third
    (third stay) throws `P0001 'too_many_holds'` and `booking_page` of that stay says
    `too_many_holds`; after setting one hold's `hold_expires_at` into the past as postgres (status
    still `hold`), the third hold succeeds (an expired hold does not count).
  - `booking_page(...) ->> 'own_hold_id'` equals the guest's hold for an overlapping stay of the
    same unit, and is null for another guest and for a non-overlapping stay.
  - Snapshot: `guest_booking(id)` returns `checkout_item_name` = `'Unit A, 3 nights, <d1> to <d2>'`
    and the guest's auth email; after `update public.property_unit set name = 'Unit A renamed'`
    (as postgres) `checkout_item_name` is unchanged while `unit_name` changed.
  - `unit_booking_horizon(unit A)` = `tests.local_day(90)` for owner A; 42501 for owner B and a
    stranger.
  - Isolation and privileges: `anon` and `authenticated` (member and guest) have no `select`,
    `insert`, `update`, `delete` on `public.platform_setting` and
    `public.booking_checkout_snapshot` (`has_table_privilege`); a direct select as owner A throws
    42501; RLS is enabled on both; `private.bookings_enabled()`, `private.booking_last_check_out(uuid)`
    and `private.booking_checkout_item_name(text, date, date)` are not executable by anon,
    authenticated or service_role; `public.unit_booking_horizon(uuid)` and the recreated
    `public.guest_booking(uuid)` are authenticated only.
- `supabase/tests/property_unit_column_grants.test.sql`:
  `has_column_privilege('authenticated','public.property_unit','ical_export_last_fetched_at','UPDATE')`
  is false; same for `ical_export_token`; as owner A an update of `ical_export_last_fetched_at`
  throws 42501; as owner A an ordinary unit-form update (every column of `unitPatch`, with the
  `updated_at` filter like `updateWithVersion`) lives and returns the row; the `chat_enabled`
  toggle lives.
- `supabase/tests/booking_hold.test.sql`: turn the switch on as postgres in the fixture block, bump
  `plan()` as needed. Where guest `d1` would hold a third live stay, make the earlier holds not
  live first as postgres (for example `update public.booking set hold_expires_at = now() - interval '1 second'`
  where the booking trigger allows it, or release them with `release_booking_hold` as the guest),
  or use another guest row. Never drop or loosen an assertion. Add the new public functions to the
  grants list and the new private ones to the private list.
- `supabase/tests/booking_hold_concurrent.test.sql` and `booking_expiry_concurrent.test.sql`:
  in the committed `setup` dblink block, store the current value and set
  `bookings_enabled = true`; restore it in the end-of-test cleanup (and in the start-of-test
  cleanup, in case a previous run aborted). Check that no racer guest exceeds 2 live holds.

### 5. Web: reason texts, own hold, timing, Pay now window, snapshot

- `src/lib/bookings.ts`:
  - `BOOKING_REASON_TEXT`: add `bookings_disabled` and `too_many_holds` (texts above). Keep every
    existing string unchanged.
  - Add `OWN_HOLD_TEXT = "You already hold these dates."`, `OWN_HOLD_LINK_TEXT = "Go to your booking"`,
    and `paymentWindowClosedText(releaseTime: string)` returning
    `` `Your payment window has closed. The dates are released at ${releaseTime}.` ``.
  - `HOLD_MAX_AGE_SECONDS = 90`; fix the comment above it.
  - `BookingPage` gains `own_hold_id: string | null` (`parseBookingPage`: a string, else null).
  - `GuestBooking` gains `checkout_item_name` and `checkout_customer_email` (`string | null`),
    parsed in `parseGuestBooking`.
  - `isPayNowOpen(booking, now)`: `checkoutExpiresAt(booking) * 1000 - now.getTime() >= 45_000`
    (import `checkoutExpiresAt` from `booking-checkout.ts`).
  - `checkoutExistingHold`: after the `held`/`waiting` check, when `!isPayNowOpen(...)` return
    `message(paymentWindowClosedText(formatHoldUntil(booking.hold_expires_at, booking.timezone)), false)`.
  - Remove `guestEmail` from `CheckoutDeps` and from the `openBookingCheckout` call.
- `src/lib/booking-checkout.ts`: `CHECKOUT_MINUTES_AFTER_HOLD = 33` with a comment stating the
  invariant (33 min - 90 s cutoff - 1 s floor leaves 89 s above Stripe's 30 minutes; the 36-minute
  hold outlives the session by 3 minutes); export `checkoutExpiresAt(booking)`;
  `bookingCheckoutParams(booking, baseUrl)` and `openBookingCheckout({ stripe, booking, baseUrl })`
  use `booking.checkout_item_name` (throw when null) and `booking.checkout_customer_email`
  (omit `customer_email` when null). Nothing else from the booking changes.
- `src/app/book/[unitId]/actions.ts` and `src/app/trips/[bookingId]/actions.ts`: stop passing
  `guestEmail`.
- `src/app/book/[unitId]/page.tsx`: when `page.own_hold_id` is set, render
  `<p>{OWN_HOLD_TEXT}</p>` and `<Link href={tripPath(page.own_hold_id)}>{OWN_HOLD_LINK_TEXT}</Link>`
  (next/link) instead of the Pay form or reason; otherwise unchanged.
- `src/app/trips/[bookingId]/page.tsx`: in the `held` branch, show "held until" and `PayNowForm`
  only when `isPayNowOpen(booking, now)`; otherwise
  `<p role="status">{paymentWindowClosedText(formatHoldUntil(booking.hold_expires_at, booking.timezone))}</p>`.
  Use one `now` for `tripView` and `isPayNowOpen`.

### 6. Web tests

- `src/lib/booking-checkout.unit.test.ts`: `expires_at` is `floor(created_at) + 1980`; an
  invariant test: for a hold opened exactly 90 s (plus a fractional second) after `created_at`,
  `expires_at - now >= 1800 + 60`; a renamed unit (`unit_name` changed, snapshot unchanged) and a
  changed login give byte-identical params (`product_data.name` from `checkout_item_name`,
  `customer_email` from `checkout_customer_email`); null `checkout_customer_email` omits the email;
  null `checkout_item_name` makes `openBookingCheckout` throw without calling Stripe. Update
  existing fixtures with the two snapshot fields.
- `src/lib/bookings.unit.test.ts`: `isHoldTooOld` boundary at 90 s (false at 90 s, true at 91 s);
  `isPayNowOpen` true at `expires_at - 45 s`, false at `expires_at - 44 s`; `checkoutExistingHold`
  with a closed window returns the closed message and never calls Stripe; `holdErrorText` of
  `P0001 too_many_holds` and `bookings_disabled` gives the new sentences; `parseBookingPage` reads
  `own_hold_id`; `parseGuestBooking` reads the snapshot fields.
- `src/app/book/[unitId]/page.unit.test.ts`: `own_hold_id` set (with `reason: 'unavailable'`)
  renders "You already hold these dates." and a link "Go to your booking" to `/trips/<id>`, and
  neither "These dates are not available." nor the Pay form; `reason: 'too_many_holds'` renders the
  too-many-holds sentence.
- `src/app/trips/[bookingId]/page.unit.test.ts`: a held booking 32 minutes old shows "Your payment
  window has closed. The dates are released at <HH:MM in Lisbon>." and no Pay now; a fresh one still
  shows Pay now.
- `src/app/book/[unitId]/actions.unit.test.ts`: adjust for the removed `guestEmail` argument.
- `tests/integration/booking.integration.test.ts`: in `beforeAll`, read
  `platform_setting.bookings_enabled` with the service client, set it true; restore the read value
  in `afterAll`. Add a case: hold, record checkout, rename the fixture unit with the service client,
  call `checkoutExistingHold`, and assert the fake Stripe got deep-equal params on both calls; add a
  case that a third live hold of one guest is refused with the too-many-holds sentence. Extend
  `tests/integration/fixture-tenant.ts` with the one helper that reads and sets the switch (still
  local-only, still never imported from `src/`) and note it in
  `apps/web/app_docs/integration-test-fixture.md` and the `apps/web/AGENTS.md` exception bullet.

### 7. Agent: booking horizon on the quote link

- `src/tenant-agent/agent-db.ts`: `AgentStore.bookingHorizon(): Promise<string>` calls
  `rpc("unit_booking_horizon", { unit_id })` for `conversationUnitId`; an error or a non
  `YYYY-MM-DD` string throws (the step retries), like `unitBookable`.
- `src/tenant-agent/quote-tool.ts`: export `BOOKING_HORIZON_TEXT`; in `runGetQuote`, when
  `bookable`, call `deps.store.bookingHorizon()`; `checkOut <= horizon` gives the link; otherwise
  `formatQuote(parsed.data, result, null, true)`, where the new fourth parameter `beyondHorizon`
  ends the quote with `BOOKING_HORIZON_TEXT` then `NOT_A_BOOKING_TEXT`. Set span attribute
  `gca.booking_horizon`.
- `evals/tenant-agent/fixture-store.ts`: `bookingHorizon()` returns
  `addDays(todayIn(<property timezone>, now()), 90)`.
- Tests: `tests/tenant-agent/quote-tool.unit.test.ts` (harness gains `bookingHorizon`): a check-out
  on the horizon day gets the link; one day after gets no `Book:` line and ends with
  `[BOOKING_HORIZON_TEXT, NOT_A_BOOKING_TEXT]`; `bookingHorizon` is never called when the unit is
  not bookable or bookings are off. `tests/tenant-agent/agent-db.unit.test.ts`: the rpc name and
  argument, and the throw on error or a bad value. `tests/tenant-agent/guest-reply.unit.test.ts`:
  pass `bookingHorizon: real.bookingHorizon`.

### 8. Documentation

- `supabase/app_docs/booking-schema.md`: the switch (table, function, default off, how to flip it
  locally with the psql command above, never on a hosted project from this repo), the refusal order,
  the cap and the guest row lock (lock order unit, guest, booking rows), `own_hold_id`, the snapshot
  table and `guest_booking`'s new columns, `unit_booking_horizon`.
- `supabase/app_docs/booking-conflict.md` and `supabase/app_docs/tenant-core-schema.md`:
  property_unit column update grants; `ical_export_last_fetched_at` and `ical_export_token` are not
  member-writable.
- `apps/web/app_docs/guest-booking.md`: Timing (90 s, 33 min, 3 min, the 45 s Pay now window),
  the own-hold message, the window-closed message, snapshot replay, and in the manual Stripe test
  steps: flip `platform_setting.bookings_enabled` on after `yarn supabase db reset`.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the horizon rule of
  the booking link and that `unit_bookable` also reflects the database switch.
- `docs/design/multi-tenant.md` D5 "As built in M4.3": 33 minutes and 90 seconds; add an "As
  built in issue #197" note for the switch and the cap.
- `docs/conditional-docs.md`: extend the existing `supabase/app_docs/booking-schema.md` conditions
  with "When changing `platform_setting`, `private.bookings_enabled`, the per-guest hold cap or
  `booking_checkout_snapshot`".
- `.adw/project.md` needs no change (no port, workspace, script or env file changes).

### 9. Browser review

- E2E is `none` in the profile, so the review phase checks from the diff and tests (profile Review
  section: no browser review yet, `apps/web` included). The dev server of `web` must not be started
  by ADW. The UI changes are covered by the page unit tests above (`/book/[unitId]` own-hold
  message and link, `/trips/[bookingId]` closed-window message). No e2e journey is added: the unit
  tests render the same server components deterministically.

### 10. Validation

- Run every command in `Validation Commands`, then `yarn check:em-dash`.

## Test Coverage

- pgTAP `supabase/tests/booking_switch_hold_cap.test.sql`: switch off refuses
  (`bookings_disabled`) in the hold and the page; a third live hold of one guest refuses
  (`too_many_holds`); an expired hold does not count; `own_hold_id`; snapshot unchanged after a
  rename; `unit_booking_horizon`; no access for anon/authenticated to `platform_setting` and
  `booking_checkout_snapshot`. Fails today: the setting, the codes, the key and the table do not
  exist, and a third hold succeeds.
- pgTAP `supabase/tests/property_unit_column_grants.test.sql`: `ical_export_last_fetched_at` and
  `ical_export_token` not member-updatable, the unit form update still works. Fails today
  (`has_column_privilege` is true).
- Vitest unit `apps/web/src/lib/booking-checkout.unit.test.ts` and `bookings.unit.test.ts`: the
  90 s cutoff and 33 min offset invariant, the 45 s Pay now window, params built only from the
  snapshot after a rename. Fail today (31 min, 60 s, `unit_name` and `guestEmail` used).
- Vitest unit `apps/web/src/app/book/[unitId]/page.unit.test.ts` and
  `apps/web/src/app/trips/[bookingId]/page.unit.test.ts`: the own-hold message and link, the
  closed-window message without Pay now. Fail today.
- Vitest integration `apps/web/tests/integration/booking.integration.test.ts`: identical Checkout
  params after a real unit rename, the cap through supabase-js. Fail today.
- Vitest unit `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts` and
  `agent-db.unit.test.ts`: no link beyond the horizon. Fails today (the link is always added).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - the `GuestBooking`, `CheckoutDeps` and `AgentStore` shape changes compile everywhere (fakes and eval store included).
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, `@/` imports.
- `yarn prettier --check .` - formatting of code, SQL comments and docs.
- `yarn knip` - no dead export left by removing `guestEmail`.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, DOM and (stack running) integration tests, including the new regression tests.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies both new migrations from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, the two new ones and the adapted booking tests.
- `yarn turbo run test --filter=./apps/web` (again, after the reset, with the stack up) - the booking integration test runs instead of skipping.
- `yarn check:em-dash` - no em-dash in any tracked file, the spec included.

Reproduce before and after: run `yarn supabase test db` and the two web unit test files on the
unfixed tree with only the new tests added (they fail), then with the fix (they pass).

## Notes

- Item 5 reinterpretation: a 90-second cutoff with the 31-minute offset would leave `expires_at`
  29.5 minutes after Stripe's now and Stripe would refuse. The plan keeps the owner's 90-second
  cutoff and moves the offset to 33 minutes, which guarantees at least 31 min 29 s (89 s slack)
  and keeps 3 minutes between the session's end and the hold's end. If the owner prefers to keep
  31 minutes, the cutoff must instead go down (at most about 30 s for similar slack); flag this in
  the PR description.
- The switch defaults off in every environment, including local after `yarn supabase db reset`
  (the seed is not changed). Flip it locally with
  `psql postgresql://postgres:postgres@127.0.0.1:54532/postgres -c "update public.platform_setting set bookings_enabled = true"`.
  Never run anything against a hosted project from this repository.
- The guest row lock adds one lock to the hold; no other function locks a guest row and then a unit
  row, so no cycle. No concurrent pgTAP test is added for the cap: the lock is a plain
  `for update` under the documented order, and the existing concurrent hold tests still run.
- No new dependency.
- Stripe test mode only; no paid eval runs (`yarn workspace guest-communication-agent eval` is not
  part of this plan).
- No em-dash anywhere; to search for one in a single file use `grep -nP "\x{2014}" <file>`, and for
  the tree `yarn check:em-dash`.
