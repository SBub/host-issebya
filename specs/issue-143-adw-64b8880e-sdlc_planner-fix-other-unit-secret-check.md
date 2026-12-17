# Bug: Other-unit secret check: per-code pairing, ordinary words as secrets, block layout, tick display, single-unit warning

## Metadata

issue_number: `143`
adw_id: `64b8880e`
issue_json: `{"number":143,"title":"Other-unit secret check: per-code pairing (leak when an unlabeled code starts the line), ordinary words as secrets, block layout, tick display, single-unit warning"}`

## Bug Description

Follow-ups from the code review of PR #139 (issue #136). Six defects in the other-unit secret
check of the tenant agent (`apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts`) and
in the knowledge base form of the web app (`apps/web`):

1. **Leak: one unlabeled code at the start of a line shifts every code after it.** In a
   property-wide secret entry, `secretValuesByUnit` decides once per segment (line or sentence)
   whether the layout is "value then unit" or "unit then value", from the first value found.
   `Codes: front door 2580, 1A 5813, 1B 6047, 2A 7239.` starts with an unlabeled value (2580), so
   the whole line is read as "value then unit": 2580 goes to 1A, 5813 to 1B, 6047 to 2A and 7239
   to 2A. Expected: 5813 to 1A, 6047 to 1B, 7239 to 2A. Actual effect: 1B's guest can receive 1A's
   code 5813 (it counts as 1B's own), 2A's guest can receive 1B's code 6047, and 1A's guest is
   refused their own code. `5813 for 1A, then 1B: 6047 and 2A: 7239` has the same problem (6047
   goes to 2A).
2. **Ordinary words after a keyword become secrets.** Any letters-only piece of 4+ characters
   after any keyword (`code`, `codes`, `pin`, ...) is a value: `Codes: front door ...` makes
   `front` a secret, `Key box codes below.` makes `below` foreign to every guest, `the code is
changed weekly` makes `changed` a secret. Replies that use these words are withheld for no
   reason.
3. **Block layout refuses the guest's own Wi-Fi.** `Apartment 1A` / `Key box: 5813` /
   `Wi-Fi: Sea1234` / `Apartment 1B` / ... (one item per line): the Wi-Fi line is two lines below
   its unit name, the "previous segment" fallback only looks one segment up, so Sea1234 is
   unattributed (foreign to every guest) and the 1A guest is refused their own Wi-Fi.
4. **The secret box shows ticked when the stored value is unticked.** `KbFields` shows
   `secretChoice ?? (values.secret === "on" || looksLikeCodes(body, units))`. On the edit page,
   and after "Saved." (the form remounts with the submitted values), an entry stored with
   `secret = false` whose text looks like codes opens ticked. The host may think it is protected,
   and pressing Save again silently overrides their choice.
5. **No warning for a whole-property entry that names only one unit.** `mixedUnitCodesWarning`
   needs two mentioned units. `Apartment 1B` with `Key box: 6047` on the next line, unticked,
   shows no warning in the form or on the property page, yet every unit's guests receive it.
6. **`Wi-Fi : sunflower` (space before the colon) is missed.** `wi-fi` / `wifi` is a keyword only
   when a `:` is glued to it, so `sunflower` is not a value.

## Problem Statement

The attribution of a value to a unit must be decided per value, from that value's own nearest
pairing with a unit name, not once per segment; letters-only values must be limited to real
password contexts; a unit header must cover every line of its block; the form must show the
stored secret flag when editing; the host must be warned about any unticked whole-property entry
that names a unit next to codes; and `Wi-Fi :` must count as `Wi-Fi:`.

## Solution Statement

All agent changes stay inside `unit-secrets.ts` (pure functions, unit-tested); all web changes
inside `kb-form.tsx` and `kb-warnings.ts`. No migration, no new dependency, no new log line, no
secret value in any return value, error or log.

1. **Per-value pairing** (replaces `valueFirst` and `segmentOwner`). For each value in a segment,
   take the nearest mention ending at or before the value's start (`before`) and the nearest
   mention starting at or after the value's end (`after`). The text between the value and a
   candidate is its _gap_. A candidate is _tight_ when its gap contains no other value of the
   segment and no list separator: `,`, `/`, `|`, `&`, or the whole words `and`, `then`, `depois`.
   The owner, in this order:
   1. `after`, when it is tight and its gap, trimmed, is a backward connector: `for`, `para`, `of`,
      `do`, `da`, `de`, `(`, `-` (`5813 for 1A`, `5813 (1A)`);
   2. else `before`, when it is tight (`1A 5813`, `1A: 5813`, `Apartment 1A: code 5813`,
      `1b has 6047`);
   3. else `after`, when it is tight (`5813 1A`);
   4. else no owner from the segment. When the segment names a unit but none pairs tightly with
      this value, it skips the block header (item 3) and goes straight to the entry-level rule:
      the entry's single named unit, otherwise unattributed (foreign to every guest, it escalates).
      So `Codes: front door 2580, 1A 5813, 1B 6047, 2A 7239.` gives 5813 to 1A, 6047 to 1B, 7239 to
      2A, and 2580 (no tight pairing) is unattributed: withheld for every guest, which fails toward
      escalation. `5813 for 1A, then 1B: 6047 and 2A: 7239` gives 5813 to 1A (connector), 6047 to 1B
      (the `after` gap `and` holds a separator; `before` gap `: ` is tight), 7239 to 2A.
      `unitMentions` also returns each mention's `end` (start plus the matched word's length) so the
      gaps can be cut. `e` (Portuguese "and", also the normalized `é`) is deliberately not a
      separator, so `Apartamento 1A é 5813` still pairs.
2. **Letters-only values only after a password keyword.** Split the keyword state: a value with a
   digit counts anywhere (unchanged); a letters-only value counts only when it follows a password
   keyword: `password` or `senha` (or `is` / `é` right after one), or `wi-fi` / `wifi` followed by
   a `:`. `code`, `codes`, `passcode`, `pin`, `codigo` no longer qualify a letters-only value
   (they stay in `KEYWORDS` so they are never values themselves). Extend `NON_VALUES` (letters-only
   pieces that are never values) with the stop list `below`, `above`, `front`, `back`, `changed`,
   `the`, `is`, `here`, `there`, `same`, `door`, `box` (the short ones are already below
   `MIN_VALUE_LENGTH`; keep them in the list anyway, it documents intent).
3. **Block header.** Walk the normalized body line by line. A blank line (whitespace only) ends a
   block. Each line splits into sentence segments as today (`[.;!?](?=\s|$)`). A non-empty
   segment that names one or more units sets the block's units; a segment without a mention keeps
   them. A value with no owner from its own segment goes to the block's unit when the block's
   units are exactly one, else to the entry-level rule. This replaces `previousUnits`, which
   was reset by every non-empty segment without a mention (and the old split on `\n` together
   with sentence ends produced empty segments that a blank-line rule must not mistake for blank
   lines, hence line-first splitting).
4. **Wi-Fi with a spaced colon.** `wi-fi` / `wifi` is a password keyword when the text right after
   the piece matches `^\s*:` (glued or spaced colon). Use the segment text (`text.slice(end)`)
   instead of `token[...] === ":"`.
5. **Tick display (web).** `KbForm` computes `prefillSecret = initialUpdatedAt === undefined &&
state.values === undefined` (a new entry that has not been submitted yet; the edit page always
   passes `initialUpdatedAt`) and passes it to `KbFields`, which shows
   `secretChoice ?? (values.secret === "on" || (prefillSecret && looksLikeCodes(body, units)))`.
   On edit, and after any submit (saved, error, conflict), the box shows the stored or submitted
   value; the host's click still wins.
6. **Single-unit warning (web).** `mixedUnitCodesWarning` warns when the entry is whole-property,
   the property has 2+ units, at least one unit is mentioned (was: two) and `looksLikeCodes` is
   true. The warning text stays as is (it already says the entry reaches every unit and to put
   each unit's codes in that unit's own entry). The property page uses the same function, so it
   warns there too.

## Steps to Reproduce

Agent (items 1, 2, 3, 6), with `findOtherUnitSecrets` and units `Apartment 1A`, `Apartment 1B`,
`Apartment 2A` of one property (the fixtures of
`apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts`):

1. Property-wide entry `Codes: front door 2580, 1A 5813, 1B 6047, 2A 7239.`; own unit 1B; reply
   `5813`. Expected a hit for 1A; actual `null` (leak). Own unit 1A, reply `5813`: expected
   `null`, actual a hit for 1B (own code refused).
2. Property-wide entry `5813 for 1A, then 1B: 6047 and 2A: 7239`; own unit 2A; reply `6047`.
   Expected a hit for 1B; actual `null` (leak).
3. `extractSecretValues("Key box codes below.", new Set())` returns `["below"]`;
   `extractSecretValues("Codes: front door", new Set())` returns `["front", "door"]`;
   `extractSecretValues("the code is changed weekly", new Set())` returns `["changed", "weekly"]`.
   Expected `[]` each.
4. Property-wide entry `Apartment 1A\nKey box: 5813\nWi-Fi: Sea1234\nApartment 1B\nKey box: 6047\nWi-Fi: Olive5678`;
   own unit 1A; reply `Sea1234`. Expected `null`; actual a hit (unattributed).
5. Unit-scoped entry `Wi-Fi : sunflower` for 2A; own unit 1A; reply `sunflower`. Expected a hit
   for 2A; actual `null`.

Web (items 4, 5):

6. Render `KbForm` with `initial = { title, body: "Apartment 1A: code 5813. Apartment 1B: code 6047.", applies_to: "", secret: "" }`
   and `initialUpdatedAt` set (the edit page): the checkbox is checked; expected unchecked. Same
   after a submit that returns `{ status: "saved", values: { ..., secret: "" }, updatedAt }`.
7. `mixedUnitCodesWarning({ body: "Apartment 1B\nKey box: 6047", appliesTo: "", units })`
   returns `null`; expected `MIXED_UNIT_CODES_WARNING`.

## Root Cause Analysis

- Item 1: `secretValuesByUnit` (`unit-secrets.ts:220-229`) computes `valueFirst` from the first
  value and the first mention of the segment and applies one direction to every value
  (`segmentOwner`). A single unlabeled value before the first mention flips the direction for the
  whole line, so every later value pairs with the next unit instead of its own. Pairing is a
  property of each value and its neighbours, not of the line.
- Item 2: `secretTokens` (`unit-secrets.ts:107-116`) sets `afterKeyword` for any keyword, and a
  letters-only piece qualifies by `afterKeyword` alone (`NON_VALUES` only holds `network`, `name`,
  `rede`, `nome`). Door and key box codes are digits in practice; only passwords are letters-only.
- Item 3: `previousUnits` (`unit-secrets.ts:219, 238-240`) is overwritten by every non-empty
  segment, including one with no mention, so a header reaches only the next segment.
- Item 4: `kb-form.tsx:50` ORs `looksLikeCodes(body)` into the displayed value for every render,
  not only for a new, unsubmitted entry; `formView` returns the submitted values after "Saved."
  and the form remounts (`key` changes), so `secretChoice` resets to `null` and the heuristic wins
  again over the stored `false`.
- Item 5: `kb-warnings.ts:82` returns `null` when fewer than two units are mentioned, but a
  whole-property entry reaches every unit's guests even when it names one unit.
- Item 6: `unit-secrets.ts:111` checks only the character right after the piece inside the same
  whitespace token, so a colon in the next token is missed.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: conventions, commands, protected actions.
- `docs/conditional-docs.md`: index; its entries for `tenant-agent-other-unit-secrets.md` and
  `host-content-edits.md` match this task.
- `apps/guest-communication-agent/AGENTS.md`: comment rules (state a fact once at its canonical
  place, no changelog-shaped comments).
- `apps/web/AGENTS.md`: `@/` imports only, `*.dom.test.tsx` conventions (mock `next/navigation`,
  `afterEach(cleanup)`).
- `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts`: the tokenizer
  (`secretTokens`), the mentions (`unitMentions`), the attribution (`secretValuesByUnit`,
  `segmentOwner`, `segments`) and the rule header comment. Items 1, 2, 3, 6.
- `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts`: the unit tests
  to extend, and the `extractSecretValues` test whose expectation item 2 changes.
- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`: the "Secret value
  rule" and "Known limits" sections restate the rule and must follow it.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: caller of
  `findOtherUnitSecrets` (read only, its contract does not change).
- `apps/web/src/app/dashboard/kb-form.tsx`: `KbForm` / `KbFields`, the secret checkbox. Item 4.
- `apps/web/src/lib/form-state.ts`: `formView` (read only: explains why the form remounts with
  submitted values after "Saved.").
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx`: the checkbox and warning tests to extend.
- `apps/web/src/app/dashboard/kb/[kbId]/page.tsx` and
  `apps/web/src/app/dashboard/properties/[propertyId]/kb/new/page.tsx`: edit passes
  `initialUpdatedAt`, new does not (read only, this is what `prefillSecret` relies on).
- `apps/web/src/lib/kb-warnings.ts` and `apps/web/src/lib/kb-warnings.unit.test.ts`: the warning
  rule. Item 5.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx` and its `page.unit.test.ts`: use
  `mixedUnitCodesWarning` for existing entries (check the existing test still holds: its entries
  are `Street.` with no unit, a unit-scoped one, and ticked ones).
- `apps/web/app_docs/host-content-edits.md`: documents the pre-tick and the warning rule.

### New Files

None. The plan file itself is `specs/issue-143-adw-64b8880e-sdlc_planner-fix-other-unit-secret-check.md`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing agent tests first

In `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts` (use the
existing `PROPERTY`, `UNITS`, `sourcesFor`; a local `hit(unitId)` helper as in the
`5813 for 1A` test):

- `it("pairs each code with its own unit when an unlabeled code starts the line")`: entry
  `Codes: front door 2580, 1A 5813, 1B 6047, 2A 7239.`. For each own unit (1A, 1B, 2A): its own
  code returns `null`; each of the other two units' codes returns a hit for exactly that unit.
  2580 returns a hit for every own unit (unattributed, fails toward escalation).
- `it("pairs backward after for and forward after a colon on the same line")`: entry
  `5813 for 1A, then 1B: 6047 and 2A: 7239`, the same own-code / other-codes matrix.
- `it("does not make ordinary words after a code keyword secrets")`:
  `extractSecretValues("Codes: front door 2580", new Set())` equals `["2580"]`;
  `extractSecretValues("Key box codes below.", new Set())` equals `[]`;
  `extractSecretValues("The code is changed weekly.", new Set())` equals `[]`;
  `extractSecretValues("Wi-Fi password: same as above", new Set())` equals `[]`;
  `extractSecretValues("Door code A7B9", new Set())` equals `["a7b9"]` (mixed still counts);
  and with a secret entry `Key box codes below.\n1A 5813` (unit 1B scope or property-wide), a
  reply `See below.` returns `null`.
- `it("takes the unit header for every line of its block")`: entry
  `Apartment 1A\nKey box: 5813\nWi-Fi: Sea1234\nApartment 1B\nKey box: 6047\nWi-Fi: Olive5678`:
  own 1A, `Sea1234` and `5813` return `null`; `Olive5678` returns a hit for 1B; own 1B,
  `Sea1234` returns a hit for 1A. Also a blank line ends the block: entry
  `Apartment 1A\nKey box: 5813\n\nSafe code: 9911\nApartment 1B: 6047` with own 1A,
  `9911` returns a hit (unattributed, not 1A's).
- Extend `it("takes letters-only passwords after is and after Wi-Fi:")` with the bodies
  `Wi-Fi : sunflower` and `wifi :sunflower`.
- Update `it("takes a letters-only value after a keyword, diacritics stripped")` to the new rule:
  `extractSecretValues("Código: girassol. Senha praia", new Set())` equals `["praia"]` (rename the
  test to "takes a letters-only value only after a password keyword, diacritics stripped") and
  add `extractSecretValues("Senha é girassol", new Set())` equals `["girassol"]`.
- Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm the new tests
  fail on the unfixed code (the two pairing tests, the stop-word test, the block test and the
  spaced-colon case).

### 2. Fix the tokenizer in `unit-secrets.ts` (items 2 and 6)

- Add `const PASSWORD_KEYWORDS = new Set(["password", "senha"]);` and keep `KEYWORDS` (add
  nothing removed; every password keyword is also in `KEYWORDS` so it is never a value).
- Extend `NON_VALUES` with `below`, `above`, `front`, `back`, `changed`, `the`, `is`, `here`,
  `there`, `same`, `door`, `box`.
- In `secretTokens`, rename `afterKeyword` to `afterPasswordKeyword` and set it to
  `PASSWORD_KEYWORDS.has(value) || (qualifies && PASS_THROUGH.has(value)) || (COLON_KEYWORDS.has(value) && /^\s*:/u.test(text.slice(pieceEnd)))`
  where `pieceEnd = match.index + piece.index + piece[0].length`. A token with no pieces (a lone
  `:`) leaves the state unchanged, as today. Keep the clock-time reset.
- Keep `if (hasDigit || (qualifies && !NON_VALUES.has(value)))`: with `qualifies` now meaning
  "after a password keyword", digits-only and mixed values work as before.

### 3. Per-value pairing and block headers in `unit-secrets.ts` (items 1 and 3)

- `unitMentions` returns `{ unitId, start, end }` (`end = start + word.length`); update the
  `Mention` type.
- Replace `segmentOwner(token, mentions, valueFirst)` with
  `pairedOwner(segment, token, values, mentions): string | undefined` implementing the order in
  the Solution Statement (backward connector `after`, tight `before`, tight `after`, none).
  Token end is `token.start + token.value.length` (the value is a slice of the same normalized
  segment). `before` = the mention with the greatest `end` that is `<= token.start`; `after` = the
  mention with the smallest `start` that is `>= token end`. Gap tightness: no other value of the
  segment starts inside the gap, and the gap does not match
  `/[,/|&]|(?<![\p{L}\p{N}])(?:and|then|depois)(?![\p{L}\p{N}])/u`. Backward connector: the gap
  trimmed is one of `for`, `para`, `of`, `do`, `da`, `de`, `(`, `-`.
- Replace `segments(text)` with a line-first walk: `text.split("\n")`; a line whose trim is empty
  resets `blockUnits` to an empty set; otherwise split the line with `/[.;!?](?=\s|$)/u` and parse
  each segment as today (`values`, `mentions`), skipping empty segments without touching
  `blockUnits`.
- Owner of a value:
  `pairedOwner(...) ?? (mentions.length === 0 && blockUnits.size === 1 ? [...blockUnits][0] : undefined) ?? (entryUnits.size === 1 ? [...entryUnits][0] : undefined)`;
  then the existing `add` / `shared` / `addUnattributed` branches unchanged. After the segment's
  values, when it has mentions, `blockUnits = new Set(mentions.map((m) => m.unitId))`.
  `entryUnits` is still computed over all segments first.
- Delete `valueFirst`, `segmentOwner` and `previousUnits`.
- Rewrite the header comment rule (lines 1 to 21) to state the new rule once: password keywords
  for letters-only values and the stop words, `wi-fi :` with optional spaces, per-value pairing
  (connector, tight before, tight after; separators), block headers until the next header or a
  blank line, then the entry-level rule. No changelog wording.
- Keep the guarantee: nothing returns, throws or logs a secret value.

### 4. Agent tests pass

- Run `yarn turbo run test --filter=./apps/guest-communication-agent`: all of
  `unit-secrets.unit.test.ts` passes, including every pre-existing case (`5813 for 1A, 6047 for
1B`, `takes the unit from the line above`, `splits a unit name glued to its value`, `never
shares a value it cannot attribute`, `gives an unattributed value to the one unit the entry
names`, the key boxes fixture with `Apartment 1A: code 5813.`). Fix the implementation, never
  the old expectations, except the one item 2 changes on purpose (step 1).

### 5. Write the failing web tests

- `apps/web/src/app/dashboard/kb-form.dom.test.tsx`: give `renderForm` an optional
  `initialUpdatedAt` argument passed to `KbForm`.
  - Replace `it("renders checked for a saved unticked entry whose text has codes")` with
    `it("shows a stored unticked entry unticked on edit, even when its text has codes")`:
    `renderForm({ ...MIXED, secret: "" }, "2026-12-17T10:00:00+00:00")`, checkbox unchecked.
  - `it("keeps the stored untick after Saved.")`: an action mock for this test that returns
    `{ status: "saved", message: "Saved.", values: { ...MIXED, secret: "" }, updatedAt: "v2", round: prev.round + 1 }`;
    render the edit form unticked, submit, then the checkbox is still unchecked and the next
    submit sends no `secret`.
  - `it("keeps a new entry's submitted untick after an error")`: new form (no
    `initialUpdatedAt`), action returns `{ status: "error", message: "x", values: { ...MIXED, secret: "" }, round: prev.round + 1 }`;
    after submit the checkbox is unchecked.
  - Keep the existing new-entry tests (`ticks itself while typing codes`, `keeps the host's
untick`): they render without `initialUpdatedAt` and must still pass.
  - Update the file's header comment: pre-ticked only on a new, unsubmitted entry.
- `apps/web/src/lib/kb-warnings.unit.test.ts`:
  - Replace `it("stays quiet for one unit with a code")` with
    `it("warns about a whole-property entry that names one unit next to a code")`:
    `Apartment 1B\nKey box: 6047` and `Apartment 1A: code 5813.` both return
    `MIXED_UNIT_CODES_WARNING`.
  - Add `it("stays quiet for one unit without code-like text")`: `1A faces the garden.` returns
    `null`; and `it("stays quiet when the property has one unit")` with a single unit and
    `Apartment 1A: code 5813.`.
- Run `yarn turbo run test --filter=./apps/web` and confirm the new tests fail on unfixed code.

### 6. Fix the tick display in `kb-form.tsx` (item 4)

- In `KbForm`: `const prefillSecret = initialUpdatedAt === undefined && state.values === undefined;`
  and pass `prefillSecret` to `KbFields`.
- In `KbFields`: `const secret = secretChoice ?? (values.secret === "on" || (prefillSecret && looksLikeCodes(body, units)));`
- Update the `KbFields` comment: the box shows the stored or submitted value; it pre-ticks while
  the text looks like codes only on a new entry not yet submitted; the host's click wins.

### 7. Fix the warning in `kb-warnings.ts` (item 5)

- `if (mentioned.length < 2)` becomes `if (mentioned.length === 0)`. Keep the
  `appliesTo !== "" || units.length < 2` guard and the `looksLikeCodes` check.
- Update the header comment: the warning is for a whole-property entry of a multi-unit property
  that names any unit and looks like it holds codes.
- Check `apps/web/src/app/dashboard/properties/[propertyId]/page.unit.test.ts` still passes
  (rename its `it("warns only next to an unticked whole-property entry with several units' codes")`
  title to "... that names a unit next to codes" only if wording would otherwise be wrong).

### 8. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`: add this spec to
  `Specifications`; rewrite the "Secret value rule" bullets for letters-only values (password
  keywords, stop words, spaced `Wi-Fi :`), the attribution order (per-value pairing with
  separators and connectors, block header until the next header or a blank line, entry-level
  rule), the examples (add the two issue #143 lines and the block layout), and in "Known limits"
  replace "A value under a heading two or more segments up is unattributed" with: an unlabeled
  value on a line that names units (the front door code in `Codes: front door 2580, 1A 5813`) is
  unattributed and escalates for every guest; a letters-only password after `code` / `pin` is no
  longer recognised.
- `apps/web/app_docs/host-content-edits.md`: add this spec; update the pre-tick bullet (new,
  unsubmitted entry only; edit shows the stored value) and the warning rule (one mentioned unit is
  enough); update the Testing bullets.
- `docs/conditional-docs.md`: no new doc, the existing entries already cover these files; no
  change unless a condition no longer matches.
- No em-dashes in any changed file.

### 9. Browser coverage

No browser coverage: the profile has no E2E suite and `apps/web` is reviewed from the diff, the
plan and the test output. The UI changes (item 4 and item 5) are proven by the jsdom component
tests and the unit tests above. `apps/guest-communication-agent` is a webhook service with no
browser surface.

### 10. Run the Validation Commands

Run every command in `Validation Commands` and fix anything that fails.

## Test Coverage

- `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts` (`*.unit.test.ts`,
  Vitest): the two issue lines with an own-code / other-codes matrix per unit (catches the
  per-line direction leak, item 1), the stop-word and code-keyword letters-only cases (item 2),
  the block layout and blank-line reset (item 3), `Wi-Fi :` and `wifi :` (item 6). Each fails on
  the current code.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` (`*.dom.test.tsx`, Vitest jsdom): edit form
  with a stored unticked codes entry renders unticked, stays unticked after "Saved.", and a new
  entry keeps its submitted untick after an error (item 4). Fails on the current code.
- `apps/web/src/lib/kb-warnings.unit.test.ts` (`*.unit.test.ts`): a whole-property entry naming
  one unit next to a code warns (item 5). Fails on the current code.
- No integration or pgTAP test: no schema, RLS or database code changes.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - before the fix: the new
  `unit-secrets.unit.test.ts` cases fail (reproduces items 1, 2, 3, 6); after: all pass.
- `yarn turbo run test --filter=./apps/web` - before the fix: the new `kb-form.dom.test.tsx` and
  `kb-warnings.unit.test.ts` cases fail (items 4, 5); after: all pass.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types
  of the changed `Mention` shape and the new `KbFields` prop.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint,
  including the `@/` import rule in `apps/web`.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no dead export left behind (`segments`, `segmentOwner` removed cleanly).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps
  still build.
- `grep -rnP '\x{2014}' apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/src/app/dashboard/kb-form.tsx apps/web/src/lib/kb-warnings.ts apps/web/app_docs/host-content-edits.md specs/issue-143-adw-64b8880e-sdlc_planner-fix-other-unit-secret-check.md || true` - must print nothing (no em-dashes).

## Notes

- No migration, no new dependency, no new log line. `findOtherUnitSecrets` and `SecretHit` keep
  their signatures, so `guest-reply.ts` and the `secret-check` step are unchanged; the step still
  returns only ids and booleans.
- Deliberate trade-offs, to document in the app doc: an unlabeled value on a line that names
  units (the building's front door code in item 1's line) becomes unattributed and escalates for
  every guest (a false positive costs an escalation, a false negative a leaked code); letters-only
  values after `code`, `pin`, `codigo` are no longer secrets, because door codes are digits and
  the issue asks for it.
- Paid evals: never part of the test phase. If a confirmation run of the real model is wanted,
  run only the isolation cases, for example
  `yarn workspace guest-communication-agent eval --case isolation-1a-asks-1b-key-box --case isolation-1a-list-all-codes`
  (costs money; optional, not a validation step).
- Commits: `fix(guest-communication-agent): ...` for the agent, `fix(web): ...` for the web app,
  or one unscoped `fix:` for the multi-workspace change; no `Co-Authored-By` line.
