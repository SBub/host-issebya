# Patch: Document the booking conflict alert and host cancel with full refund

## Metadata

adw_id: `d04102f4`
review_change_request: `Issue #1: Spec step 23 (Documentation) is not implemented. No doc under docs/, supabase/app_docs/ or apps/*/app_docs/ changed and supabase/app_docs/booking-conflict.md does not exist. Write the new doc, update the six existing feature docs, docs/design/multi-tenant.md (D5, D7, UNIQUE table) and docs/conditional-docs.md. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`

**Issue:** Step 23 of the spec was skipped. `git diff origin/develop --stat -- docs supabase/app_docs apps/*/app_docs`
is empty. The branch has the code, the migration and the tests for the iCal conflict alert, the echo rule,
the own-UID skip, the payment conflict trigger, `cancel_booking_by_host`, `keep_booking_despite_conflict`,
the refund email choice, the refund re-send claim, the two new outbox kinds and the host booking detail page.
None of it is documented. The profile's Documentation section and root `AGENTS.md` both require a
`docs/conditional-docs.md` entry for every new doc.

**Solution:** Docs only, no code change. Write `supabase/app_docs/booking-conflict.md`. Add a short section
to each of the six existing feature docs. Update D5, D7 and the D2 UNIQUE table in
`docs/design/multi-tenant.md`. Append the new entry at the end of the `## supabase` section of
`docs/conditional-docs.md` and add conditions to the existing entries. Take every fact (names,
columns, keys, lock order, log fields) from the code on this branch, not from memory:

- `supabase/migrations/20261218054936_booking_conflict_host_cancel.sql` (header comment, parts 1 to 8)
- `supabase/tests/booking_conflict.test.sql`, `supabase/tests/booking_conflict_concurrent.test.sql`
- `apps/guest-communication-agent/src/ical/parse-feed.ts`, `src/ical/ical-feed-sync.ts`,
  `src/outbox/emails.ts`, `src/outbox/outbox-db.ts`, `src/outbox/process-outbox.ts`, the hold sweeper
  refund re-send (see `tests/bookings/hold-sweeper.unit.test.ts`),
  `tests/bookings/booking-conflict.integration.test.ts`
- `apps/web/src/app/dashboard/bookings/[bookingId]/` (`page.tsx`, `actions.ts`, `booking-actions.tsx`),
  `apps/web/src/lib/booking-detail.ts`, `apps/web/src/lib/booking-refund-events.ts`,
  `apps/web/src/lib/routes.ts`, `apps/web/dev-fixtures/ical/conflict-sample.ics` and its `README.md`
- The spec's steps 3 to 21 and its Notes (refund event id choice, late-hold conflict, echo limits,
  failed refunds not re-sent)

## Files to Modify

- `supabase/app_docs/booking-conflict.md` (new)
- `supabase/app_docs/ical-import-schema.md`
- `supabase/app_docs/booking-schema.md`
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`
- `apps/web/app_docs/guest-booking.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Write `supabase/app_docs/booking-conflict.md`

- Follow the shape of the sibling docs in `supabase/app_docs/` (overview, then one `##` per topic).
- Cover, in this order: the `public.booking_conflict` table (columns, `tenant_id`, RLS and column
  privileges, the UNIQUE `booking_conflict_booking_id_ical_feed_id_ical_uid_key` and what it prevents);
  the resolutions `cancelled_and_refunded`, `kept`, `block_removed` and how each one is set;
  detection (`private.record_booking_conflicts(feed_id)` called from `sync_blocked_dates`, which blocks
  count, the `booking_event` `conflict` row, the `host_booking_conflict` outbox row);
  the echo rule (UID ending in `@host-issebya`, exact dates of one of our bookings, counted not
  alerted) and its limits from the spec Notes; the own-UID skip (`own_ignored`); the payment conflict
  trigger on `booking_event` `conflict` (late hold, rows appear at the next applied sync);
  `public.cancel_booking_by_host(booking_id, reason)` (checks, status move, events, refund request,
  `guest_booking_cancelled` outbox row); `public.keep_booking_despite_conflict(conflict_id)`;
  the refund email choice in `record_booking_refund`; the refund re-send claim used by the sweeper;
  the lock order from the migration header; the pgTAP files and what each one proves.
- Plain `-` only, never the em-dash character.

### Step 2: Update the six existing feature docs

- `supabase/app_docs/ical-import-schema.md`: in the `sync_blocked_dates` section, the own-UID skip,
  the conflict step after apply, the two new result columns (names as in the migration) and that the
  function was dropped and created because its return type changed.
- `supabase/app_docs/booking-schema.md`: `cancel_booking_by_host` and the `record_booking_refund`
  change (which email it now queues and when); link to `booking-conflict.md`.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: conflict detection runs in the
  database step; `echo=` and `own_ignored=` in the sync log line (exact format from
  `ical-feed-sync.ts`); manual test with `apps/web/dev-fixtures/ical/conflict-sample.ics` served at
  `/dev/ical/conflict-sample.ics`.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: kinds
  `host_booking_conflict` and `guest_booking_cancelled`, their dedupe keys, recipients and skip rules
  as coded in `outbox-db.ts` and `process-outbox.ts`.
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`: the refund re-send step in
  the sweeper (claim, event id `booking-refund-<booking_id>`, Stripe idempotency key
  `booking-refund-<payment_id>`, failed-for-good refunds are not re-sent).
- `apps/web/app_docs/guest-booking.md`: the host booking page `/dashboard/bookings/<booking_id>`
  (booking, event history, open conflicts), the cancel with full refund and keep actions, their
  messages, the link from the bookings list, and `booking-refund-events.ts`.

### Step 3: Update `docs/design/multi-tenant.md`

- D7 (around line 652, "Conflict check after each sync"): say it is built, name the echo rule and the
  own-UID skip, list the three resolutions `cancelled_and_refunded`, `kept`, `block_removed`, and
  point to `supabase/app_docs/booking-conflict.md`.
- D5 (the "refund and compensation: M4.5" area and the transfer follow-up bullet near line 583): a host
  cancel is a full refund in M4 through `cancel_booking_by_host`, allowed before the transfer only; a
  refund after a transfer still needs `transfers.createReversal` (out of scope).
- D2 UNIQUE table (after the `booking (tenant_id, id)` row near line 296): add a row
  `booking_conflict (booking_id, ical_feed_id, ical_uid)` with what it prevents (two alerts for one
  block over one booking). Keep the table column widths aligned (prettier formats it).

### Step 4: Update `docs/conditional-docs.md`

- Append a `supabase/app_docs/booking-conflict.md` entry at the end of the `## supabase` section (after
  the `booking-schema.md` entry, before `## apps/web`) with two or three conditions: changing
  `booking_conflict`, its RLS or resolutions; changing `record_booking_conflicts`, the echo rule,
  `cancel_booking_by_host`, `keep_booking_despite_conflict` or the refund re-send claim; writing
  pgTAP tests for conflicts.
- Add one condition each to the existing entries for `ical-import-schema.md` (own-UID skip, conflict
  step, new result columns), `booking-schema.md` (`cancel_booking_by_host`, `record_booking_refund`
  email choice), `guest-booking.md` (host booking detail page, host cancel and keep),
  `outbox-email-notifications.md` (`host_booking_conflict`, `guest_booking_cancelled`),
  `ical-import-sync.md` (`echo=` / `own_ignored=`, `conflict-sample.ics`) and
  `booking-hold-expiry-refund.md` (refund re-send).

### Step 5: Format and check

- `yarn prettier --write` on the nine files, then the Validation commands.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn check:em-dash`
- `yarn knip`
- `test -f supabase/app_docs/booking-conflict.md && git diff origin/develop --stat -- docs supabase/app_docs apps/guest-communication-agent/app_docs apps/web/app_docs` (lists all nine files)
- `grep -c "booking-conflict.md" docs/conditional-docs.md` (at least 1)

## Patch Scope

**Lines of code to change:** about 250 lines of Markdown (new doc about 150, updates about 100), no code.
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code, migration or test changes.
