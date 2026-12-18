# Patch: Document the issue #228 guard claim matching and require_parameters scoping

## Metadata

adw_id: `ae55bcf9`
review_change_request: `Issue #1: Spec step 8 (Documentation) is not implemented: apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md is not in the branch diff and now contradicts the code (MAX_CLAIMS 5 and parseReplyOutput null, require_parameters on every request, the removed accepted trade-off, no #228, no guardChecked, no new backstop rule, no model-call-guard invalid_structured, no Issue #228 tests line). Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-228-adw-ae55bcf9-sdlc_planner-guard-claim-matching-require-parameters.md` (step 8)
**Issue:** The code on this branch changed the availability guard (backstop accepts an unclaimed
named range only over an `Available:` result; new `guardChecked` input that escalates a recheck
naming a guard-checked range without claiming it), `MAX_CLAIMS` (10, first 10 kept by
`.slice`, no longer rejected), `require_parameters` (only `openrouterToolChoice`) and the
`model-call-guard` span (`gca.availability_guard = invalid_structured`), but
`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` was not updated and
now contradicts the code.
**Solution:** Edit only the "Availability guard" subsection, the Testing list and the
Specifications list of that doc, and add `openrouterToolChoice` / `require_parameters` to the
doc's `docs/conditional-docs.md` condition (neither term appears anywhere in the index today, so it
is not otherwise discoverable). Documentation only; no code or test change.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Specifications list and the guard's header paragraph (doc lines 3 to 86)

- Append `- specs/issue-228-adw-ae55bcf9-sdlc_planner-guard-claim-matching-require-parameters.md`
  and `- specs/patch/patch-adw-ae55bcf9-document-guard-claim-matching.md` to the end of the
  **Specifications** list (after line 26).
- Line 72: `Issues #141, #168, #177, #183, #188, #189 and #215.` becomes
  `Issues #141, #168, #177, #183, #188, #189, #215 and #228.`
- Line 76 signature: add `guardChecked` after `ownStays`:
  `decideAvailabilityGuard({ claims, checked, checkedResults, requested, quoted, today, replyText, ownStays, guardChecked })`.
- At the end of the Inputs sentence (after "...is never checked)." on line 86) add: `guardChecked`
  (optional, default `[]`, issue #228): the stays the guard itself checked before this reply was
  regenerated; the first pass passes nothing, the recheck in `guest-reply.ts` passes
  `guard.decision.stays`.

### Step 2: Structured reply and forced tool choice bullets (doc lines 88 to 104)

- Lines 90 to 91: replace "at most 5 (`MAX_CLAIMS`); `reply` must be non-empty after trim.
  `parseReplyOutput` returns `null` for any invalid input." with: "`reply` must be non-empty after
  trim. Since issue #228 a longer list is not rejected: `parseReplyOutput` keeps the first 10
  (`MAX_CLAIMS`), so a runaway list never fans out into more server-side checks, and the ranges of
  dropped claims are judged like unclaimed ranges (by the backstop). `parseReplyOutput` returns
  `null` for any other invalid input."
- Lines 96 to 100: replace "Since issue #215 `src/lib/openrouter.ts` (`injectProviderExclusions`,
  the fetch override, because the `providerOptions.openai` schema is closed) adds
  `provider.require_parameters: true` next to `provider.ignore` on every OpenRouter request of the
  shared client, so OpenRouter routes only to providers that honour every sent parameter,
  `tool_choice` included." with: "`src/lib/openrouter.ts` builds two clients from one factory
  (`injectProviderExclusions(init, requireParameters)`, the fetch override, because the
  `providerOptions.openai` schema is closed); both send `provider.ignore` and `usage.include`.
  Since issue #228 only `openrouterToolChoice`, used by the guest reply calls in `reply-model.ts`,
  adds `provider.require_parameters: true`, so OpenRouter routes those calls only to providers that
  honour every sent parameter, `tool_choice` included (issue #215 had added it to every request).
  Embeddings, the M1 agent, the judges and the evals use the plain `openrouter` client, without
  `require_parameters`." Keep the following sentence ("If a provider rejects `required` ... (fail
  closed).") and the rest of the bullet unchanged.

### Step 3: Backstop bullet and the new recheck rule (doc lines 123 to 136)

- In the Backstop bullet, replace "a range that is one of the claims, has a definite result in
  `checked`, or is one of `ownStays` needs nothing; any other range joins the claims and quoted
  stays to verify and goes through the check path." with: "a range that is one of the claims or
  one of `ownStays` needs nothing. Since issue #228 an unclaimed range is backed only when its
  result in this run starts with `AVAILABLE_PREFIX` (`Available:`); a range with no result, or with
  any other definite result (`Not available:`, in the past, too far ahead), joins the claims and
  quoted stays to verify and goes through the check path: it is re-checked server-side and the
  reply is regenerated once (the result and the `send_reply` description ask for every stated stay
  with its value); on the recheck anything but `send` holds, so a reply that still leaves it
  unclaimed is held."
- Replace the accepted trade-offs sentence "Accepted trade-offs: a dateless claim ("Yes, it is
  available!") with empty claims is sent, and so is an unclaimed sentence whose range already has a
  result in this run, even if its wording contradicts that result (the defence is the claim list,
  compared with its result); ranges `parseStays` cannot read ("next weekend", "the 8th until the
  14th") are judged only by the claims." with: "Accepted trade-offs: a dateless claim ("Yes, it is
  available!") with empty claims is sent, and so is an unclaimed range whose result is
  `Available:` (its wording is not read); ranges `parseStays` cannot read ("next weekend", "the 8th
  until the 14th") are judged only by the claims."
- Insert a new bullet right after the Backstop bullet: "Guard-checked ranges (issue #228): after
  the claims-vs-results lookup, every stay in `guardChecked` that `parseStays(replyText, today)`
  finds in the reply text (no availability-word gate: the guard checked that range itself) must be
  one of the claims, otherwise `escalate`; the existing claims-vs-results comparison then enforces
  the matching value. A regenerated reply that no longer names the range is sent."

### Step 4: Outcomes and span bullets (doc lines 150 to 171)

- In "Outcomes in `guest-reply.ts`", change "(no new step, the memoized `today`, and
  `ownStays: guard.ownStays`)" to "(no new step, the memoized `today`, `ownStays: guard.ownStays`
  and `guardChecked: guard.decision.stays`)".
- At the end of the span bullet (after "...told apart from a wrong claim.") add: "Since issue #228
  the `model-call-guard` step also sets `gca.availability_guard = invalid_structured` on its own
  span when the regenerated reply has no valid `send_reply` call (set inside the step, so a replay
  does not set it twice); a valid regenerated reply sets no value there."

### Step 5: Testing line, conditional-docs, checks

- After the "Issue #215" bullet in Testing (line 201) add: "- Issue #228:
  `availability-guard.unit.test.ts` "a range the server checked must be claimed with a matching
  value (issue #228)" (scenario B: an unclaimed yes over `Not available:` is checked; scenario A: a
  recheck that repeats the unclaimed suggestion is not sent; a guard-checked range left unclaimed
  holds even when `Available:`; a guard-checked claim must match; a claimed refusal and an
  unclaimed `Available:` range are sent; "a reply naming 11 ranges whose first 10 claims are kept")
  and the backstop cases for an unclaimed refusal and too far ahead answer; `guest-reply.unit.test.ts`
  "an unclaimed too far ahead answer that names the range the run already checked (issue #228)",
  "the regenerated reply's span value (issue #228)" and the scenario A / B runs (a yes with no
  claims over `Not available:` is regenerated and held, a claimed refusal is saved with no guard
  check); `reply-tool.unit.test.ts` (keeps the first 10 of 11 claims, accepts 10);
  `reply-model.unit.test.ts` (the reply uses `openrouterToolChoice`); `openrouter.unit.test.ts`
  (the plain body has no `require_parameters`, the tool-choice body has it, other provider fields
  kept)."
- In Notes (line 211) change "for issues #189 and #215" to "for issues #189, #215 and #228".
- `docs/conditional-docs.md` line 294 (the guard condition of this doc's entry in the
  guest-communication-agent section): append ", or `require_parameters` / `openrouterToolChoice` in
  `src/lib/openrouter.ts` (which OpenRouter calls require every parameter)" before the line ends.
- Write no em-dash (U+2014) anywhere; use commas, colons or parentheses.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn prettier --check .` (if it fails, `yarn prettier --write .` then re-check)
2. `yarn check:em-dash`
3. `yarn knip`
4. `yarn turbo run test --filter=./apps/guest-communication-agent` (unchanged code; confirms the
   documented describe names exist and pass)
5. `git diff --stat` shows only the two Markdown files and this patch plan changed.

## Patch Scope

**Lines of code to change:** about 40 lines of Markdown, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks; the agent unit tests run unchanged as a
sanity check that the named test blocks exist.
