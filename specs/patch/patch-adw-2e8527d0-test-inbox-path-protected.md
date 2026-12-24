# Patch: Test that the inbox route is login-protected

## Metadata

adw_id: `2e8527d0`
review_change_request: `Issue #1: Spec step 19 says to add inboxPath to routes.unit.test.ts if paths are tested there. They are, but the diff does not touch the file, so nothing tests that /dashboard/inbox is login-protected. Add inboxPath to the 'builds every path under /dashboard' test. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md`
**Issue:** `apps/web/src/lib/routes.unit.test.ts` has a 'dashboard content paths' test listing every
dashboard path and checking `loginRedirectFor(path, "", false)` is not null. The new `inboxPath`
(`apps/web/src/lib/routes.ts:76`, `"/dashboard/inbox"`) is missing from it, so no test proves the
inbox route is login-protected, contrary to spec step 19.
**Solution:** Import `inboxPath` in the test, append it to the `paths` array and append
`"/dashboard/inbox"` at the same position in the expected list, so the existing loop covers it.

## Files to Modify

Use these files to implement the patch:

- `apps/web/src/lib/routes.unit.test.ts`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Import inboxPath

- In the `@/lib/routes` import list of `apps/web/src/lib/routes.unit.test.ts`, add `inboxPath`
  in alphabetical order (after `hostHomePath`, before `kbPath`).

### Step 2: Add it to the 'builds every path under /dashboard' test

- Append `inboxPath,` as the last entry of the `paths` array (after `kbPath(ID),`).
- Append `"/dashboard/inbox",` as the last entry of the `expect(paths).toEqual([...])` list
  (after `` `/dashboard/kb/${ID}`, ``), so positions match.
- Leave the `for (const path of paths)` loop unchanged; it now also asserts
  `loginRedirectFor(inboxPath, "", false)` is not null.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/web`
- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run test --filter=./apps/web`
- `grep -n "inboxPath" apps/web/src/lib/routes.unit.test.ts` shows the import and the array entry.

## Patch Scope

**Lines of code to change:** 3
**Risk level:** low
**Testing required:** The `apps/web` Vitest suite passes, including the extended 'dashboard
content paths' test, plus typecheck, lint, prettier and knip.
