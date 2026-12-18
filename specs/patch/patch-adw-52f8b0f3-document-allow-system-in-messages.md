# Patch: Document allowSystemInMessages in the availability quote feature doc

## Metadata

adw_id: `52f8b0f3`
review_change_request: `Issue #1: Step 3 of the spec ('Update the feature docs') is not in the diff. (a) apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md has no mention of allowSystemInMessages after the claimsReminder(required) system message description. (b) The issue tests list in the same doc has no 'Issue #232' entry. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-232-adw-52f8b0f3-sdlc_planner-allow-system-message-claims-reminder.md`
**Issue:** The branch changes only `reply-model.ts`, `reply-model.unit.test.ts` and the spec. Spec Step 3 ("Update the feature docs") was skipped: `tenant-agent-availability-quote.md` neither explains why `reply-model.ts` passes `allowSystemInMessages: true` nor lists the issue #232 test.
**Solution:** Add one sentence after the `claimsReminder(required)` system message description and one `Issue #232` bullet after the `Issue #230` bullet in that doc. Docs only; no code or test change. The optional extensions (`tenant-agent-guest-reply.md`, `docs/conditional-docs.md`) stay out of scope.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Explain `allowSystemInMessages` after the claims reminder description

- In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, the "Outcomes in `guest-reply.ts`" bullet (lines 180 onward) says the reminder is pushed to `messages` only, "so it is an instruction for that call and never part of the saved conversation" (line 186 to 187), followed by "; then the reply is regenerated once ...".
- Insert, right after "never part of the saved conversation" and before the existing "; then the reply is regenerated once", the text: ` (\`reply-model.ts\` passes \`allowSystemInMessages: true\` to \`generateText\`, because this server-built reminder is the only system message in \`messages\` and the SDK otherwise logs a prompt-injection warning on every \`model-call-guard\` call, issue #232)`. A parenthetical keeps the existing sentence flow intact; the wording matches the review request.
- Keep the bullet's indentation (two spaces on continuation lines) and wrap near 100 columns like the surrounding text.

### Step 2: Add the issue #232 test entry

- After the `- Issue #230: ...` bullet (line 243), append a new line:
  `- Issue #232: \`reply-model.unit.test.ts\` "allows the server-built system message in messages (issue #232)".`
- The test name matches `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts:81`.

### Step 3: Format and em-dash check

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` if the check below reports it, then re-run the checks. Write no em-dash character.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -n "allowSystemInMessages" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - shows the new sentence.
- `grep -n "Issue #232" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - shows the new test bullet.
- `yarn prettier --check .` - formatting of the doc.
- `yarn check:em-dash` - no em-dash in tracked files.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unchanged code still passes (docs-only patch, guards against regressions).

## Patch Scope

**Lines of code to change:** about 4 lines of Markdown
**Risk level:** low
**Testing required:** formatting and em-dash checks; the app's unit tests as a regression guard
