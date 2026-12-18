# Chore: Availability guard checks a structured claim field instead of reading the reply text

## Metadata

issue_number: `189`
adw_id: `99fa1fdd`
issue_json: `{"number":189,"title":"Availability guard checks a structured claim field instead of reading the reply text","body":"Approved by the owner on 2026-12-18. Give the final model call a required structured output validated with zod: { reply: string, availability_claims: [{ checkIn, checkOut, claim: \"available\" | \"not_available\" }] } (JSON schema or a forced tool call, whichever the current OpenRouter wrapper supports; no extra model call). The guard checks only that field: every claim must match a definite check_availability result for exactly those dates in this run (run the server-side check if missing). A mismatch holds for the host. An invalid or missing object holds for the host. A cheap backstop stays: if the field is empty but the reply text contains a date range and an availability word, run the existing check path. Remove the prose heuristics that become dead code (amenity and not-a-claim lists, ordinal parsing). Prompt rule: every statement about whether dates are free must appear in the field. Tests for every example from #168, #177, #183 and the review of PR #187. Keep step names availability-guard, availability-guard-<i>, model-call-guard. No em-dashes in any file."}`

## Chore Description

The tenant agent's availability guard (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`)
decides whether a reply may claim that dates are free or taken by reading the reply's prose:
claim words, an amenity list, a not-a-claim list, clause and segment splitting, positive and
negated patterns, ordinal day parsing and the stays of the last 10 guest messages. Four rounds of
tuning (#141, #168, #177, #183, #188) each traded missed claims for false holds. The review of
PR #187 found three remaining faults:

1. A correct refusal that offers to "check if other dates are available" is read as a yes and held
   (the normal busy-dates answer).
2. A booked guest told "Your stay is booked" can still be re-checked and regenerated into "your
   dates are taken".
3. A wrong "no" ("3 to 6 February is not available" when the calendar says Available) is never
   compared with the calendar.

The owner approved (2026-12-18) replacing the prose reading with a structured fact the code can
check, the same move as the key-box leak fix (#149):

- The final model call returns a structured object, validated with zod:
  `{ reply: string, availability_claims: [{ checkIn, checkOut, claim: "available" | "not_available" }] }`.
  No extra model call per reply.
- Mechanism: a forced tool call. The reply model is `deepseek/deepseek-v4-pro` through
  OpenRouter's Chat Completions API (`@ai-sdk/openai` `createOpenAI`, `openrouter.chat(model)`,
  AI SDK `ai@6`). OpenRouter's public endpoint list for that model
  (`/api/v1/models/deepseek/deepseek-v4-pro/endpoints`, read 2026-12-18) shows `tool_choice` and
  `tools` supported by every provider endpoint, while `structured_outputs` (JSON schema) is missing
  on several (Relace, SiliconFlow, Azure, one DeepInfra endpoint). JSON schema mode would silently
  degrade to free text on those, so the plan uses a tool named `send_reply` whose input is the
  object above, forced with `tool_choice`.
- The guard checks only `availability_claims`: every claim must match a definite
  `check_availability` result for exactly those dates in this run (`Available:` for `available`,
  `Not available:` for `not_available`); a claim without a result is checked server-side as today
  (`availability-guard-<i>`), then the reply is regenerated once (`model-call-guard`) and guarded
  again. Any mismatch holds for the host. A missing or invalid object holds for the host.
- One cheap backstop stays: when `availability_claims` is empty but the reply text names a date
  range (`parseStays`) and an availability word, those stays go through the existing check path.
- All other prose heuristics are deleted (claim/amenity/not-a-claim/ask-dates/stay-word patterns,
  clause and segment splitting, positive and negated patterns, windows, ordinal parsing via
  `findDates`, guest-history stays, `aboutStay`, `mayRegenerate`).
- New prompt rule: every statement about whether dates are free or taken must appear in
  `availability_claims`.

Step names `availability-guard`, `availability-guard-<i>`, `model-call-guard` stay unchanged, and
the `availability-guard` step result keeps its `{ decision, today }` shape (`readGuardStep` keeps
reading the old shape too).

Workspace: `apps/guest-communication-agent` only. No `supabase/` change, no new dependency (`ai`
and `zod` are already dependencies).

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md` - repository conventions (Yarn only, conventional commits, lefthook, no
  em-dash).
- `.adw/project.md` - ADW profile: build, test, protected actions, documentation locations.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules: tool tiers, `steppedSpan`, comment
  rules (only landmines, no changelog comments).
- `apps/guest-communication-agent/ENGINEERING.md` - read before changing the agent loop or a tool
  (conditional-docs condition).
- `docs/conditional-docs.md` - index; its entries for `tenant-agent-availability-quote.md` and
  `tenant-agent-guest-reply.md` match this task and must be updated.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the feature doc of
  the availability guard ("Availability guard" section, stay parser paragraph, guard step bullets,
  tests list). Rewrite the guard part for the structured claim.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - describes the
  `model-call-<round>` steps with `toolChoice` `auto`/`none` and the guard steps. Update.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - read only: the paid
  eval and `evals/baseline.json` (#145) will need a re-run later; do not run it here.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - the one model call
  (`createGenerateReply`, `GeneratedReply`, `GenerateReplyOptions.toolChoice`). Adds the
  `send_reply` tool, the forced tool choice and parsing of the structured object.
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - rewritten around
  `availability_claims` plus the backstop; dead heuristics and `mayRegenerate` removed.
- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts` - keeps `normalizeText` and
  `parseStays` (backstop); `findDates`, `isRangeWord` and anything only they use are removed.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - the tool loop and the guard
  wiring (`modelCall`, `decideGuard`, the `check` branch, the recheck after `model-call-guard`,
  the "final model call returned no text" throw).
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - `buildSystemPrompt` rules.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts` - `AVAILABLE_PREFIX`,
  `NOT_AVAILABLE_PREFIX`, `isDefiniteAvailability`, `runCheckAvailability` (read, reused, not
  changed).
- `apps/guest-communication-agent/src/tenant-agent/stay-dates.ts` - `stayDatesSchema` (ISO date
  validation) reused for each claim's dates.
- `apps/guest-communication-agent/src/lib/openrouter.ts`, `src/agent/run-model.ts` - the wrapper
  and `MODEL` (read only; confirms Chat Completions and the reasoning-model empty-reply landmine).
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts`, `evals/tenant-agent/cli.ts` -
  consume `GeneratedReply` / `createGenerateReply`; must still typecheck (send_reply never appears
  in `toolCalls`, so the recorded tool calls and scorers stay as they are).
- Tests to update:
  - `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`
  - `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`
  - `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts`
  - `apps/guest-communication-agent/tests/tenant-agent/stay-text.unit.test.ts`
  - `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts`
  - `apps/guest-communication-agent/tests/tenant-agent/kb-isolation.unit.test.ts` (builds
    `GeneratedReply` objects)
  - `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` (scripted
    `GeneratedReply`s, `calendarModel`, the offline smoke test)

### New Files

- `apps/guest-communication-agent/src/tenant-agent/reply-tool.ts` - the `send_reply` tool, its zod
  schema and the parser of its input.
- `apps/guest-communication-agent/tests/tenant-agent/reply-tool.unit.test.ts` - schema and parser
  tests.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the docs and the current code

- Read `apps/guest-communication-agent/AGENTS.md`, `ENGINEERING.md`,
  `app_docs/tenant-agent-availability-quote.md` (whole "Availability guard" part) and
  `app_docs/tenant-agent-guest-reply.md`.
- Read the files listed above, and the existing guard tests so each example from #141, #168,
  #177, #183, #188 and the PR #187 review is carried into the new tests (step 9).

### 2. Add `src/tenant-agent/reply-tool.ts` (the structured reply)

- `export const SEND_REPLY = "send_reply";`
- `availabilityClaimSchema = z.object({ checkIn: isoDate, checkOut: isoDate, claim: z.enum(["available", "not_available"]) })`,
  reusing `stayDatesSchema`'s date rule (extend `stayDatesSchema` with `.extend({ claim })` so the
  ISO check is not duplicated).
- `replyOutputSchema = z.object({ reply: z.string().trim().min(1), availability_claims: z.array(availabilityClaimSchema).max(5) })`.
  The cap keeps a runaway list from fanning out into many server-side checks; more than 5 claims is
  invalid and therefore held.
- `export type AvailabilityClaim = { checkIn: string; checkOut: string; claim: "available" | "not_available" }`.
- `export const sendReplyTool = tool({ description, inputSchema: replyOutputSchema })`, no
  `execute` (the reply model reads it; it is the reply channel, not a tool the loop runs, so it is
  in neither tool tier of `AGENTS.md`). Description, plain words: "Send your reply to the guest.
  Always answer through this tool, never in plain text. `reply` is the message text.
  `availability_claims` lists every stay the reply says is free (`available`) or taken
  (`not_available`), with the exact checkIn and checkOut passed to check_availability; leave it
  empty when the reply says nothing about whether dates are free."
- `export function parseReplyOutput(input: unknown): { reply: string; claims: AvailabilityClaim[] } | null`
  using `replyOutputSchema.safeParse`; `null` on any failure.

### 3. Change `src/tenant-agent/reply-model.ts` to force the structured reply

- `GenerateReplyOptions.toolChoice` becomes `"any" | "reply"`:
  - `"any"`: AI SDK `toolChoice: "required"` (the model must call a data tool or `send_reply`).
  - `"reply"`: AI SDK `toolChoice: { type: "tool", toolName: SEND_REPLY }` (the last round of the
    tool loop and `model-call-guard`).
- Add `[SEND_REPLY]: sendReplyTool` to `tools` (all other tools stay registered in both modes, so a
  history that holds their calls stays valid for the provider).
- `GeneratedReply` gains `availabilityClaims: AvailabilityClaim[] | null` (`null` = missing or
  invalid structured object).
- Map the result:
  - Split `result.toolCalls` into `send_reply` calls and other calls.
  - Other calls present: return them as `toolCalls` (as today), drop any `send_reply` call of the
    same round, `text` = `result.text.trim()`, `availabilityClaims: null`. The loop runs the data
    tools and asks again, so a reply written before the tool results is never sent.
  - Only a `send_reply` call: if the call is `invalid` (AI SDK v6 marks a call whose input failed
    the tool schema with `invalid: true`) or `parseReplyOutput(call.input)` is `null`, return
    `text` = the raw `reply` string when it is a string (trimmed) else `""`, `toolCalls: []`,
    `availabilityClaims: null`. Otherwise `text` = parsed `reply`, `availabilityClaims` = parsed
    claims (camelCase fields as in the schema).
  - No tool call at all but text (a provider that ignored `tool_choice`): `text` as today,
    `availabilityClaims: null`.
  - Keep the `PaidCallError("empty reply")` throw only for a completion with no text, no tool call
    and no `send_reply` call (the reasoning-model empty-completion landmine); an invalid
    `send_reply` is not empty, it is held.
- Keep `maxRetries: 0`, telemetry and usage mapping unchanged.

### 4. Rewrite `src/tenant-agent/availability-guard.ts`

- New input:
  ```ts
  interface GuardInput {
    // The final reply's structured claims; null when the object was missing or invalid.
    claims: AvailabilityClaim[] | null;
    // Stays with a definite check_availability result in this run, each with its result text at
    // the same index.
    checked: StayDates[];
    checkedResults: string[];
    // get_quote inputs and whether a quote was returned.
    requested: StayDates[];
    quoted: boolean;
    today: string;
    replyText: string;
  }
  ```
  `guestTexts` and `calendarCalled` are removed.
- `decideAvailabilityGuard(input)`:
  1. `claims === null` -> `{ action: "escalate" }`.
  2. `toVerify` = the stays of all claims, plus `requested` when `quoted` (deduplicated by
     `checkIn|checkOut`).
  3. If `claims` is empty: backstop. `backstopStays(replyText, today)` = `parseStays(replyText, today)`
     when `normalizeText(replyText)` matches `AVAILABILITY_WORD_PATTERN`, else `[]`. Non-empty ->
     `{ action: "check", stays: backstopStays }` (all of them, checked or not: the reply made an
     unrecorded claim, so the check path re-asks the model with the result; on the inline recheck
     the same unrecorded claim is again `check`, which holds).
  4. `missing` = stays of `toVerify` with no entry in `checked` -> `{ action: "check", stays: missing }`.
  5. For each claim, take the result of the latest `checked` entry with the same key: `available`
     needs `startsWith(AVAILABLE_PREFIX)`, `not_available` needs `startsWith(NOT_AVAILABLE_PREFIX)`.
     Anything else (the other prefix, `in_the_past`, `too_far_ahead`) -> `{ action: "escalate" }`.
  6. `{ action: "send" }`.
- `AVAILABILITY_WORD_PATTERN` (the backstop's only word list, on `normalizeText` output): the
  availability words of today's `CLAIM_PATTERN` without `booked`, `reserved`, `reservado`,
  `reservada`, `reservados`, `reservadas` (those describe the guest's own booking, fault 2 of the
  review): `available|unavailable|availability|vacant|taken|disponivel|disponiveis|disponibilidade|livre|livres|disponible|disponibilidad|libre|libres|frei|verfugbar`,
  `ocupad` prefix, `(is|are|be|still|it) free`, `free (from|on|for|between)`.
- Delete everything else: `CLAIM_PATTERN`, `ASK_DATES_PATTERN`, `AMENITY_PATTERN`,
  `NOT_CLAIM_PATTERN`, `CLAUSE_SPLIT`, `SEGMENT_SPLIT`, `POSITIVE_PATTERN`, `NEGATED_POSITIVE`,
  `STAY_WORD_PATTERN`, `GUEST_HISTORY`, `claimClauses`, `hasStayClaim`, `namesDates`, `aboutStay`,
  `guestStays`, `ISO_DATE`, `FREE_AGAIN`, windows (`isoSpan`, `allWindows`, `positiveWindows`,
  `insideWindow`, `daysInOneMonth`, `outsideWindows`), `positiveSegments`, `positiveOutside`,
  `RegenerateInput`, `mayRegenerate`, and the `addDays` import.
- Replace the top comment with a short statement of the rule (claims field checked against exact
  definite results; missing object holds; backstop for an empty field), no history.

### 5. Trim `src/tenant-agent/stay-text.ts`

- Delete `findDates` and `isRangeWord`, then every constant, helper and type that only they used
  (check with `yarn turbo run typecheck`, `yarn turbo run lint` and `yarn knip`; e.g. `ARTICLES`
  and `numericAt` only if no remaining function uses them). `normalizeText` and `parseStays` and
  their helpers stay. Update the file's top comment only if it mentions ordinals or single dates
  as a feature of what remains.

### 6. Wire it in `src/tenant-agent/guest-reply.ts`

- Tool loop: `const toolChoice = round === MAX_TOOL_ROUNDS ? "reply" : "any";`. A round whose
  `toolCalls` is empty ends the loop (a `send_reply`-only round comes back with `toolCalls: []`).
- Remove `calendarCalled` (no longer read) and its assignments.
- Replace the `if (last.text.length === 0) throw new Error("...final model call returned no text")`
  with nothing: an empty text now always comes with `availabilityClaims: null` and is held by the
  guard. Same for the `model-call-guard` "returned no text" throw.
- `decideGuard`: pass `claims: loopReply.availabilityClaims ?? null` (`?? null` covers a
  `model-call-<round>` step memoized before this change, which has no such field: it is held, fail
  closed), `checked`, `checkedResults`, `requested`, `quoted`, `today`, `replyText`.
- The `check` branch: keep the `availability-guard-<i>` checks and messages exactly as they are.
  Regenerate when `values.every(isDefiniteAvailability)` (drop `mayRegenerate`), with
  `modelCall("model-call-guard", "reply")`. The inline recheck passes the regenerated reply's
  `availabilityClaims ?? null` and its text; anything but `send` holds. Non-definite values hold as
  today.
- `escalate` and `privateTopMatch` behaviour, `readGuardStep`, `secret-check` and `save-reply` stay
  as they are.

### 7. Add the prompt rule in `src/tenant-agent/prompt.ts`

- Add, next to the availability rules:
  - "- Always answer by calling send_reply with the reply text and availability_claims; never
    answer in plain text."
  - "- Every statement in the reply about whether dates are free or taken must appear in
    availability_claims with its exact checkIn and checkOut (available or not_available), for
    dates checked with check_availability in this turn. Leave availability_claims empty when the
    reply says nothing about whether dates are free; the guest's own booking, a person or service
    being available and free policies are not availability claims."
- Keep the existing rules unchanged. No em-dash anywhere.

### 8. Tests for the new modules

- `tests/tenant-agent/reply-tool.unit.test.ts`: valid object parses (claims mapped), empty claims
  valid, missing `availability_claims` / empty `reply` / bad `claim` value / non-ISO date / more
  than 5 claims each give `null`.
- `tests/tenant-agent/reply-model.unit.test.ts`:
  - `"any"` passes `toolChoice: "required"`, `"reply"` passes
    `{ type: "tool", toolName: "send_reply" }`; `tools` contains `send_reply`.
  - A `send_reply`-only call returns `text` = trimmed reply, `toolCalls: []`, parsed
    `availabilityClaims`.
  - An `invalid: true` `send_reply` call and a schema-failing one return
    `availabilityClaims: null` without throwing.
  - Plain text with no tool call returns that text with `availabilityClaims: null`.
  - `send_reply` together with `check_availability` returns only the `check_availability` call and
    `availabilityClaims: null`.
  - The empty-completion `PaidCallError` test stays (no text, no tool call); update
    `toolChoice: "auto"`/`"none"` arguments to `"any"`/`"reply"`.
- `tests/tenant-agent/prompt.unit.test.ts`: the prompt contains `send_reply` and
  `availability_claims` rules.

### 9. Rewrite `tests/tenant-agent/availability-guard.unit.test.ts`

Change the `decide` helper to the new input (`claims: []` default). Remove the `mayRegenerate`
describe. Cover, each case labelled with its issue:

- Missing object: `claims: null` -> escalate, whatever the text (also a harmless "Check-in is at
  15:00.").
- #183 replies not about a stay, with `claims: []` -> send: "Once you have booked, the host sends
  you the key box code the day before you arrive.", "Cancellation is free up to 7 days before
  arrival.", "Yes, the host is available by phone from 9:00 to 20:00.", "Two beach umbrellas are
  available in the hall cupboard.", "It is often booked out on Fridays, so reserve a table.",
  "Since you have booked, the host sends you the key box code the day before you arrive.", and the
  #141 cases "free parking" / "feel free" / a request for dates. (No guest history is read any
  more, so #188's 10-message window cases become: the same umbrellas reply is sent whatever the
  history; drop the history-window assertions.)
- PR #187 review, fault 1: "Sorry, 3 to 6 February 2027 is not available. Would you like me to
  check if other dates are available?" with a `not_available` claim and a `Not available:` result
  -> send.
- PR #187 review, fault 2: "Your stay is booked from 3 to 6 February 2027." with `claims: []` ->
  send (no backstop: `booked` is not an availability word), no check.
- PR #187 review, fault 3: a `not_available` claim with an `Available:` result -> escalate.
- #183 "never a yes over a busy range": an `available` claim with a `Not available:` result ->
  escalate; the matching `not_available` claim -> send.
- #183 "a yes after too far ahead": an `available` claim with the `too_far_ahead` result ->
  escalate. The reply "I can only check availability up to 365 days ahead; 18 to 21 February 2028
  is too far for now." with `claims: []` names a range and "availability", so assert the backstop
  returns `check` (the run then regenerates once; a regenerated reply that still makes an
  unrecorded statement gets `check` again inline and is held).
- #183 "a no and a yes that each match their result": two claims, each matching -> send.
- #141 / #177 exact dates: a claim for a stay never checked -> `check` with that stay; with one of
  two claims checked -> `check` with only the other; a claim inside but not equal to a checked
  window (checked 2027-01-06..2027-01-09 Available, claim 2027-01-08..2027-01-14) -> `check` with
  the claimed stay (replaces the window and ordinal cases of #177/#183).
- #141 quotes: `quoted` with an unchecked requested stay -> `check`; checked -> send.
- The latest result wins: the same stay checked twice (Not available then Available) with an
  `available` claim -> send.
- Backstop (#141, #168): `claims: []` and "Yes, 3 to 6 February 2027 is available!" -> `check`
  with that stay; Portuguese, Spanish and German ranges with an availability word -> `check`;
  a range with "taken" or "ocupado" -> `check`; a range with no availability word
  ("Check-in 3 February, check-out 6 February 2027 from 15:00.") -> send; an availability word
  without a range ("Yes, it is available!", the #177 dateless claim) -> send, with a comment
  in the test name that dateless claims are now the field's job (owner decision).

### 10. Update `tests/tenant-agent/stay-text.unit.test.ts`

- Remove the `findDates` tests and import; keep every `parseStays` test.

### 11. Update `tests/tenant-agent/guest-reply.unit.test.ts`

- Add `availabilityClaims: []` to `modelReply`, `availabilityClaims: null` to `toolCallReply` /
  `calendarReply` (rounds with tool calls), and pass the right claims in every scripted final reply
  that states availability.
- Replace `{ toolChoice: "auto" }` / `{ toolChoice: "none" }` expectations with `"any"` /
  `"reply"` (the MAX_TOOL_ROUNDS test and the `model-call-guard` test).
- Remove or rewrite the two "returned no text" tests to: an empty final text with
  `availabilityClaims: null` is held (escalate, `HOLDING_REPLY_TEXT`, no `availability-guard-<i>`,
  no `model-call-guard`).
- New cases:
  - A final reply with `availabilityClaims: null` (plain text) is held.
  - A memoized `model-call-0` without the `availabilityClaims` field (old shape) is held.
  - A claim for an unchecked stay runs `availability-guard-0`, then `model-call-guard` with
    `"reply"`; a regenerated reply whose claim matches is sent, one that mismatches is held.
  - A wrong "no" after an `Available` check is held.
  - Issue #183 block: keep "does not re-check an old stay when a booked guest asks for the keys"
    (claims `[]`); replace "holds instead of regenerating..." (the `mayRegenerate` case) with "a
    booked guest told 'Your stay is booked' is sent without a check or a regeneration"; keep "holds
    a yes after a too far ahead result" and "holds a yes about a busy date" with `available`
    claims for the checked stay.
  - Step ids stay `availability-guard`, `availability-guard-<i>`, `model-call-guard`; keep both
    old-shape `availability-guard` step tests.

### 12. Update the other `GeneratedReply` users

- `tests/tenant-agent/kb-isolation.unit.test.ts`: add `availabilityClaims` to the scripted replies.
- `tests/evals/tenant-agent-suite.unit.test.ts`: `reply()` gets an `availabilityClaims` parameter
  defaulting to `[]` for a text reply and `null` for a tool-call round; `calendarModel` and any
  scripted availability answer fill the claim for the stay it checked, so the offline smoke test
  keeps its current outcomes.
- `evals/tenant-agent/runner.ts` / `cli.ts`: only make them typecheck; no behaviour change.

### 13. Update the documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: add this spec to
  its spec list; rewrite the "Availability guard" section for `send_reply` /
  `availability_claims`, the forced tool choice (`"any"` = `required`, `"reply"` = forced
  `send_reply`) and why a tool call rather than JSON schema (provider support), the exact-match
  rule, null object holds, the backstop and its word list, the removed heuristics; drop
  `mayRegenerate`; shorten the stay parser paragraph to `normalizeText` and `parseStays`; update
  the tests list (issue #189 entries; old #177/#183/#188 entries now describe the rewritten cases).
  Note that the paid eval baseline (#145) needs a re-run for this change.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: `model-call-<round>`
  uses `toolChoice` `any` then `reply`; the guard steps use the structured claims; an empty or
  invalid final reply is held instead of throwing.
- `docs/conditional-docs.md`: in the `apps/guest-communication-agent` section, change the
  `tenant-agent-availability-quote.md` condition "When changing the availability guard
  (`availability-guard.ts`, the stay parser `stay-text.ts`) or which replies need a
  `check_availability` call" to also name `send_reply`, `availability_claims` and `reply-tool.ts`,
  and add to `tenant-agent-guest-reply.md` the condition "When changing the reply model's tool
  choice or the structured final reply (`reply-model.ts`, `reply-tool.ts`)".

### 14. Run the validation commands

- Run every command under `Validation Commands`; fix any failure at its cause (never weaken a
  rule, type or test).

## Test Coverage

- `tests/tenant-agent/availability-guard.unit.test.ts` (Vitest unit): the refusal with "check if
  other dates are available" is sent, "Your stay is booked" is sent without a check, a wrong "no"
  is held, a null object is held, claims must match exact dates; each fails against the current
  prose guard (fault 1 held, fault 3 sent, no `claims` input).
- `tests/tenant-agent/reply-tool.unit.test.ts` (Vitest unit): the zod schema rejects every
  malformed object, so a malformed one is held; new module, nothing tests it today.
- `tests/tenant-agent/reply-model.unit.test.ts` (Vitest unit): the forced `tool_choice` values,
  `send_reply` parsing, invalid input mapped to `null` without throwing, a mixed round dropping
  `send_reply`; would fail on the current reply model (it sends `auto`/`none` and has no
  `send_reply`).
- `tests/tenant-agent/guest-reply.unit.test.ts` (Vitest unit): end to end through the Inngest step
  memo, a plain-text or old-shape memoized reply is held, a claim is checked and regenerated with
  `"reply"`, step ids unchanged; would fail today (no claims, `none` tool choice, text-only guard).
- `tests/tenant-agent/prompt.unit.test.ts` (Vitest unit): the new prompt rule is present.
- `tests/evals/tenant-agent-suite.unit.test.ts` (offline smoke, Vitest unit): the eval harness
  still runs with structured replies.
- No integration or pgTAP test: nothing in the database or the agent token changes. The paid eval
  (`yarn workspace guest-communication-agent eval`) is never run by the test phase; the owner
  re-runs it for the baseline (#145).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `GeneratedReply`
  field, `toolChoice` values and guard input compile everywhere, evals included.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - no unused variables left from
  the removed heuristics (`calendarCalled`, deleted helpers).
- `yarn prettier --check .` - formatting.
- `yarn knip` - no dead export left (`findDates`, `mayRegenerate`, unused stay-text helpers).
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - all unit tests, the rewritten
  guard, reply-model, reply-tool and guest-reply tests and the offline eval smoke test.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the Next.js build of the
  agent.

## Notes

- Why a forced tool call and not JSON schema: OpenRouter lists `tool_choice` for every provider of
  `deepseek/deepseek-v4-pro` but `structured_outputs` for only some, and `@ai-sdk/openai`'s
  `providerOptions` cannot add OpenRouter's `require_parameters` (closed schema; see the landmine
  in `src/lib/openrouter.ts`). A forced tool call works on every endpoint the router may pick.
  State this once, as a landmine comment, in `reply-model.ts` next to the tool choice mapping.
- Risk the unit tests cannot cover: a reasoning model under forced `tool_choice` may behave
  differently with real providers. If a provider rejects `required` or a named tool choice, every
  reply would be held (fail closed, never a wrong claim). The paid eval is the check; it is not
  run by the test phase and costs money, so leave it to the owner (#145).
- Accepted trade-off (owner decision): a dateless claim ("Yes, it is available!") with an empty
  `availability_claims` is now sent; the prompt rule and the field carry it, the backstop needs a
  date range.
- In-flight runs across the deploy: a memoized `model-call-<round>` without `availabilityClaims`
  is held (`?? null`); a memoized `availability-guard` step keeps its shape, so `readGuardStep`
  needs no change.
- `send_reply` never appears in `toolCalls`, in the turn messages saved by `save-reply` or in the
  eval runner's recorded tool calls, so history replay (`turn_messages`) and the eval scorers are
  unaffected.
- No em-dash anywhere; to search for one use `grep -nP "\x{2014}" <file>` on a single file, or
  `yarn check:em-dash`.
- Commit scope: `guest-communication-agent` (plus `docs/conditional-docs.md` in the same change
  makes it multi-workspace: commit the code under the `guest-communication-agent` scope and the
  index change without a scope, or one unscoped commit, per the profile).
