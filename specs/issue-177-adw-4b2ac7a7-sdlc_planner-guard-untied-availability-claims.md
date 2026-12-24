# Bug: Availability guard sends claims tied to no checked stay, misses ordinal and nights ranges, holds amenity and out-of-range answers, and breaks on the old step output

## Metadata

issue_number: `177`
adw_id: `4b2ac7a7`
issue_json: `{"number":177,"title":"Availability guard: dates from the whole conversation, never send an untied claim, ordinal ranges, fewer false holds, replay-safe output"}`

## Bug Description

The availability guard of the tenant agent (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`,
wired in `src/tenant-agent/guest-reply.ts`) still lets an availability claim reach the guest
unchecked, and holds some replies it should send. Follow-ups from the review of PR #176 (issue #168):

1. **Untied claim sent (main item).** The guard reads only the latest guest message.
   - Guest: "Is it free 18 to 21 February 2027?", then "Great, can we book it then?". The model calls
     no tool and replies "Yes, those dates are available, please book on the website." Actual: sent.
     Expected: the guard checks 2027-02-18 to 2027-02-21 (and regenerates) or holds.
   - Guest: "Can we come next weekend?", reply "Yes, the flat is available next weekend!". Actual:
     sent (the guest message has no availability word and no date). Expected: held for the host.
   - Hard rule wanted: an availability claim is never sent unless a definite check ran in this run
     for a stay the guard can tie it to.
2. **Ranges the parser misses once one stay was checked.** After 6 to 9 January was checked, the
   replies "the 8th to the 14th of January is available", "from 8 January for 6 nights it is
   available" and "the 8th until the 14th" are sent unchecked. Expected: a parsed range is checked;
   a claim with any date token outside every checked stay is held.
3. **False hand-overs.**
   - Guest "Is parking available on 18 February?", reply "Yes, parking is available behind the
     house." Actual: held. Expected: sent (a single date and an amenity are not a stay).
   - The model checks a stay the calendar refuses as too far ahead or in the past, and correctly
     tells the guest it can only check 365 days ahead. Actual: held (the result is not
     "Available:"/"Not available:"). Expected: sent; those results are definite answers for that stay.
4. **Replay crash.** The `availability-guard` step output changed from `{"action":...}` to
   `{"decision":{...},"today":...}`. A run that stored the old shape before the deploy throws a
   TypeError (`guard.decision.action` of `undefined`) on every retry. Expected: both shapes read.

## Problem Statement

`decideAvailabilityGuard` (a) takes stays only from the latest guest message, (b) sends any claim
as soon as any stay was checked or when the guest's latest message neither has an availability word
nor a date, (c) treats a single guest date plus an availability word as a stay question even for an
amenity, and (d) ignores date tokens in the reply that are not part of a parsed range. The stay
parser (`stay-text.ts`) does not read "the" after a range separator nor "for N nights".
`guest-reply.ts` counts only "Available:"/"Not available:" as definite, and reads the guard step
result assuming the new shape.

## Solution Statement

Keep the step names (`availability-guard`, `availability-guard-<i>`, `model-call-guard`), the
`GuardDecision` type and the stored output shape `{"decision":...,"today":...}`. Change, surgically:

- `stay-text.ts`: accept an optional "the" after a range separator (so "the 8th to the 14th of
  January" parses), parse "DATE for N nights" (and `por N noites|noches`, `pour N nuits`,
  `fur N nachte`) as a stay, and replace `mentionsDate` with `findDates(text, today)` that returns the
  resolved single dates of a text plus its day-only ordinals ("the 8th until the 14th").
- `availability-guard.ts`:
  - `guestText: string` becomes `guestTexts: string[]` (newest first); the guard reads at most the
    first 10 and takes the stays of the newest guest message that names at least one stay.
  - A claim is a **stay claim** only when a claim word sits in a clause without an amenity word
    (parking, check-in, pool, sofa bed, ...). Amenity-only claims are sent untouched, no paid call.
  - Hard rule: a stay claim with nothing checked is held (unless the reply only asks for dates); the
    `calendarToolRan` / guest-asked heuristic is dropped.
  - Date rule: when a stay was checked, a stay claim with any date token (resolved date or day-only
    ordinal) outside every checked window is held. A window is a checked stay, or the span from the
    earliest to the latest ISO date of a definite `check_availability` result text (so "free again
    from" dates of a "Not available:" result count as checked).
- `availability-tool.ts`: export `isDefiniteAvailability(text)`: "Available:", "Not available:", or
  the exact `in_the_past` / `too_far_ahead` texts.
- `guest-reply.ts`: use `isDefiniteAvailability` in `runTool` and in the guard check path; collect
  the definite result texts; pass the last 10 guest messages newest first; read the guard step result
  through a small `readGuardStep` that accepts the old `{action}` shape (decision = the object,
  `today` recomputed with `todayIn(context.facts.timezone, deps.now())`).

## Steps to Reproduce

All pure, no model calls:

1. `decideAvailabilityGuard({ checked: [], requested: [], quoted: false, calendarToolRan: false, guestText: "Great, can we book it then?", today: "2026-12-14", replyText: "Yes, those dates are available, please book on the website." })` returns `{ action: "send" }` (the earlier "Is it free 18 to 21 February 2027?" is never read).
2. Same with `guestText: "Can we come next weekend?"`, `replyText: "Yes, the flat is available next weekend!"`: `{ action: "send" }`.
3. With `checked: [{ checkIn: "2027-01-06", checkOut: "2027-01-09" }]`, `replyText` "The 8th to the 14th of January is available." / "From 8 January for 6 nights it is available." / "The 8th until the 14th is available.": each `{ action: "send" }`.
4. `guestText: "Is parking available on 18 February?"`, `replyText: "Yes, parking is available behind the house."`: `{ action: "escalate" }`.
5. In `guest-reply.unit.test.ts`, the model calls `check_availability` and the fake store returns `{ error: "too_far_ahead" }`; the reply "I can only check dates up to 365 days ahead, ..." is held (`HOLDING_REPLY_TEXT` saved).
6. Seed `memo.set("availability-guard", JSON.stringify({ action: "send" }))` before `runGuestReply`: it throws a TypeError.

## Root Cause Analysis

- `guest-reply.ts:352-353` passes only `context.messages.filter(guest).at(-1)` to the guard, so a
  stay named one message earlier is invisible; `availability-guard.ts:45-47` parses only that text.
- `availability-guard.ts:59-60` returns `send` as soon as `checked` is non-empty, whatever other
  dates the reply names; `parseStays` only reads full ranges, and `separatorAt` does not skip "the"
  nor is there a "for N nights" form, so those claims produce no stay to compare.
- `availability-guard.ts:62-66` escalates only when `calendarToolRan` or the latest guest message
  has an availability word or any single date. "Can we come next weekend?" has neither (sent), and
  "Is parking available on 18 February?" has both (held). The rule keys off the guest, not off what
  the reply claims.
- `guest-reply.ts:157` and `:406-408` count only the two prefixes as definite, so the calendar's
  own "too far ahead" / "in the past" answers force a hold.
- `guest-reply.ts:366-378` reads `guard.decision.action` from a memoized step result whose stored
  JSON may predate the shape change.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md` - conventions, commands, protected actions.
- `apps/guest-communication-agent/AGENTS.md` - comment rules (landmines only, no narrative) and tool tiers.
- `docs/design/multi-tenant.md` - D5/D7 (availability through the server, host confirms).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the guard's documented contract ("Availability guard" section); matches the `docs/conditional-docs.md` condition "When changing the availability guard (`availability-guard.ts`, the stay parser `stay-text.ts`)". Update it.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - step list and replay notes of the guest reply run (read; touch only if it names the guard input or step shape).
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - the decision; main change.
- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts` - the stay parser: "the", "for N nights", `findDates` replacing `mentionsDate`.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts` - `AVAILABLE_PREFIX`, `NOT_AVAILABLE_PREFIX`, `stayErrorText`; add `isDefiniteAvailability`.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `runTool` (lines ~145-182), guard wiring (lines ~348-432), escalation question (line ~484).
- `apps/guest-communication-agent/src/lib/local-date.ts` - `addDays`, `isIsoDate`, `todayIn` (reuse, no change).
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - guard decisions.
- `apps/guest-communication-agent/tests/tenant-agent/stay-text.unit.test.ts` - parser; `mentionsDate` tests become `findDates` tests.
- `apps/guest-communication-agent/tests/tenant-agent/availability-tool.unit.test.ts` - add `isDefiniteAvailability` cases.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - run-level tests with `memoizingStep`.
- `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts` - fake thread rows; add earlier guest messages.
- `apps/guest-communication-agent/tests/tenant-agent/memoizing-step.ts` - memo map used to seed an old-shape step output (no change).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Stay parser (`stay-text.ts`)

- Add `const ARTICLES = new Set(["the"]);`. In `dayFirstAt`, after `separatorAt` returns `afterSep`, skip one token when `ARTICLES.has(wordAt(cursor, afterSep))` before reading `day2`. "the 8th to the 14th of January" then parses as 2027-01-08 to 2027-01-14 (today 2026-12-14); "8th until 14th January" already did.
- Add a `singleDateAt(cursor, index)` helper returning `{ date: PartialDate; next } | null` for `D [of] MONTH [YEAR]` (via `dayAt`, `ofMonthAt`, `yearAt`) and `MONTH [.] D [YEAR]` (via `monthAt`, `dayAt`, `yearAt`), never reading English "may" as a month (same rule `mentionsDate` had).
- Add `resolveDate(date: PartialDate, today)`: the year given, or the next occurrence on or after today (same rule as the `fromYear` branch of `resolveStay`); `null` when not `isIsoDate`.
- Add a "nights" form: `FOR_WORDS = new Set(["for", "por", "pour", "fur"])`, `NIGHT_WORDS = new Set(["night", "nights", "noite", "noites", "noche", "noches", "nuit", "nuits", "nacht", "nachte"])`. `nightsAt(cursor, index)`: `singleDateAt`, optional `,`, a `FOR_WORDS` word, a plain number token 1 to 365 that `standsAlone`, a `NIGHT_WORDS` word. The stay is `checkIn = resolveDate(date)`, `checkOut = addDays(checkIn, n)` (import `addDays` from `@/lib/local-date`). In `parseStays`, try it after the three range forms: `dayFirstAt ?? monthFirstAt ?? numericRangeAt`, then `nightsAt` (it returns a stay directly; push it the same way and advance to its `next`).
- Replace `mentionsDate` with `export function findDates(text, today): { dates: string[]; days: number[] }`:
  - `dates`: every valid ISO token; every `numericAt` token with a month (resolved with `resolveDate`); every `singleDateAt` match (resolved). Day numbers inside a range without their own month ("18" of "18 to 21 February") are not dates; the month-bearing end is.
  - `days`: a number token with an ordinal suffix (`st|nd|rd|th`), `standsAlone`, 1 to 31, not followed by `[of] MONTH`, whose next token is absent, not a word, or a `SEPARATORS`/`BETWEEN_SEPARATORS` word ("the 8th until the 14th" gives `[8, 14]`; "the 1st floor" and "the 2nd bedroom" give nothing).
- Update the header comment of the file to name the nights form; no narrative.

### 2. Definite results (`availability-tool.ts`)

- Export `isDefiniteAvailability(text: string): boolean`: `text.startsWith(AVAILABLE_PREFIX) || text.startsWith(NOT_AVAILABLE_PREFIX) || text === stayErrorText("in_the_past") || text === stayErrorText("too_far_ahead")`. One-line comment: the calendar's own answer for the stay, so the guard needs no host.
- Add cases to `availability-tool.unit.test.ts`: true for an Available, a Not available, an in-the-past and a too-far-ahead text; false for `STALE_CALENDAR_TEXT`, `INVALID_DATES_TEXT` and the check-out-not-after-check-in text.

### 3. Guard decision (`availability-guard.ts`)

- `GuardInput`: remove `calendarToolRan` and `guestText`; add `guestTexts: string[]` (guest messages, newest first) and `checkedResults: string[]` (the texts of the definite `check_availability` results of this run). Keep `checked`, `requested`, `quoted`, `today`, `replyText`. `GuardDecision` unchanged.
- `const GUEST_HISTORY = 10;` `guestStays(guestTexts, today)`: over `guestTexts.slice(0, GUEST_HISTORY)`, the `parseStays` of the first text that yields any stay, else `[]`.
- `AMENITY_PATTERN` (normalized text): parking, garage, check-in/check in/checkin, check-out/checkout, pool, piscina, sofa, cot, crib, berco, cuna, wifi/wi-fi, internet, breakfast, pequeno-almoco, desayuno, towels, toalhas, toallas, linen, kitchen, cozinha, cocina, washing machine, dryer, bike(s), bicycle(s), bbq/barbecue, terrace, balcony, garden, sauna, jacuzzi, gym, elevator, lift, luggage, transfer(s), shuttle, taxi, estacionamento, estacionamiento. Comment: a heuristic list, extend when a false hold shows up.
- `hasStayClaim(replyText)`: split the normalized reply into clauses on `[.!?;\n]` and on the words `and|but|e|mas|y|pero|et|mais|und|aber`; true when some clause matches `CLAIM_PATTERN` and not `AMENITY_PATTERN`. ("Yes, parking is available behind the house." false; "2 may sleep on the sofa bed, which is available on request." false; "Check-in is available from 15:00 on 18 February." false; "Parking is free, and the flat is available next weekend." true.)
- `decideAvailabilityGuard`:
  1. `claim = hasStayClaim(replyText)`. If `!quoted && !claim`: `send`.
  2. `named = claim ? [...parseStays(replyText, today), ...guestStays(guestTexts, today)] : []`; `known` = `requested` plus `named` (dedupe by `stayKey` as now); `missing` = known minus `checked` keys; if any: `{ action: "check", stays: missing }`.
  3. If `!claim`: `send` (a quote whose stays were all checked).
  4. If `checked.length === 0`: `ASK_DATES_PATTERN` on the reply ? `send` : `escalate` (the hard rule: nothing to tie the claim to).
  5. Windows: each checked stay `[checkIn, checkOut]`, plus for each `checkedResults` text with ISO dates `[min, max]` of those dates. `findDates(replyText, today)`: if any `dates` entry lies in no window, or any `days` entry is the day-of-month of no date inside any window (iterate with `addDays`), `escalate`.
  6. Otherwise `send`.
- Rewrite the header comment to the new contract in three or four plain lines (claim in a non-amenity clause; stays from the reply, quotes and the newest guest message with a stay among the last 10; held when nothing checked or a date lies outside every checked window).

### 4. Wire it in `guest-reply.ts`

- Import `isDefiniteAvailability`; drop the `AVAILABLE_PREFIX`/`NOT_AVAILABLE_PREFIX` imports if they become unused.
- Remove `calendarToolRan` (variable and both assignments). Add `const checkedResults: string[] = [];`.
- `runTool` `CHECK_AVAILABILITY` branch: `const definite = isDefiniteAvailability(text);` and when `stay.success && definite`, push the stay to `checkedStays` and `text` to `checkedResults`.
- Replace `latestGuestText` with `const guestTexts = context.messages.filter((row) => row.role === "guest").map((row) => row.content).reverse();` and `const latestGuestText = guestTexts[0] ?? "";` (still used for the escalation question at line ~484).
- `decideGuard` and the inline recheck pass `checked: checkedStays`, `checkedResults`, `requested`, `quoted`, `guestTexts`, `today`, `replyText` (no `calendarToolRan`).
- Guard check path: `const definite = values.every(isDefiniteAvailability);` and, when definite, push `values` to `checkedResults` together with `checkedStays.push(...stays)`.
- Replay safety: add a local `function readGuardStep(stored: GuardStepResult | GuardDecision): GuardStepResult` returning `stored` when `"decision" in stored`, else `{ decision: stored, today: todayIn(context.facts.timezone, deps.now()) }`. Call `steppedSpan` as now (step name `availability-guard`, same `decideGuard`, still returning `{ decision, today }`), type its result as `GuardStepResult | GuardDecision`, and pass it through `readGuardStep` before any use. One-line comment: runs stored before the shape change hold `{ action }` at the top level.

### 5. Tests: parser (`stay-text.unit.test.ts`, today `2026-12-14`)

- `parseStays("the 8th to the 14th of January")` = `[{ 2027-01-08, 2027-01-14 }]`.
- `parseStays("from 8 January for 6 nights")` = same; `"de 8 de janeiro por 6 noites"` = same; `"for 6 nights"` alone and `"8 January"` alone = `[]`.
- Replace the `mentionsDate` block with `findDates`: `"on 3 February"` gives `dates ["2027-02-03"]`; `"18/02"` gives `["2027-02-18"]`; `"2027-02-03"`; `"the 8th until the 14th"` gives `days [8, 14]`, `dates []`; `"2 may sleep"`, `"15:00"`, `"next weekend"`, `"the 1st floor"` give nothing.

### 6. Tests: guard (`availability-guard.unit.test.ts`)

- Update the `decide` helper defaults to `checkedResults: []`, `guestTexts: ["What time is check-in?"]`; change every `guestText: X` override to `guestTexts: [X]`; drop `calendarToolRan` overrides.
- Issue #177 item 1 (the three examples):
  - `guestTexts: ["Great, can we book it then?", "Is it free 18 to 21 February 2027?"]`, reply "Yes, those dates are available, please book on the website." gives `check` 2027-02-18 to 2027-02-21.
  - `guestTexts: ["Can we come next weekend?"]`, reply "Yes, the flat is available next weekend!" gives `escalate`.
  - `guestTexts: ["Great, can we book it then?", "Is the flat quiet?"]`, reply "Yes, it is available, please book on the website." gives `escalate`; and a range only in the 11th guest message is not read (ten fillers then the range: `escalate`).
  - The newest stay wins: `guestTexts: ["What about 1 to 4 March?", "Is it free 18 to 21 February 2027?"]`, reply "Yes, those dates are available." gives `check` 2027-03-01 to 2027-03-04 only.
- Item 2, with `checked: [2027-01-06..2027-01-09]`: "The 8th to the 14th of January is available." and "From 8 January for 6 nights it is available." give `check` 2027-01-08 to 2027-01-14; "The 8th until the 14th is available." gives `escalate`; "The 6th to the 9th is taken." gives `send`.
- Date windows: `checked: [stay]`, `checkedResults: ["Not available: check-in 2027-02-03, check-out 2027-02-06 (3 nights). Busy nights: 2027-02-01 to 2027-02-09 (free again from 2027-02-10). ..."]`, reply "Sorry, those dates are taken; it is free again from 10 February." gives `send`; the same reply naming "20 February" gives `escalate`.
- Item 3: `guestTexts: ["Is parking available on 18 February?"]`, reply "Yes, parking is available behind the house." gives `send`; "Parking is free, and the flat is available next weekend." gives `escalate`.
- Change "sends a single-date claim when the guest asked nothing about availability" to expect `escalate` and rename it "escalates a single-date claim with nothing checked" (the hard rule; give the reason in the test name, not a comment). Keep "sends harmless replies with a single date or a time" passing unchanged (amenity clauses). Keep "does not count a calendar tool that confirmed nothing" without the `calendarToolRan` option.

### 7. Tests: run level (`guest-reply.unit.test.ts`, `fake-agent-db.ts`)

- `fake-agent-db.ts`: add `earlierGuestTexts?: string[]` to `FakeState` (oldest first, comment "guest messages before the latest one"); the thread query returns them as guest rows with `created_at` earlier than the assistant row, in the descending order the real query uses.
- "checks the stay of an earlier guest message behind a dateless claim": `guestText: "Great, can we book it then?"`, `earlierGuestTexts: ["Is it free 3 to 6 February 2027?"]`; model replies "Yes, those dates are available, please book on the website." then "Yes, 3 to 6 February is free."; expect `availability-guard-0` and `model-call-guard` in memo, `checkAvailability` with 2027-02-03/2027-02-06, no escalation, the regenerated text saved.
- "holds a next-weekend claim with nothing checked": `guestText: "Can we come next weekend?"`, reply "Yes, the flat is available next weekend!"; expect no `availability-guard-` step, `escalate` called with the guest text, `HOLDING_REPLY_TEXT` saved.
- "sends an answer to a stay the calendar refuses as too far ahead": state `availability: { error: "too_far_ahead" }`, the model calls `check_availability` for 2028-02-03/2028-02-06, then replies "I can only check availability up to 365 days ahead; 3 to 6 February 2028 is too far for now."; expect no escalation, that text saved, no `availability-guard-0`.
- "accepts an availability-guard step stored in the old shape": seed `memo.set("availability-guard", JSON.stringify({ action: "send" }))` before the run; expect status `replied` and the model text saved. A second case seeds `{ action: "check", stays: [stay] }` with `quoteOnlyRounds()`: expect `availability-guard-0` runs, the regenerated `CHECKED_REPLY` saved.
- Existing tests (memo key order lists, "escalates and holds an availability claim made without any calendar tool", "reuses the guard's check and model call when the run is replayed") must pass unchanged.

### 8. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, "Availability guard" section: new signature `decideAvailabilityGuard({ checked, checkedResults, requested, quoted, guestTexts, today, replyText })`; stays from the newest guest message with a stay among the last 10; stay claim vs amenity clause; hard rule; date windows and day-only ordinals; "too far ahead"/"in the past" are definite; `readGuardStep` accepts the pre-#176 `{action}` output. Add an "Issue #177" line to the tests list and this spec to the specs list. Remove the `mentionsDate` mention.
- `docs/conditional-docs.md` already indexes this doc for guard changes: no new entry.
- Run `yarn check:em-dash`; never type the character.

### 9. Validation

- Run every command in `Validation Commands`.

No browser coverage: the change is confined to `apps/guest-communication-agent`, a webhook service the profile marks "ADW may start: never", with no browser surface.

## Test Coverage

Vitest `*.unit.test.ts` in `apps/guest-communication-agent` (pure logic plus the run with `memoizingStep`; no database needed):

- `availability-guard.unit.test.ts`: the three item-1 examples (earlier-message stay checked, "next weekend" held, untied claim held), the item-2 ordinal/until/nights replies after one checked stay, the parking reply sent, the free-again date in a Not available result sent. Each fails on the current code (it returns `send`, or `escalate` for parking).
- `stay-text.unit.test.ts`: "the 8th to the 14th of January", "for N nights" and `findDates`; fail today (no stay parsed, no export).
- `availability-tool.unit.test.ts`: `isDefiniteAvailability`; fails today (no export).
- `guest-reply.unit.test.ts`: earlier guest message drives a guard check; too-far-ahead answer sent instead of held; an old-shape `availability-guard` memo no longer throws a TypeError. Each fails on the current code.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace guest-communication-agent vitest run tests/tenant-agent/availability-guard.unit.test.ts tests/tenant-agent/stay-text.unit.test.ts tests/tenant-agent/availability-tool.unit.test.ts tests/tenant-agent/guest-reply.unit.test.ts` - reproduce: run once after writing the tests and before the source change (new cases fail), then after the fix (all pass). If the workspace has no `vitest` binary script, use `yarn turbo run test --filter=./apps/guest-communication-agent` for both runs.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `GuardInput` fields and the union step result type.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint.
- `yarn prettier --check .` - format.
- `yarn knip` - `mentionsDate` removal leaves no dead export, `findDates` and `isDefiniteAvailability` are used.
- `yarn check:em-dash` - no em-dash in the spec, code or doc.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the whole unit suite (integration tests skip without the local stack; no `supabase/` change, so no database run is required).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - build.

## Notes

- No new dependency.
- No paid eval run (`yarn workspace guest-communication-agent eval` is never run here); the eval baseline is regenerated in #145.
- Step names `availability-guard`, `availability-guard-<i>`, `model-call-guard` and the stored shape `{"decision":...,"today":...}` stay as they are; only the reader also accepts `{action}`.
- Why the newest guest message with a stay, not every stay in the last 10: a dateless claim refers to the stay under discussion; checking every old stay would add checks and regenerate the reply with unrelated results.
- Why the hard rule no longer looks at the guest: the guest's wording ("Can we come next weekend?") need not contain an availability word or a date, while the reply's claim is what reaches the guest. The amenity clause test keeps check-in, parking, pool and sofa-bed answers flowing; a reply that is held wrongly costs a host hand-over, a claim sent wrongly costs a double booking.
- The amenity list and the day-only ordinal rule are heuristics; a false hold is the safe failure.
- Commit scope: `guest-communication-agent` for code, tests and its app doc; no scope for the spec.
