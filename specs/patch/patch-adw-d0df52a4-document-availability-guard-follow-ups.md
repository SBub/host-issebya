# Patch: Document the issue #215 availability guard follow-ups

## Metadata

adw_id: `d0df52a4`
review_change_request: `Issue #1: Spec step 7 (Documentation) was not done. tenant-agent-availability-quote.md, supabase/app_docs/booking-schema.md and docs/conditional-docs.md are unchanged; the availability doc is now wrong (it says @ai-sdk/openai providerOptions cannot add require_parameters, describes the backstop as running only with empty claims, and mentions neither ownStays, the 2000-token limit, the -length retry nor the structured-data warning). Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-215-adw-d0df52a4-sdlc_planner-availability-guard-follow-ups.md`
**Issue:** Step 7 of the spec (Documentation) was skipped. No tracked `.md` outside `specs/`
mentions `conversation_guest_stays`, `invalid_structured` or issue #215, and the "Availability
guard" section of `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` now
contradicts the code: `src/lib/openrouter.ts` sends `provider.require_parameters: true`, the
backstop runs on every reply and compares, `MAX_OUTPUT_TOKENS` is 2000 with one
`${stepId}-length` retry, and a reply without structured data logs a warning and has its own span
value.
**Solution:** Docs only, no code change. Update the "Availability guard" section, the spec list and
"Testing" of the availability doc; add `public.conversation_guest_stays()` (and this spec) to
`supabase/app_docs/booking-schema.md`; extend the availability-guard condition in
`docs/conditional-docs.md`. No em-dash anywhere (use commas, colons or parentheses).

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `supabase/app_docs/booking-schema.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Availability doc, spec list and "Availability guard" section

In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`:

- Spec list (lines 5 to 24): append
  `- specs/issue-215-adw-d0df52a4-sdlc_planner-availability-guard-follow-ups.md` and
  `- specs/patch/patch-adw-d0df52a4-document-availability-guard-follow-ups.md`.
- Line 70: `Issues #141, #168, #177, #183, #188 and #189.` becomes
  `Issues #141, #168, #177, #183, #188, #189 and #215.`
- Signature (line 74): add `ownStays` to
  `decideAvailabilityGuard({ claims, checked, checkedResults, requested, quoted, today, replyText, ownStays })`
  and to the inputs list: `ownStays` (the guest's own confirmed stays on this unit, issue #215,
  read with `store.guestStays()`, the RPC `public.conversation_guest_stays()`, inside the memoized
  `availability-guard` step, so a replay and the recheck use the same list; the calendar reports
  them as busy, so a reply about the guest's own stay is never checked). `replyText` is "used only
  by the backstop" still holds.
- Forced tool choice bullet (lines 87 to 93): replace the clause "and `@ai-sdk/openai`
  `providerOptions` cannot add `require_parameters` (landmine in `src/lib/openrouter.ts`), so a
  forced tool call works on every endpoint the router may pick" with: "Since issue #215
  `src/lib/openrouter.ts` (`injectProviderExclusions`, the fetch override, because the
  `providerOptions.openai` schema is closed) adds `provider.require_parameters: true` next to
  `provider.ignore` on every OpenRouter request of the shared client, so OpenRouter routes only to
  providers that honour every sent parameter, `tool_choice` included." Keep the last sentence (a
  provider that rejects the choice holds, fail closed). Add to the same bullet: the prompt rule and
  the `send_reply` description ask the model to list EVERY stay the reply says is free or taken,
  including suggested and unchecked dates (the server checks each); a missing
  `availability_claims` key reads as `[]` (`.default([])` in `reply-tool.ts`).
- Add a bullet after the forced tool choice bullet, "Output limit": `MAX_OUTPUT_TOKENS` in
  `reply-model.ts` is 2000 (the `send_reply` JSON plus a reasoning model's thinking tokens). A
  completion with finish reason `length` is returned with `truncated: true` instead of throwing
  (even when empty), and `modelCall` in `guest-reply.ts` retries it once as its own step
  `${stepId}-length` (for example `model-call-0-length`, `model-call-guard-length`; one `llm_call`
  row per paid call, the cut reply counts in the turn's tokens). The retry is used whatever its
  finish reason; there is no second retry.
- Replace the Backstop bullet (lines 101 to 107) with: since issue #215 the backstop runs on every
  reply, not only when `availability_claims` is empty. Each range the reply names next to an
  availability word (`normalizeText` matches `AVAILABILITY_WORD_PATTERN`, ranges from
  `parseStays`) is compared with the run's facts: a range that is one of the claims, has a definite
  result in `checked`, or is one of `ownStays` needs nothing; any other range joins the claims and
  quoted stays to verify and goes through the check path. The word list stays the only gate (without
  it every reply naming a range, such as check-in and check-out times, would cost a check and a
  paid regeneration). Keep the word list sentence and the "Booked and reserved words" sentence.
  Replace the old trade-off sentence with: accepted trade-offs: a dateless claim ("Yes, it is
  available!") with empty claims is sent, and so is an unclaimed sentence whose range already has a
  result in this run, even if its wording contradicts that result (the defence is the claim list,
  compared with its result); ranges `parseStays` cannot read ("next weekend", "the 8th until the
  14th") are judged only by the claims.
- Add a bullet after "Null holds", "Structured-data warning": a final reply with no valid
  `send_reply` call logs `UNSTRUCTURED_REPLY_LOG` ("[guest-reply] reply without structured data")
  with only `{ runId, model }`, never the reply text: inside the `availability-guard` step for the
  loop reply, and inside the `model-call-guard` step for the regenerated reply (so an Inngest replay
  does not log it twice); a cut reply logs only on its last attempt.
- Outcomes bullet in `guest-reply.ts` (lines 121 to 132): the recheck after `model-call-guard` also
  passes `ownStays: guard.ownStays`. `readGuardStep` reads three shapes: `{ decision, today,
ownStays }`, `{ decision, today }` (pre-#215, `ownStays` reads as `[]`, fail closed: the stay is
  checked) and the pre-#176 `{ action }`.
- Last bullet (lines 136 to 137): the span attribute `gca.availability_guard` is
  `guardSpanValue(claims, decision)`: `invalid_structured` when the claims are `null` (a provider
  that ignored the forced call, a cut or malformed object), else the decision's action, so a missing
  structured reply is told apart from a wrong claim.

### Step 2: Availability doc, "Testing"

- After the "Issue #189" line (line 166) add an "Issue #215" line:
  `supabase/tests/conversation_guest_stays.test.sql` (the RPC's access and rows);
  `availability-guard.unit.test.ts` "the backstop compares with the run's facts (issue #215)" (an
  unclaimed suggestion next to a claimed refusal is checked, a range with a matching result or a
  claim is sent, a booked guest's own stay is sent and checked for anyone else) and "pins replies
  the date parser has no range for (issue #215)"; `guest-reply.unit.test.ts` (no guard check for a
  range already checked or the guest's own stay, the unclaimed suggestion checked and regenerated,
  "a reply cut by the output limit", the structured-data warning, `guardSpanValue`);
  `reply-model.unit.test.ts` (`truncated`); `reply-tool.unit.test.ts` (`sendReplyTool` asks for
  every stated stay, missing `availability_claims` reads as `[]`); `agent-db.unit.test.ts`
  (`guestStays`); `tests/lib/openrouter.unit.test.ts` (`require_parameters`);
  `prompt.unit.test.ts` (the every-stay rule).
- In "Notes" line 176 change "must be re-run for issue #189" to "must be re-run for issues #189 and
  #215".

### Step 3: `supabase/app_docs/booking-schema.md`

- Append `- \`specs/issue-215-adw-d0df52a4-sdlc_planner-availability-guard-follow-ups.md\`` to the
  spec list (after line 18).
- After the `### \`public.guest_trips()\`` section (around line 594) add:

  ```md
  ### `public.conversation_guest_stays()` (issue #215)

  - Migration `20261218103006_conversation_guest_stays.sql`. Security definer, stable, read only,
    executable by `authenticated` but agent token only: without `private.agent_conversation_id()`
    it raises 42501 (a member, a guest, a tenant token). Returns `(check_in, check_out)` (`'[)'`,
    check-out exclusive), the confirmed bookings of the token conversation's guest on that
    conversation's unit, in the token's tenant (`private.agent_tenant_id()`), oldest first. Holds,
    cancelled bookings and other guests' or other units' bookings are not returned. `booking` keeps
    no agent policy: this is the agent's only read of it, used by the tenant agent's availability
    guard (`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`). pgTAP:
    `supabase/tests/conversation_guest_stays.test.sql`.
  ```

- RLS section bullet "No agent, anon or public policy" (line 330): append "(the agent reads its
  guest's confirmed stays only through `public.conversation_guest_stays()`)".

### Step 4: `docs/conditional-docs.md`

- Line 293, the availability-guard condition of the `tenant-agent-availability-quote.md` entry:
  append ", the guest's own stays (`ownStays`, `conversation_guest_stays`), the structured-data
  warning and `invalid_structured` span value, or the reply output limit and its `-length` retry"
  before the end of the condition. Keep the entry's other conditions unchanged.

### Step 5: Check format and em-dash

- `yarn prettier --write` on the three files if the check fails, then re-run the checks below.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn check:em-dash`
- `git grep -l -e conversation_guest_stays -e invalid_structured -e "issue-215" -- '*.md' ':!specs/'`
  lists all three edited docs (tenant-agent-availability-quote.md, booking-schema.md,
  conditional-docs.md).
- `git grep -n "cannot add" -- apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  returns nothing.
- `yarn knip` (no code change, confirms the tree still passes the pre-commit checks).

## Patch Scope

**Lines of code to change:** about 60 lines of Markdown across three docs, no code.
**Risk level:** low
**Testing required:** format and em-dash checks only; no source, test or migration changes.
