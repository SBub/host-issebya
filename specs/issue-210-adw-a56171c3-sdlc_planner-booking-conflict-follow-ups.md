# Bug: M4.7 follow-ups: conflicts on confirm, echo needs an export fetch, reopen conflicts, cancel email at cancel time, own UIDs per unit

## Metadata

issue_number: `210`
adw_id: `a56171c3`
issue_json: `{"number":210,"title":"M4.7 follow-ups: check conflicts on confirm, echo needs proof of an export fetch, reopen conflicts, cancel email at cancel time, own UIDs per unit"}`

## Bug Description

Follow-ups from the owner's review of PR #208 (issue #166, M4.7). Six defects in the iCal conflict
alert and host cancel:

1. **No conflict check at confirm time (main item).** `private.record_booking_conflicts` runs only
   inside `sync_blocked_dates`, and only when the feed bytes change (`sync-decision.ts`). A block
   imported while a hold is live is skipped (holds are not conflicts). When the guest then pays,
   nothing re-checks, and every later fetch is a 304 or the same hash, so the double booking is never
   alerted. The late path has the opposite problem: `private.confirm_booking_payment` writes a
   separate `conflict {reason: blocked_date_overlap, late_hold: true}` event (alerted by the payment
   conflict trigger) that ignores the echo rule, and the next applied sync alerts the same block a
   second time through `booking_conflict`.
   - Expected: confirming a booking (on time, late, reconfirm) records one `booking_conflict` (plus
     event and outbox row) per overlapping non-echo block, once.
2. **Echo rule silences real double bookings.** A block with exactly a booking's dates, first seen
   after the booking was created, is treated as an echo of our export. A real Airbnb booking for the
   same Friday to Sunday, sold before Airbnb ever fetched our export, is silenced forever.
   - Expected: a block is an echo only if the unit's export was fetched after the booking was created
     and before the block was first seen; otherwise it alerts.
3. **A `block_removed` conflict can never reopen.** UNIQUE `(booking_id, ical_feed_id, ical_uid)`
   plus `on conflict do nothing` means a block that disappears once and returns never alerts again.
4. **Guest not told of a host cancel until the refund lands.** `record_booking_refund` queues
   `guest_booking_cancelled` only when Stripe's refund is recorded. If Stripe is down or the refund
   fails for good, the guest never learns the stay is cancelled.
5. **Another unit's export is dropped.** `parse-feed.ts` (and `sync_blocked_dates`) drop every UID
   ending in `@host-issebya`, so a host who links a sibling unit's export (room and whole house)
   silently loses those blocks.
6. **Badge and refund re-send.** The list "Conflict" badge for payment conflicts never clears and
   disagrees with the detail page. The sweeper re-send of `booking/refund.requested` reuses event id
   `booking-refund-<booking_id>`, which Inngest drops for 24 hours, so the re-send never runs.

## Problem Statement

The conflict detection is tied to feed changes instead of to the booking becoming confirmed, the
echo rule has no evidence that the other side ever saw our booking, the uniqueness rule is stronger
than "one open alert", the cancel email depends on Stripe, the own-UID filter is per platform
instead of per unit, the badge rule is split across two files, and the re-send event id is
deduplicated by Inngest.

## Solution Statement

One new migration (`yarn supabase migration new booking_conflict_follow_ups`), never editing applied
ones, plus small TypeScript changes:

- **Export fetch evidence (item 2):** `property_unit.ical_export_last_fetched_at timestamptz null`,
  stamped by `public.ical_export(token)` (now volatile) on every successful token lookup.
  `blocked_date.export_fetched_at timestamptz null` stores the unit's stamp at the moment the block
  row is first inserted by `sync_blocked_dates` (under the unit lock, so it is the last fetch before
  `first_seen_at`). Echo rule, defined once in `private.blocked_date_is_echo(...)`: a booking `e` of
  the block's unit with exactly the block's dates, `e.status = 'confirmed'` or a live hold, and
  `b.export_fetched_at > e.created_at`. Null means "no evidence" and alerts.
  - The moddatetime trigger `property_unit_set_updated_at` gets a `when (old.ical_export_last_fetched_at
is not distinct from new.ical_export_last_fetched_at)` condition (drop and re-create the trigger),
    so a calendar platform's fetch never moves `updated_at` and never makes the host's unit form report
    a false optimistic-lock conflict.
- **One insert path for conflicts (items 1, 2, 3):** new `private.open_booking_conflicts(p_feed_id
uuid, p_booking_id uuid)` inserts `booking_conflict` + `booking_event conflict` + one
  `host_booking_conflict` outbox row (`booking-conflict-<id>`) for every non-echo blocked_date that
  overlaps a confirmed booking of the same unit, filtered to the feed when `p_feed_id` is given and to
  the booking when `p_booking_id` is given. `private.record_booking_conflicts(feed)` keeps its
  block_removed step and echo count (new echo rule) and calls it with `(feed, null)`.
  `private.confirm_booking_payment` (hold to confirmed, on time and late) and
  `private.settle_late_payment` (reconfirm) call it with `(null, booking_id)` under the unit lock they
  hold. The late-hold `conflict {blocked_date_overlap, late_hold}` event is removed.
- **Lock order:** the confirm-path insert into `booking_conflict` takes a FOR KEY SHARE lock on the
  `ical_feed` row (foreign key) while holding the unit row. `sync_blocked_dates` locks the feed
  `for update` then the unit: a deadlock. Change the feed lock in `sync_blocked_dates` to
  `for no key update` (it never changes a key column), which does not conflict with KEY SHARE. Update
  the lock-order comments and the LANDMINE on `private.booking_event_conflict_alert`.
- **Reopen (item 3):** drop constraint `booking_conflict_booking_id_ical_feed_id_ical_uid_key`; add
  `create unique index booking_conflict_open_or_kept_key on public.booking_conflict (booking_id,
ical_feed_id, ical_uid) where resolution is null or resolution = 'kept'`; inserts use
  `on conflict (booking_id, ical_feed_id, ical_uid) where resolution is null or resolution = 'kept'
do nothing`.
- **Cancel email at cancel time (item 4):** `cancel_booking_by_host` queues `guest_booking_cancelled`
  (`booking-cancelled-<booking_id>`) in the cancel transaction and tags its `refund_requested` event
  `reason: 'host_cancelled'`. `record_booking_refund` (same 4-argument signature) always queues
  `guest_booking_refunded` (`booking-refunded-<booking_id>`). The agent sends the cancel email
  without waiting for `refunded`, with "Your refund of <amount> is on its way."; the refund email
  gets a `host_cancelled` intro.
- **Own UIDs per unit (item 5):** `parse-feed.ts` stops dropping `@host-issebya` UIDs (they flow as
  normal events). `sync_blocked_dates` skips a UID only when `private.is_own_unit_export_uid(unit,
uid)` is true: format `booking-<uuid>@host-issebya` (the format of `apps/web/src/lib/ical-export.ts`)
  and a booking with that id belongs to the feed's unit. Other units' exports are imported.
- **Badge (item 6a):** one exported helper `hasOpenConflict` in `apps/web/src/lib/booking-lists.ts`:
  true when an iCal conflict has `resolved_at === null`, or a payment conflict event (has a `reason`)
  exists and the booking status is `confirmed`. Used by both the list and the detail loaders.
- **Re-send id (item 6b):** `payment.refund_resends integer not null default 0`.
  `public.claim_stale_refunds(batch_size)` is re-created (drop + create, now volatile) to lock the
  stale rows `for update skip locked`, increment `refund_resends` (which moves `updated_at`, so the
  next re-send is 10 minutes later instead of every minute) and return `(booking_id, resends)`. The
  sweeper sends `booking-refund-<booking_id>-resend-<resends>`.

## Steps to Reproduce

All on the local stack (`yarn supabase start`, `yarn supabase db reset`), in a pgTAP scratch file or
`psql` against port 54532 as `postgres`:

1. Item 1: create a hold for unit A 2030-03-15..17; `sync_blocked_dates` a feed with
   `{uid: x@airbnb.com, start: 2030-03-16, end: 2030-03-18}` (returns `conflicts = 0`); confirm the
   payment via `confirm_booking_from_sweeper`; observe zero `booking_conflict` rows; re-apply the same
   feed: still zero (only a byte change re-runs the step, and then it would alert late or never).
2. Item 2: create and confirm a booking 2030-06-07..09; later apply a feed with a block of exactly
   2030-06-07..09 (first seen after the booking): `echoes = 1`, `conflicts = 0`, although no export
   fetch ever happened.
3. Item 3: confirmed booking, apply a feed with an overlapping block (1 conflict); apply without it
   (conflict becomes `block_removed`); apply with it again: `conflicts = 0`, no new alert.
4. Item 4: `cancel_booking_by_host` as the owner; the outbox has no `guest_booking_cancelled` row
   until `record_booking_refund` runs.
5. Item 5: `parseFeed` on a feed with `booking-<other unit's booking id>@host-issebya`: `skipped.own`
   counts it and no event is returned.
6. Item 6: `bookingRefundEvent(id)` gives the same id for the first send and every re-send; a
   payment conflict event on a cancelled booking keeps `has_conflict: true` in `loadHostBookings`.

## Root Cause Analysis

- Item 1: the only caller of the conflict insert is the feed sync, and confirmation was assumed to be
  covered by a later sync. The sync step is skipped for unchanged bytes (`sync-decision.ts`), and
  holds are deliberately excluded, so a block imported during a hold is never compared with the
  confirmed booking. The M4.5 late-hold event was a separate stopgap that bypasses the echo rule and
  duplicates the later iCal alert.
- Item 2: "first seen after the booking was created" is necessary but not sufficient for an echo; the
  other platform can only echo what it has fetched. There is no record of export fetches.
- Item 3: the UNIQUE was written as "one alert per booking and event ever" instead of "one open alert".
- Item 4: the cancel email was coupled to the refund record to avoid two emails, making it depend on
  Stripe.
- Item 5: the filter keys on the platform suffix, not on the unit that exported the booking.
- Item 6: two independent conflict rules in `booking-lists.ts` and `booking-detail.ts`; the re-send
  shares the first send's Inngest idempotency id.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `.adw/project.md`: repo rules (new migrations only, no em-dash, yarn only).
- `docs/design/multi-tenant.md` (D5, D7): booking, iCal sync, echo and no-loop rules.
- `docs/conditional-docs.md`: index; entries for `supabase/app_docs/booking-conflict.md`,
  `ical-import-schema.md`, `booking-schema.md`, `apps/web/app_docs/unit-calendars.md`,
  `apps/web/app_docs/guest-booking.md` to update.
- `apps/guest-communication-agent/AGENTS.md`, `apps/web/AGENTS.md`: workspace rules (comments only for
  landmines; web: anon key only, `@/` imports).
- `supabase/migrations/20261218054936_booking_conflict_host_cancel.sql`: current `booking_conflict`,
  `record_booking_conflicts`, `sync_blocked_dates`, `booking_event_conflict_alert`,
  `cancel_booking_by_host`, `claim_stale_refunds` (read only; never edit).
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql`: current
  `private.confirm_booking_payment` (the late-hold event to remove).
- `supabase/migrations/20261218064328_booking_money_fixes.sql`: current `private.settle_late_payment`
  and `public.record_booking_refund(uuid, text, bigint, text)` and `outbox_booking_refund_email`.
- `supabase/migrations/20261218003505_booking_ical_export.sql`: current `public.ical_export(token)`.
- `supabase/migrations/20261210140106_tenant_core_schema.sql`: `property_unit_set_updated_at` trigger.
- `supabase/migrations/20261216194421_ical_import_sync.sql`: `blocked_date` (column grants,
  `first_seen_at`).
- `supabase/tests/booking_conflict.test.sql`: existing conflict tests (UNIQUE structure assertion,
  "re-added UID never alerts twice", own-export UID test, email choice of `record_booking_refund`,
  `claim_stale_refunds`) to update.
- `supabase/tests/booking_expiry.test.sql`, `supabase/tests/booking_payment.test.sql`,
  `supabase/tests/booking_money_fixes.test.sql`: may assert the late-hold conflict event; update.
- `supabase/tests/ical_export.test.sql`, `supabase/tests/sync_blocked_dates.test.sql`: export and
  own-UID assertions.
- `apps/guest-communication-agent/src/ical/parse-feed.ts`, `src/ical/ical-feed-sync.ts`: own-UID skip
  and the `own_ignored` log field.
- `apps/guest-communication-agent/src/bookings/events.ts`, `src/bookings/hold-sweeper.ts`,
  `src/bookings/booking-db.ts`: refund event id and the stale refund claim.
- `apps/guest-communication-agent/src/outbox/process-outbox.ts`, `src/outbox/emails.ts`,
  `src/outbox/outbox-db.ts`: cancel and refund emails.
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts`,
  `tests/ical/fixtures/own-export.ics`, `tests/ical/ical-feed-sync.unit.test.ts`,
  `tests/bookings/hold-sweeper.unit.test.ts`, `tests/outbox/process-outbox.unit.test.ts`,
  `tests/bookings/booking-conflict.integration.test.ts`: tests to update.
- `apps/web/src/lib/booking-lists.ts`, `apps/web/src/lib/booking-detail.ts` and their unit tests: the
  badge rule.
- `apps/web/src/lib/booking-refund-events.ts`: the web copy of the event id rule (first send only;
  update its LANDMINE comment).
- `apps/web/src/lib/ical-export.ts`, `apps/web/src/app/ical/[token]/route.ts`: the export route (no
  code change expected; confirm it never logs the token).
- `apps/web/dev-fixtures/ical/airbnb-sample.ics`,
  `apps/guest-communication-agent/tests/ical/fixtures/all-day.ics`: the only Airbnb-like fixtures.

### New Files

- `supabase/migrations/<timestamp>_booking_conflict_follow_ups.sql` (via
  `yarn supabase migration new booking_conflict_follow_ups`; its timestamp must sort after
  `20261218064328`).
- `supabase/tests/booking_conflict_follow_ups.test.sql` (pgTAP for items 1 to 4 and 6b).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Check the Airbnb fixture (before you start)

- Read `apps/web/dev-fixtures/ical/airbnb-sample.ics` and
  `apps/guest-communication-agent/tests/ical/fixtures/all-day.ics`. Both are hand-made samples, not a
  real Airbnb export, and neither has back-to-back ranges, so they cannot show whether Airbnb joins
  consecutive nights into one range. Record that in the PR body: "No real Airbnb export fixture in the
  repo; whether Airbnb joins back-to-back nights into one range (and whether a joined range should
  count as an echo) is for the owner to decide." Do not change the echo rule for joined ranges.

### 2. Create the migration and its header

- `yarn supabase migration new booking_conflict_follow_ups`.
- Header comment in the style of the previous migrations: numbered list of every change below, the
  issue (#210) and decisions (D5, D7), and the updated lock order (sync: feed `for no key update`, then
  unit, then blocked_date rows, then booking_conflict; confirm: unit, booking, payment, then
  booking_conflict with KEY SHARE on the feed and booking rows; export: unit row only).

### 3. Export fetch evidence (item 2)

- `alter table public.property_unit add column ical_export_last_fetched_at timestamptz null;` with a
  comment. Do not grant `update` on it to `authenticated` (check the existing column grants of
  `property_unit` and keep it out of any update grant list).
- Drop and re-create `property_unit_set_updated_at` as `before update on public.property_unit for each
row when (old.ical_export_last_fetched_at is not distinct from new.ical_export_last_fetched_at)
execute procedure extensions.moddatetime (updated_at);`.
- `alter table public.blocked_date add column export_fetched_at timestamptz null;` with a comment
  ("the unit's ical_export_last_fetched_at when this row was first stored; null: no export fetch
  before it was first seen"). Grant nothing new to `anon`/`authenticated` (follow the column grant
  pattern of `blocked_date`).
- Re-create `public.ical_export(token)` (same signature and result) as `language plpgsql volatile
security definer`: `update public.property_unit pu set ical_export_last_fetched_at = now() where
pu.ical_export_token = token` (null token: no update), then return the same query as before. Same
  grants (anon, authenticated). Update its comment (stamps the fetch time; no token is ever stored or
  logged).
- Confirm `apps/web/src/lib/ical-export.ts` `handleIcalExport` never logs the token; no route change.

### 4. Echo rule and own-UID helpers

- `private.blocked_date_is_echo(p_unit_id uuid, p_start date, p_end date, p_export_fetched_at
timestamptz) returns boolean` (sql, stable, security invoker, `set search_path = ''`): exists a
  booking of the unit with exactly those dates, `status = 'confirmed' or (status = 'hold' and
hold_expires_at > now())`, and `p_export_fetched_at > created_at` (false when null). Revoke from
  public, anon, authenticated; grant execute to service_role (the confirm path runs as the service
  role).
- `private.is_own_unit_export_uid(p_unit_id uuid, p_uid text) returns boolean`: `case when p_uid ~
'^booking-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@host-issebya$' then exists
(select 1 from public.booking k where k.id = substring(p_uid from 9 for 36)::uuid and
k.property_unit_id = p_unit_id) else false end` (the `case` guards the cast). Same grants.

### 5. Reopenable conflicts (item 3)

- `alter table public.booking_conflict drop constraint booking_conflict_booking_id_ical_feed_id_ical_uid_key;`
- `create unique index booking_conflict_open_or_kept_key on public.booking_conflict (booking_id,
ical_feed_id, ical_uid) where resolution is null or resolution = 'kept';` with a comment.
- Update the table comment (one open or kept conflict per booking and imported event; a block_removed
  conflict lets a returning block open a new one).

### 6. One conflict insert (items 1, 2, 3)

- `private.open_booking_conflicts(p_feed_id uuid, p_booking_id uuid) returns integer` (plpgsql,
  volatile, security invoker): the `found / logged / queued` CTE from
  `record_booking_conflicts`, generalised:
  - blocked_date `b` joined to `public.ical_feed f` (for `source`) and to confirmed bookings `k` of
    `b.property_unit_id` overlapping `'[)'`;
  - `(p_feed_id is null or b.ical_feed_id = p_feed_id) and (p_booking_id is null or k.id =
p_booking_id)`;
  - `not private.blocked_date_is_echo(b.property_unit_id, b.start_date, b.end_date, b.export_fetched_at)`;
  - `on conflict (booking_id, ical_feed_id, ical_uid) where resolution is null or resolution = 'kept'
do nothing`;
  - event `conflict {ical_feed_id, source, first_seen_at, booking_conflict_id}` and outbox
    `host_booking_conflict {booking_id, booking_conflict_id}` with dedupe key `booking-conflict-<id>`,
    exactly as today. Returns the inserted count.
  - Revoke from public, anon, authenticated; grant execute to service_role.
- `create or replace private.record_booking_conflicts(p_feed_id)` (same signature): keep the
  block_removed update; count echoes with `private.blocked_date_is_echo(...)`; `conflicts :=
private.open_booking_conflicts(p_feed_id, null)`. Update its comment.

### 7. sync_blocked_dates: feed lock, export stamp, own UIDs (items 1, 2, 5)

- `create or replace function public.sync_blocked_dates(...)` with the same arguments and result
  columns, starting from the body in `20261218054936`:
  - the feed lock becomes `for no key update` (comment: a confirm inserts booking_conflict under the
    unit lock and key-shares the feed row; FOR UPDATE here would deadlock with it);
  - read `v_fetched := pu.ical_export_last_fetched_at` in the unit-lock statement (`select ... into ...
for update`);
  - replace both suffix filters with `not private.is_own_unit_export_uid(v_feed.property_unit_id,
e.value ->> 'uid')` (in `v_uids` and in the insert), so a stored row of a same-unit UID is still
    deleted and another unit's UID is imported;
  - insert `export_fetched_at = v_fetched` on insert only (the `on conflict do update` never sets it);
  - keep everything else (health, degraded, failing outbox, conflict step) unchanged. Same grants;
    update the comment.

### 8. Confirm paths (item 1)

- `create or replace private.confirm_booking_payment(...)` (same signature) from the body in
  `20261218042318`: delete the `late_hold` `conflict {blocked_date_overlap}` insert; after the
  hold-to-confirmed update and the `paid` event, `perform private.open_booking_conflicts(null,
v_booking.id);`. Update its comment (no late_hold event; iCal conflicts are recorded at confirm).
- `create or replace private.settle_late_payment(...)` (same signature) from the body in
  `20261218064328`: in the reconfirmed branch call `perform private.open_booking_conflicts(null,
p_booking.id);` after the update (it finds nothing today because a reconfirm over a block refunds,
  but it keeps the rule "every move to confirmed checks conflicts"). Keep the `blocked_date_overlap`
  refund conflict (that is a refund, not a double booking).
- Re-state the comment of `private.booking_event_conflict_alert()` (drop "with or without late_hold";
  the LANDMINE now says the trigger never locks a feed row and the iCal conflicts of a confirm are
  recorded by `open_booking_conflicts`).

### 9. Cancel email at cancel time (item 4)

- `create or replace public.cancel_booking_by_host(booking_id, reason)` (same signature) from
  `20261218054936`: add `'reason', 'host_cancelled'` to the `refund_requested` event data; after the
  booking moves to cancelled, insert outbox `guest_booking_cancelled {booking_id}` with dedupe key
  `booking-cancelled-<booking_id>`, `on conflict on constraint outbox_dedupe_key_key do nothing`.
  The idempotent early return (already cancelled) queues nothing. Same grants; update comment.
- `create or replace public.record_booking_refund(uuid, text, bigint, text)` (same signature) from
  `20261218064328`: drop the host-cancel branch; always queue `guest_booking_refunded`
  (`booking-refunded-<booking_id>`). Update comment.

### 10. Stale refund re-send (item 6b)

- `alter table public.payment add column refund_resends integer not null default 0 check
(refund_resends >= 0);` with a comment.
- `drop function public.claim_stale_refunds(integer);` and re-create it returning `(booking_id uuid,
resends integer)`, `language sql volatile security invoker`: a CTE selects the same rows as today
  (`refund_pending`, `updated_at < now() - 10 minutes`, payment intent set, no `refund_failed`
  event), `order by updated_at limit <clamped>` `for update skip locked`; then `update public.payment
p set refund_resends = p.refund_resends + 1 from picked where p.id = picked.id returning p.booking_id,
p.refund_resends`. Same grants (service_role only); comment says the update moves `updated_at`, so a
  booking is re-sent at most every 10 minutes, and each re-send has a new id.

### 11. pgTAP tests (new file and updates)

- New `supabase/tests/booking_conflict_follow_ups.test.sql` (begin; plan; `tests.seed_two_tenants()`;
  rollback), modelled on `booking_conflict.test.sql` (reuse its `tests.sync_feed` helper pattern).
  Because `now()` is constant inside the test transaction, set `booking.created_at`,
  `blocked_date.export_fetched_at` and `property_unit.ical_export_last_fetched_at` explicitly where
  ordering matters (as postgres). Cases:
  - Item 1 on time: hold 2030-03-15..17 on unit A; sync a block 2030-03-16..18 (conflicts 0); confirm
    via `confirm_booking_from_sweeper` as service_role: exactly 1 `booking_conflict`, 1 iCal
    `conflict` event, 1 `host_booking_conflict` outbox row (`booking-conflict-<id>`); then sync the
    feed with an extra unrelated event (bytes changed): `conflicts = 0`, still 1 row and 1 outbox row.
  - Item 1 late: hold past `hold_expires_at` over a block, confirm: 1 `booking_conflict`, no
    `conflict` event with `late_hold`, exactly one `host_booking_conflict` outbox row.
  - Item 2 echo: confirmed booking with `created_at = now() - 2 hours`; unit export fetched at
    `now() - 1 hour` (call `public.ical_export(token)` as anon and assert the stamp is set, then set it
    back explicitly); sync a block of exactly the booking's dates: `echoes = 1`, `conflicts = 0`,
    `blocked_date.export_fetched_at` equals the stamp.
  - Item 2 not echo: same dates on another booking/unit with no fetch (null) and with a fetch before
    the booking was created: `conflicts = 1` each.
  - Item 2 trigger: `ical_export` does not move `property_unit.updated_at`; an ordinary unit update
    still does.
  - Item 3: block overlaps a confirmed booking (1 conflict); sync without it (`block_removed`); sync
    with it again: `conflicts = 1`, a second open row, a second outbox row; a kept conflict with the
    block still present never gets a second row; `booking_conflict_open_or_kept_key` is a unique
    partial index.
  - Item 4: `cancel_booking_by_host` queues `guest_booking_cancelled` with
    `booking-cancelled-<id>` in the cancel transaction and a `refund_requested` with reason
    `host_cancelled`; a repeated cancel queues nothing new; `record_booking_refund` then queues
    `guest_booking_refunded` (`booking-refunded-<id>`) and no second cancel row.
  - Item 5: a feed of unit A with `booking-<unit A booking id>@host-issebya` is not stored; a feed of
    unit A with `booking-<unit B booking id>@host-issebya` (same tenant, another unit) is stored; a
    malformed `x@host-issebya` UID is stored (not a booking id of this unit).
  - Item 6b: a refund_pending payment older than 10 minutes is returned with `resends = 1`; a second
    call right after returns nothing (updated_at moved); after setting `updated_at` back it returns
    `resends = 2`.
  - Isolation: tenant B's member cannot read the new columns' rows of tenant A (`booking_conflict`
    select as tenant B is empty), and anon cannot execute the new private functions.
- Update `supabase/tests/booking_conflict.test.sql`: the structure assertion (constraint to partial
  unique index), the "re-added UID never alerts twice" case (now reopens after block_removed), the
  own-export UID case (same unit skipped), the echo case (needs an export stamp), the
  `record_booking_refund` email choice (always refunded), `claim_stale_refunds` result shape. Adjust
  `plan(n)`.
- Grep `supabase/tests/` for `late_hold`, `booking_conflict_booking_id_ical_feed_id_ical_uid_key`,
  `@host-issebya`, `guest_booking_cancelled` and `claim_stale_refunds` and update every hit
  (`booking_expiry.test.sql`, `booking_money_fixes.test.sql`, `sync_blocked_dates.test.sql`,
  `ical_export.test.sql` as applicable).

### 12. Agent: own UIDs (item 5)

- `apps/guest-communication-agent/src/ical/parse-feed.ts`: remove the `OWN_EXPORT_UID_SUFFIX` skip and
  the `own` skip count (the database decides per unit). Remove the `own_ignored` field from the log in
  `src/ical/ical-feed-sync.ts` and the `own: 0` default. Remove `OWN_EXPORT_UID_SUFFIX` if nothing
  else uses it (knip).
- Update `tests/ical/parse-feed.unit.test.ts`: `own-export.ics` now returns the
  `booking-...@host-issebya` events as normal events (the malformed one stays invalid), and
  `NONE` loses `own`. Update `tests/ical/ical-feed-sync.unit.test.ts` log expectations.

### 13. Agent: emails (item 4)

- `src/outbox/process-outbox.ts`: `planRefundEmail` keeps the `paymentStatus !== "refunded"` skip for
  `guest_booking_refunded` only; `guest_booking_cancelled` sends whatever the payment status (skip
  only when the booking is gone or has no recipient).
- `src/outbox/emails.ts`: `guestBookingCancelledEmail` intro ends with "Your refund of <amount> is on
  its way." (no "has been refunded"), keeps the 5 to 10 days line; update its comment (sent at cancel
  time). `refundIntro` gets `case "host_cancelled": return \`Your host cancelled your stay at
  ${stay}.\`;`.
- Tests in `tests/outbox/process-outbox.unit.test.ts` (and the emails test if one exists): the cancel
  email is planned with `paymentStatus: "refund_pending"` and contains "is on its way" and not "has
  been refunded"; the refund email with reason `host_cancelled` has the host intro; the refunded email
  still skips while `refund_pending`.
- Update `tests/bookings/booking-conflict.integration.test.ts` if it expects the cancel email only
  after the refund.

### 14. Agent: re-send event id (item 6b)

- `src/bookings/events.ts`: `bookingRefundEvent(bookingId: string, resend?: number)` returns id
  `booking-refund-<bookingId>` without `resend`, `booking-refund-<bookingId>-resend-<resend>` with it.
  Update the LANDMINE comment (the first send's id rule is shared with the web; re-sends add
  `-resend-<n>`).
- `src/bookings/booking-db.ts`: `claimStaleRefundsRpc` returns `{ bookingId: string; resends: number
}[]`, dropping malformed rows.
- `src/bookings/hold-sweeper.ts`: `claimStaleRefunds: () => Promise<{bookingId; resends}[]>`; build
  `bookingRefundEvent(bookingId, resends)`; replace the "Same event id as the first request" comment.
- `tests/bookings/hold-sweeper.unit.test.ts`: a stale refund is re-sent with id
  `booking-refund-<id>-resend-1` (fails on the old code, which sends `booking-refund-<id>`).
- `apps/web/src/lib/booking-refund-events.ts`: comment only (re-sends add `-resend-<n>` in the agent).

### 15. Web: one conflict badge rule (item 6a)

- `apps/web/src/lib/booking-lists.ts`: export `hasOpenConflict(status: string, conflicts: unknown,
events: unknown): boolean` (open iCal conflict, or a conflict event with a string `reason` while
  `status === "confirmed"`). `parseHostBookings` uses the iCal half; `loadHostBookings` sets
  `has_conflict` per row from its own status and its conflict events (replace `paymentConflictIds`
  usage so a cancelled or expired booking's payment conflict no longer flags it).
- `apps/web/src/lib/booking-detail.ts`: `has_conflict` from the same helper with the booking's status,
  its conflicts and its events.
- Unit tests in `apps/web/src/lib/booking-lists.unit.test.ts` and `booking-detail.unit.test.ts`: a
  payment conflict on a cancelled booking shows no badge in both; on a confirmed booking it shows in
  both; an open iCal conflict shows in both.

### 16. Browser coverage

- The profile has no E2E suite. The review phase should open `/dashboard/bookings` and
  `/dashboard/bookings/<id>` (desktop 1280 wide) for a cancelled booking that had a payment conflict
  (no "Conflict" badge) and a confirmed booking with an open iCal conflict (badge shown on both
  pages). Everything else in this issue is database and agent work with no browser surface.

### 17. Documentation

- `supabase/app_docs/booking-conflict.md`: confirm-time detection, new echo rule (export fetch
  evidence), partial unique index and reopen, cancel email at cancel time, `refund_resends` and the
  re-send id, the feed `for no key update` lock.
- `supabase/app_docs/ical-import-schema.md`: per-unit own-UID skip (`is_own_unit_export_uid`),
  `blocked_date.export_fetched_at`.
- `supabase/app_docs/booking-schema.md`: no late-hold conflict event; `record_booking_refund` always
  queues `guest_booking_refunded`; `cancel_booking_by_host` queues `guest_booking_cancelled`.
- `apps/web/app_docs/unit-calendars.md`: the export stamps `ical_export_last_fetched_at` without
  moving `updated_at`.
- `docs/conditional-docs.md`: update the conditions of those entries (e.g. "When changing the echo
  rule or `ical_export_last_fetched_at`", "When changing `private.open_booking_conflicts` or the
  conflict check at confirm").
- No em-dash anywhere (`yarn check:em-dash`).

### 18. Run the Validation Commands

## Test Coverage

- pgTAP `supabase/tests/booking_conflict_follow_ups.test.sql`: on-time and late confirm over an
  existing block alert exactly once and a later feed change does not alert again (fails today: zero
  rows at confirm, late path alerts through `late_hold`); an exact-dates block is an echo only with an
  export fetch between booking creation and first sight (fails today: always an echo); a
  `block_removed` conflict reopens (fails today: UNIQUE); the cancel queues `guest_booking_cancelled`
  at cancel time (fails today: only at refund); a sibling unit's own-export UID is imported (fails
  today: dropped); `claim_stale_refunds` returns increasing `resends`.
- Vitest unit (agent): `parse-feed.unit.test.ts` (own UIDs no longer dropped),
  `hold-sweeper.unit.test.ts` (re-send id `-resend-<n>`), `process-outbox.unit.test.ts` (cancel email
  sent while `refund_pending`, wording).
- Vitest unit (web): `booking-lists.unit.test.ts` and `booking-detail.unit.test.ts` (one badge rule:
  payment conflict on a cancelled booking shows no badge).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the changed RPC result shapes and helpers.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, `@/` imports in web.
- `yarn prettier --check .` - format, including the spec and SQL-adjacent docs.
- `yarn knip` - dead code (a removed `OWN_EXPORT_UID_SUFFIX` or `paymentConflictIds` leaves nothing behind).
- `yarn check:em-dash` - no em-dash in any tracked file.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests (and integration tests against the running local stack).
- `yarn turbo run build` - unfiltered build (the change touches `supabase/` and two apps).
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including `booking_conflict_follow_ups.test.sql` (run it once before the migration is written to see the new cases fail, then after).

## Notes

- New migration only; the applied `20261218054936` and `20261218064328` are read, never edited.
- The echo rule now needs evidence. Blocks stored before this migration have
  `export_fetched_at = null`, so an existing echo of a confirmed booking will alert once at the
  feed's next applied sync. There is no hosted project yet, so no backfill; mention it in the PR.
- The export stamp is written before the response body is built; a failure after the database call
  would leave a stamp for a calendar that was not delivered. That can only turn a real conflict into
  an echo if the other side had fetched successfully anyway in the same window; accepted and noted.
- Why `export_fetched_at` is captured on the block row: `ical_export_last_fetched_at` keeps moving
  forward, so evaluating "fetched before first seen" later (at confirm time) with only the last value
  would turn every echo into an alert. The value at first insert is the last fetch before
  `first_seen_at`, which is exactly the evidence the rule needs.
- Lock change: `sync_blocked_dates` moves from `for update` to `for no key update` on `ical_feed`.
  `claim_due_ical_feeds` keeps `for update skip locked` (it never locks a unit, so a confirm only
  waits for it). A feed delete still takes `for update`, but it never locks the unit row, so no cycle.
- Airbnb fixture: only synthetic Airbnb-style fixtures exist (`apps/web/dev-fixtures/ical/airbnb-sample.ics`,
  `apps/guest-communication-agent/tests/ical/fixtures/all-day.ics`), with no back-to-back ranges;
  whether Airbnb joins adjacent nights cannot be checked from the repo. Say so in the PR; the owner
  decides whether a joined range counts as an echo.
- A host-cancelled booking without a payment row gets no cancel email (`outbox_booking_refund_email`
  joins the payment); confirmed bookings always have one, so this is left as is.
- No new dependency. Stripe test mode only.
- Commit scopes: `db` for `supabase/`, `guest-communication-agent`, `web`; this change spans several
  workspaces, so commits without a scope are fine.
