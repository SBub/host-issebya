# Patch: Document the guard reminder results, first-pass regeneration and too-many-claims log

## Metadata

adw_id: `3632de91`
review_change_request: `Issue #1: Spec step 8 (Documentation) is not implemented. Neither app_docs/tenant-agent-availability-quote.md nor app_docs/tenant-agent-guest-reply.md is in git diff origin/develop. Update the claimsReminder description (~185), state the first-pass rule, add TOO_MANY_CLAIMS_LOG to the structured-data warning (~141), append an "Issue #233" tests line naming the pinned known limit, and adjust the guard summary in tenant-agent-guest-reply.md (~56-59). Optionally extend the docs/conditional-docs.md condition. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-233-adw-3632de91-sdlc_planner-guard-reminder-results-mismatch-regeneration.md`
**Issue:** The code and tests for issue #233 are in place, but spec step 8 was skipped. The feature
docs still describe the old `claimsReminder(required)` text, say that any first-pass claim mismatch
escalates at once, omit `TOO_MANY_CLAIMS_LOG`, and have no "Issue #233" tests line.
**Solution:** A documentation-only change to the two `app_docs` files (and one optional phrase in
`docs/conditional-docs.md`) that matches the shipped behaviour in `availability-guard.ts`,
`guest-reply.ts`, `reply-model.ts` and `reply-tool.ts`. No code or test changes.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `docs/conditional-docs.md` (optional, one phrase)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

Before you edit, read `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`
(`claimsReminder`, `resultLabel`, `claimMatches`, the first-pass block) and the
`TOO_MANY_CLAIMS_LOG` / `warnInvalidStructured` code in `guest-reply.ts`, so the docs quote the
code exactly. Write no em-dash character anywhere.

### Step 1: First-pass mismatch rule in `tenant-agent-availability-quote.md` (~128-137)

- In the claims-vs-results paragraph, replace "any mismatch escalates." with: on the first pass
  (no `guardChecked`) a claim whose value does not match its result (`claimMatches`) is added to
  `unclaimed`, is not re-checked, and the reply is regenerated once with the claims reminder
  (issue #233); on the recheck (`guardChecked` set) any mismatch escalates. Note that a `cannot_check`
  claim over `Available:` or `Not available:` follows the same rule (one regeneration, then hold).
- In the backstop bullet (~150), where it defines `unclaimed`, note that it also holds first-pass
  mismatched claims (field name kept so memoized `availability-guard` steps still read).

### Step 2: Structured-data warning (~141) in the same file

- Add after the `UNSTRUCTURED_REPLY_LOG` sentence: since issue #233 a `send_reply` call rejected
  only for listing more than `MAX_CLAIMS` (10) claims logs `TOO_MANY_CLAIMS_LOG`
  ("[guest-reply] reply with too many availability claims") with `{ runId, model, count }`
  instead (`tooManyClaimsCount` in `reply-tool.ts`, the optional `tooManyClaims` field on
  `GeneratedReply`; an old memoized reply without it logs as before), at the same two sites and
  still never the reply text. The hold and the `invalid_structured` span value are unchanged.

### Step 3: `claimsReminder` description (~185) in the same file

- Replace `claimsReminder(required)` and its quoted text with
  `claimsReminder(required, checkedStays, checkedResults)` and the text: "Your reply names these
  stays. Their check results: <checkIn> to <checkOut>: <label>; .... The reply text must say the
  same, and list each one in availability_claims with that value (cannot_check for in the past or
  too far ahead)." Labels from the tool's own result text only (`resultLabel`): available, not
  available, in the past, too far ahead. State that the guard's stays and results now join
  `checked`/`checkedResults` before the reminder is built (so it states the guard check's result),
  and drop the later "the guard's stays and results join `checked`/`checkedResults`" clause.
- In the Notes section (~254+) or right after the reminder sentence, state the known limit: the
  guard compares claims with results, never the reply text; the reminder only asks the model to
  make the text agree, so a regenerated reply with the wrong text and a matching claim is sent.

### Step 4: Tests list (after line ~248) in the same file

- Append: `- Issue #233: availability-guard.unit.test.ts "claimsReminder states each stay's result
(issue #233)" (not available, available, too far ahead, in the past, "joins two stays with a
semicolon") and "regenerates once on a first-pass claim that does not match its result (issue
#233)" (the recheck escalates), plus the first-pass mismatch cases now returning check with the
range in unclaimed and escalating with guardChecked; guest-reply.unit.test.ts "states the guard
check's result in the reminder (issue #233)", "a first reply whose claim does not match its
result (issue #233)" (regenerated without a re-check and saved; held when still wrong), "sends a
regenerated reply that keeps the wrong text with a matching claim (issue #233, known limit)"
(pins the limit: the guard reads claims, not text) and "holds a reply with 11 claims and logs it
once" (now TOO_MANY_CLAIMS_LOG with the count); reply-tool.unit.test.ts "counts the claims of an
otherwise valid reply with more than 10 (issue #233)"; reply-model.unit.test.ts "reports the
claim count of a send_reply call with 11 claims (issue #233)" and "sets no claim count on a valid
send_reply call".` (code names in backticks, test names in double quotes, as the other lines.)
- Update the Issue #230 line's "claimsReminder names each stay to claim" reference only if that
  test name no longer exists (it was replaced): say it was replaced in #233.

### Step 5: Guard summary in `tenant-agent-guest-reply.md` (~56-59) and the optional index phrase

- Replace "when a claim disagrees with its result," with: a claim that disagrees with its result
  on the first reply is not re-checked but regenerated once with a reminder stating each stay's
  check result (issue #233), and held when the regenerated reply still disagrees. Mention that a
  reply with more than 10 claims logs `TOO_MANY_CLAIMS_LOG` and is held.
- `docs/conditional-docs.md:296`: change "the structured-data warning and `invalid_structured`
  span value" to "the structured-data warning or the too-many-claims log and `invalid_structured`
  span value". No new entry.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (fix with `yarn prettier --write .` if it fails)
- `yarn check:em-dash`
- `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent`
- `git diff origin/develop --stat` lists both `app_docs` files.

## Patch Scope

**Lines of code to change:** about 25 to 35 lines of Markdown, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks; the workspace unit tests rerun to confirm nothing else moved
