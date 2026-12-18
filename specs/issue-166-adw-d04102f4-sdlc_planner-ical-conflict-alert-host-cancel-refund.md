# Feature: iCal conflict alert and host cancel with a full refund (M4.7)

## Metadata

issue_number: `166`
adw_id: `d04102f4`
issue_json: `{"number":166,"title":"M4.7 iCal conflict alert and host cancel with a full refund"}` (full body in GitHub issue #166; every requirement below is taken from it, including the two owner review additions of 2026-12-18)

## Feature Description

iCal cannot make double bookings impossible, only rare, detected and alerted (design doc section 1
and D7). This slice, the last of M4, adds:

1. **Conflict detection inside the iCal sync.** After `sync_blocked_dates` applies a feed, in the
   same transaction, `private.record_booking_conflicts(feed_id)` records a `booking_conflict` for
   every imported block of that feed that overlaps (`'[)'`) a `confirmed` booking of the same unit,
   once per booking and imported event (UNIQUE), writes a `booking_event` `conflict` and queues one
   `host_booking_conflict` email to every member. When the block disappears (or no longer
   overlaps) in a later sync, open conflicts of that feed and UID become `block_removed`.
2. **Echo suppression** (owner review of PR #192). Events whose UID ends in `@host-issebya` (our
   own export, linked back) are never imported. An imported block whose dates exactly equal a
   confirmed booking or a live hold of the same unit and that was first seen after that booking
   was created is an echo of our own export, not a conflict: no alert, counted as `echo=<n>` in
   the sync log line.
3. **Payment conflicts reach the host** (owner review of PR #201). The `booking_event` `conflict`
   rows M4.5 writes (`payment_mismatch`, late payment reasons, and
   `blocked_date_overlap` with `late_hold: true`) also queue a `host_booking_conflict` email and
   show on the host's booking pages.
4. **Host cancel with a full refund.** `public.cancel_booking_by_host(booking_id, reason)` cancels a
   confirmed, not transferred booking, moves its `paid` payment to `refund_pending` with a
   `refund_requested` event in the same transaction, resolves its open conflicts as
   `cancelled_and_refunded`, and is idempotent. The web server action then sends
   `booking/refund.requested`; the existing `booking-refund` job refunds through Stripe, and
   `record_booking_refund` queues `guest_booking_cancelled` (not `guest_booking_refunded`) for a
   host cancellation. A sweeper step re-sends the refund event for payments `refund_pending` for
   more than 10 minutes.
5. **Keep the booking.** `public.keep_booking_despite_conflict(conflict_id)` marks a conflict
   `kept` (the host cancels on the other platform).
6. **Host booking page** `/dashboard/bookings/<booking_id>`: booking, event history, open
   conflicts and payment conflict notices, with "Cancel and refund <guest>" and "Keep this booking
   (I will cancel on <source>)".

## User Story

As a host who lists a unit on Airbnb, Booking.com or VRBO and on host-issebya
I want to be told at once when another platform's calendar now blocks nights one of my guests
already booked and paid here, and to cancel that guest's booking with a full refund or keep it
So that no guest arrives to an occupied unit, and I can resolve a double booking from one page.

## Problem Statement

- A new imported block over a confirmed booking is silent today; the guest arrives to an occupied
  unit.
- Platforms import our export and echo it back with their own UID, and a host can link our export
  into the same unit; without suppression every booking would raise a false alert.
- M4.5 records payment conflicts as `booking_event` rows that nobody is told about.
- Hosts cannot cancel a booking and refund the guest from our system.

## Solution Statement

One new migration adds `public.booking_conflict` (RLS, member select only, no direct writes),
extends `outbox_kind_check` with `host_booking_conflict` and `guest_booking_cancelled`, adds
`private.record_booking_conflicts(feed_id)` and calls it at the end of `sync_blocked_dates`
(recreated: same arguments, two more result columns `conflicts` and `echoes`; own-export UIDs
filtered), adds an `AFTER INSERT` trigger on `booking_event` for payment conflicts, adds
`public.cancel_booking_by_host`, `public.keep_booking_despite_conflict`,
`public.claim_stale_refunds` and `public.outbox_booking_conflict_email`, and replaces
`public.record_booking_refund` to choose the cancellation email. The agent app learns the two
email kinds, the own-UID skip in the parser, the conflict and echo counts in the sync log line,
and a refund re-send step in `booking-hold-sweeper`. The web app gets the booking detail page,
two server actions and a sender for `booking/refund.requested`. All writes stay in security
definer functions (members) or the service role (agent); `apps/web` never uses the service role
key.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `.adw/project.md` - repo conventions, protected actions, test commands.
- `docs/design/multi-tenant.md` - D5 (refund as compensation, append-only events), D7 (conflict
  check after each sync, `booking_conflict`, `first_seen_at` vs `created_at`), section 7 (isolation
  tests), UNIQUE table. Update D5 and D7.
- `docs/conditional-docs.md` - index; append entries.
- `supabase/app_docs/booking-schema.md`, `supabase/app_docs/ical-import-schema.md`,
  `supabase/app_docs/tenant-core-schema.md` - booking, payment, booking_event, lock order, RLS and
  isolation test conventions. Update `ical-import-schema.md` and `booking-schema.md`.
- `supabase/migrations/20261218020029_booking_hold_checkout.sql` (section 11) - the current
  `sync_blocked_dates` body (feed lock, then unit lock) to copy into the new migration.
- `supabase/migrations/20261217194309_ical_feed_degraded.sql` - degraded feed handling that must be
  kept verbatim in the recreated `sync_blocked_dates`.
- `supabase/migrations/20261218003505_booking_ical_export.sql` - `booking`, `booking_event`
  (types incl. `conflict`, `cancelled`, `refund_requested`), status move trigger
  (`confirmed -> cancelled` allowed), `unit_busy_rows`, `ical_export` (cancelled bookings drop out).
- `supabase/migrations/20261218025442_booking_payment_confirm.sql` - `outbox_booking_email`,
  `booking_guest_names`, service role usage on `private`.
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql` - `record_booking_refund`
  (to replace), `pending_booking_refund`, `claim_unsettled_bookings`, conflict events written by
  `private.confirm_booking_payment`, `private.settle_late_payment`, `private.apply_booking_payment`,
  lock order (unit, booking, payment).
- `supabase/migrations/20261218045805_booking_transfers.sql` - `transfer_status`,
  `claim_due_transfers` (`for update of k skip locked`), latest `outbox_kind_check`.
- `supabase/tests/00000-test-helpers.sql`, `supabase/tests/booking_transfer.test.sql`,
  `supabase/tests/booking_expiry.test.sql`, `supabase/tests/sync_blocked_dates.test.sql`,
  `supabase/tests/booking_transfer_concurrent.test.sql`, `supabase/tests/rls_enabled.test.sql`,
  `supabase/tests/host_b_isolation.test.sql` - fixture and dblink patterns to copy.
- `supabase/tests/ical_feed_degraded.test.sql`, `supabase/tests/ical_sync_jobs.test.sql`,
  `supabase/tests/outbox.test.sql` - call `sync_blocked_dates` / check outbox kinds; must keep
  passing with the new result columns.
- `apps/guest-communication-agent/AGENTS.md` - comments and step conventions.
- `apps/guest-communication-agent/src/ical/ical-db.ts` (`syncBlockedDates`),
  `src/ical/ical-feed-sync.ts` (log line), `src/ical/parse-feed.ts` (`SkipCounts`, UID handling).
- `apps/guest-communication-agent/src/bookings/booking-refund.ts`, `src/bookings/events.ts`
  (`bookingRefundEvent`, id `booking-refund-<booking_id>`), `src/bookings/hold-sweeper.ts`,
  `src/bookings/booking-db.ts`.
- `apps/guest-communication-agent/src/outbox/process-outbox.ts`, `src/outbox/emails.ts`,
  `src/outbox/outbox-db.ts` - the per-kind switch, email builders and context loaders.
- `apps/guest-communication-agent/tests/ical/*`, `tests/bookings/*`, `tests/outbox/*` - unit and
  integration tests to extend.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`,
  `app_docs/outbox-email-notifications.md`, `app_docs/booking-hold-expiry-refund.md`,
  `app_docs/booking-transfers.md` - docs to read and update.
- `apps/web/AGENTS.md` - server action, `failOnDbError`, `isUuid`, `@/` import and routes rules.
- `apps/web/src/app/dashboard/bookings/page.tsx` and `page.unit.test.ts` - the list to link from.
- `apps/web/src/lib/booking-lists.ts` - host booking row parsing and loaders to extend.
- `apps/web/src/lib/booking-events.ts` - the Inngest sender pattern (built at call time).
- `apps/web/src/lib/db-errors.ts` - error mapping by code and message.
- `apps/web/src/lib/routes.ts` - `bookingsPath`; add the detail path builder.
- `apps/web/src/app/dashboard/units/actions.ts` and `actions.unit.test.ts` - server action and
  its unit test pattern (`@/testing/fake-supabase`).
- `apps/web/src/app/dev/ical/[file]/route.ts`, `apps/web/dev-fixtures/ical/README.md` - the dev
  fixture route used by the manual acceptance check.
- `apps/web/app_docs/guest-booking.md`, `apps/web/app_docs/unit-calendars.md` - docs.

### New Files

- `supabase/migrations/<timestamp>_booking_conflict_host_cancel.sql` (created with
  `yarn supabase migration new booking_conflict_host_cancel`; must sort after
  `20261218045805_booking_transfers.sql`).
- `supabase/tests/booking_conflict.test.sql` - detection, echo, own UID, block_removed, outbox
  once, payment conflict alerts, cancel, keep, refund email choice, refund re-send claim,
  isolation.
- `supabase/tests/booking_conflict_concurrent.test.sql` - dblink race of cancel against the
  transfer claim.
- `apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx` - host booking detail page.
- `apps/web/src/app/dashboard/bookings/[bookingId]/actions.ts` - `cancelBookingAction`,
  `keepBookingAction`.
- `apps/web/src/app/dashboard/bookings/[bookingId]/booking-actions.tsx` - the two forms (client
  component with `useActionState`, like the existing dashboard forms).
- `apps/web/src/app/dashboard/bookings/[bookingId]/page.unit.test.ts`
- `apps/web/src/app/dashboard/bookings/[bookingId]/actions.unit.test.ts`
- `apps/web/src/lib/booking-detail.ts` and `booking-detail.unit.test.ts` - loader, parsers,
  event and conflict texts, cancel error mapping.
- `apps/web/src/lib/booking-refund-events.ts` and `booking-refund-events.unit.test.ts` - sender of
  `booking/refund.requested`.
- `apps/guest-communication-agent/tests/bookings/booking-conflict.integration.test.ts` - local
  stack: fixture feed apply over a confirmed booking, cancel, mocked Stripe refund, outbox rows.
- `apps/web/dev-fixtures/ical/conflict-sample.ics` - a fixture the manual check edits.
- `supabase/app_docs/booking-conflict.md` - feature doc for the database part (conflict table,
  functions, lock order).

## Implementation Plan

### Phase 1: Foundation

The migration: `booking_conflict` table with constraints, RLS, grants and the immutable
`tenant_id` trigger; outbox kinds; the refund re-send index; `private.record_booking_conflicts`;
`sync_blocked_dates` recreated; the payment conflict trigger; `cancel_booking_by_host`,
`keep_booking_despite_conflict`, `claim_stale_refunds`, `outbox_booking_conflict_email`;
`record_booking_refund` replaced. pgTAP tests next to it.

### Phase 2: Core Implementation

Agent: own-UID skip in the parser, sync result counts and log line, the two email kinds (context,
builder, switch), the refund re-send step in the sweeper, `booking-db.ts` wrappers. Web: loader,
page, actions, refund event sender, list links and conflict marker.

### Phase 3: Integration

Agent integration test on the local stack, docs, conditional-docs entries, design doc updates,
full validation including the database tests.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before writing

- Read `docs/design/multi-tenant.md` D5, D7 and section 7, `supabase/app_docs/booking-schema.md`,
  `supabase/app_docs/ical-import-schema.md`, both workspace `AGENTS.md` files and
  `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`.
- Confirm on this branch: `sync_blocked_dates` latest body is section 11 of
  `20261218020029_booking_hold_checkout.sql`; latest `outbox_kind_check` is in
  `20261218045805_booking_transfers.sql`; latest `record_booking_refund` is in
  `20261218042318_booking_hold_expiry_refund.sql`. Grep later migrations to be sure nothing replaced
  them since.

### 2. Create the migration file

- `yarn supabase migration new booking_conflict_host_cancel`. Header comment lists every numbered
  part and the lock order (below). No em-dash anywhere; plain `-` only.

### 3. Migration part 1: `public.booking_conflict`

- Columns exactly as the issue: `id uuid primary key default gen_random_uuid()`,
  `tenant_id uuid not null references public.tenant (id) on delete cascade`,
  `booking_id uuid not null`, `ical_feed_id uuid not null`, `ical_uid text not null`,
  `start_date date not null`, `end_date date not null`, `detected_at timestamptz not null default now()`,
  `resolved_at timestamptz null`, `resolution text null`.
- Constraints: `booking_conflict_booking_fkey foreign key (tenant_id, booking_id) references
public.booking (tenant_id, id) on delete cascade` (bookings are never deleted; cascade only for
  tenant offboarding, like `booking_event`); `booking_conflict_ical_feed_fkey foreign key
(tenant_id, ical_feed_id) references public.ical_feed (tenant_id, id) on delete cascade` (targets
  `ical_feed_tenant_id_id_key`); `booking_conflict_end_after_start check (end_date > start_date)`;
  `booking_conflict_resolution_check check (resolution in ('cancelled_and_refunded', 'kept',
'block_removed'))`; `booking_conflict_resolved_check check ((resolved_at is null) = (resolution
is null))`; `booking_conflict_booking_id_ical_feed_id_ical_uid_key unique (booking_id,
ical_feed_id, ical_uid)` (the exact name the issue uses in `on conflict on constraint`).
- Indexes: `booking_conflict_open_feed_idx on (ical_feed_id, ical_uid) where resolved_at is null`
  (block_removed step); `booking_conflict_tenant_booking_idx on (tenant_id, booking_id)` (page and
  FK).
- Trigger `booking_conflict_tenant_id_immutable before update of tenant_id ... execute function
private.prevent_tenant_id_change()`.
- A guard trigger `private.booking_conflict_resolve_once()`: before update, refuse (23514) any
  change of `booking_id`, `ical_feed_id`, `ical_uid`, `start_date`, `end_date`, `detected_at`, and
  any change of `resolution`/`resolved_at` once `resolved_at` was set (a resolution is final).
- RLS: `alter table ... enable row level security`; policy `booking_conflict_select_member for
select to authenticated using (tenant_id in (select private.member_tenant_ids()))`.
  `revoke all on table public.booking_conflict from anon, authenticated;` `grant select ... to
authenticated;` Service role keeps its defaults but `revoke delete, truncate ... from
service_role` (conflicts are history).
- Table and column comments (who writes, the UNIQUE, the resolutions).

### 4. Migration part 2: outbox kinds and index

- `alter table public.outbox drop constraint outbox_kind_check, add constraint outbox_kind_check
check (kind in ('host_new_question', 'guest_host_answer', 'host_quota_warning',
'host_ical_feed_failing', 'guest_booking_confirmed', 'host_new_booking',
'guest_booking_refunded', 'host_payout_blocked', 'host_booking_conflict',
'guest_booking_cancelled'))`.
- `create index payment_refund_pending_updated_idx on public.payment (updated_at) where status =
'refund_pending';` with a comment (the re-send claim).

### 5. Migration part 3: `private.record_booking_conflicts(feed_id uuid)`

- `returns table (conflicts integer, echoes integer)`, `language plpgsql`, `security invoker`,
  `set search_path = ''`. Called only from `sync_blocked_dates` (security definer, so it runs as
  the owner); `revoke all ... from public, anon, authenticated`. Every statement filters
  `ical_feed_id = feed_id`.
- Step a, resolve: `update public.booking_conflict c set resolved_at = now(), resolution =
'block_removed' where c.ical_feed_id = feed_id and c.resolved_at is null and not exists (select 1
from public.blocked_date b join public.booking k on k.id = c.booking_id where b.ical_feed_id =
feed_id and b.ical_uid = c.ical_uid and b.start_date < k.end_date and b.end_date >
k.start_date)`. This covers a deleted block and a block moved off the booking's nights. Rows of
  kept (unreadable) UIDs are not deleted by the sync, so their conflicts stay open.
- Step b, echoes: a `blocked_date` row `b` of this feed is an echo when `exists (select 1 from
public.booking e where e.property_unit_id = b.property_unit_id and e.start_date = b.start_date
and e.end_date = b.end_date and (e.status = 'confirmed' or (e.status = 'hold' and
e.hold_expires_at > now())) and b.first_seen_at >= e.created_at)`. Count the echo rows of this
  feed into `echoes` (every apply, so the log line shows the current number).
- Step c, insert: `with found as (insert into public.booking_conflict (tenant_id, booking_id,
ical_feed_id, ical_uid, start_date, end_date) select k.tenant_id, k.id, b.ical_feed_id,
b.ical_uid, b.start_date, b.end_date from public.blocked_date b join public.booking k on
k.property_unit_id = b.property_unit_id and k.status = 'confirmed' and b.start_date < k.end_date
and b.end_date > k.start_date where b.ical_feed_id = feed_id and not <echo> on conflict on
constraint booking_conflict_booking_id_ical_feed_id_ical_uid_key do nothing returning *)` then,
  for each inserted row, `booking_event` `conflict` with `data = {ical_feed_id, source,
first_seen_at, booking_conflict_id}` (`source` from `ical_feed`, `first_seen_at` from the block)
  and outbox `host_booking_conflict` with payload `{booking_id, booking_conflict_id}` and
  `dedupe_key = 'booking-conflict-' || id`, `on conflict on constraint outbox_dedupe_key_key do
nothing`. `conflicts` = inserted count.
- Holds are never conflicts (only `status = 'confirmed'` joins). Back-to-back (`b.end_date =
k.start_date` or `b.start_date = k.end_date`) is not an overlap.
- A conflict that was resolved (`kept`, `block_removed`) is never re-opened for the same booking,
  feed and UID: the UNIQUE makes the insert a no-op. Document this in the comment (a removed and
  re-added block with the same UID does not alert twice).

### 6. Migration part 4: recreate `public.sync_blocked_dates`

- `drop function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer);` then
  `create function` with the same arguments and `returns table (status text, upserted integer,
deleted integer, conflicts integer, echoes integer)`. Copy the body from section 11 of
  `20261218020029_booking_hold_checkout.sql` (feed lock, then unit lock, sync_version fence,
  degraded handling, failing-feed outbox) unchanged except:
  - `v_uids` and the insert skip own-export UIDs: `where not (e.value ->> 'uid' = any (v_keep))
and right(e.value ->> 'uid', 13) <> '@host-issebya'` (use `pg_catalog.right`; same filter in
    the `v_uids` array), so an own-export row left from before is deleted by the existing delete.
    Declare the suffix once as a constant in the function.
  - After the feed update and failing-feed outbox, `select * into v_found from
private.record_booking_conflicts(v_feed.id);` and return its two counts. The stale branch
    returns `0, 0`.
- Re-apply the same `revoke` / `grant execute ... to service_role` and a full comment (mention the
  own-UID skip, the conflict step and the new columns; issues list gains #166).
- Lock order note in the header: feed row, unit row, blocked_date rows, then booking rows only as
  FK key-share for the conflict insert; `cancel_booking_by_host` takes the unit row first, so a
  sync and a cancel of one unit run one after the other.

### 7. Migration part 5: payment conflict alerts

- `create function private.booking_event_conflict_alert() returns trigger` (`security definer`,
  `set search_path = ''`): when `new.type = 'conflict' and new.data ? 'reason'` (M4.5 events; the
  iCal conflict events have no `reason` and already queued their own alert) insert outbox
  `host_booking_conflict` with payload `{booking_id, booking_event_id: new.id}` and `dedupe_key =
'booking-conflict-event-' || new.id`, `on conflict ... do nothing`. Return `new`.
- `create trigger booking_event_conflict_alert after insert on public.booking_event for each row
when (new.type = 'conflict') execute function private.booking_event_conflict_alert();`
- No change to `private.confirm_booking_payment`, `private.settle_late_payment` or
  `private.apply_booking_payment`. LANDMINE note in the comment: the trigger must never lock a feed
  row (it runs under the unit, booking and payment locks of the confirm path, and
  `sync_blocked_dates` locks the feed before the unit), which is why a late-hold overlap gets an
  event-based alert here and its `booking_conflict` rows only at the feed's next applied sync.

### 8. Migration part 6: `public.cancel_booking_by_host(booking_id uuid, reason text)`

- `returns table (booking_id uuid, payment_id uuid)`, `security definer`, `set search_path = ''`,
  `#variable_conflict use_column`. `grant execute ... to authenticated`; revoke from public and
  anon.
- 22004 when `booking_id` is null. `reason` is optional free text, trimmed, max 500 characters,
  stored in the `cancelled` event data (no guest text otherwise).
- Read the booking's unit and tenant; when the booking is unknown or `tenant_id not in (select
private.member_tenant_ids())` (owner or staff of that tenant) raise 42501 (unknown and foreign
  look the same). Then lock in the M4.5 order: `property_unit` row `for update`, `booking` row `for
update`, `payment` row `for update`.
- If `status = 'cancelled'`: return the same `(booking_id, payment_id)` without changes
  (idempotent second press).
- If `status <> 'confirmed'`: raise P0001 `booking_not_confirmed`.
- If `transfer_status not in ('none', 'skipped')`: raise P0001 `booking_transferred` (claimed or
  sent; a refund after a transfer needs a reversal, out of scope).
- `update public.booking set status = 'cancelled', cancelled_at = now()`.
- `booking_event` `cancelled` with `{by: 'host', user_id: auth.uid(), reason}`.
- `update public.payment set status = 'refund_pending' where booking_id = ... and status = 'paid'
returning id`; when found, `booking_event` `refund_requested` with `{payment_intent_id,
amount_cents, currency, by: 'host'}` (same shape as M4.5 plus `by`). This keeps
  `claim_unsettled_bookings` (which reads `paid`) from also refunding it.
- `update public.booking_conflict set resolved_at = now(), resolution = 'cancelled_and_refunded'
where booking_id = ... and resolved_at is null`.
- Return `(booking_id, payment_id)` (payment id null only when the booking has no paid payment).
- Comment: roles, errors, idempotency, lock order, that the nights free at once (cancelled is not
  in `unit_busy_rows` nor in `ical_export`).

### 9. Migration part 7: `public.keep_booking_despite_conflict(conflict_id uuid)`

- `returns boolean`, `security definer`, granted to authenticated. 22004 on null; 42501 when the
  conflict is unknown or not of the caller's tenants. Lock the conflict row; if already resolved
  return false (no change); else set `resolution = 'kept', resolved_at = now()` and return true.
  No booking change, no event (the event log is for the booking's money and status).

### 10. Migration part 8: refund email choice and re-send claim

- `create or replace function public.record_booking_refund(payment_id uuid, refund_id text)` with
  the same body as M4.5 except the outbox insert: when `exists (select 1 from public.booking_event
e where e.booking_id = v_payment.booking_id and e.type = 'cancelled' and e.data ->> 'by' =
'host')` queue `guest_booking_cancelled` with `dedupe_key = 'booking-cancelled-' || booking_id`,
  else `guest_booking_refunded` as today. Update the comment.
- `public.claim_stale_refunds(batch_size integer default 50)` `returns table (booking_id uuid)`,
  `security invoker`, service role only: bookings whose payment is `refund_pending` with
  `p.updated_at < now() - interval '10 minutes'` and no `booking_event` `payment_failed` with
  `data ->> 'reason' = 'refund_failed'` (those need a manual refund), oldest first, batch clamped
  to 1..200. Reads only, locks nothing.
- `public.outbox_booking_conflict_email(booking_id uuid, booking_conflict_id uuid default null,
booking_event_id bigint default null)` (`security definer`, service role only, never a feed URL
  or Stripe id): returns `booking_status`, `conflict_open boolean` (conflict row unresolved, or
  true for an event alert while the booking is not cancelled), `source text` (ical_feed.source or
  null), `block_start date`, `block_end date`, `reason text` (event `data ->> 'reason'`),
  `late_hold boolean`. The worker combines it with `outbox_booking_email` (reused, as the issue
  asks) for recipients, guest name, unit and dates.

### 11. pgTAP `supabase/tests/booking_conflict.test.sql`

- Fixture with the helpers in `00000-test-helpers.sql` (two tenants, owner and staff of A, owner
  of B, a guest user, a unit with two feeds, confirmed bookings created through direct inserts as
  `postgres` like `booking_transfer.test.sql`, with a paid payment).
- Detection: apply feed 1 with an event over booking 1 (partial overlap) via `sync_blocked_dates`
  as `service_role`: one `booking_conflict`, one `booking_event` `conflict` with `ical_feed_id`,
  `source`, `first_seen_at`, one outbox `host_booking_conflict` with key
  `booking-conflict-<id>`, result `conflicts = 1`.
- Re-apply the same events (bump `expected_version`): still one conflict, one event, one outbox
  row, `conflicts = 0`.
- Back-to-back block (ends on check-in day, starts on check-out day): no conflict.
- A hold (live) overlapped: no conflict.
- Echo: a foreign UID with exactly the confirmed booking's dates, first seen after the booking was
  created: no conflict, no outbox, `echoes = 1`. Same exact dates but `first_seen_at` before
  `created_at` (set by an update as postgres): a conflict.
- Own export: events `booking-<id>@host-issebya` with the booking's dates: no `blocked_date` row,
  no conflict; an existing own-UID row inserted as postgres is deleted by the next apply.
- Real overlap with different dates (and a foreign UID): conflict.
- Other feeds untouched: feed 2's open conflict stays open when feed 1 applies without that UID.
- `block_removed`: re-apply feed 1 without the UID: the conflict has `resolution =
'block_removed'` and `resolved_at`; a later re-add of the same UID does not insert a second
  conflict or outbox row (UNIQUE).
- UNIQUE pinned: `throws_ok` a duplicate direct insert as postgres with 23505 and the constraint
  name `booking_conflict_booking_id_ical_feed_id_ical_uid_key`.
- Payment conflicts: inserting a `booking_event` `conflict {reason: payment_mismatch}` queues one
  `host_booking_conflict` with key `booking-conflict-event-<id>`; an iCal conflict event (no
  reason) queues none from the trigger.
- `cancel_booking_by_host`: as staff of A: returns booking and payment ids; booking `cancelled`
  with `cancelled_at`; payment `refund_pending`; events `cancelled {by: host}` and
  `refund_requested`; open conflict `cancelled_and_refunded`; `private.unit_busy_rows` no longer
  returns the nights; `ical_export(token)` no longer lists it. A second call returns the same ids,
  adds no event. Owner of B, the guest and a stranger (no tenant): 42501. anon: no execute
  (42501). A booking with `transfer_status = 'pending'` or `'transferred'` (set as postgres with
  valid columns): P0001 `booking_transferred`, nothing changes. A hold: P0001
  `booking_not_confirmed`.
- Cancel plus the sweeper: after the cancel, `claim_unsettled_bookings(200)` does not return the
  booking; `claim_stale_refunds(200)` returns it once its payment `updated_at` is set 11 minutes
  back (as postgres), not before; exactly one `refund_requested` event exists.
- `record_booking_refund` on the host-cancelled payment queues `guest_booking_cancelled` with key
  `booking-cancelled-<booking_id>` and no `guest_booking_refunded`; on a late-payment refund it
  still queues `guest_booking_refunded`. A second call: `already_refunded`, no new outbox row.
- `keep_booking_despite_conflict`: member true then false; other tenant 42501; resolution final
  (a direct update of `resolution` as postgres after resolve raises 23514).
- Isolation: owner of B selects no `booking_conflict` of A; staff of A sees A's; anon sees none;
  `authenticated` cannot insert, update or delete (42501); RLS enabled
  (`tests.rls_enabled`-style check) and `tenant_id` immutable (23514 or the helper's code).
- Add `booking_conflict` to `supabase/tests/rls_enabled.test.sql` (`has_table`, RLS on) and to the
  cross-tenant list in `host_b_isolation.test.sql` if it enumerates tables; bump their `plan()`.

### 12. pgTAP `supabase/tests/booking_conflict_concurrent.test.sql`

- Copy the dblink setup of `booking_transfer_concurrent.test.sql` (committed fixture through a
  `setup` connection, cleanup at start and end, own fixed ids, e.g. `...0000000000cc`).
- Case 1, claim first: session `a` (dblink) begins, runs `claim_due_transfers(10, tenant)` as
  `service_role` for a booking past check-out and keeps the transaction open; session `b` (dblink,
  authenticated as the owner through `set local role authenticated` and `request.jwt.claims`) sends
  `cancel_booking_by_host` asynchronously (`dblink_send_query`); `a` commits; `b` gets P0001
  `booking_transferred` (it waited on the booking lock and re-read `pending`). Booking stays
  confirmed, transfer pending.
- Case 2, cancel first: `b` cancels in an open transaction; `a`'s claim returns no row for it
  (skip locked); `b` commits; a new claim returns nothing (cancelled is not due). Booking cancelled,
  transfer `none`.
- Assert exactly one winner in each case.

### 13. Run the database tests

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix every existing
  test that reads `sync_blocked_dates` columns positionally or counts outbox kinds.

### 14. Agent: parser and sync

- `src/ical/parse-feed.ts`: add `own` to `SkipCounts`; an event whose UID ends in
  `@host-issebya` (constant `OWN_EXPORT_UID_SUFFIX`, exported, with a comment pointing at
  `apps/web/src/lib/ical-export.ts` which writes it) is skipped and counted, never in `events` or
  `invalidUids`.
- `src/ical/ical-db.ts`: `syncBlockedDates` returns `{ status: "applied" | "stale" | "gone",
conflicts: number, echoes: number }`.
- `src/ical/ical-feed-sync.ts`: carry the counts out of the apply step (numbers only) and append
  `own_ignored=<n> conflicts=<n> echo=<n>` to the existing log line. Never the URL.
- Tests: `tests/ical/parse-feed.unit.test.ts` (own UID skipped and counted, a foreign UID with the
  same dates kept), `tests/ical/ical-feed-sync.unit.test.ts` (log line has `conflicts=1 echo=2`
  from a fake `syncBlockedDates`), new fixture `tests/ical/fixtures/own-export.ics`.

### 15. Agent: emails

- `src/outbox/outbox-db.ts`: `bookingConflictEmailContext(payload)` calls
  `outbox_booking_conflict_email` and `outbox_booking_email`; `null` when the booking is gone.
- `src/outbox/emails.ts`:
  - `hostBookingConflictEmail(ctx, webAppUrl)` to every member (`host_recipients`). iCal variant:
    subject "Possible double booking at <unit>", body "Possible double booking: <Source label> now
    shows <block dates> on <unit>, which overlaps a booking made here by <guest name> for <booking
    dates>. Open the booking to resolve it." plus `<webAppUrl>/dashboard/bookings/<booking_id>`.
    Payment variants by reason: `payment_mismatch` ("A payment for <guest>'s booking at <unit>,
    <dates> did not match the booking. It is being refunded in full."), `booking_cancelled`,
    `nights_taken`, `blocked_date_overlap` without `late_hold` ("<guest> paid after the hold ended
    and the nights were no longer free. The payment is being refunded in full."), and
    `blocked_date_overlap` with `late_hold` ("Possible double booking: <guest> paid for <dates> on
    <unit> after the hold ran out, and another calendar now blocks some of these nights. Open the
    booking to resolve it."). Same link.
  - `guestBookingCancelledEmail(ctx, webAppUrl)`: "Your host had to cancel your stay at <unit>,
    <dates>. Your payment of <total> has been refunded in full." Total through the existing price
    formatter from integer cents.
- `src/outbox/process-outbox.ts`: cases `host_booking_conflict` (skip when the conflict is no
  longer open or the booking is cancelled: `markSkipped`, like the payout email skips a stale
  one) and `guest_booking_cancelled` (send only when the payment is `refunded`, from
  `outbox_booking_refund_email.payment_status`, as `guest_booking_refunded` does; skip without a
  guest email).
- Tests: `tests/outbox/emails.unit.test.ts` (both emails, every reason text, link, no Stripe id or
  feed URL), `tests/outbox/process-outbox.unit.test.ts` (dispatch and skip rules),
  `tests/outbox/outbox-db.unit.test.ts` (context parsing).

### 16. Agent: refund re-send in the sweeper

- `src/bookings/booking-db.ts`: `claimStaleRefundsRpc(client, batchSize)` returning booking ids.
- `src/bookings/hold-sweeper.ts`: `sweepHolds` gets a `claimStaleRefunds` dependency; its ids are
  added to `refunds` as `bookingRefundEvent(id)` (same id `booking-refund-<booking_id>`, so Inngest
  drops a duplicate), deduplicated with the refunds the sweep already produced; the log counts
  `refund_resent`. Wire `step.run("claim-stale-refunds", ...)`.
- `booking-refund.ts` is unchanged (it already lists refunds before creating one, uses
  `booking-refund-<payment_id>` as the Stripe idempotency key and records with
  `record_booking_refund`). Stripe stays behind `agentStripe()` (test-key guard).
- Tests: `tests/bookings/hold-sweeper.unit.test.ts` (stale refund ids are re-sent once, not twice
  when also `refund_required`), `tests/bookings/booking-refund.unit.test.ts` (list before create,
  key `booking-refund-<payment_id>`, record called with the refund id; a live existing refund is
  reused) if not already covered.

### 17. Agent integration test

- `tests/bookings/booking-conflict.integration.test.ts` (skips through the local stack probe like
  `booking-transfers.integration.test.ts`; fixture tenant, cleanup): parse
  `tests/ical/fixtures/booking-like.ics`-style fixture content with an event over a confirmed
  booking, apply through `syncBlockedDates` (service role): one conflict and one outbox row; apply
  again: none more; apply without the event: `block_removed`. Then cancel the booking through
  `cancel_booking_by_host` as the owner (user session), run `refundBooking` with a fake
  `RefundStripe` (no real Stripe call) and the real `pending_booking_refund` /
  `record_booking_refund`: payment `refunded`, exactly one `guest_booking_cancelled` outbox row.

### 18. Web: refund event sender

- `src/lib/booking-refund-events.ts`: `BOOKING_REFUND_EVENT = "booking/refund.requested"`,
  `bookingRefundEvent(bookingId)` with id `booking-refund-<booking_id>` and data `{ booking_id }`,
  `sendBookingRefundEvent(event)` building `new Inngest({ id: "host-issebya-web" })` at call time
  (as `booking-events.ts`). LANDMINE comment pairing it with
  `apps/guest-communication-agent/src/bookings/events.ts`, and the reverse comment there.
- Unit test: name, id and data shape.

### 19. Web: loader and texts

- `src/lib/booking-detail.ts` (no `next/*` import):
  - `loadHostBooking(supabase, bookingId)`: `booking` select by id (RLS decides; no tenant filter)
    with unit name and payment status and the transfer columns; `booking_event` rows of the
    booking ordered by `created_at`; `booking_conflict` rows of the booking with
    `ical_feed!booking_conflict_ical_feed_fkey(source)` (never `url`); guest name through
    `booking_guest_names`. Returns `{ notFound: true }` when no booking row comes back.
  - `eventText(event)`: one line per type (hold_created, paid, conflict by reason or source,
    cancelled by host, refund_requested, refunded, transferred, expired, payment_failed).
  - `sourceLabel(source)`: Airbnb, Booking.com, VRBO, Other calendar (reuse `src/lib/ical-sources.ts`
    if it already has labels).
  - `canCancel(row)`: confirmed and `transfer_status in ("none", "skipped")`.
  - `cancelErrorText(error)`: P0001 `booking_transferred` -> "This booking was already paid out to
    you, so it cannot be cancelled here. Contact support."; P0001 `booking_not_confirmed` -> "Only
    a confirmed booking can be cancelled."; 42501 -> "You cannot cancel this booking."; otherwise
    `dbErrorText`.
- `src/lib/routes.ts`: `bookingPath(bookingId)` = `/dashboard/bookings/<id>`; use it in the list.
- Unit tests for each function.

### 20. Web: page and actions

- `src/app/dashboard/bookings/[bookingId]/page.tsx`: `bookingsEnabled()` else `notFound()`;
  `isUuid` else `notFound()`; no user -> redirect to login with `next`; not a member of any tenant
  -> `redirect(hostHomePath(0))`; loader failure -> `failOnDbError`; no row -> `notFound()` (a
  guest, a stranger or another tenant's member sees 404). Shows unit, dates, guests, total, status,
  payout text, guest name; "Open conflicts" with, per conflict, "<Source> shows <dates>" and two
  forms: "Cancel and refund <guest>" and "Keep this booking (I will cancel on <source>)"; payment
  conflict notices from `conflict` events with a `reason`; a "Cancel and refund <guest>" button for
  any `canCancel` booking without open conflicts too; for a transferred or pending transfer:
  "This booking was already paid out to you. To cancel it, contact support."; the event history.
  A cancelled booking with payment `refund_pending` shows "Cancelled. The refund is being
  processed."
- `actions.ts` (`"use server"`): `cancelBookingAction(prev, formData)` validates `booking_id`
  with `isUuid`, calls `rpc("cancel_booking_by_host", { booking_id, reason: "host_cancelled" })`
  as the user; on error returns `cancelErrorText` (auth errors through `failOnDbError`); on success
  with a `payment_id`, `await sendBookingRefundEvent(bookingRefundEvent(booking_id))` in a
  try/catch: failure returns "Cancelled. The refund is being retried." (logged with the booking id
  only); success returns "Cancelled. <guest> will get a full refund."; then `revalidatePath` of the
  detail and list pages. `keepBookingAction` validates `conflict_id` and `booking_id`, calls
  `keep_booking_despite_conflict`, returns "Kept. Cancel the other booking on <source>." Never
  sends a tenant id.
- `booking-actions.tsx`: client forms with `useActionState` and a pending state (reuse
  `form-message.tsx`).
- `src/app/dashboard/bookings/page.tsx`: the unit cell (or a new "Details" cell) links to
  `bookingPath(id)`; a "Conflict" badge when the booking has an open `booking_conflict` or a
  `conflict` event with a reason (extend `loadHostBookings` with
  `booking_conflict!booking_conflict_booking_fkey(resolved_at)` and a separate `booking_event`
  select of `type = 'conflict'` for the listed ids).
- Tests: `[bookingId]/page.unit.test.ts` (members only: no user redirects, non-member redirects,
  no row 404, bad id 404; renders the two choices for an open conflict; transferred text; payment
  conflict notice), `[bookingId]/actions.unit.test.ts` (cancel success text, second press same
  result, send failure text, transferred and forbidden texts, keep text, bad ids rejected without
  an rpc call), `bookings/page.unit.test.ts` (link and conflict badge).

### 21. Dev fixture for the manual check

- `apps/web/dev-fixtures/ical/conflict-sample.ics` (one event the developer edits) and a short
  section in `apps/web/dev-fixtures/ical/README.md` on testing a conflict.

### 22. Browser coverage

- E2E is `none` in the profile, and ADW does not start the web dev server, so there is no spec to
  add. The review phase checks from the diff, plan and test output. If a reviewer runs the app by
  hand: `/dashboard/bookings` (list links, Conflict badge) and `/dashboard/bookings/<booking_id>`
  of a confirmed booking with an open conflict, at desktop 1280x800 and mobile 390x844: the
  booking, the conflict with both buttons, then after "Cancel and refund" the status Cancelled and
  the message. No `e2e/*.md` journey: the behaviour is covered by pgTAP, unit and integration
  tests.

### 23. Documentation

- `supabase/app_docs/booking-conflict.md` (new): table, UNIQUE, resolutions, detection and echo
  rule, own-UID skip, payment conflict trigger, cancel and keep functions, refund email choice,
  re-send claim, lock order, tests.
- `supabase/app_docs/ical-import-schema.md`: the conflict step and own-UID skip inside
  `sync_blocked_dates`, the new result columns.
- `supabase/app_docs/booking-schema.md`: `cancel_booking_by_host`, `record_booking_refund` change.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: conflict detection, `echo=` and
  `own_ignored=` in the log line, testing with `/dev/ical/conflict-sample.ics`.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: `host_booking_conflict`
  and `guest_booking_cancelled`, their keys and skip rules.
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`: the re-send step.
- `apps/web/app_docs/guest-booking.md`: host cancel and refund, the detail page, messages.
- `docs/design/multi-tenant.md`: D7 (conflict check built, echo rule, resolutions
  `cancelled_and_refunded`, `kept`, `block_removed`) and D5 (host cancel is a full refund in M4,
  not after a transfer); add the `booking_conflict` UNIQUE to the UNIQUE table.
- `docs/conditional-docs.md`: entry for `supabase/app_docs/booking-conflict.md` under supabase and
  new conditions on the existing entries above.

### 24. Run the Validation Commands

- Run every command in `Validation Commands` below and fix every failure. `yarn check:em-dash`
  must pass.

## Testing Strategy

### Unit Tests

- Agent: parse-feed own-UID skip; feed sync log line counts; the two email builders and every
  reason text; process-outbox dispatch and skip rules; outbox-db context parsing; hold sweeper
  re-send of stale refunds; refund job list-before-create, key and record.
- Web: `booking-detail.ts` (event texts, `canCancel`, error texts, parsers); refund event shape;
  detail page access and rendering; both actions and their messages; list link and badge.

### Test Coverage

- `supabase/tests/booking_conflict.test.sql` (pgTAP): catches a silent overlap, a second alert on
  re-sync, an echo or own-export alert, a hold flagged, a back-to-back stay flagged, a missing
  `block_removed`, a cross-feed write, a missing payment conflict alert, a cancel by a stranger or
  another tenant, a non-idempotent cancel, a cancel of a transferred booking, nights not freed, a
  double refund via `claim_unsettled_bookings`, the wrong guest email kind, and missing isolation
  of the new table. Fails without the migration.
- `supabase/tests/booking_conflict_concurrent.test.sql` (pgTAP with dblink): catches a booking
  both cancelled-and-refunded and transferred under a real race.
- `apps/guest-communication-agent/tests/ical/*.unit.test.ts`, `tests/outbox/*.unit.test.ts`,
  `tests/bookings/hold-sweeper.unit.test.ts` (Vitest unit): catch a missing email kind, wrong
  texts, own-export events imported, a refund never re-sent.
- `apps/guest-communication-agent/tests/bookings/booking-conflict.integration.test.ts` (Vitest
  integration, local stack, mocked Stripe): the end-to-end chain sync -> conflict -> cancel ->
  refund -> `guest_booking_cancelled` across the real functions.
- `apps/web/src/app/dashboard/bookings/[bookingId]/*.unit.test.ts`, `src/lib/booking-detail.unit.test.ts`,
  `src/lib/booking-refund-events.unit.test.ts` (Vitest unit): members-only page, the two actions,
  their messages, the event id that the agent dedupes on.
- No paid eval run: the agent's prompt and tools do not change.

### Edge Cases

- Block ending on the booking's check-in day, or starting on its check-out day: not a conflict.
- Block exactly equal to a booking's dates but first seen before the booking was created: a
  conflict (not an echo).
- Echo of a live hold that later confirms: still an echo on later syncs.
- Two confirmed bookings overlapped by one long block: two conflicts, two alerts.
- The same block over the same booking from two feeds: two conflicts (different feed ids).
- Block removed then re-added with the same UID: no second alert (UNIQUE), conflict stays
  `block_removed`.
- Degraded feed with kept UIDs: their conflicts are not resolved.
- Stale apply (`sync_version` moved): no conflict step, counts 0.
- Own-export UIDs only in a feed: no rows; the feed looks empty and goes through the existing
  empty-feed hold.
- Cancel pressed twice, or by two members at once: one cancel, one `refund_requested`, same
  result.
- Cancel while the transfer claim runs: exactly one wins.
- Cancel of a booking whose transfer is `skipped` (zero payout): allowed.
- Inngest send fails after the cancel: page message, then the sweeper re-sends after 10 minutes.
- Refund failed for good (`payment_failed {reason: refund_failed}`): not re-sent; manual refund.
- Conflict alert queued, then the host cancels before the worker sends it: the alert is skipped.
- Unknown, foreign or malformed booking id on the page: 404.

## Acceptance Criteria

- Adding an event over a confirmed booking to a fixture `.ics` and pressing "Sync now" creates one
  `booking_conflict`, one `booking_event` `conflict` and one `host_booking_conflict` outbox row;
  syncing again adds nothing.
- Removing the event and syncing marks the conflict `block_removed`.
- An echo (foreign UID, exact dates, first seen after the booking) and our own export linked back
  raise no alert and create no blocked rows from our UIDs; the sync log shows `echo=<n>`.
- M4.5 payment conflict events queue a host alert and show on the booking pages.
- "Cancel and refund" cancels the booking, moves the payment to `refund_pending` in the same
  transaction, the refund job refunds once (Stripe test mode, mocked in tests), the guest gets one
  `guest_booking_cancelled` email, the nights are free and the booking leaves the export. A second
  press changes nothing.
- A member of another tenant, a guest or a stranger cannot cancel; a transferred or claimed
  booking cannot be cancelled here and the page says to contact support.
- "Keep this booking" marks the conflict `kept`.
- Every new table has RLS, explicit grants, the immutable `tenant_id` trigger and isolation tests;
  the UNIQUE exists in the database under the named constraint.
- Typecheck, lint, format, knip, unit tests, build, `yarn check:em-dash` and `yarn supabase test db`
  pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types in both apps.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules (absolute imports, security).
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the spec.
- `yarn knip` - no unused exports or files from the new modules.
- `yarn check:em-dash` - no U+2014 in tracked files (specs included).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests, and the integration tests when the local stack runs.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies every migration including the new one, from scratch, locally.
- `yarn supabase test db` - every pgTAP file, including `booking_conflict.test.sql` and `booking_conflict_concurrent.test.sql`.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - again after the reset so the integration tests run against the new schema.

## Notes

- Refund event id: the agent already uses `booking-refund-<booking_id>` (`bookingRefundEvent` in
  `apps/guest-communication-agent/src/bookings/events.ts`); the issue writes
  `booking-refund-<payment_id>`. There is one payment per booking (`payment_booking_id_key`), so
  the two are equivalent; this plan keeps the existing booking-id rule so the web action, the hold
  sweeper and the re-send all dedupe on one id. The Stripe idempotency key stays
  `booking-refund-<payment_id>` as the issue asks.
- The issue says the M4.5 confirm refuses a payment over a new block; per the owner review it now
  confirms with `conflict {reason: blocked_date_overlap, late_hold: true}`. This plan alerts on
  that event through the `booking_event` trigger; its `booking_conflict` rows appear at the feed's
  next applied sync (an unchanged feed, `mark_ical_unchanged`, does not run the step). Recording
  them inside the confirm path would make it take a feed lock after the unit lock, the reverse of
  `sync_blocked_dates`, so it is left out on purpose.
- `sync_blocked_dates` keeps its arguments but gains two result columns, so it is dropped and
  created (a return type change cannot use `create or replace`).
- Echo blocks still make nights busy after our booking is cancelled until the other platform
  re-syncs our export and drops them; excluding echoes from availability is a later change.
- Echo matching is exact dates only; a platform that merges adjacent bookings into one block will
  raise an alert for them.
- A payment whose refund failed for good is not re-sent by the sweeper; it needs a manual refund
  (existing M4.5 behaviour, `record_booking_refund_failure`).
- Guest-initiated cancellation, partial refunds by `cancellation_policy_type` and a refund after a
  transfer (transfer reversal) are out of scope.
- No new dependency.
- Commits: `feat(db): ...` for `supabase/`, `feat(guest-communication-agent): ...`,
  `feat(web): ...`, no scope for docs and specs; no `Co-Authored-By` line (repo rule).
