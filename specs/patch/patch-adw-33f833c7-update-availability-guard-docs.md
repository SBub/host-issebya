# Patch: Update the feature docs for the issue #168 availability guard

## Metadata

adw_id: `33f833c7`
review_change_request: `Issue #1: Spec step 7 (update the feature docs) is not in the diff. app_docs/tenant-agent-availability-quote.md still describes the old #141 guard and has no #168 test entry; app_docs/tenant-agent-guest-reply.md lines 46-53 do not mention the guarded regenerated reply or the host-only top match skip; docs/conditional-docs.md has no stay-text.ts in the availability-guard condition. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-168-adw-33f833c7-sdlc_planner-availability-guard-guest-dates-recheck.md`
**Issue:** Task 7 of the spec was skipped. `git diff origin/develop --stat` touches no file under
`apps/guest-communication-agent/app_docs/` or `docs/`. The "Availability guard" section of
`tenant-agent-availability-quote.md` still describes the #141 guard (old input
`{ checked, requested, quoted, replyText }`, claim = word plus date, ISO-only known stays, no re-check of
the regenerated reply), its Testing list has no issue #168 line, `tenant-agent-guest-reply.md` lines
46-53 say only "a dated availability claim", and `docs/conditional-docs.md` does not name `stay-text.ts`.
**Solution:** Documentation-only patch: rewrite the "Availability guard" section and add an issue #168
tests line in `tenant-agent-availability-quote.md` (plus the spec in its Specifications list), extend the
guard bullet in `tenant-agent-guest-reply.md`, and add `stay-text.ts` to the existing availability-guard
condition in `docs/conditional-docs.md`. No code or test changes. No em-dashes.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

Read `src/tenant-agent/availability-guard.ts`, `src/tenant-agent/stay-text.ts` and the guard block of
`src/tenant-agent/guest-reply.ts` first, so every sentence matches the shipped code (names below are the
shipped names).

### Step 1: Rewrite "Availability guard" in `tenant-agent-availability-quote.md`

- Add `- specs/issue-168-adw-33f833c7-sdlc_planner-availability-guard-guest-dates-recheck.md` at the end
  of the **Specifications** list.
- Replace the whole `### Availability guard` section (from "Issue #141." through the span bullet ending
  `gca.availability_guard`) with a section headed "Issues #141 and #168" covering, in this order:
  - Rule: a reply with an availability word, or a quote, is sent only when every stay the reply, the
    guest's latest message or `get_quote` names had a definite `check_availability` result in this run.
    Module `src/tenant-agent/availability-guard.ts`, `decideAvailabilityGuard({ checked, requested,
quoted, calendarToolRan, guestText, today, replyText })`, pure. Describe each input: `checked` (stays
    with a definite result), `requested` (`get_quote` inputs), `quoted`, `calendarToolRan`
    (`check_availability` or `get_quote` was called in this run), `guestText` (latest guest message),
    `today` (`YYYY-MM-DD` in the property zone, `todayIn(facts.timezone, now)`, memoized in the
    `availability-guard` step result so a replay uses the same day), `replyText`.
  - Availability words (`CLAIM_PATTERN`, accents stripped): English, Portuguese, Spanish, German, now
    including `taken`, `reserved`, `reservado/a/os/as`, `ocupad...` and "is it free"; `free` only as
    "is/are/be/still/it free" or "free from/on/for/between", so "free parking" and "feel free" never
    match. A reply matching `ASK_DATES_PATTERN` ("tell me your dates", "quais as datas") makes no claim.
  - Parser `src/tenant-agent/stay-text.ts`: `normalizeText` (NFKD, marks stripped, lowercase, en dash to
    `-`), `parseStays(text, today)` and `mentionsDate(text)`. Forms: adjacent ISO pairs; words with a
    shared month ("18 to 21 February", "de 18 a 21 de fevereiro de 2027", "del 3 al 6 de febrero",
    "vom 3. bis 6. Februar"), month first ("February 18 to 21, 2027"), two full dates ("28 December to 3
    January"); numeric day first (`/` always, `.` only with a 4-digit year: "18-21/02/2027", "18/02 a
    21/02", "18.02.2027 - 21.02.2027"). Year rule: an endpoint without a year takes the other's year;
    with no year at all check-in is its next occurrence on or after `today` and check-out takes
    check-in's year, plus one when it would not be after check-in. Invalid dates or check-out not after
    check-in are dropped. A single date or a time ("15:00", "10:15 to 18") is never a stay; English "may"
    is a month only inside a range form, so "2 may sleep" is never a stay. `mentionsDate` (ISO, numeric
    `D/M`, or a day next to a month name, `may` excluded) is used only on the guest message.
  - Decision order: (1) no quote and no availability word: `send`; (2) known stays = `requested` plus,
    when there is a word, `parseStays` of the reply and of the guest message, de-duplicated; (3) any
    known stay not in `checked`: `check(missing)`; (4) known stays all checked: `send`; (5) something
    checked: `send` (a single-date claim after a definite check); (6) a word with nothing known and
    nothing confirmed: `escalate` when the reply does not ask for dates and either `calendarToolRan` or
    the guest message has an availability word or `mentionsDate`; otherwise `send` (check-in times, the
    pool, a sofa bed, a request for dates).
  - Definite only: in `guest-reply.ts` a `check_availability` result counts as checked only when its
    text starts with `AVAILABLE_PREFIX` ("Available:") or `NOT_AVAILABLE_PREFIX` ("Not available:"); a
    stale or degraded calendar or an error is not a check.
  - Outcomes: keep the existing `check` / `availability-guard-<i>` / `model-call-guard` (`toolChoice:
"none"`) / hold-on-unconfirmed text and the `escalate` + `HOLDING_REPLY_TEXT` text. Add: after
    `model-call-guard` the guard's stays join `checked` and `decideAvailabilityGuard` runs again inline
    (no new step, memoized `today`, `calendarToolRan: true`) on the regenerated reply; anything but
    `send` holds for the host (no second check, no loop).
  - `privateTopMatch` skip: when a host-only entry is the top knowledge-base match, no
    `availability-guard-<i>` check and no `model-call-guard` run and `escalate` does not set the hold
    (the secret check withholds and escalates anyway).
  - Keep the placement/span bullet: after the tool loop, before `secret-check` and `save-reply`; span
    `tenant_agent.availability_guard`, attribute `gca.availability_guard` = the decision's action.

### Step 2: Add the issue #168 line to the Testing list

- In `## Testing` of the same file, after the `- Issue #155:` line, add `- Issue #168:` naming
  `tests/tenant-agent/stay-text.unit.test.ts` (ISO, shared month in several languages, month first,
  two full dates across the new year, numeric ranges, past date rolls to next year, no stay for a single
  date, a time, "may" or an impossible range; `mentionsDate`); the new
  `tests/tenant-agent/availability-guard.unit.test.ts` cases (guest's dates behind a dateless claim,
  numeric ranges, taken/ocupado/reservado, escalate a guest question with no checkable stay, send a
  request for dates, a stay in words that differs from the one checked, harmless single-date or time
  replies, a calendar tool that confirmed nothing); and the four new
  `tests/tenant-agent/guest-reply.unit.test.ts` run tests ("checks the guest's stay behind a dateless
  claim and sends the regenerated reply", "holds a regenerated reply that offers a stay nobody checked",
  "does not count a degraded calendar check as a check", "runs no paid guard call when a host-only entry
  is the top match").

### Step 3: Extend the guard bullet in `tenant-agent-guest-reply.md` (lines 46-53)

- Change "issue #141" to "issues #141 and #168" and "a dated availability claim" to "an availability
  claim (dates from the reply, the guest's message or `get_quote`)".
- Before "The secret check and `save-reply` use the reply actually sent", add: the regenerated reply is
  guarded again inline (no new step) and held with `HOLDING_REPLY_TEXT` when it would need another
  check or escalation; when a host-only entry is the top match no guard check
  (`availability-guard-<i>`) and no `model-call-guard` run, and the secret check withholds and escalates.

### Step 4: Extend the condition in `docs/conditional-docs.md`

- Line 240: change to `- When changing the availability guard (`availability-guard.ts`, the stay parser
`stay-text.ts`) or which replies need a `check_availability` call`. No new entry.

### Step 5: Check formatting and em-dashes

- Run `yarn prettier --write` on the three files, then the Validation commands.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the edited Markdown.
- `grep -rnP "\x{2014}" apps/guest-communication-agent specs docs` - must print nothing (no em-dashes).
- `grep -n "stay-text" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md docs/conditional-docs.md && grep -n "Issue #168" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md && grep -n "#168" apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - each must print a match.
- `yarn knip` - unchanged, still clean.
- `git diff origin/develop --stat` - now lists the two `app_docs/` files and `docs/conditional-docs.md`.

## Patch Scope

**Lines of code to change:** about 50 lines of Markdown (no code)
**Risk level:** low
**Testing required:** prettier check and the em-dash grep; no code changed, so no unit, typecheck or build re-run is needed beyond the lefthook commit hooks.
