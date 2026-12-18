# Patch: Update the docs for the structured availability claims (spec step 13)

## Metadata

adw_id: `99fa1fdd`
review_change_request: `Issue #1: Spec step 13 (Update the documentation) was not done. The feature doc still describes removed code (findDates, mayRegenerate, toolChoice "none" for model-call-guard), tenant-agent-guest-reply.md:40 still says model-call-<round> uses toolChoice auto/none, neither doc nor docs/conditional-docs.md mentions send_reply, availability_claims or reply-tool.ts, and there is no note that the paid eval baseline (#145) needs a re-run. Resolution: do step 13 as written. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-189-adw-99fa1fdd-sdlc_planner-structured-availability-claims.md`
**Issue:** The code of issue #189 landed (`reply-tool.ts`, forced tool choice in `reply-model.ts`,
claims-based `availability-guard.ts`, trimmed `stay-text.ts`), but step 13 was skipped. The feature
doc `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` still documents
`findDates` (lines 95, 106, 113, 124), `mayRegenerate` (line 147), the old guard input
(`calendarCalled`, `guestTexts`, line 70) and `toolChoice: "none"` for `model-call-guard` (line 151).
`apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md:39-61` still says `auto`/`none`
and describes the prose-based guard. `docs/conditional-docs.md` names none of `send_reply`,
`availability_claims`, `reply-tool.ts`.
**Solution:** Documentation only, no code change. Rewrite the "Availability guard" section and the
tests list of the feature doc to match the current code, fix the guard paragraph of the guest-reply
doc, and extend two entries of the conditional-docs index. Facts come from the code on this branch:
`src/tenant-agent/reply-tool.ts`, `reply-model.ts` (`sdkToolChoice`, lines 43-53),
`availability-guard.ts` (whole file, 80 lines), `guest-reply.ts` (lines 287-440).

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the "Availability guard" section of `tenant-agent-availability-quote.md`

- Spec list (lines 3-20): add
  `- specs/issue-189-adw-99fa1fdd-sdlc_planner-structured-availability-claims.md` after the #188
  line, and `- specs/patch/patch-adw-99fa1fdd-update-structured-claims-docs.md` after it.
- Replace the intro (line 66 onwards: "Issues #141, #168, #177 and #183 ...") and the signature line
  with: issues #141, #168, #177, #183, #188 and #189. Since #189 the guard reads the final reply's
  structured claims, not its prose. Signature:
  `decideAvailabilityGuard({ claims, checked, checkedResults, requested, quoted, today, replyText })`.
- Add bullets, in this order:
  - Structured reply (`src/tenant-agent/reply-tool.ts`): the final model call answers through the
    `send_reply` tool (`SEND_REPLY`, no `execute`), input `{ reply, availability_claims }`; each
    claim is `{ checkIn, checkOut, claim: "available" | "not_available" }`, at most 5
    (`MAX_CLAIMS`); `reply` must be non-empty after trim. `parseReplyOutput` returns `null` for any
    invalid input. `send_reply` is never in `toolCalls`, `turn.messages` or the eval runner's
    recorded tool calls.
  - Forced tool choice (`reply-model.ts`, `sdkToolChoice`): `toolChoice: "any"` maps to the SDK's
    `required` (some tool must be called, `send_reply` included); `"reply"` forces `send_reply`.
    Why a tool call and not JSON schema / structured outputs: OpenRouter lists `tool_choice` for
    every provider of `deepseek/deepseek-v4-pro` but `structured_outputs` for only some, and
    `@ai-sdk/openai` `providerOptions` cannot add `require_parameters` (landmine in
    `src/lib/openrouter.ts`), so a forced tool call works on every endpoint the router may pick. If
    a provider rejects `required` or a named tool choice, every reply holds (fail closed).
  - Exact match: every claim, and every `get_quote` input when a quote was returned, needs a
    definite `check_availability` result for exactly the same `checkIn`/`checkOut` in this run;
    missing ones return `check` with those stays. Then `available` needs a result starting with
    `AVAILABLE_PREFIX` ("Available:") and `not_available` one starting with `NOT_AVAILABLE_PREFIX`
    ("Not available:"); any mismatch escalates. A wider or overlapping checked window does not
    count.
  - Null holds: `claims === null` (missing, plain-text or invalid `send_reply`, or a memoized
    pre-#189 `model-call-<round>` without `availabilityClaims`) returns `escalate`.
  - Backstop: with an empty `availability_claims`, a reply whose `normalizeText` output matches
    `AVAILABILITY_WORD_PATTERN` and names a date range (`parseStays`) goes through the check path
    for those stays. List the word list as in the code: available, unavailable, availability,
    vacant, taken, disponivel(s), disponibilidade, livre(s), disponible, disponibilidad, libre(s),
    frei, verfugbar, the `ocupad` stem, "is/are/be/still/it free" and "free from/on/for/between".
    Booked and reserved words are not in it (they describe the guest's own booking). Accepted
    trade-off: a dateless claim ("Yes, it is available!") with empty claims is sent.
  - Removed heuristics (issue #189): the prose stay gate and its clause and amenity rules (#177,
    #183), the newest-of-last-10 guest messages stay source (#188, `guestTexts`), `calendarCalled`,
    the outside-every-window date rule, `findDates` and `mayRegenerate`.
- Shorten the stay parser bullet (lines 94-106) to: `src/tenant-agent/stay-text.ts` exports
  `normalizeText` (NFKD, marks stripped, lowercase, en dash to `-`) and `parseStays(text, today)`,
  used only by the backstop; keep a one-line summary of the forms it reads, drop every `findDates`
  sentence.
- Delete the "Decision, in order (since issue #183)" list (lines 110 onwards) and replace it with
  the three outcomes: `send`, `check` (stays), `escalate`.
- Outcomes in `guest-reply.ts` (lines 144-158): keep the `availability-guard-<i>` server-side check
  text; replace the `mayRegenerate` sentences with: when every result is definite the reply is
  regenerated once with `toolChoice: "reply"` (forced `send_reply`) as step `model-call-guard`,
  the guard's stays and results join `checked`/`checkedResults`, and `decideAvailabilityGuard`
  runs again inline on `regenerated.availabilityClaims ?? null` (no new step, memoized `today`);
  anything but `send` holds. Keep the `readGuardStep` sentence. Remove "the same `guestTexts`".
- Check the rest of the file for `findDates`, `mayRegenerate`, `calendarCalled`, `guestTexts`,
  `"none"` with `grep -n` on this single file and fix every hit.

### Step 2: Update the Testing and Notes of `tenant-agent-availability-quote.md`

- Reword the #177, #183 and #188 entries (lines 190-192) to name the rewritten `describe` blocks
  in `tests/tenant-agent/availability-guard.unit.test.ts`: "needs a result for exactly the claimed
  dates (issues #141, #177)", "compares each claim with the calendar (issue #183)", "sends replies
  with no claims that are not about a stay (issues #141, #183, #188)"; drop wording about guest
  messages, clauses and the 10-message window. Reword the #168 entry if it names `findDates`.
- Add an "Issue #189" entry: `availability-guard.unit.test.ts` "a missing or invalid structured
  reply (issue #189)" plus the backstop block "the backstop for a reply with no claims (issues
  #141, #168)"; `reply-tool.unit.test.ts` (`parseReplyOutput` rejects every malformed object);
  `reply-model.unit.test.ts` (forced `required` / `send_reply` tool choice, `send_reply` parsing,
  invalid input to `null` without throwing, a mixed round drops `send_reply`);
  `guest-reply.unit.test.ts` (plain-text or old-shape memoized reply held, a claim checked and
  regenerated with `"reply"`, step ids unchanged); `prompt.unit.test.ts` "answers through
  send_reply and records every availability statement (issue #189)".
- Notes: add "The paid eval baseline (#145, `evals/baseline.json`) must be re-run for issue #189
  (`yarn workspace guest-communication-agent eval`, real model, costs money; the owner runs it, the
  test phase does not)."

### Step 3: Update `tenant-agent-guest-reply.md` (lines 39-61)

- `model-call-<n>` bullet: replace "(`toolChoice` `auto`, `none` on `model-call-3`, so the last call
  must answer)" with "(`toolChoice` `any` (SDK `required`), `reply` (forced `send_reply`) on
  `model-call-3`, so the last call must answer through `send_reply`)". Add: an empty or invalid
  final reply (`send_reply` missing or failing `parseReplyOutput`) no longer throws; it is carried
  as `availabilityClaims: null` and held (`HOLDING_REPLY_TEXT`, question escalated).
- Guard bullet: issues #141, #168, #177 and #189; `decideAvailabilityGuard` reads the final reply's
  structured `availability_claims` (exact `checkIn`/`checkOut` match with a definite result in this
  run) plus `get_quote` inputs, with the date-range backstop for a reply without claims; replace
  "dates from the reply, `get_quote` or the newest of the last 10 guest messages" and the clause,
  amenity and outside-window sentences accordingly; `model-call-guard` uses `toolChoice` `reply`;
  the regenerated reply is guarded again inline on its own claims. Keep the host-only top match,
  secret check and `save-reply` sentences.

### Step 4: Update `docs/conditional-docs.md`

- Line 287 (`tenant-agent-availability-quote.md` entry): change the condition to "When changing the
  availability guard (`availability-guard.ts`, the stay parser `stay-text.ts`), the structured
  claims (`send_reply`, `availability_claims`, `reply-tool.ts`) or which replies need a
  `check_availability` call".
- `tenant-agent-guest-reply.md` entry (line 231 onwards): append the condition "When changing the
  reply model's tool choice or the structured final reply (`reply-model.ts`, `reply-tool.ts`)" at
  the end of its Conditions list.
- Write no em-dash in any file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (on failure: `yarn prettier --write .`, then re-check).
- `yarn check:em-dash`
- `grep -n "findDates\|mayRegenerate\|calendarCalled\|guestTexts" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
  returns nothing except inside the "Removed heuristics" bullet.
- `grep -n "send_reply\|availability_claims\|reply-tool.ts" docs/conditional-docs.md` shows both
  entries.
- `yarn turbo run test --filter=./apps/guest-communication-agent` (no code change; confirms the
  branch still passes before commit and push hooks).

## Patch Scope

**Lines of code to change:** ~0 code; ~80 to 120 documentation lines across three files
**Risk level:** low
**Testing required:** prettier, em-dash check and greps on the edited docs; the unit test run only
confirms nothing else regressed.
