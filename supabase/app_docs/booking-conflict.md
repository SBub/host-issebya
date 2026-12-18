# Booking conflicts: the iCal conflict alert and the host cancel with a full refund

**ADW ID:** d04102f4
**Date:** 2026-12-18
**Specifications:**

- `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`
- `specs/patch/patch-adw-d04102f4-document-booking-conflict-host-cancel.md`
- `specs/issue-210-adw-a56171c3-sdlc_planner-booking-conflict-follow-ups.md` (the follow-ups)
- `specs/patch/patch-adw-a56171c3-document-booking-conflict-follow-ups.md`
- `specs/issue-213-adw-b284eb16-sdlc_planner-ignore-own-sync-echo-proof.md` (own sync fetches are not echo proof)

## Overview

Milestone M4.7, the conflict check of D7 and the host cancel of D5 in
`docs/design/multi-tenant.md`. When an imported iCal block overlaps a confirmed booking made here
(a possible double booking), the sync records a `booking_conflict`, logs a `conflict` event on the
booking and queues one email to the host. The host resolves it from the booking page
(`/dashboard/bookings/<booking_id>`): cancel the booking with a full refund, or keep it and cancel
on the other platform. A block that goes away resolves the conflict by itself.

Migration: `supabase/migrations/20261218054936_booking_conflict_host_cancel.sql` (its header comment
lists parts 1 to 8 and the lock order), then
`supabase/migrations/20261218071851_booking_conflict_follow_ups.sql` (issue #210, parts 1 to 9
and the new lock order: conflicts at confirm, echo evidence, reopenable conflicts, the cancel email
at cancel time, own UIDs per unit, refund re-send ids). Related docs: `supabase/app_docs/booking-schema.md`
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

- `booking_conflict_open_or_kept_key`: partial unique index on `(booking_id, ical_feed_id, ical_uid)`
  where `resolution is null or resolution = 'kept'` (issue #210; it replaces the full UNIQUE of
  issue #166, dropped by issue #210). One open or kept conflict per booking and imported event: a
  re-sync never alerts twice and a kept conflict is never alerted again. Once a conflict is
  `block_removed` (or `cancelled_and_refunded`), the same block coming back opens a new conflict
  (reopen) with its own alert; the old row never changes.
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
2. Then `private.open_booking_conflicts(feed_id, null)` (below): every non-echo block of the feed
   that overlaps (`'[)'`: back-to-back is no overlap) a `confirmed` booking of the unit gets one
   `booking_conflict`, skipped when an open or kept conflict of the same booking and event exists
   (`booking_conflict_open_or_kept_key`). Echo blocks are excluded. Holds are never conflicts.

## Confirm-time detection: `private.open_booking_conflicts(feed_id, booking_id)`

The one insert path of iCal conflicts (issue #210). Internal: revoked from `public`, `anon` and
`authenticated`. For each new `booking_conflict` row it writes one `booking_event` `conflict` with
data `{ical_feed_id, source, first_seen_at, booking_conflict_id}` (no `reason`) and one outbox row
`host_booking_conflict` with payload `{booking_id, booking_conflict_id}` and dedupe key
`booking-conflict-<booking_conflict_id>`, and returns the new conflicts. Filtered to the feed when
`feed_id` is given and to the booking when `booking_id` is given; the caller holds the unit row lock.

Callers:

- `private.record_booking_conflicts`, per feed, at every applied sync;
- `private.confirm_booking_payment`, per booking, when a hold moves to `confirmed` (on time or past
  `hold_expires_at`);
- `private.settle_late_payment`, per booking, when an expired booking is `reconfirmed`.

So a block imported while the booking was still a hold alerts the moment the booking is confirmed,
not at the feed's next sync.

## The echo rule

A host who links our export into another platform gets our bookings back in that platform's
export. Since issue #210 the rule is one function, `private.blocked_date_is_echo(...)`: a block is an
echo only when a `confirmed` booking or a live hold of the unit has exactly its dates and the unit's
export was fetched after that booking was created and before the block was first seen, that is
`blocked_date.export_fetched_at > booking.created_at`. An echo gets no conflict and no alert and is
counted in `echoes`.

The evidence: `public.ical_export(token, record_fetch default true)` stamps
`property_unit.ical_export_last_fetched_at` on every known token unless `record_fetch` is false (a
null value does not stamp either), and `sync_blocked_dates` copies that stamp into `blocked_date.export_fetched_at` when it first
stores the row; it never changes afterwards. A null `export_fetched_at` (no fetch before the block
was first seen) is never an echo, so the same exact dates on a platform that never read our export
are a real conflict. Rows stored before migration `20261218071851` have a null stamp, so an existing
echo alerts once.

Since issue #213 our own sync agent's fetches are not evidence: a unit may import a sibling unit's
export (#210), so the agent reads that export every 15 minutes. The route
`apps/web/src/app/ical/[token]/route.ts` passes `record_fetch = false` when `isOwnIcalSync` (in
`apps/web/src/lib/ical-export.ts`) sees the exact User-Agent `host-issebya-ical-sync`, which must
equal the one in `apps/guest-communication-agent/src/ical/fetch-feed.ts`. Migration
`20261218100417_ical_export_skip_own_sync.sql` replaced the one-argument function; a one-argument
call still stamps. The rule and `sync_blocked_dates` are unchanged.

Since issue #197 (`20261218083610_property_unit_column_update_grants.sql`) `property_unit` has
column update grants for members, and `ical_export_last_fetched_at` is not one of them: only
`public.ical_export` (security definer) stamps it, so a member cannot forge the echo evidence.
`supabase/tests/property_unit_column_grants.test.sql` asserts it.

Limits (from the spec):

- Exact dates only: a platform that merges adjacent bookings into one block raises an alert for
  them.
- Echo blocks still make nights busy after our booking is cancelled, until the other platform
  re-syncs our export and drops them. Excluding echoes from availability is a later change.

## The own-UID skip

Our own export writes UIDs `booking-<uuid>@host-issebya` (`apps/web/src/lib/ical-export.ts`). A host
who links a unit's export back into the same unit would otherwise block every booking's nights with
itself. Since issue #210 the skip is per unit, `private.is_own_unit_export_uid(unit, uid)`: only
`booking-<uuid>@host-issebya` of a booking of the feed's own unit is skipped by `sync_blocked_dates`
(and a stored row of one deleted). Another unit's export (a room and its whole house) is imported
like any calendar. The agent's parser no longer drops these UIDs and its old skipped-own count is
gone from the sync log line.

## Payment conflicts: `private.booking_event_conflict_alert`

Trigger `booking_event_conflict_alert`, after insert on `booking_event` when `type = 'conflict'`.
The payment conflicts of M4.5 carry a `reason` (`payment_mismatch`, `booking_cancelled`,
`nights_taken`, `blocked_date_overlap`, and since issue #205
`check_in_passed` and `bookings_off` for a late payment after the check-in day or for a tenant that
can no longer take bookings); for those it queues one
`host_booking_conflict` row with payload `{booking_id, booking_event_id}` and dedupe key
`booking-conflict-event-<event_id>`. iCal conflict events (no `reason`) queued their own alert.

A late hold over a block (a guest paid after the hold ran out and another calendar now blocks some
of the nights) is confirmed, and its `booking_conflict` rows are opened in the confirm path by
`private.open_booking_conflicts`, each with its own alert. Since issue #210 no
`{blocked_date_overlap, late_hold}` conflict event is written any more. The trigger still never
locks a feed row.

## `public.cancel_booking_by_host(booking_id, reason default null)`

Returns `(cancelled_booking_id, payment_id)`. Security definer, `authenticated` only. A member
(owner or staff) of the booking's tenant cancels a confirmed booking with a full refund, in one
transaction:

- the booking becomes `cancelled` with `cancelled_at`; one `booking_event` `cancelled`
  `{by: host, user_id, reason}` (`reason` trimmed, first 500 characters, null when empty);
- a `paid` payment becomes `refund_pending` (so `claim_unsettled_bookings`, which reads `paid`,
  never refunds it too) with one `refund_requested`
  `{payment_intent_id, amount_cents, currency, by: host, reason: host_cancelled}` event (the
  `reason` since issue #210);
- one `guest_booking_cancelled` outbox row (dedupe key `booking-cancelled-<booking_id>`), queued in
  the cancel transaction since issue #210, so the guest hears at once, not after the refund;
- every open conflict of the booking becomes `cancelled_and_refunded`.

The nights are free at once (a cancelled booking is neither busy nor exported). `payment_id` is the
payment waiting for or past its refund, null without one; the caller then sends
`booking/refund.requested` (`apps/web/src/lib/booking-refund-events.ts`).

Checks: `22004` without `booking_id`; `42501` for an unknown booking or one of another tenant (they
look the same); `P0001 booking_not_confirmed` for a hold or an expired booking; `P0001
booking_transferred` when the payout was claimed or sent (`transfer_status` `pending` or
`transferred`: a refund after a transfer needs a transfer reversal, out of scope); `P0001
refunded_outside_app` when the payout was skipped as `refunded_outside_app` or `disputed` (the
charge was already refunded or disputed in Stripe, so a second refund is never asked; issue #217,
`20261218105855_booking_switch_follow_ups.sql`). Idempotent: a
cancelled booking returns the same row and changes or queues nothing.

## `public.keep_booking_despite_conflict(conflict_id)`

Security definer, `authenticated` only. A member keeps the booking (the host cancels on the other
platform): the conflict becomes `kept` and it returns true; false when it was already resolved. The
booking and its event log do not change. `22004` on null; `42501` for an unknown conflict or one of
another tenant. Locks the conflict row only.

## The refund email: `public.record_booking_refund`

Same signature, replaced. Since issue #210, once the refund is recorded it always queues
`guest_booking_refunded` (dedupe key `booking-refunded-<booking_id>`), also after a host cancel,
whose `guest_booking_cancelled` email `cancel_booking_by_host` queued already at cancel time. (Issue
#166 chose the cancel email here; that choice is gone.) Its subject (`guestBookingRefundedEmail` in
`apps/guest-communication-agent/src/outbox/emails.ts`) is "Your refund for <unit> has been sent" for
reason `host_cancelled`, and "Your booking for <unit> could not be kept" otherwise.

## The refund re-send: `public.claim_stale_refunds(batch_size default 50)`

Service role only. The bookings whose payment has waited in `refund_pending` for more than 10
minutes with a payment intent (the refund event was lost, for example a failed send after a host
cancel), oldest first, `batch_size` clamped to 1..200. Refunds that failed for good
(`payment_failed {reason: refund_failed}`) are left out: they need a manual refund. Index
`payment_refund_pending_updated_idx` on `payment (updated_at)` where `status = 'refund_pending'`
serves it.

Since issue #210 it is re-created as volatile and returns `(booking_id, resends)`. Each claim adds 1
to `payment.refund_resends` (integer, default 0, `>= 0`), which moves the payment's `updated_at`, so
one booking is re-sent at most every 10 minutes; payment rows another transaction holds are
skipped. The hold sweeper sends `booking/refund.requested` for each again with the event id
`booking-refund-<booking_id>-resend-<n>`, new on every re-send (see
`apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`).

## The conflict email context: `public.outbox_booking_conflict_email`

`(booking_id, booking_conflict_id default null, booking_event_id default null)`, service role only.
Returns `booking_status`, `conflict_open`, `source`, `block_start`, `block_end`, `reason`,
`late_hold`. `conflict_open` is the conflict's `resolved_at is null`; for an event it is true unless
it is a late hold whose booking was cancelled since. Never a feed URL, a UID or a Stripe id. No row
when the booking is gone. `late_hold` is only ever true for events written before issue #210 (no
late-hold conflict event is written any more).

## Outbox kinds

`outbox_kind_check` gains `host_booking_conflict` and `guest_booking_cancelled`.

## Lock order

Since issue #210:

- `sync_blocked_dates`: feed row `for no key update` (never `for update`), unit row, `blocked_date`
  rows, then `booking_conflict` rows, with feed and booking rows only as the foreign keys' key-share
  locks of the conflict insert.
- Confirm (`confirm_booking_payment`, `settle_late_payment`): unit row, booking row, payment row,
  then `booking_conflict` rows, with only a key share on the feed and booking rows. A key share does
  not conflict with the sync's `for no key update` on the feed, so a sync and a confirm of one unit
  never wait on each other in a cycle.
- `cancel_booking_by_host`: unit row, booking row, payment row (the M4.5 order), then
  `booking_conflict` rows; never a feed row.
- `keep_booking_despite_conflict`: one `booking_conflict` row only.
- `ical_export`: the unit row only (the fetch stamp).

No cycle exists.

## Tests

- `supabase/tests/booking_conflict.test.sql`: the table, its partial unique index, RLS and final
  resolutions; the conflict step (overlap `'[)'`, confirmed bookings only, holds never, echoes of
  our export and exact dates first seen before the booking, own-export UIDs never imported and a
  stored one deleted, `block_removed` scoped to its feed, one alert per booking and imported
  event); the payment conflict alert trigger; `outbox_booking_conflict_email`;
  `cancel_booking_by_host` (every check, idempotency, freed nights); `claim_stale_refunds`;
  `record_booking_refund`'s email choice; `keep_booking_despite_conflict`; the grants and tenant
  isolation.
- `supabase/tests/booking_conflict_follow_ups.test.sql` (issue #210): conflicts recorded when a
  booking is confirmed (on time and late, once), the echo evidence (`ical_export` stamps the unit
  without moving `updated_at`, but not with `record_fetch` false (issue #213), `export_fetched_at`), reopen after `block_removed` while a kept
  conflict stays, the cancel email at cancel time, per-unit own UIDs, `refund_resends`, the grants
  and tenant isolation.
- `supabase/tests/booking_conflict_concurrent.test.sql` (`dblink`): `cancel_booking_by_host`
  against `claim_due_transfers` under a real race. Claim first: the cancel waits on the booking row
  and then raises `booking_transferred`. Cancel first: the claim skips the locked row and nothing is
  due after the commit. A booking is never both refunded and paid out.
- `apps/guest-communication-agent/tests/bookings/booking-conflict.integration.test.ts`: against the
  local stack, one conflict and one alert, none more on a re-apply, `block_removed` when the block
  is gone and a new conflict when it comes back; the owner cancels (the cancellation email queued at
  once) and the refund goes out once with the refund email.

Run them against the local stack only:

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```
