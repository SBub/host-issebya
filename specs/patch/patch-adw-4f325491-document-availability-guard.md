# Patch: document the availability guard and correct the #129 eval findings

## Metadata

adw_id: `4f325491`
review_change_request: `Issue #1: Step 10 (documentation) is not done at all: the branch touches none of apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md, app_docs/tenant-agent-availability-quote.md, app_docs/tenant-agent-guest-reply.md or docs/conditional-docs.md. (a) the offline-evals doc still says the #129 failures were "replies were right but the checks are stricter than the prompt"; (b) the guard has no How it works, Specifications or Testing entry in the availability-quote doc; (c) the guest-reply Flow does not list the availability-guard step between the tool loop and secret-check; (d) the conditional-docs entry lacks the "When changing the availability guard" condition; (e) no doc notes that the eval's tools_called counts only the model's own tool calls. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-141-adw-4f325491-sdlc_planner-guard-unchecked-availability-claims.md`
**Issue:** Spec step 10 was skipped. The code guard (`src/tenant-agent/availability-guard.ts`, wired into `guest-reply.ts` as steps `availability-guard`, `availability-guard-<i>`, `model-call-guard`, before `secret-check`) is undocumented, the offline-evals doc still carries the unsupported "replies were right" explanation of the #129 failures, and `docs/conditional-docs.md` has no condition for the guard.
**Solution:** Documentation-only edits to three app_docs files and the index, following spec step 10. The baseline was not regenerated on this branch (`git diff origin/develop...HEAD -- apps/guest-communication-agent/evals/baseline.json` is empty), so the offline-evals doc keeps the #129 run reference, rates and Cost numbers and states explicitly that they are still the #129 baseline and that regeneration (spec step 9) is pending. Never invent new numbers.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Correct "Updating the baseline on purpose" in `tenant-agent-offline-evals.md`

- Keep the first two paragraphs. In the third paragraph ("The committed baseline was written by full run `2026-12-17T12:21:47.165Z` ..."), add a sentence: the baseline is still the one from issue #129; issue #141 changed the prompt, added the code guard and changed one case, and regenerating the baseline on that agent (`yarn workspace guest-communication-agent eval --repeat 3 --check --update-baseline`) is pending, so its `availability` (66.7, 24/36) and `host_answer` (55.6, 5/9) rows predate the fix.
- Keep the first sentence of the last paragraph (the failed `category.availability` row, p 0.007, accepted because the case set changed, 21/21 on the 7 old cases, failures from the 5 new cases). Replace everything from "In those the replies were right but the checks are stricter than the prompt" to the end of that paragraph with what the #129 report showed:
  - in 7 of the 8 failing runs of the `availability-season-*` cases the agent called only `get_quote` and quoted without `check_availability`;
  - in `availability-season-boundary` repeat 1 the agent told the guest "The room is available from 18 to 21 February 2027" without calling `check_availability` (an unchecked claim sent to a guest);
  - `availability-no-guest-count` repeat 0 and `availability-season-inside` repeat 1 failed the `grounded` judge check;
  - `availability-date-without-year` failed `must_include` 0/3: the tool call had `2027-02-03`, the reply wrote "3 February 2027";
  - `host-answer-portuguese` failed `must_include_any` 0/3: the agent ignored the host's Portuguese answer in the thread.
- Then a short paragraph on how issue #141 fixed it: the prompt now requires `check_availability` for the exact dates before stating availability or a dated price (`get_quote` together with it in the same round) and names the host's messages as an answer source; the code guard in `guest-reply.ts` re-checks or escalates an unchecked claim or quote (see `tenant-agent-availability-quote.md`); `availability-date-without-year` now uses `mustIncludeAny` accepting the ISO date or "3 February 2027" style forms; the season cases and `host-answer-portuguese` expectations are unchanged.
- Add one sentence: the eval's `tools_called` / `tools_not_called` checks count only the model's own tool calls, never the guard's server-side `check_availability`, so the season cases still measure whether the prompt makes the model call it.
- In `## Cost`, prefix the existing sentence so it reads as the #129 run ("The #129 run that wrote the current baseline: ...") and add that the #141 regeneration is pending; leave the numbers as they are.

### Step 2: Document the guard in `tenant-agent-availability-quote.md`

- Under `**Specifications:**`, append `- specs/issue-141-adw-4f325491-sdlc_planner-guard-unchecked-availability-claims.md`.
- Under `## How it works`, after the "Agent side" bullet list and before the "Web side" paragraph, add a `### Availability guard` part (issue #141):
  - What it enforces: a reply that quotes a stay or says dates are free or taken is sent only when `check_availability` ran for those dates in this run. Module `src/tenant-agent/availability-guard.ts`, `decideAvailabilityGuard({ checked, requested, quoted, replyText })`, pure.
  - Claim detection: an availability word (English, Portuguese, Spanish, German, accents stripped; `free` only as "is/are/be/still free" or "free from/on/for/between", so "free parking" and "feel free" never match) together with a date (ISO, or day number next to a month name in either order). A word without a date (e.g. "send me your dates so I can check availability") is no claim.
  - Decision table (from spec step 3): no quote and no claim: `send`; known stays (the `get_quote` inputs plus adjacent ISO date pairs in the reply) not all in `checked`: `check(missing)`; all known stays checked and at least one check ran: `send`; nothing known and nothing checked: `escalate`.
  - Outcomes in `guest-reply.ts`: `check` runs `check_availability` server-side as steps `availability-guard-<i>`, appends the tool call and result to the messages and `turn.messages`, then regenerates the reply once with `toolChoice: "none"` as step `model-call-guard`; if any result is neither available nor not available (stale calendar, error), no model call is made and the run holds. `escalate` (and a `check` that cannot confirm) escalates the guest question and saves `HOLDING_REPLY_TEXT`. Fail closed: an unverified claim is never sent.
  - It runs after the tool loop and before `secret-check` and `save-reply`; the decision is in span `tenant_agent.availability_guard` with attribute `gca.availability_guard`.
- In the `src/tenant-agent/prompt.ts` bullet, add one sentence: since issue #141 the rule requires `check_availability` for the exact dates before stating availability or the price of a dated stay, with `get_quote` in the same round for a price.
- Under `## Testing`, add a bullet "Issue #141": `tests/tenant-agent/availability-guard.unit.test.ts` (send/check/escalate decisions, no claim for "free parking" or a request for dates, Portuguese/Spanish/German claims, month-first dates); `tests/tenant-agent/guest-reply.unit.test.ts` (a quote without `check_availability` is re-checked and the regenerated reply is saved; replay reuses `availability-guard-0` and `model-call-guard`; a guard check that cannot confirm escalates and holds; a claim with no tool escalates and holds); `prompt.unit.test.ts` covers the new availability rule and the host's messages as a source; `availability-date-without-year` accepts either date form.

### Step 3: Add the guard step to the Flow in `tenant-agent-guest-reply.md`

- In `## Flow`, between the `model-call-<n>` and `tool-<n>-<i>` bullet and the `save-reply` bullet, add a bullet:
  `availability-guard`, `availability-guard-<i>`, `model-call-guard` (issue #141): after the tool loop and before `secret-check`, `decideAvailabilityGuard` decides whether the final reply may be sent. A quote or a dated availability claim whose stay `check_availability` did not check in this run is re-checked server-side (`availability-guard-<i>`) and the reply is regenerated once with `toolChoice` `none` (`model-call-guard`); when the check cannot confirm, or a claim names no known dates, the question is escalated and `HOLDING_REPLY_TEXT` is saved. The secret check and `save-reply` use the reply actually sent. Details: `tenant-agent-availability-quote.md`.

### Step 4: Index the condition in `docs/conditional-docs.md`

- In the `## apps/guest-communication-agent` section, entry `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (the one whose first condition is "When changing the `check_availability` or `get_quote` tools ..."), append the condition line:
  `    - When changing the availability guard (\`availability-guard.ts\`) or which replies need a \`check_availability\` call`
- Do not touch the `supabase` or `apps/web` entries for that file.

### Step 5: Format and em-dash check

- Use plain hyphens and colons only; no em-dashes. Run `yarn prettier --write` on the four files if `--check` reports them.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the edited Markdown is formatted.
- `yarn knip` - unchanged (docs only), must still pass.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unchanged code, tests still pass.
- `grep -n 'stricter than' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md; grep -n 'availability-guard' apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md docs/conditional-docs.md` - expect no "stricter than" line and at least one guard line per file.
- `grep -rn $'\xe2\x80\x94' apps/guest-communication-agent/app_docs docs/conditional-docs.md specs/patch/patch-adw-4f325491-document-availability-guard.md || true` - expect no output.

## Patch Scope

**Lines of code to change:** about 50 lines of Markdown, no code
**Risk level:** low
**Testing required:** prettier, knip and the workspace unit tests to confirm no regression; grep checks for the replaced paragraph, the new guard entries and em-dashes.
