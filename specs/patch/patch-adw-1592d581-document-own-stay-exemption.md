# Patch: Document the guest's own stay exemption in the availability quote doc

## Metadata

adw_id: `1592d581`
review_change_request: `Issue #1: Step 5 of the spec (Update the feature doc) was not implemented. apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md is untouched: (a) the issue #236 spec is missing from the spec list after the issue #233 spec; (b) the Exact match bullet lacks the sentence that a claim on one of ownStays is never added to unclaimed, so a mismatch there escalates on the first pass and claimsReminder never lists the guest's own stay; (c) the tests list has no 'Issue #236' entry. Severity: blocker.`

## Issue Summary

**Original Spec:** `specs/issue-236-adw-1592d581-sdlc_planner-keep-guest-own-stay-exemption.md`
**Issue:** The code and tests for issue #236 landed (`availability-guard.ts`, its unit test, `guest-reply.unit.test.ts`), but the feature doc still describes the issue #233 first-pass mismatch rule without the own-stay exemption, and names neither the #236 spec nor its tests.
**Solution:** Three documentation-only edits to `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: add the spec to the spec list, add one sentence to the Exact match bullet, add an `Issue #236` entry to the tests list. No code change.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the spec to the spec list

- Directly after the line `- specs/issue-233-adw-3632de91-sdlc_planner-guard-reminder-results-mismatch-regeneration.md` (around line 32), insert:
  `- specs/issue-236-adw-1592d581-sdlc_planner-keep-guest-own-stay-exemption.md`

### Step 2: Extend the Exact match bullet

- In the `- Exact match:` bullet (around lines 130 to 141), after the sentence ending `on the recheck (\`guardChecked\` set) any mismatch escalates.`and before`A wider or overlapping checked window does not count.`, insert:
`A claim on one of \`ownStays\` is never added to \`unclaimed\` (issue #236): a mismatch there escalates on the first pass, so \`claimsReminder\` never lists the guest's own stay.`
- Keep the bullet's two-space continuation indent; let prettier rewrap if needed.

### Step 3: Add the Issue #236 entry to the tests list

- Directly after the `- Issue #233:` test entry (around line 262), insert one line:
  `- Issue #236: \`availability-guard.unit.test.ts\` "a claim on the guest's own stay keeps its exemption (issue #236)" (a yes on the guest's own stay over \`Not available:\` escalates on the first pass and never returns \`check\`; the same claim from another guest regenerates; next to another mismatched claim only the other stay is in \`unclaimed\`); \`guest-reply.unit.test.ts\` "holds a yes on the booked guest's own stay without a regeneration (issue #236)" (held for the host with no \`model-call-guard\` step and no reminder).`

### Step 4: Format, check and commit

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md specs/patch/patch-adw-1592d581-document-own-stay-exemption.md` if the check below reports them.
- Write no em-dash anywhere (use a colon or parentheses).
- Commit with `docs(guest-communication-agent): document own stay exemption in mismatch rule` (Conventional Commits, workspace scope, no attribution trailers).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -c "236" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - at least 3 matches (spec line, Exact match sentence, tests entry).
- `yarn prettier --check .` - formatting of the doc and this patch plan.
- `yarn check:em-dash` - no em-dash in tracked files.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unchanged code still passes (doc-only patch, sanity check).

## Patch Scope

**Lines of code to change:** about 5 lines of Markdown (0 lines of code)
**Risk level:** low
**Testing required:** formatting and em-dash checks; the existing workspace unit tests as a regression sanity check.
