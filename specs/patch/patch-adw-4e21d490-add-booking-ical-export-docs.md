# Patch: Write the spec step 22 docs for booking, busy nights and the iCal export

## Metadata

adw_id: `4e21d490`
review_change_request: `Issue #1: Spec step 22 (Docs) was not implemented: none of the seven documentation edits it lists are in the diff. Update D2, D5 and D7 in docs/design/multi-tenant.md; make the two booking passages of tenant-agent-availability-quote.md present tense and list booking_busy_rows.test.sql; create supabase/app_docs/booking-schema.md; add an Export link section to unit-calendars.md; add the has-bookings delete message to host-content-edits.md; make the bookings note in ical-import-schema.md present tense; update docs/conditional-docs.md. Then run yarn prettier --write . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md`
(step 22 "Docs").

**Issue:** The branch ships the `booking` and `booking_event` tables, booking rows in
`private.unit_busy_rows`, `ical_export` / `rotate_ical_export_token`, the `/ical/<token>.ics` route,
the export link and the has-bookings delete message. It changes no documentation: the design doc
still lists the old `booking` columns (`check_in_date`, `check_out_date`, `nightly_price_cents`)
with no `booking_event` row and no new UNIQUEs, and four existing docs still describe bookings as
future M4 work. `supabase/app_docs/booking-schema.md` does not exist, and `docs/conditional-docs.md`
has no entry for it.

**Solution:** Do spec step 22 as written. Make documentation-only edits to the design doc, five
existing feature docs and the index, and add one new feature doc. Take every name from the code on
this branch (migration `supabase/migrations/20261218003505_booking_ical_export.sql`,
`apps/web/src/lib/ical-export.ts`, `apps/web/src/app/ical/[token]/route.ts`,
`apps/web/src/lib/db-errors.ts`, the calendars components and actions, `supabase/seed.sql`, the
four new pgTAP files). Do not invent any name. Change no code, migration or test.

## Files to Modify

- `docs/design/multi-tenant.md` (D2, D5, D7)
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (lines ~43 and
  ~191, and its tests list)
- `supabase/app_docs/booking-schema.md` (new)
- `apps/web/app_docs/unit-calendars.md`
- `apps/web/app_docs/host-content-edits.md`
- `supabase/app_docs/ical-import-schema.md` (line ~120)
- `docs/conditional-docs.md` (`## supabase`, `## apps/web` and the availability entry at line ~95)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update D2, D5 and D7 in `docs/design/multi-tenant.md`

- D2 table, `booking` row (line ~264): list the columns as built: `id`, `tenant_id`,
  `property_unit_id`, `guest_id`, `start_date`, `end_date` (replacing `check_in_date` and
  `check_out_date`), `guests_count`, `status` (hold, confirmed, cancelled, expired),
  `hold_expires_at`, `nightly` (snapshot of the `quote_stay` rows, replacing
  `nightly_price_cents`), `total_cents`, `platform_fee_cents`, `currency`, `client_request_id`,
  `confirmed_at`, `cancelled_at`, `created_at`, `updated_at`. Check every column against
  `create table public.booking` in the migration.
- Add a `booking_event` row after `booking`: `id`, `tenant_id`, `booking_id`, `type`, `data`,
  `created_at` (append only). Check the columns against the migration.
- D2 UNIQUE table (near line ~293): add `booking (guest_id, client_request_id)` (a double-pressed
  Pay never creates two bookings) and `booking (tenant_id, id)` (target of `payment` and
  `booking_event`). Keep the `booking (id, guest_id, property_unit_id)` row.
- D2 "No overlapping bookings" (line ~297): the exclusion constraint `booking_no_overlap` over
  `property_unit_id` and the `[start_date, end_date)` range, only where status is hold or
  confirmed.
- D5 (lines ~456 to ~516): name `booking_no_overlap` at the `INSERT booking` step. In the
  `booking_event` bullet (line ~512), list the types as built in `booking_event_type_check`:
  `hold_created`, `checkout_opened`, `paid`, `payment_after_expiry`, `payment_failed`, `expired`,
  `cancelled`, `conflict`, `refund_requested`, `refunded`, `transferred`. Say that `link_sent` is
  left out and why: no flow sends a link yet. If the spec's Notes give a different reason, use
  that reason.
- D7 Export (lines ~548 to ~550): describe the export as built in M4.1. It contains confirmed
  bookings and holds whose `hold_expires_at` has not passed, that ended at most 30 days ago in the
  property's time zone. Each event has UID `booking-<booking_id>@host-issebya` and
  `SUMMARY: Reserved`, with no guest, price or status. It never contains imported dates. The
  token is rotated with `rotate_ical_export_token`. Remove "M3 builds import only" or make it past
  tense.

### Step 2: Update the agent availability doc and `ical-import-schema.md`

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` line ~43: present
  tense. `booking_unit_end_idx` (`property_unit_id`, `end_date`) and `booking_unit_start_idx`
  (`property_unit_id`, `start_date`) are partial indexes on hold and confirmed bookings. They sit
  next to `blocked_date_unit_end_idx`.
- Line ~191 (Extension points): bookings are in `private.unit_busy_rows`, as a `union all` of
  confirmed bookings and holds with `hold_expires_at > now()`, with the
  `start_date < p_to and end_date > p_from` predicate. An expired hold whose status is still
  `hold` is not busy. M4.3 expires stale holds before it inserts, because `booking_no_overlap`
  checks status only and would still refuse the dates. Keep the rule "never add busy rows to
  `private.unit_busy_runs` or `private.unit_busy_ranges_raw`".
- Add `supabase/tests/booking_busy_rows.test.sql` to the doc's tests list (with issue #160), using
  the list's existing format.
- `supabase/app_docs/ical-import-schema.md` line ~120: change "M4 bookings will therefore not
  appear" to present tense. Bookings do not appear in the host's imported calendar list, which
  reads `blocked_date` only. They are busy through `private.unit_busy_rows` and exported through
  `/ical/<token>.ics`.

### Step 3: Create `supabase/app_docs/booking-schema.md`

- Copy the header format of `supabase/app_docs/ical-import-schema.md`: title
  `# Booking schema: booking, booking_event, busy rows and the iCal export`, `**ADW ID:** 4e21d490`,
  `**Date:** 2026-12-18`, and `**Specifications:**` listing
  `specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md` and this
  patch file.
- Sections, in the order step 22 gives them. Write each from the migration:
  - Overview.
  - `booking` table and columns.
  - Every constraint name: `booking_unit_fkey`, `booking_guest_id_fkey`, `booking_end_after_start`,
    `booking_guests_count_check`, `booking_status_check`, `booking_hold_expires_check`,
    `booking_nightly_check`, `booking_total_check`, `booking_platform_fee_check`,
    `booking_currency_check`, `booking_no_overlap`, `booking_guest_id_client_request_id_key`,
    `booking_id_guest_id_property_unit_id_key`, `booking_tenant_id_id_key`.
  - Indexes.
  - Triggers: `booking_set_updated_at`, `booking_tenant_id_immutable`, `booking_frozen_columns`
    (with its list of frozen columns), and `booking_status_move` (with a table of the allowed
    status moves).
  - `booking_event`: columns, `booking_event_booking_fkey`, `booking_event_type_check` with the
    eleven types, `booking_event_data_check`, `booking_event_append_only`,
    `booking_event_tenant_id_immutable`.
  - RLS and grants for both tables.
  - Busy rows (`private.unit_busy_rows` and the expired-hold rule).
  - `public.ical_export(token)` (who may call it, what it returns, the 30-day window) and
    `public.rotate_ical_export_token(unit_id)`.
  - The seed booking in `supabase/seed.sql`.
  - The web error mapping in `apps/web/src/lib/db-errors.ts` (`23P01` `booking_no_overlap`, `23503`
    `booking_unit_fkey` to the has-bookings delete message).
  - Tests: `booking.test.sql`, `booking_concurrent.test.sql`, `booking_busy_rows.test.sql`,
    `ical_export.test.sql`, and the `rls_enabled.test.sql` change.

### Step 4: Update the web docs

- `apps/web/app_docs/unit-calendars.md`: add a short `## Export link` section covering:
  - the route `apps/web/src/app/ical/[token]/route.ts` (`/ical/<token>.ics`) and the writer
    `src/lib/ical-export.ts` (`ical.js`, UID, `SUMMARY: Reserved`);
  - the token pattern the route checks, and that the token is redacted in logs;
  - `Cache-Control: no-store`;
  - the export link component `export-link.tsx` in the Calendars section, and rotation through
    `rotate_ical_export_token` with its confirmation;
  - `WEB_APP_URL` from `src/lib/env.ts`.

  Take each detail from the code. Add the new tests (`ical-export.unit.test.ts`,
  `route.unit.test.ts`, `export-link.dom.test.tsx`, and the new cases in the calendars
  `actions.unit.test.ts` and `page.unit.test.ts`) to its tests list. Add the issue 160 spec to its
  Specifications list.

- `apps/web/app_docs/host-content-edits.md`: in the delete part, say that deleting a unit or a
  property with bookings shows the plain "has bookings" message. Quote the exact text from
  `src/lib/db-errors.ts` or `delete-unit-form.tsx`. The message comes from `23503`
  `booking_unit_fkey`. Add the issue 160 spec to its Specifications list if the doc has one.

### Step 5: Update `docs/conditional-docs.md`, then format and check

- `## supabase`: at the end of the section, append `supabase/app_docs/booking-schema.md` with these
  conditions:
  - When changing `booking`, `booking_event`, their constraints, triggers or RLS.
  - When handling `23P01` `booking_no_overlap` or `23503` `booking_unit_fkey`.
  - When writing a booking or a status move in M4.3 and later.
- `## apps/web`: add a condition to the `apps/web/app_docs/unit-calendars.md` entry: "When changing
  the iCal export route `/ical/<token>.ics`, `src/lib/ical-export.ts` or the export link and its
  rotation".
- Line ~95: replace "When adding M4 `booking` rows to the busy ranges, or anything else that makes
  a date busy" with "When changing how `booking` rows count as busy, or anything else that makes a
  date busy".
- Run `yarn prettier --write .` and then `yarn check:em-dash`. Never type the em-dash character;
  use a colon, a comma or parentheses.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`: every changed and new doc is formatted.
- `yarn check:em-dash`: no em-dash in any tracked file. The new doc must be staged or committed so
  the check sees it.
- `git diff origin/develop --stat -- '*.md'`: lists the seven docs above plus the spec and this
  patch.
- `grep -n "check_in_date\|nightly_price_cents" docs/design/multi-tenant.md` shows no `booking` row
  hit. `grep -n "will therefore\|where M4 adds" supabase/app_docs/ical-import-schema.md apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  returns nothing.
- `yarn knip` and `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`
  pass unchanged (no code changed; these confirm the commit hooks pass).

## Patch Scope

**Lines of code to change:** about 250 lines of Markdown (about 150 of them in the new
`booking-schema.md`), no code.
**Risk level:** low
**Testing required:** formatting and em-dash checks only. Docs-only change, so no Vitest or pgTAP
run is needed beyond the hooks.
