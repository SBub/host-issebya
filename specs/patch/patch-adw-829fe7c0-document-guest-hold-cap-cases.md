# Patch: Document the guest lock cases of booking_hold_concurrent.test.sql

## Metadata

adw_id: `829fe7c0`
review_change_request: `Issue #1: Spec step 4 (Update the feature doc) was not done. supabase/app_docs/booking-schema.md is not in the diff against origin/develop. Its booking_hold_concurrent.test.sql bullet (lines 917-921) lists only the issue #162 cases and mentions neither case 4 (issue #217) nor case 5 (issue #224). Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-224-adw-829fe7c0-sdlc_planner-guest-hold-cap-serialization-test.md`
**Issue:** Step 4 of the spec was skipped. The `booking_hold_concurrent.test.sql` bullet in
`supabase/app_docs/booking-schema.md` (lines 917 to 921) still describes only the three issue #162
cases. It says nothing about case 4 (a hold never waits on a key share lock of its guest, issue #217)
or the new case 5 (two holds of one guest on different units serialize on the guest row, issue #224).
`docs/conditional-docs.md` sends readers to this doc for the per-guest hold cap and the lock order, so
the doc no longer matches the tests.
**Solution:** Extend that one bullet with the two missing cases, wrapped at the same width (100
columns) as the surrounding list, with no em-dash. No other file changes.

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/booking-schema.md` (the `booking_hold_concurrent.test.sql` bullet only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Extend the booking_hold_concurrent.test.sql bullet

- In `supabase/app_docs/booking-schema.md`, replace the bullet that currently reads:

  ```md
  - `supabase/tests/booking_hold_concurrent.test.sql` (issue #162, `dblink`): two guests hold
    overlapping nights at once (the second waits on the unit lock, then gets 23P01); a stale hold
    expired by one session while another holds overlapping nights (no deadlock, one live booking per
    night, exactly one `expired` event); a hold and a `sync_blocked_dates` import of one unit
    serialise on the unit row in both orders.
  ```

  with:

  ```md
  - `supabase/tests/booking_hold_concurrent.test.sql` (issue #162, `dblink`): two guests hold
    overlapping nights at once (the second waits on the unit lock, then gets 23P01); a stale hold
    expired by one session while another holds overlapping nights (no deadlock, one live booking per
    night, exactly one `expired` event); a hold and a `sync_blocked_dates` import of one unit
    serialise on the unit row in both orders; a hold never waits on a key share lock of its guest,
    the lock a first chat message's conversation insert takes, so it cannot deadlock with
    `ensure_conversation` (issue #217); two holds of one guest on different units serialize on the
    guest row lock (`for no key update`), so the second waits, then counts the first and is refused
    with `too_many_holds`, leaving exactly 2 live holds (issue #224).
  ```

- Keep the existing "serialise" spelling of the issue #162 sentence untouched; only append. Write no
  em-dash (U+2014) anywhere.

### Step 2: Format and em-dash check

- Run `yarn prettier --check .`; if it reports `supabase/app_docs/booking-schema.md`, run
  `yarn prettier --write supabase/app_docs/booking-schema.md` and re-check.
- Run `yarn check:em-dash`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the edited doc and the spec stay formatted.
- `yarn check:em-dash` - no em-dash in any tracked file.
- `yarn knip` - unchanged, part of the commit hook.
- `git diff --stat origin/develop` - `supabase/app_docs/booking-schema.md` now appears in the diff.

## Patch Scope

**Lines of code to change:** about 5 (one doc bullet extended by 4 lines)
**Risk level:** low
**Testing required:** documentation only; formatting and em-dash checks. No code, migration or pgTAP
change, so no database run is needed for this patch.
