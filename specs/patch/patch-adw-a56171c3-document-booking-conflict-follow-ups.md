# Patch: Document the M4.7 booking conflict follow-ups (spec step 17)

## Metadata

adw_id: `a56171c3`
review_change_request: `Issue #1: Spec step 17 (Documentation) is not in the diff. None of supabase/app_docs/booking-conflict.md, supabase/app_docs/ical-import-schema.md, supabase/app_docs/booking-schema.md, apps/web/app_docs/unit-calendars.md or docs/conditional-docs.md was changed, so the docs describe the opposite of the code (the dropped UNIQUE, on conflict do nothing, the @host-issebya suffix skip, the late_hold conflict event, the guest email queued at refund time). Update the docs as spec step 17 lists, then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-210-adw-a56171c3-sdlc_planner-booking-conflict-follow-ups.md`

**Issue:** Migration `supabase/migrations/20261218071851_booking_conflict_follow_ups.sql` and the
agent/web changes shipped, but none of the docs named in spec step 17 changed. The docs still
describe the old behaviour:

- `supabase/app_docs/booking-conflict.md`: line 46 the UNIQUE `booking_conflict_booking_id_ical_feed_id_ical_uid_key`
  (dropped); line 85 `on conflict do nothing` on the UNIQUE; lines 92-105 the old echo rule (no
  export fetch evidence); lines 107-112 every `@host-issebya` UID dropped and the parser's
  `own_ignored` count (both gone); lines 117-128 the `late_hold` conflict event (gone); lines
  160-165 the guest email chosen when the refund is recorded; lines 167-175 `claim_stale_refunds`
  without `refund_resends`; lines 189-201 lock order without the confirm path and with a plain feed
  lock; lines 203-218 tests list missing `booking_conflict_follow_ups.test.sql`.
- `supabase/app_docs/ical-import-schema.md`: line 170 the feed `FOR UPDATE` lock; lines 216-228
  the `@host-issebya` suffix skip; no `blocked_date.export_fetched_at`.
- `supabase/app_docs/booking-schema.md`: lines 551-556 `record_booking_refund` choosing
  `guest_booking_cancelled` or `guest_booking_refunded`; nothing on the late-hold event being gone or
  on `cancel_booking_by_host` queuing the cancel email.
- `apps/web/app_docs/unit-calendars.md`: lines 79-98 do not say the export stamps
  `ical_export_last_fetched_at` without moving `updated_at`.
- `docs/conditional-docs.md`: the conditions of those four entries do not mention the new names.

**Solution:** Documentation-only edits, using the migration's header (lines 1-40) and its
`comment on` texts as the source of truth. Add an "issue #210" note/section in each doc, replace the
stale sentences in place, update the conditional-docs conditions. No code, SQL or test change.

## Files to Modify

- `supabase/app_docs/booking-conflict.md`
- `supabase/app_docs/ical-import-schema.md`
- `supabase/app_docs/booking-schema.md`
- `apps/web/app_docs/unit-calendars.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the stale parts of `supabase/app_docs/booking-conflict.md`

- Header: add the spec `specs/issue-210-adw-a56171c3-sdlc_planner-booking-conflict-follow-ups.md`
  and this patch spec to the spec list; add the migration
  `supabase/migrations/20261218071851_booking_conflict_follow_ups.sql` next to `20261218054936`.
- Constraints (line 46): replace the UNIQUE bullet with the partial unique index
  `booking_conflict_open_or_kept_key` on `(booking_id, ical_feed_id, ical_uid)` where
  `resolution is null or resolution = 'kept'`: one open or kept conflict per booking and imported
  event; once a conflict is `block_removed` (or `cancelled_and_refunded`), the same block coming back
  opens a new one (reopen). Keep "a resolution is final" (the old row never changes).
- Conflict step (lines 75-90): `private.record_booking_conflicts` first resolves gone or
  non-overlapping blocks as `block_removed`, then calls `private.open_booking_conflicts(feed_id, null)`.
  Replace "`on conflict do nothing` on the UNIQUE" with "skipped when an open or kept conflict of the
  same booking and event exists (`booking_conflict_open_or_kept_key`)". Echo blocks are excluded.
- New section "Confirm-time detection: `private.open_booking_conflicts(feed_id, booking_id)`": the
  one insert path of iCal conflicts (row, `booking_event` `conflict` without `reason`, one
  `host_booking_conflict` outbox row, dedupe `booking-conflict-<booking_conflict_id>`). Called per
  feed by `record_booking_conflicts`, and per booking by `private.confirm_booking_payment` (hold to
  confirmed, on time or late) and `private.settle_late_payment` (reconfirm), so a block imported
  while the booking was a hold alerts the moment it is confirmed, not at the next sync. Internal.
- Echo rule (lines 92-105): rewrite to `private.blocked_date_is_echo(...)`: a block is an echo only
  when a confirmed booking or live hold of the unit has exactly its dates and the unit's export was
  fetched after that booking was created and before the block was first seen, i.e.
  `blocked_date.export_fetched_at > booking.created_at`. Evidence: `property_unit.ical_export_last_fetched_at`
  (stamped by `public.ical_export` on every known token), copied into `blocked_date.export_fetched_at`
  when `sync_blocked_dates` first stores the row, never changed afterwards. Null (no fetch before
  first seen) is never an echo. Note: rows stored before this migration have a null stamp, so an
  existing echo alerts once. Keep the two existing limits.
- Own-UID skip (lines 107-112): replace with the per-unit rule `private.is_own_unit_export_uid(unit, uid)`:
  only `booking-<uuid>@host-issebya` of a booking of the feed's own unit is skipped (and a stored row
  of one deleted); another unit's export (a room and its whole house) is imported. The agent parser
  no longer drops these UIDs and the `own_ignored` log count is gone.
- Payment conflicts (lines 117-128): remove `with or without late_hold` and the whole "A late hold
  over a block ..." paragraph. Say instead that a late hold over a block is confirmed and its
  `booking_conflict` rows are opened in the confirm path by `open_booking_conflicts`; no
  `{blocked_date_overlap, late_hold}` event is written any more.
- `cancel_booking_by_host` (lines 130-151): add that it queues `guest_booking_cancelled` (dedupe
  `booking-cancelled-<booking_id>`) in the cancel transaction (sent at once, not after the refund)
  and tags its `refund_requested` event `reason: host_cancelled`; idempotent re-call queues nothing.
- Refund email (lines 160-165): `record_booking_refund` always queues `guest_booking_refunded`
  (`booking-refunded-<booking_id>`), also after a host cancel.
- Refund re-send (lines 167-175): `payment.refund_resends` (integer, default 0, `>= 0`);
  `claim_stale_refunds` (re-created, volatile) returns `(booking_id, resends)`, adds 1 to
  `refund_resends` per claim (moving `updated_at`, so one booking is re-sent at most every 10
  minutes), skips rows another transaction holds; the sweeper sends event id
  `booking-refund-<booking_id>-resend-<n>`, new on every re-send.
- `outbox_booking_conflict_email` (lines 177-183): keep the columns; add that `late_hold` is only
  ever true for events written before issue #210.
- Lock order (lines 189-201): `sync_blocked_dates` locks the feed row `for no key update` (never
  `for update`), then unit, `blocked_date`, `booking_conflict`; confirm paths lock unit, booking,
  payment, then `booking_conflict` with only a key share on feed and booking rows, which does not
  conflict with `for no key update`, so no cycle; `ical_export` locks the unit row only. Remove the
  bullet saying the trigger "never locks a feed row" as the reason for the late-hold design.
- Tests (lines 203-218): "its UNIQUE (name pinned)" becomes "its partial unique index"; add
  `supabase/tests/booking_conflict_follow_ups.test.sql` (confirm-time conflicts, echo evidence,
  reopen after `block_removed`, cancel email at cancel time, per-unit own UIDs, `refund_resends`).

### Step 2: Update `supabase/app_docs/ical-import-schema.md`

- Add the issue #210 spec to its spec list.
- `blocked_date` columns (around line 84): add `export_fetched_at` (the unit's
  `ical_export_last_fetched_at` when the row was first stored; null when never fetched; never
  changes; the echo rule's evidence, see `booking-conflict.md`).
- Line 170: the feed is locked `FOR NO KEY UPDATE` (still re-reads the latest committed row for the
  `sync_version` check); one sentence why (a confirm's conflict insert takes a key share on the feed).
- Lines 222-223: replace the suffix rule with the per-unit skip `private.is_own_unit_export_uid`
  (issue #210, migration `20261218071851`): only UIDs `booking-<uuid>@host-issebya` of a booking of
  this feed's unit are skipped and a stored one deleted; another unit's export is imported.

### Step 3: Update `supabase/app_docs/booking-schema.md`

- Add the issue #210 spec to its spec list.
- Lines 551-556: rewrite the `record_booking_refund` bullet: it always queues
  `guest_booking_refunded` (`booking-refunded-<booking_id>`), also after a host cancel; the cancel
  email `guest_booking_cancelled` is queued by `cancel_booking_by_host` at cancel time.
- Add a short "Issue #210 (`20261218071851_booking_conflict_follow_ups.sql`)" subsection after the
  issue #205 one: `confirm_booking_payment` and `settle_late_payment` open iCal conflicts through
  `private.open_booking_conflicts`; no late-hold conflict event (`{blocked_date_overlap, late_hold}`)
  is written; `cancel_booking_by_host` queues `guest_booking_cancelled` and tags `refund_requested`
  `reason: host_cancelled`; `payment.refund_resends`. Point to `booking-conflict.md` for details.
- If the `payment` column table (around line 201-220) lists columns, add `refund_resends`.

### Step 4: Update `apps/web/app_docs/unit-calendars.md` and `docs/conditional-docs.md`

- `unit-calendars.md`, export route section (lines 79-98): `public.ical_export` (now volatile)
  stamps `property_unit.ical_export_last_fetched_at` on every known token, the echo rule's evidence;
  `property_unit_set_updated_at` does not fire when only that stamp moves, so a platform's fetch never
  moves `updated_at` (the unit form's optimistic lock). Add the issue #210 spec to its spec list.
- `docs/conditional-docs.md`, edit the existing conditions (no new entries):
  - `booking-conflict.md` (line 110): "UNIQUE" becomes "partial unique index
    `booking_conflict_open_or_kept_key` or reopening after `block_removed`"; add "When changing
    `private.open_booking_conflicts` or the conflict check at confirm"; add "When changing the echo
    rule (`private.blocked_date_is_echo`), `ical_export_last_fetched_at` or `export_fetched_at`";
    mention `refund_resends` next to `claim_stale_refunds`.
  - `ical-import-schema.md` (line 80): add "When changing the own-UID skip
    (`private.is_own_unit_export_uid`), `blocked_date.export_fetched_at` or the feed lock of
    `sync_blocked_dates`".
  - `booking-schema.md` (line 98): the `cancel_booking_by_host` condition becomes "When changing
    `cancel_booking_by_host` (the cancel email at cancel time) or `record_booking_refund`'s
    `guest_booking_refunded`".
  - `unit-calendars.md` (line 174): add "When changing `public.ical_export` or the
    `ical_export_last_fetched_at` stamp".

### Step 5: Format and check

- `yarn prettier --write` on the five files, then the validation below. Never write the em-dash
  character; use a colon, comma or parentheses.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the edited Markdown.
- `yarn check:em-dash` - no em-dash in any tracked file.
- `git grep -n -E "late_hold: true|booking_conflict_booking_id_ical_feed_id_ical_uid_key|own_ignored|on conflict do nothing. on the UNIQUE" -- supabase/app_docs apps/web/app_docs docs` - only historical mentions remain (the constraint name may appear once as "dropped by issue #210").
- `yarn knip` - unchanged (docs only), confirms nothing else moved.

## Patch Scope

**Lines of code to change:** about 120 lines of Markdown across 5 files, no code.
**Risk level:** low
**Testing required:** prettier and em-dash checks only; no code, SQL or test file changes, so
unit, integration and pgTAP results are unaffected.
