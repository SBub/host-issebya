# Patch: Document the own-stay exemption for unchecked claims (issue #238)

## Metadata

adw_id: `794238b4`
review_change_request: `Issue #1: Spec step 5 (Update the feature doc) is not implemented. apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md is unchanged: no issue #238 spec in its spec list, no #238 sentence in the Exact match bullet, no 'Issue #238' entry in the tests list. Add all three, then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-238-adw-794238b4-sdlc_planner-exempt-own-stay-unchecked-claims.md`
**Issue:** The code and tests for issue #238 are on the branch, but step 5 of the spec was skipped:
the feature doc `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` was
not changed. It still reads as if the guard checks every unchecked claim, including one on the
guest's own stay.
**Solution:** Edit only that doc, in three places: add the spec to the spec list, add one #238
sentence to the Exact match bullet, and add an 'Issue #238' entry to the tests list. No code or
test changes.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the spec to the spec list

- After line 33 (`- specs/issue-236-adw-1592d581-sdlc_planner-keep-guest-own-stay-exemption.md`),
  insert a new line:
  `- specs/issue-238-adw-794238b4-sdlc_planner-exempt-own-stay-unchecked-claims.md`

### Step 2: Add the #238 sentence to the Exact match bullet

- In the Exact match bullet (around line 138), directly after the sentence ending
  "so `claimsReminder` never lists the guest's own stay." (the issue #236 sentence) and before
  "A wider or overlapping checked window does not count.", insert:
  `A claim on one of `ownStays`with no result in this run is not checked either (issue #238): it is left out of`stays`, the final match check finds no result and the reply is held, so the guard never checks the guest's own stay or lists it in `claimsReminder`; a `get_quote` input is still checked.`
- Keep it on the same line as the #236 sentence (the doc keeps that bullet's sentences together);
  prettier decides the final wrapping.

### Step 3: Add the 'Issue #238' entry to the tests list

- After the `- Issue #236: ...` entry (around line 264) and before `- Issue #160: ...`, insert:
  `- Issue #238: `availability-guard.unit.test.ts`"a claim on the guest's own stay with no result is never checked (issue #238)" (the claim is held without a check or a reminder; the same claim from another guest is checked; next to another unchecked claim only the other stay is checked);`guest-reply.unit.test.ts` "holds a yes on the booked guest's own stay with no check round and no reminder (issue #238)".`

### Step 4: Format and check

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  if `yarn prettier --check .` reports the doc, then rerun the check.
- Write no em-dash anywhere; use a colon or a semicolon.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the doc, spec and patch plan are formatted.
- `yarn check:em-dash` - no em-dash in tracked files, this patch plan included.
- `git diff origin/develop --stat` - now also lists `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`.
- `grep -n "238" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - shows the spec line, the Exact match sentence and the tests entry.

No code changed, so no typecheck, lint, unit test or build rerun is needed; no database commands
(`supabase/` is not changed).

## Patch Scope

**Lines of code to change:** 3 lines added (documentation only)
**Risk level:** low
**Testing required:** formatting and em-dash checks only
