# Patch: Document the availability guard's results-keyed claims and cannot_check (issue #230)

## Metadata

adw_id: `3edc38e5`
review_change_request: `Issue #1: Spec step 8 (Documentation) was not done. The branch diff against develop touches neither apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md nor docs/conditional-docs.md. The doc now contradicts the code (MAX_CLAIMS truncation, the word list as the only gate, "keeps the first 10 of 11 claims") and does not mention #230, the unclaimed decision field, cannot_check, the claimsReminder system message or guardChecked: [...stays, ...unclaimed]. The conditional-docs entry lacks "or the cannot_check claim value". Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-230-adw-3edc38e5-sdlc_planner-guard-claims-from-run-results.md`
**Issue:** Step 8 of the spec was skipped. `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` still describes the #228 behaviour: claims past `MAX_CLAIMS` dropped and judged by the backstop (lines 95-97), the word list as the only gate (line 142), `guardChecked: guard.decision.stays` (lines 88-90, 174), and the #228 test list says "a reply naming 11 ranges whose first 10 claims are kept" and "keeps the first 10 of 11 claims" (line 223). Nothing documents #230. `docs/conditional-docs.md` lacks the `cannot_check` condition.
**Solution:** Documentation-only edits to the two files, matching the code on this branch (`availability-guard.ts`, `guest-reply.ts`, `reply-tool.ts`, `prompt.ts`) and the tests added by `de6a52d`. No code or test change.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Spec list and the "Availability guard" intro (`tenant-agent-availability-quote.md`)

- Append `- specs/issue-230-adw-3edc38e5-sdlc_planner-guard-claims-from-run-results.md` and `- specs/patch/patch-adw-3edc38e5-document-guard-claims-from-run-results.md` at the end of the **Specifications** list (after the #228 patch line).
- Line 74: "Issues #141, #168, #177, #183, #188, #189, #215 and #228." becomes "... #215, #228 and #230.".
- Lines 88-90 (`guardChecked`): replace "the recheck in `guest-reply.ts` passes `guard.decision.stays`" with "the recheck in `guest-reply.ts` passes `[...guard.decision.stays, ...guard.decision.unclaimed]` (issue #230)".
- Add one sentence after the inputs paragraph documenting the decision shape: `GuardDecision` is `{ action: "send" }`, `{ action: "check"; stays; unclaimed }` or `{ action: "escalate" }`; `stays` are ranges with no result in this run (checked server-side), `unclaimed` are named ranges whose result is not `Available:` and that have no claim (never re-checked). Since #230 a `check` is returned when either list is non-empty.

### Step 2: Structured reply, exact match and backstop bullets (`tenant-agent-availability-quote.md`)

- "Structured reply" bullet (lines 92-98): the claim enum becomes `"available" | "not_available" | "cannot_check"`. Replace "Since issue #228 a longer list is not rejected: `parseReplyOutput` keeps the first 10 (`MAX_CLAIMS`), so a runaway list never fans out into more server-side checks, and the ranges of dropped claims are judged like unclaimed ranges (by the backstop)." with: "Since issue #230 a list longer than 10 (`MAX_CLAIMS`) makes the reply invalid: `parseReplyOutput` returns `null`, so the reply is held instead of fanning out into server-side checks (it logs `UNSTRUCTURED_REPLY_LOG` once and the span value is `invalid_structured`). The limit is not a schema `.max()`, which would change the JSON schema sent to providers." Keep "returns `null` for any other invalid input".
- "Exact match" bullet (lines 121-125): add that `cannot_check` (issue #230) needs a result that is exactly `stayErrorText("in_the_past")` or `stayErrorText("too_far_ahead")` for the same dates; over `Available:` or `Not available:` it escalates. The prompt rule and the `send_reply` description offer `cannot_check` for dates `check_availability` says are in the past or too far ahead.
- "Backstop" bullet (lines 133-149): replace the #228 sentence about unclaimed ranges and "The word list stays the only gate (...)" with the #230 rule: every range the reply names (`parseStays`, no word gate) whose result in this run is not `Available:` must be claimed, whatever the wording; such a range without a claim goes into `unclaimed`, is not re-checked, and leads to the regeneration. Own stays (`ownStays`) are exempt. The availability word list now applies only to named ranges with no result in this run: those join `stays` and are checked server-side (without the gate every reply naming a range, such as check-in and check-out times, would cost a check and a paid regeneration). Keep the word list itself and the accepted trade-offs (a dateless claim with empty claims is sent; an unclaimed range with an `Available:` result is sent; unparseable ranges are judged only by the claims).
- "Guard-checked ranges" bullet (lines 150-154): say the list is now every range the guard checked or asked to claim (`[...stays, ...unclaimed]`, issue #230).

### Step 3: Outcomes in `guest-reply.ts` bullet (`tenant-agent-availability-quote.md`, lines 168-181)

- State that the `availability-guard-<i>` steps run only for `decision.stays`; when `stays` is empty (only `unclaimed`) no tool call or result message is appended (issue #230).
- Before `model-call-guard`, a system message `claimsReminder(required)` ("In availability_claims, list these stays with the value from their check: <checkIn> to <checkOut>, ...", `required = [...stays, ...unclaimed]`) is pushed to `messages` only, never to `turn.messages`, so it is an instruction for that call and never part of the saved conversation.
- Replace "`guardChecked: guard.decision.stays`" with "`guardChecked: [...guard.decision.stays, ...guard.decision.unclaimed]`".
- `readGuardStep`: add that a stored `check` decision from before #230 has no `unclaimed` and reads it as `[]`.

### Step 4: Testing section (`tenant-agent-availability-quote.md`, line 223 and a new bullet)

- #228 bullet: rename the now-wrong items to the current wording: "checks a refusal whose claim was left out" / "checks the unclaimed too far ahead answer" / "checks an unclaimed refusal next to a claimed range" / "checks an unclaimed yes over a Not available result" become "asks for the claim of ..." (without a re-check, issues #228, #230); "a reply naming 11 ranges whose first 10 claims are kept" becomes "a reply naming 11 ranges with 10 claims"; drop "(keeps the first 10 of 11 claims, accepts 10)" from `reply-tool.unit.test.ts` in favour of "accepts 10"; drop any phrasing that the word list is the only gate.
- Add after it: "- Issue #230: `availability-guard.unit.test.ts` \"the claim rule is keyed on the run's results (issue #230)\" (a yes with no listed word or the January yes over `Not available:` needs a claim; the same text over `Available:` or with no result is sent; the guest's own stay needs no claim), \"cannot_check (issue #230)\" (sends only over the in the past or too far ahead result, escalates otherwise, a `cannot_check` claim with no result is checked) and \"claimsReminder names each stay to claim\"; `guest-reply.unit.test.ts` (an unclaimed too far ahead answer and an unclaimed refusal after `Not available:` are regenerated without a re-check, the `model-call-guard` messages carry the reminder, a reply claiming `cannot_check` is sent, one still unclaimed is held, \"holds a reply with 11 claims and logs it once\"); `reply-tool.unit.test.ts` (\"rejects 11 claims\", \"accepts a cannot_check claim\"); `prompt.unit.test.ts` (\"offers cannot_check for a stay the calendar cannot check\")."
- Notes line 233: "issues #189, #215 and #228" becomes "issues #189, #215, #228 and #230".

### Step 5: `docs/conditional-docs.md`

- In the `tenant-agent-availability-quote.md` entry of the `guest-communication-agent` section (line 296), append ", or the `cannot_check` claim value" to the availability-guard condition (after "... `openrouterToolChoice` in `src/lib/openrouter.ts` (which OpenRouter calls require every parameter)"). Change nothing else.
- Never type the em-dash character in either file; use commas, colons or parentheses.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn check:em-dash` - no em-dash in tracked files.
- `yarn prettier --check .` - format (run `yarn prettier --write` on the two files if it fails, then re-check).
- `git diff --stat origin/develop...HEAD -- apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md docs/conditional-docs.md` after committing - both files are now in the branch diff.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unchanged suite still passes (docs only, no regressions).

## Patch Scope

**Lines of code to change:** about 40 lines of Markdown across two files, no code
**Risk level:** low
**Testing required:** em-dash and prettier checks; the existing unit suite as a regression check
