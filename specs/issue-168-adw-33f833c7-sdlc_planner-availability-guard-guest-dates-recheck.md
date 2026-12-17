# Bug: Availability guard misses dateless and numeric claims, sends regenerated and degraded-check replies unchecked, holds harmless replies

## Metadata

issue_number: `168`
adw_id: `33f833c7`
issue_json: `{"number":168,"title":"Availability guard: use the guest's dates and the tools that ran, re-check the regenerated reply, fewer false hand-overs"}`

## Bug Description

The availability guard (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`, issue #141)
decides whether a tenant-agent reply that claims dates are free or taken may be sent. It reads only the
reply text, so:

1. A claim without a date the guard recognises passes unchecked. Guest: "Is it free 18 to 21 February
   2027?"; the model skips the tools and replies "Yes, the room is available for those dates!" or
   "Sim, o quarto está disponível nessas datas.": sent. Also sent: "The room is free 18-21/02/2027.",
   "Disponível: 18/02 a 21/02." (numeric dates are not recognised) and "Sorry, it is taken from 18 to
   21 February." ("taken" is not an availability word).
2. After a server-side guard check returns "Not available", the reply is regenerated once
   (`model-call-guard`) and the regenerated text, which may offer new dates, is sent unchecked.
3. When any stay was checked, a claim in words about a different stay is sent: checked 6 to 9 January,
   reply "6 to 9 January is taken, but 8 to 14 January is available" goes out. Only ISO pairs in the
   reply are read as stays.
4. Harmless replies are held for the host: "Check-in is available from 15:00 on 18 February.", "The
   pool is available from 1 June.", "2 may sleep on the sofa bed, which is available on request." (a
   single date, a time, or "2 may" read as 2 May count as a claim).
5. When a host-only entry was the top search match (`privateTopMatch`), the reply is withheld anyway,
   yet the guard still pays for its `check_availability` steps and `model-call-guard`.
6. A `check_availability` call that returns the stale or degraded "not confirmed" text still records
   the stay as checked, so "Yes, 18 to 20 January is available" is sent although the calendar could not
   confirm it.

Expected: a reply with an availability word is sent only when every stay it or the guest's latest
message names was confirmed by a definite `check_availability` result in this run; when there is no
stay to check and nothing was confirmed, it is held for the host; replies without a stay claim are
sent; the regenerated reply passes the same rule or is held; no paid guard call when the reply is
withheld anyway.

## Problem Statement

`decideAvailabilityGuard` has no view of the guest's message, of which calendar tools ran, or of which
results were definite, and its date detection is a yes/no "mentions a date" test instead of a parser
that yields stays (ranges). `guest-reply.ts` records every syntactically valid `check_availability`
input as checked, never re-runs the guard on the regenerated text, and runs the guard's paid calls even
when the reply will be withheld.

## Solution Statement

1. Add a small pure date-range parser `src/tenant-agent/stay-text.ts`: `parseStays(text, today)`
   returns the stays (check-in before check-out) written in a text, ISO, words or numeric, with a
   missing year resolved to the next occurrence on or after `today` (the property's local date, the
   same rule the prompt gives the model); `mentionsDate(text)` says whether a text names any single
   date (English "may" excluded). A single date or a time is never a stay.
2. Rewrite `decideAvailabilityGuard` to take the latest guest message, today's property date and
   whether a calendar tool ran, and decide on stays from the reply, the guest message and the
   `get_quote` inputs against the definitely checked stays (decision rules in Task 2).
3. In `guest-reply.ts`: record a stay as checked only on an "Available:" / "Not available:" result;
   track `calendarToolRan`; pass the guest text and today to the guard; re-run the pure guard on the
   regenerated text and hold for the host unless it says `send`; skip the guard's checks and
   `model-call-guard` when `privateTopMatch` is set.

Step names `availability-guard`, `availability-guard-<i>` and `model-call-guard` stay unchanged; no new
step is added (the re-check of the regenerated text is pure and computed from memoized values).

## Steps to Reproduce

1. `yarn turbo run test --filter=./apps/guest-communication-agent` passes today, which shows the gap:
   no test covers these cases.
2. Unit level, against the current `decideAvailabilityGuard` (add temporarily or read from the new tests
   in Task 4, which fail before the fix):
   - `decideAvailabilityGuard({ checked: [], requested: [], quoted: false, replyText: "Yes, the room is available for those dates!" })`
     returns `{ action: "send" }` (expected: a check of the guest's stay 2027-02-18 to 2027-02-21).
   - `replyText: "Disponível: 18/02 a 21/02."` returns `send` (no date recognised).
   - `replyText: "Sorry, it is taken from 18 to 21 February."` returns `send` ("taken" unknown).
   - `checked: [{ checkIn: "2027-01-06", checkOut: "2027-01-09" }]`, `replyText: "6 to 9 January is taken, but 8 to 14 January is available."` returns `send`.
   - `replyText: "The pool is available from 1 June."` returns `escalate`.
3. Run level (`guest-reply.unit.test.ts` harness): a fake calendar with `calendar_degraded: true`, the
   model calls `check_availability` for 2027-02-03 to 2027-02-06 and then replies "Yes, 2027-02-03 to
   2027-02-06 is available.": the reply is saved as is (expected: `HOLDING_REPLY_TEXT` and an escalation).

## Root Cause Analysis

- `availability-guard.ts:62` defines a claim as `claimsAvailability(reply) && mentionsDate(reply)`: the
  guest message is never read (item 1), numeric dates are not in the patterns (item 1), and any single
  date or time next to "available" is a claim (item 4, `DAY_MONTH_PATTERN` also matches "2 may").
- `availability-guard.ts:68` builds known stays only from `get_quote` inputs and adjacent ISO pairs, so
  a words-form range in the reply is never compared to the checked stays; `:77-79` then sends whenever
  anything was checked (item 3).
- `CLAIM_PATTERN` lacks "taken", "reserved", "reservado/reservada" and "is it free" (item 1).
- `guest-reply.ts:226-229` pushes every parsed `check_availability` input into `checkedStays` whatever
  the result, so a stale or degraded "not confirmed" answer counts as a check (item 6).
- `guest-reply.ts:391-397` assigns the regenerated reply to `last` without any guard (item 2).
- `guest-reply.ts:360` runs the guard checks regardless of `privateTopMatch`, which already forces the
  holding reply in `secret-check` (item 5).

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md` - repo conventions (Yarn only, Conventional Commits, no em-dashes).
- `.adw/project.md` - workspaces, test layers, validation commands, documentation locations.
- `docs/conditional-docs.md` - doc index; its entry for `tenant-agent-availability-quote.md` ("When
  changing the availability guard (`availability-guard.ts`)") applies.
- `docs/design/multi-tenant.md` - D5/D7 (availability, the host confirms every booking); read only.
- `apps/guest-communication-agent/AGENTS.md` - step/span rules (`steppedSpan`, named inner functions,
  comments only for landmines).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - "Availability guard"
  section describing the current rules; must be updated.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - lines 46-50 describe the guard
  steps; must be updated.
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - the decision; rewritten.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - the run: tool bookkeeping (lines
  194-250), guard block (lines 338-402), guest question (lines 451-456).
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts` - `AVAILABLE_PREFIX`,
  `NOT_AVAILABLE_PREFIX`, `STALE_CALENDAR_TEXT`, `runCheckAvailability`.
- `apps/guest-communication-agent/src/tenant-agent/stay-dates.ts` - `StayDates`.
- `apps/guest-communication-agent/src/lib/local-date.ts` - `isIsoDate`, `todayIn`, `addDays`.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts:77` - the "date without a year means its
  next occurrence on or after today" rule the parser mirrors.
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - guard unit tests.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - run tests
  ("availability and quote tools" block from line 544; host-only entry test at line 1065).
- `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts` - `FakeState`; the thread
  returns a fixed guest message "What time is check-in?" (line 160).
- `apps/guest-communication-agent/tests/tenant-agent/memoizing-step.ts` - replay helper.
- `knip.json` - every new export must be used (tests count as entries).

### New Files

- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts` - pure parser: `parseStays`,
  `mentionsDate`, and the shared `normalizeText`.
- `apps/guest-communication-agent/tests/tenant-agent/stay-text.unit.test.ts` - parser unit tests.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the stay parser `src/tenant-agent/stay-text.ts`

- `export function normalizeText(text: string): string`: NFKD, strip `\p{M}`, lowercase, replace the en
  dash (`\u2013`) with `-`. Move the guard's `normalize` here and import it in the guard.
- Month table: one `Record<string, number>` of month names and abbreviations already listed in
  `availability-guard.ts` (English, Portuguese, Spanish, French, German, accents stripped), e.g.
  `jan/january/janeiro/enero/janvier/januar -> 1`, `may/maio/mayo/mai -> 5`. Build one alternation
  string from it, longest names first, and compile the regexes once at module load (keep them literal
  or built once from constants so `eslint-plugin-security` stays green; no nested quantifiers).
- Day number: `(?<![\d:.,/])(?:[12]\d|3[01]|0?[1-9])(?:st|nd|rd|th|\.)?(?![\d:])`. The look-arounds keep
  times ("15:00", "10:15 to 18") and decimals out.
- Year: optional `,?\s*(?:de\s+)?(\d{4})`.
- `export function parseStays(text: string, today: string): StayDates[]`, on `normalizeText(text)`,
  collecting stays from every form below, de-duplicated by `checkIn|checkOut`, in text order:
  - ISO: keep the current behaviour, adjacent `YYYY-MM-DD` dates where the first is before the second.
  - Range separators `SEP`: `-`, `to`, `until`, `till`, `through`, `a`, `ate`, `al`, `au`, `bis`, and
    `and`/`e`/`y`/`et`/`und` (only after `between`/`entre`/`zwischen`); optional leading
    `from|de|do|da|del|du|vom|von|between|entre|zwischen`.
  - Words, shared month: `D1 SEP D2 [of|de] MONTH [YEAR]` ("18 to 21 February", "18-21 February",
    "de 18 a 21 de fevereiro de 2027", "del 3 al 6 de febrero", "vom 3. bis 6. Februar").
  - Words, month first: `MONTH D1 SEP D2 [YEAR]` ("February 18 to 21, 2027").
  - Words, two full dates: `D1 [of|de] MONTH1 [YEAR] SEP D2 [of|de] MONTH2 [YEAR]` and the month-first
    variant ("28 December to 3 January", "18 de fevereiro a 21 de fevereiro").
  - Numeric (day first, `/` always, `.` only with a 4-digit year so "15.00" never matches):
    `D1 SEP D2/M[/YYYY]` ("18-21/02/2027"), `D1/M1[/YYYY] SEP D2/M2[/YYYY]` ("18/02 a 21/02",
    "18.02.2027 - 21.02.2027").
  - Year resolution: an endpoint without a year takes the other endpoint's year when given; with no
    year at all, check-in is its next occurrence on or after `today`, and check-out takes check-in's year,
    plus one year when that would not be after check-in ("28 December to 3 January"). Drop any pair
    whose dates fail `isIsoDate` or where check-out is not after check-in.
  - English "may" counts as a month only inside these range forms (single dates never become stays,
    and the range forms need a day number on both sides), so "2 may sleep" is never a stay.
- `export function mentionsDate(text: string): boolean`: true when the normalized text has an ISO date,
  a numeric `D/M` date, or a day number next to a month name in either order (the current
  `DAY_MONTH_PATTERN` / `MONTH_DAY_PATTERN`), where the month `may` is excluded; used only for the
  guest message.

### 2. Rewrite `decideAvailabilityGuard` in `availability-guard.ts`

- New input:
  ```ts
  interface GuardInput {
    checked: StayDates[]; // stays with a definite check_availability result in this run
    requested: StayDates[]; // get_quote inputs
    quoted: boolean;
    calendarToolRan: boolean; // check_availability or get_quote was called in this run
    guestText: string; // the latest guest message
    today: string; // YYYY-MM-DD at the property
    replyText: string;
  }
  ```
- `CLAIM_PATTERN`: add `taken`, `reserved`, `reservado`, `reservada`, `reservados`, `reservadas`,
  `it` to the `(?:is|are|be|still)\s+free` group ("is it free"); keep `\bocupad` (covers
  ocupado/ocupada). Keep "free parking" and "feel free" non-matching.
- `ASK_DATES_PATTERN` (a reply that asks for dates makes no claim): normalized
  `\b(?:tell|send|share|give|let me know)\b[^.!?]*\bdates?\b|\b(?:which|what)\s+dates\b|\b(?:diga|envie|indique|informe|partilhe)\b[^.!?]*\bdatas?\b|\bquais\s+(?:as\s+)?datas\b|\bque\s+datas\b`.
- Decision, in order:
  1. `word = CLAIM_PATTERN` on the reply. If `!quoted && !word`: `send`.
  2. `known` = `requested` plus, when `word`, `parseStays(replyText, today)` and
     `parseStays(guestText, today)`, de-duplicated by key.
  3. `missing` = `known` not in `checked`. If non-empty: `check(missing)`.
  4. If `known` is non-empty (all checked): `send`.
  5. If `checked` is non-empty: `send` (a single-date claim after a definite check, as today).
  6. `word` with nothing known and nothing confirmed: `escalate` when the reply does not match
     `ASK_DATES_PATTERN` and either `calendarToolRan` (the tool ran but confirmed nothing: item 6) or
     the guest message has an availability word or `mentionsDate(guestText)` (item 1, "for those
     dates"). Otherwise `send` (item 4: check-in times, the pool, the sofa bed, a request for dates).
- Update the file's header comment to the new rule in two or three sentences (no history).
- Delete `mentionsDate`, `isoStayPairs` and `normalize` from this file (now in `stay-text.ts`).

### 3. Wire the guard in `guest-reply.ts`

- Add `let calendarToolRan = false;` next to `checkedStays`; set it to `true` in both the
  `CHECK_AVAILABILITY` and the `GET_QUOTE` branch of `runTool`.
- `CHECK_AVAILABILITY` branch: push the parsed stay into `checkedStays` only when
  `text.startsWith(AVAILABLE_PREFIX) || text.startsWith(NOT_AVAILABLE_PREFIX)` (item 6).
- Compute `const latestGuestText = context.messages.filter((row) => row.role === "guest").at(-1)?.content ?? "";`
  before the guard and derive `guestQuestion` from it later (same value as today:
  `latestGuestText.trim().slice(0, MAX_QUESTION_LENGTH) || DEFAULT_WITHHELD_QUESTION`).
- `decideGuard` (inside the `availability-guard` step) computes
  `const today = todayIn(context.facts.timezone, deps.now());`, calls the guard with the new inputs and
  returns `{ decision, today }` (the step result is memoized, so a replay uses the same `today`). Keep
  the span attribute `gca.availability_guard` = `decision.action`.
- Item 5: enter the check block only when `guard.decision.action === "check" && !privateTopMatch`, and
  set `holdForHost` from `escalate` only when `!privateTopMatch` (the secret check withholds and
  escalates in that case anyway). No `availability-guard-<i>` step and no `model-call-guard` run then.
- Item 2: after `model-call-guard` returns, push every `guard.decision.stays` entry into
  `checkedStays` (all results were definite, that is why the model was called), then run
  `decideAvailabilityGuard` again, inline and without a new step, on `regenerated.text` with the same
  `requested`, `quoted`, `guestText` and the memoized `today`, and `calendarToolRan: true`. If it does
  not return `send`, set `holdForHost = true` (no further check, no loop). The final text stays
  `regenerated` for the turn record; `saveReply` already saves `HOLDING_REPLY_TEXT` when holding.
- Import `todayIn` from `@/lib/local-date`.

### 4. Guard unit tests `tests/tenant-agent/availability-guard.unit.test.ts`

- Update the `decide` helper defaults: `calendarToolRan: false`, `guestText: "What time is check-in?"`,
  `today: "2026-12-14"`.
- Keep every existing case passing; adjust only the two that change meaning on purpose:
  - "escalates a claim with no known dates and nothing checked": give it
    `guestText: "Is it free on 3 February?"` (still `escalate`); add the twin with the default guest text
    expecting `send` (a single date is not a stay, item 4).
  - "detects claims in Portuguese, Spanish and German" and "detects a month-first date": those replies
    now contain ranges, so expect `check` with the parsed stay (e.g. `O quarto está disponível de 3 a 6
de fevereiro.` -> `check [{2027-02-03, 2027-02-06}]`); "available on February 3rd" (single date)
    gets a guest text with a date and expects `escalate`.
  - "sends a claim in words when check_availability ran" keeps `send` (single date, a definite check).
- New cases (item 1), each English and Portuguese:
  - guest "Is it free 18 to 21 February 2027?", reply "Yes, the room is available for those dates!",
    no tool: `check [{2027-02-18, 2027-02-21}]`; guest "Está livre de 18 a 21 de fevereiro de 2027?",
    reply "Sim, o quarto está disponível nessas datas.": same.
  - "The room is free 18-21/02/2027." / "O quarto está livre 18-21/02/2027.": `check` 2027-02-18..21.
  - "Disponível: 18/02 a 21/02." / "Available: 18/02 to 21/02.": `check` 2027-02-18..21 (year from today).
  - "Sorry, it is taken from 18 to 21 February." / "Desculpe, está ocupado de 18 a 21 de fevereiro." /
    "Está reservado de 18 a 21 de fevereiro.": `check` 2027-02-18..21.
  - Guest "Is it free next weekend?" / "Está livre no próximo fim de semana?", reply "Yes, it is
    available!" / "Sim, está disponível!", no tool: `escalate`.
  - Guest "Is it available in March?", reply "Please tell me your dates so I can check availability.":
    `send`.
- Item 3: `checked: [{2027-01-06, 2027-01-09}]`, `calendarToolRan: true`, reply "6 to 9 January is
  taken, but 8 to 14 January is available." -> `check [{2027-01-08, 2027-01-14}]`; Portuguese "De 6 a 9
  de janeiro está ocupado, mas de 8 a 14 de janeiro está disponível." -> same.
- Item 4: with default guest text and no tool, `send` for "Check-in is available from 15:00 on 18
  February.", "O check-in está disponível a partir das 15:00 de 18 de fevereiro.", "The pool is
  available from 1 June.", "A piscina está disponível a partir de 1 de junho.", and "2 may sleep on the
  sofa bed, which is available on request." also with guest text "We are 4, can 2 may sleep on the sofa?".
- Item 6: `checked: []`, `calendarToolRan: true`, reply "Yes, 18 to 20 January is available." ->
  `check [{2027-01-18, 2027-01-20}]`; reply "Yes, it is available." -> `escalate`; reply "Sim, está
  disponível." -> `escalate`.

### 5. Parser unit tests `tests/tenant-agent/stay-text.unit.test.ts`

- `parseStays` with `today = "2026-12-14"`: every form in Task 1 (ISO pair, shared month EN/PT/ES/DE,
  month first, two full dates, "28 December to 3 January" -> 2026-12-28..2027-01-03, numeric
  `18-21/02/2027`, `18/02 a 21/02`, `18.02.2027 - 21.02.2027`); a past date without a year rolls to next
  year ("10 to 12 December" -> 2027); empty for a single date, "from 15:00 on 18 February", "10:15 to 18
  February", "2 may sleep", "31 to 33 May" and an impossible "30 to 31 February".
- `mentionsDate`: true for "on 3 February", "18/02", "2027-02-03"; false for "2 may sleep", "15:00", "next
  weekend".

### 6. Run tests in `tests/tenant-agent/guest-reply.unit.test.ts`

- Add an optional `guestText?: string` to `FakeState` in `fake-agent-db.ts` and return it as the guest
  row's content (default "What time is check-in?", so existing escalation assertions keep their text).
- Item 1: guest "Is it free 3 to 6 February 2027?", model replies (no tools) "Yes, the room is
  available for those dates!", regenerated "Yes, 3 to 6 February is free.": `availability-guard-0` ran
  with stay 2027-02-03..06, `model-call-guard` ran, the regenerated text is saved, no escalation.
- Item 2: `quoteOnlyRounds`-style run where the fake calendar answers "Not available" for 2027-02-03..06
  and the regenerated reply is "Those dates are taken, but 2027-02-10 to 2027-02-13 is available.":
  `checkAvailability` called twice (tool plus `availability-guard-0`, never a third time),
  `generateReply` three times, `escalate` once, saved `HOLDING_REPLY_TEXT`. Plus the positive twin:
  the existing "re-checks a quoted stay..." test still saves `CHECKED_REPLY`.
- Item 5: host-only entry top match (as in the test at line 1065) plus a reply "The room is available
  from 2027-02-03 to 2027-02-06.": no `availability-guard-` step and no `model-call-guard` in the memo,
  `generateReply` called twice, saved `HOLDING_REPLY_TEXT`, `escalate` once.
- Item 6: harness with `availability: { ...FRESH_AVAILABILITY, calendar_degraded: true }`, the model
  calls `check_availability` for 2027-02-03..06 and then replies "Yes, 2027-02-03 to 2027-02-06 is
  available.": `availability-guard-0` ran and returned the stale text, no `model-call-guard`,
  `escalate` called, saved `HOLDING_REPLY_TEXT`.
- Keep the replay test ("reuses the guard's check and model call when the run is replayed") and the
  memo key lists in the existing tests unchanged; they prove the step names are stable.
- Adjust "escalates and holds an availability claim made without any calendar tool" (reply "Yes, the
  room is free on 3 February.") by setting `guestText: "Is it free on 3 February?"`; behaviour asserted
  stays the same.

### 7. Update the feature docs

- `app_docs/tenant-agent-availability-quote.md`, "Availability guard": describe the new inputs, the
  parser (`stay-text.ts`, forms, year rule, single dates are not stays, "may"), the decision order of
  Task 2, definite-only checked stays, the re-check of the regenerated reply, the `privateTopMatch` skip;
  add issue #168 to the tests list.
- `app_docs/tenant-agent-guest-reply.md` lines 46-50: add that the regenerated reply is guarded again
  and held when it needs another check, and that no guard check runs when a host-only entry matched.
- `docs/conditional-docs.md`: extend the existing availability-guard condition with `stay-text.ts`
  (no new entry: no new doc).
- No em-dash anywhere; check with `grep -nP "\x{2014}"`.

### 8. Browser coverage

- None: the change is confined to `apps/guest-communication-agent`, a webhook service with no browser
  surface that ADW may start, and the profile has no E2E. The unit tests above prove the fix.

### 9. Run the Validation Commands

## Test Coverage

- `*.unit.test.ts` (Vitest), `tests/tenant-agent/availability-guard.unit.test.ts`: the item 1, 3, 4 and 6
  cases in English and Portuguese; each fails against the current guard (it returns `send` for the
  dateless, numeric, "taken" and words-range claims and `escalate` for the pool and check-in replies).
- `tests/tenant-agent/stay-text.unit.test.ts`: the parser forms, year resolution and the non-stays
  (fails today: the module does not exist).
- `tests/tenant-agent/guest-reply.unit.test.ts`: the guest's stay is checked server-side (item 1), the
  regenerated reply with new dates is held (item 2), no paid guard call when a host-only entry matched
  (item 5), a degraded calendar check does not count as a check (item 6). Each fails before the fix (the
  reply is sent, or `model-call-guard` runs).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent -- tests/tenant-agent/availability-guard.unit.test.ts tests/tenant-agent/stay-text.unit.test.ts tests/tenant-agent/guest-reply.unit.test.ts` - reproduce: run before the fix (new cases fail), then after it (pass).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new guard input and step result type-check.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint, including the security plugin's regex rules.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused export from `stay-text.ts` or the guard.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - full unit suite (integration tests skip or run against the local stack; the eval smoke test runs offline).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - build.
- `grep -rnP "\x{2014}" apps/guest-communication-agent specs docs` - must print nothing (no em-dashes).

## Notes

- No migration, no new dependency, no paid eval run (the eval baseline is regenerated in #145). The
  database checks do not apply: `supabase/` is untouched.
- Trade-offs to mention in the PR: a reply with an availability word after a calendar tool that
  confirmed nothing is held even when it is the model's own "cannot confirm availability" message after
  a stale calendar; the holding reply says the same thing and the escalation is idempotent per message.
  A guest who asks about availability with a single date or no date ("Is the pool available in June?")
  can still get a held reply; that fails closed by design. Numeric dates are read day first (European).
- The re-check of the regenerated reply is deliberately not a step: it is pure and uses only memoized
  values (`today` comes from the `availability-guard` step result), so a replay decides the same way and
  the stable step names used by the test guide stay unchanged.
- Commit scope: `guest-communication-agent`; the spec commit has no scope.
