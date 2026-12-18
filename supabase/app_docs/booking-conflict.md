# Booking conflicts: the iCal conflict alert and the host cancel with a full refund

**ADW ID:** d04102f4
**Date:** 2026-12-18
**Specifications:**

- `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`
- `specs/patch/patch-adw-d04102f4-document-booking-conflict-host-cancel.md`

## Overview

Milestone M4.7, the conflict check of D7 and the host cancel of D5 in
`docs/design/multi-tenant.md`. When an imported iCal block overlaps a confirmed booking made here
(a possible double booking), the sync records a `booking_conflict`, logs a `conflict` event on the
booking and queues one email to the host. The host resolves it from the booking page
(`/dashboard/bookings/<booking_id>`): cancel the booking with a full refund, or keep it and cancel
on the other platform. A block that goes away resolves the conflict by itself.

Migration: `supabase/migrations/20261218054936_booking_conflict_host_cancel.sql` (its header comment
lists parts 1 to 8 and the lock order). Related docs: `supabase/app_docs/booking-schema.md`
(bookings, payments, events), `supabase/app_docs/ical-import-schema.md` (`sync_blocked_dates`),
`apps/guest-communication-agent/app_docs/ical-import-sync.md` (the sync job and its log line),
`apps/guest-communication-agent/app_docs/outbox-email-notifications.md` (the two new emails),
`apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md` (the refund re-send) and
`apps/web/app_docs/guest-booking.md` (the host booking page).

## `public.booking_conflict`

One imported block of one feed (`ical_feed_id`, `ical_uid`) that overlaps one confirmed booking.

| Column         | Type          | Notes                                                                |
| -------------- | ------------- | -------------------------------------------------------------------- |
| `id`           | `uuid`        | primary key, `gen_random_uuid()`                                     |
| `tenant_id`    | `uuid`        | not null, `tenant (id)` on delete cascade; immutable (trigger)       |
| `booking_id`   | `uuid`        | `(tenant_id, booking_id)` references `booking (tenant_id, id)`       |
| `ical_feed_id` | `uuid`        | `(tenant_id, ical_feed_id)` references `ical_feed (tenant_id, id)`   |
| `ical_uid`     | `text`        | the block's UID                                                      |
| `start_date`   | `date`        | the block's first night when the conflict was detected               |
| `end_date`     | `date`        | exclusive, like `blocked_date.end_date`; `end_date > start_date`     |
| `detected_at`  | `timestamptz` | `now()`                                                              |
| `resolved_at`  | `timestamptz` | null while open                                                      |
| `resolution`   | `text`        | null while open; `cancelled_and_refunded`, `kept` or `block_removed` |

Constraints:

- `booking_conflict_booking_id_ical_feed_id_ical_uid_key`: UNIQUE
  `(booking_id, ical_feed_id, ical_uid)`. One alert per booking and imported event: a re-sync never alerts twice, and a
  resolved conflict is never re-opened, so a block removed and re-added with the same UID does not
  alert again.
- `booking_conflict_resolved_check`: `resolved_at` and `resolution` are both null or both set.
- `booking_conflict_resolution_check`: the three resolutions only.
- Both foreign keys cascade only for tenant offboarding (bookings are never deleted).
- Trigger `booking_conflict_resolve_once`: what was detected (`booking_id`, `ical_feed_id`,
  `ical_uid`, the dates, `detected_at`) never changes, and a resolution is final (`23514`).

Indexes: `booking_conflict_open_feed_idx` on `(ical_feed_id, ical_uid)` where `resolved_at is null`
(the `block_removed` step) and `booking_conflict_tenant_booking_idx` on `(tenant_id, booking_id)`
(the foreign key and the booking page).

RLS and privileges: RLS enabled; policy `booking_conflict_select_member` lets members of the tenant
(owners and staff, `private.member_tenant_ids()`) read. `anon` has nothing, `authenticated` has
`select` only; `service_role` cannot `delete` or `truncate` (conflicts are history). Every write
goes through the security definer functions below.

## Resolutions

| Resolution               | Set by                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `cancelled_and_refunded` | `cancel_booking_by_host`: every open conflict of the booking                       |
| `kept`                   | `keep_booking_despite_conflict(conflict_id)`: that one conflict                    |
| `block_removed`          | the conflict step of a later applied sync: the block is gone or no longer overlaps |

## Detection: `private.record_booking_conflicts(feed_id)`

The conflict step of one applied feed. It runs inside `public.sync_blocked_dates` (as its owner,
under the feed and unit locks) after the blocked dates and the feed's health are written, and
returns `(conflicts, echoes)`, which `sync_blocked_dates` returns as two result columns. Internal:
revoked from `public`, `anon` and `authenticated`. A stale apply and an unchanged feed
(`mark_ical_unchanged`) do not run it.

1. Open conflicts of the feed whose block is gone, or no longer overlaps the booking's nights,
   become `block_removed`. Rows of kept (unreadable) UIDs are not deleted by the sync, so their
   conflicts stay open.
2. Every block of the feed that overlaps (`'[)'`: back-to-back is no overlap) a `confirmed` booking
   of the unit gets one `booking_conflict` (`on conflict do nothing` on the UNIQUE). Holds are never
   conflicts.
3. For each new row: one `booking_event` `conflict` with data
   `{ical_feed_id, source, first_seen_at, booking_conflict_id}` (no `reason`), and one outbox row
   `host_booking_conflict` with payload `{booking_id, booking_conflict_id}` and dedupe key
   `booking-conflict-<booking_conflict_id>`.

## The echo rule

A host who links our export into another platform gets our bookings back in that platform's
export. A block of the feed with exactly the dates of a `confirmed` booking or a live hold of the
unit, first seen (`blocked_date.first_seen_at`) at or after that booking was created, is an echo:
no conflict and no alert, counted in `echoes`. The same exact dates first seen before the booking
was created are a real conflict.

Limits (from the spec):

- Exact dates only: a platform that merges adjacent bookings into one block raises an alert for
  them.
- Echo blocks still make nights busy after our booking is cancelled, until the other platform
  re-syncs our export and drops them. Excluding echoes from availability is a later change.

## The own-UID skip

Our own export writes UIDs ending in `@host-issebya` (`apps/web/src/lib/ical-export.ts`). A host who
links our export back into the same unit would otherwise block every booking's nights with itself.
`sync_blocked_dates` never imports such a UID and deletes a row of one stored before; the agent's
parser skips them first and counts them as `own_ignored` in the sync log line.

## Payment conflicts: `private.booking_event_conflict_alert`

Trigger `booking_event_conflict_alert`, after insert on `booking_event` when `type = 'conflict'`.
The payment conflicts of M4.5 carry a `reason` (`payment_mismatch`, `booking_cancelled`,
`nights_taken`, `blocked_date_overlap` with or without `late_hold`, and since issue #205
`check_in_passed` and `bookings_off` for a late payment after the check-in day or for a tenant that
can no longer take bookings); for those it queues one
`host_booking_conflict` row with payload `{booking_id, booking_event_id}` and dedupe key
`booking-conflict-event-<event_id>`. iCal conflict events (no `reason`) queued their own alert.

A late hold over a block (a guest paid after the hold ran out and another calendar now blocks some
of the nights) is confirmed with `conflict {reason: blocked_date_overlap, late_hold: true}` and is
alerted here from its event. Its `booking_conflict` rows appear only at the feed's next applied
sync. Recording them in the confirm path would take a feed lock after the unit lock, the reverse of
`sync_blocked_dates`, so the trigger never locks a feed row.

## `public.cancel_booking_by_host(booking_id, reason default null)`

Returns `(cancelled_booking_id, payment_id)`. Security definer, `authenticated` only. A member
(owner or staff) of the booking's tenant cancels a confirmed booking with a full refund, in one
transaction:

- the booking becomes `cancelled` with `cancelled_at`; one `booking_event` `cancelled`
  `{by: host, user_id, reason}` (`reason` trimmed, first 500 characters, null when empty);
- a `paid` payment becomes `refund_pending` (so `claim_unsettled_bookings`, which reads `paid`,
  never refunds it too) with one `refund_requested`
  `{payment_intent_id, amount_cents, currency, by: host}` event;
- every open conflict of the booking becomes `cancelled_and_refunded`.

The nights are free at once (a cancelled booking is neither busy nor exported). `payment_id` is the
payment waiting for or past its refund, null without one; the caller then sends
`booking/refund.requested` (`apps/web/src/lib/booking-refund-events.ts`).

Checks: `22004` without `booking_id`; `42501` for an unknown booking or one of another tenant (they
look the same); `P0001 booking_not_confirmed` for a hold or an expired booking; `P0001
booking_transferred` when the payout was claimed or sent (`transfer_status` `pending` or
`transferred`: a refund after a transfer needs a transfer reversal, out of scope). Idempotent: a
cancelled booking returns the same row and changes nothing.

## `public.keep_booking_despite_conflict(conflict_id)`

Security definer, `authenticated` only. A member keeps the booking (the host cancels on the other
platform): the conflict becomes `kept` and it returns true; false when it was already resolved. The
booking and its event log do not change. `22004` on null; `42501` for an unknown conflict or one of
another tenant. Locks the conflict row only.

## The refund email choice: `public.record_booking_refund`

Same signature, replaced. Once the refund is recorded it queues one guest email:
`guest_booking_cancelled` (dedupe key `booking-cancelled-<booking_id>`) when the booking has a
`cancelled {by: host}` event, else `guest_booking_refunded` (`booking-refunded-<booking_id>`), as
before.

## The refund re-send: `public.claim_stale_refunds(batch_size default 50)`

Service role only, reads only, locks nothing. The bookings whose payment has waited in
`refund_pending` for more than 10 minutes with a payment intent (the refund event was lost, for
example a failed send after a host cancel), oldest first, `batch_size` clamped to 1..200. Refunds
that failed for good (`payment_failed {reason: refund_failed}`) are left out: they need a manual
refund. Index `payment_refund_pending_updated_idx` on `payment (updated_at)` where
`status = 'refund_pending'` serves it. The hold sweeper sends `booking/refund.requested` for each
again (see `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`).

## The conflict email context: `public.outbox_booking_conflict_email`

`(booking_id, booking_conflict_id default null, booking_event_id default null)`, service role only.
Returns `booking_status`, `conflict_open`, `source`, `block_start`, `block_end`, `reason`,
`late_hold`. `conflict_open` is the conflict's `resolved_at is null`; for an event it is true unless
it is a late hold whose booking was cancelled since. Never a feed URL, a UID or a Stripe id. No row
when the booking is gone.

## Outbox kinds

`outbox_kind_check` gains `host_booking_conflict` and `guest_booking_cancelled`.

## Lock order

- `sync_blocked_dates`: feed row, unit row, `blocked_date` rows, then `booking_conflict` rows, and
  booking rows only as the foreign key's key-share lock of the conflict insert.
- `cancel_booking_by_host`: unit row, booking row, payment row (the M4.5 order), then
  `booking_conflict` rows; never a feed row, so a sync and a cancel of one unit run one after the
  other.
- `keep_booking_despite_conflict`: one `booking_conflict` row only.
- The payment conflict trigger never locks a feed row (it fires under the unit, booking and payment
  locks of the confirm path).

No cycle exists.

## Tests

- `supabase/tests/booking_conflict.test.sql`: the table, its UNIQUE (name pinned), RLS and final
  resolutions; the conflict step (overlap `'[)'`, confirmed bookings only, holds never, echoes of
  our export and exact dates first seen before the booking, own-export UIDs never imported and a
  stored one deleted, `block_removed` scoped to its feed, one alert per booking and imported
  event); the payment conflict alert trigger; `outbox_booking_conflict_email`;
  `cancel_booking_by_host` (every check, idempotency, freed nights); `claim_stale_refunds`;
  `record_booking_refund`'s email choice; `keep_booking_despite_conflict`; the grants and tenant
  isolation.
- `supabase/tests/booking_conflict_concurrent.test.sql` (`dblink`): `cancel_booking_by_host`
  against `claim_due_transfers` under a real race. Claim first: the cancel waits on the booking row
  and then raises `booking_transferred`. Cancel first: the claim skips the locked row and nothing is
  due after the commit. A booking is never both refunded and paid out.
- `apps/guest-communication-agent/tests/bookings/booking-conflict.integration.test.ts`: against the
  local stack, one conflict and one alert, none more on a re-apply, `block_removed` when the block
  is gone; the owner cancels and the refund goes out once with the cancellation email.

Run them against the local stack only:

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```
