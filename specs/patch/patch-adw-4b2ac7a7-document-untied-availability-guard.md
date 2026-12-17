# Patch: Document the issue #177 availability guard contract

## Metadata

adw_id: `4b2ac7a7`
review_change_request: `Issue #1: Spec step 8 (Documentation) was not implemented. apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md still documents the removed contract (mentionsDate, calendarToolRan, guestText) and has no Issue #177 tests line or spec entry. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-177-adw-4b2ac7a7-sdlc_planner-guard-untied-availability-claims.md`
**Issue:** Step 8 of the spec was skipped. The "Availability guard" section of `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` still names `mentionsDate(text)` (removed from `stay-text.ts`), the old inputs `calendarToolRan` and `guestText`, the old escalation rule (6), and the exported `AVAILABLE_PREFIX` / `NOT_AVAILABLE_PREFIX` (now private behind `isDefiniteAvailability`). It lacks the new signature, the guest-history rule, the stay-claim vs amenity-clause rule, the hard rule, checked windows and day-only ordinals, the too-far-ahead / in-the-past definite answers, the `readGuardStep` old-shape reader, an "Issue #177" tests line and the spec link.
**Solution:** Docs-only edit of that one file so it matches the code on this branch (`src/tenant-agent/availability-guard.ts`, `stay-text.ts`, `availability-tool.ts`, `guest-reply.ts`). No code or test change. `docs/conditional-docs.md` already indexes this doc for guard changes: no new entry.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the spec to the Specifications list

- After `- specs/issue-168-adw-33f833c7-sdlc_planner-availability-guard-guest-dates-recheck.md` (line ~13) add `- specs/issue-177-adw-4b2ac7a7-sdlc_planner-guard-untied-availability-claims.md`.

### Step 2: Rewrite the intro and inputs of "Availability guard" (lines ~57 to ~65)

- Intro: "Issues #141, #168 and #177." A reply with a stay claim, or a quote, is sent only when every stay the reply, `get_quote` or the newest of the last 10 guest messages that names a stay had a definite `check_availability` result in this run, and every date it names lies inside a checked window.
- Signature: `decideAvailabilityGuard({ checked, checkedResults, requested, quoted, guestTexts, today, replyText })`, pure.
- Inputs: `checked` (stays with a definite result), `checkedResults` (the texts of those definite results), `requested` (the `get_quote` inputs), `quoted`, `guestTexts` (the guest messages, newest first), `today` (unchanged wording: property zone, `todayIn`, memoized in the `availability-guard` step result), `replyText`. Drop `calendarToolRan` and `guestText`.

### Step 3: Update the claim, parser and decision bullets (lines ~67 to ~93)

- Availability words bullet: keep `CLAIM_PATTERN` / `ASK_DATES_PATTERN` text; add that a stay claim is a clause (split on `. ! ? ;`, newline and and/but/e/mas/y/pero/et/mais/und/aber) with an availability word and no amenity word (`AMENITY_PATTERN`: parking, check-in/out, pool, sofa, cot, wi-fi, breakfast, towels, kitchen, terrace, transfer and their Portuguese/Spanish forms; a heuristic list to extend when a false hold shows up). So "parking is available" sends and "parking is available and the 8th is free" is a claim.
- Stay parser bullet: replace "`parseStays(text, today)` and `mentionsDate(text)`" with "`parseStays(text, today)` and `findDates(text, today)`". Add the two #177 forms: an optional `the` after a range separator ("the 8th to the 14th of January") and "DATE [,] for N nights" (`for`/`por`/`pour`/`fur`, 1 to 365, night words in the five languages; check-out is check-in plus N). Replace the last sentence about `mentionsDate` with: `findDates` returns the resolved single dates (ISO, numeric, a day next to a month name, `may` excluded, same year rule) and the day-only ordinals ("8th", "the 14th") that stand at the end, before punctuation or next to a range word, never before a month or a noun ("the 1st floor"); used only on the reply.
- Decision bullet, in order: (1) no quote and no stay claim: `send`; (2) known stays are `requested` plus, with a claim, `parseStays` of the reply and of the newest guest message among the last 10 (`GUEST_HISTORY`) that names a stay, de-duplicated (only that one message: a dateless claim refers to the stay under discussion); (3) any known stay not in `checked`: `check(missing)`; (4) a quote with no claim: `send`; (5) hard rule, a claim with nothing checked: `escalate` unless the reply only asks for dates (`ASK_DATES_PATTERN`), whatever the guest wrote ("next weekend" is held); (6) a claim whose `findDates` date, or day-only ordinal, lies outside every checked window: `escalate`. A window is a checked stay (check-in to check-out inclusive) or the span of the ISO dates in a definite result text, so a "free again from" date of a Not available result counts as checked; (7) otherwise `send`.
- Definite-only bullet: replace the prefix wording with `isDefiniteAvailability(text)` in `availability-tool.ts`: "Available:", "Not available:", or exactly the `in_the_past` / `too_far_ahead` stay error text (the calendar's own answer, sent without a host); a stale or degraded calendar or an error is not a check. Each definite text joins `checkedResults`.
- Outcomes bullet: replace "`calendarToolRan: true`" with the guard results joining `checkedResults` and the same `guestTexts`. Add: `readGuardStep` reads a stored `availability-guard` step in either shape, `{ decision, today }` or the pre-#176 `{ action }` (then `today` is recomputed), so replaying an old run no longer throws.

### Step 4: Add the Issue #177 tests line and fix the #168 line

- In "## Testing", in the Issue #168 line, change "; `mentionsDate`)" to "; `mentionsDate`, replaced by `findDates` in #177)".
- Append after the Issue #168 line: "- Issue #177: `availability-guard.unit.test.ts` "never sends a claim it cannot tie to a checked stay (issue #177)" (an earlier guest message's stay behind a dateless claim, a next-weekend claim with nothing checked, no stay within the last 10 guest messages, only the newest guest message with a stay, ordinal and nights ranges and day-only ordinals outside the checked stay, the dates of a definite result, an amenity answer beside a stay claim) and "escalates a single-date claim with nothing checked"; `stay-text.unit.test.ts` "parseStays ordinal and nights forms (issue #177)" and `findDates`; `availability-tool.unit.test.ts` `isDefiniteAvailability`; `guest-reply.unit.test.ts` "checks the stay of an earlier guest message behind a dateless claim", "holds a next-weekend claim with nothing checked", "sends an answer to a stay the calendar refuses as too far ahead", "accepts an availability-guard step stored in the old shape" and "runs the guard check of an old-shape availability-guard step"."
- Never type the em-dash character; use commas, colons or parentheses.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (on failure `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, then re-check)
- `yarn check:em-dash`
- `git diff origin/develop --stat` shows `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, and `grep -n "calendarToolRan\|guestText:\|mentionsDate(text)" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` prints nothing.

## Patch Scope

**Lines of code to change:** ~45 lines of Markdown in one doc, no code
**Risk level:** low
**Testing required:** format and em-dash checks only; no source or test file changes
