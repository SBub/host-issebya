# Bug: Availability guard sends an unclaimed range against its own result; require_parameters on every OpenRouter call

## Metadata

issue_number: `228`
adw_id: `ae55bcf9`
issue_json: `{"number":228,"title":"Availability guard: a range the server checked must be claimed with a matching value; require_parameters only on the reply call","body":"Follow-ups from the owner's review of PR #222 (issue #215). See the issue for the full text: (1) a range the server checked must be claimed with a matching value, (2) require_parameters only for the reply call, (3) invalid_structured span value for a regenerated reply, MAX_CLAIMS 5 to 10 keeping the first 10."}`

## Bug Description

All paths are under `apps/guest-communication-agent/` unless named.

1. **Main bug: the guard sends a reply that contradicts a result it already has.**
   `decideAvailabilityGuard` (`src/tenant-agent/availability-guard.ts`) runs the backstop on the
   reply text. It drops every named range that already has a definite `check_availability` result
   in this run (`!results.has(key)`), without comparing what the reply says about the range with
   that result. Combined with the regeneration and recheck in `src/tenant-agent/guest-reply.ts`
   (the block after `if (guard.decision.action === "check" ...)`), a hold turns into a send:
   - Scenario A: the loop checks 6 to 9 January 2027 (`Not available:`). The reply
     "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available." claims only
     `{6-9 Jan, not_available}`. The guard checks 11 to 14 January and gets `Not available:`. The
     regenerated reply repeats the same text and the same single claim. The recheck now finds a
     result for 11 to 14 January, so the backstop drops it, the one claim matches, and the wrong
     "11 to 14 January is available" is **sent**.
   - Scenario B: the model itself got `Not available:` for 3 to 6 February 2027 and writes
     "Yes, 3 to 6 February 2027 is available." with `availability_claims: []`. The backstop finds
     the range, sees it has a result, drops it, and the wrong yes is **sent**.
   - Expected: a range named in the reply whose result is `Available:` may stay unclaimed; a range
     whose result is `Not available:`, in the past or too far ahead must be claimed with a matching
     value (otherwise one regeneration, then hold); and after the guard's own check every range
     the guard checked that the regenerated text names must be claimed with a matching value,
     otherwise hold.
2. **`require_parameters` on every OpenRouter request.** `src/lib/openrouter.ts`
   `injectProviderExclusions` adds `provider.require_parameters: true` to every request of the one
   shared client: embeddings, the M1 agent (`src/agent/*`), the judges, the evals. It is only
   needed by the guest reply model calls, which force a tool call (`send_reply`).
3. **Small items.**
   - A regenerated reply (`model-call-guard`) without structured data gets the warning log but no
     `gca.availability_guard = "invalid_structured"` span value; only the loop reply does.
   - `MAX_CLAIMS = 5` in `src/tenant-agent/reply-tool.ts` makes a reply that lists a refusal plus
     several suggestions invalid (`null` claims, held). Expected: limit 10, and a reply with more
     keeps its first 10 claims and is held only when a named range is then left unclaimed (rule 1).

## Problem Statement

The guard treats "the run has a result for this range" as "the reply is backed", which is false
when the reply states the opposite of that result without claiming it. The regeneration path adds
the guard's own results to the run, so the recheck accepts exactly the unclaimed contradiction the
first pass caught. Separately, a routing constraint meant for one call is applied to all OpenRouter
traffic, a regenerated unstructured reply is not visible in the guard span value, and the claim
limit rejects legitimate replies outright.

## Solution Statement

Compare facts the run already has; add no word list and no regex.

1. In `decideAvailabilityGuard`:
   - A backstop range (named next to an availability word, not one of the claims, not one of
     `ownStays`) is "backed" only when its result in this run starts with `AVAILABLE_PREFIX`.
     A backstop range with no result **or** with any other definite result (`Not available:`,
     in the past, too far ahead) goes into the `check` decision's `stays`.
     On the first pass this re-runs `check_availability` server-side for that range (a database
     call, not a paid one) and puts the fresh result next to the forced `send_reply` regeneration:
     that is the "one regeneration asking for the claims" (the result text and the `send_reply`
     description both tell the model to list every stated stay with its value). On the recheck any
     decision other than `send` already holds (`holdForHost = true`), so an unclaimed refused range
     after regeneration holds.
   - Claims keep today's exact-match rule: `available` needs `Available:`, `not_available` needs
     `Not available:`; a claim over an in-the-past or too-far-ahead result therefore escalates
     (already a hold).
   - New optional input `guardChecked: StayDates[]` (default `[]`): the stays the guard itself
     checked before this reply was regenerated. Every one of them that `parseStays(replyText,
today)` finds in the reply text (no word gate: the range is a guard-checked fact) must be in
     the claims, otherwise `escalate`. The matching value is then enforced by the existing
     claims-vs-results comparison. The first pass passes nothing; the recheck in `guest-reply.ts`
     passes `guard.decision.stays`.
2. `src/lib/openrouter.ts`: `injectProviderExclusions(init, requireParameters)` adds
   `require_parameters: true` only when asked. Build two clients from one factory: `openrouter`
   (no `require_parameters`, used by embeddings, the M1 agent, judges, evals) and
   `openrouterToolChoice` (with it). `src/tenant-agent/reply-model.ts` uses `openrouterToolChoice`
   for every guest reply call (both of its tool choices force a tool call and the reply is only
   ever answered through `send_reply`).
3. `guest-reply.ts` `modelStep`: in the existing `warnUnstructured` branch (only the guard's
   regeneration passes it) also set `span.setAttribute("gca.availability_guard",
"invalid_structured")` on that step's span. `reply-tool.ts`: `MAX_CLAIMS = 10`; drop `.max()`
   from the schema (an over-long array must not become an SDK-invalid tool call, which would read
   as `null` and hold) and have `parseReplyOutput` return `availability_claims.slice(0,
MAX_CLAIMS)`. The dropped claims' ranges are then ordinary backstop ranges under rule 1.

## Steps to Reproduce

1. `yarn turbo run test --filter=./apps/guest-communication-agent` on the unfixed code passes, which
   shows the gap: `tests/tenant-agent/availability-guard.unit.test.ts` "sends a refusal whose claim
   was left out after a Not available result" asserts `send`, and nothing covers a yes over a
   `Not available:` result with empty claims.
2. Scenario A as a pure call (add it as a test first, it fails on unfixed code):
   `decideAvailabilityGuard({ claims: [{6-9 Jan, not_available}], checked: [6-9 Jan, 11-14 Jan],
checkedResults: [NotAvailable6to9, NotAvailable11to14], guardChecked: [11-14 Jan],
replyText: "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available.", ... })`
   returns `{ action: "send" }` today (without `guardChecked` it also returns `send`).
3. Scenario B: `decideAvailabilityGuard({ claims: [], checked: [3-6 Feb], checkedResults:
[NotAvailable3to6], replyText: "Yes, 3 to 6 February 2027 is available.", ... })` returns
   `{ action: "send" }` today.
4. In `tests/tenant-agent/guest-reply.unit.test.ts`, the run of scenario A with the guard check
   returning `Not available:` and a regenerated reply identical to the first saves the wrong text
   instead of `HOLDING_REPLY_TEXT`.
5. `tests/lib/openrouter.unit.test.ts` asserts `require_parameters: true` for every body.

## Root Cause Analysis

- `availability-guard.ts` filters backstop ranges with `!claimKeys.has(key) && !results.has(key)
&& !ownKeys.has(key)`. Presence of a result is used as proof; the result's value is never read
  for unclaimed ranges. The claims comparison at the end only covers claimed ranges.
- `guest-reply.ts` pushes the guard's stays and results into `checkedStays` / `checkedResults`
  before the recheck. That turns every range the guard just checked into a "has a result" range,
  so the recheck's backstop drops exactly the ranges the guard was checking, whatever their value
  and whether or not the regenerated reply claims them.
- `openrouter.ts` has one client and one fetch override for all callers, so a per-call routing
  requirement became global in PR #222.
- `guardSpanValue` is only evaluated in the `availability-guard` step for the loop reply; the
  recheck is a pure call with no span of its own.
- `.max(MAX_CLAIMS)` in the zod schema makes the whole structured reply invalid instead of bounding
  the work.

## Relevant Files

Use these files to fix the bug:

- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - the guard decision;
  backstop filter and the new `guardChecked` rule live here.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - the guard step, the guard's
  server-side checks, the `model-call-guard` regeneration and the recheck; `modelStep` sets the
  regenerated reply's span value.
- `apps/guest-communication-agent/src/tenant-agent/reply-tool.ts` - `MAX_CLAIMS`, the `send_reply`
  schema and `parseReplyOutput`.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - the guest reply model calls
  (`createGenerateReply`); switches to the tool-choice client; its LANDMINE comment names
  `openrouter.ts`.
- `apps/guest-communication-agent/src/lib/openrouter.ts` - `injectProviderExclusions` and the
  OpenRouter client(s).
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts` - `AVAILABLE_PREFIX`,
  `NOT_AVAILABLE_PREFIX`, `stayErrorText`, `isDefiniteAvailability` (read only).
- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts` - `parseStays`, `normalizeText`
  (read only).
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - pure guard
  tests; two existing #215 tests encode the bug and change.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - run-level guard
  tests (`suggestionRun`, "saves a refusal with no claims after a Not available check without a
  guard check", "logs a regenerated reply without structured data once and holds it").
- `apps/guest-communication-agent/tests/tenant-agent/reply-tool.unit.test.ts` - "rejects more than
  5 claims" changes.
- `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts` - mocks
  `@/lib/openrouter`; asserts which client the reply uses.
- `apps/guest-communication-agent/tests/lib/openrouter.unit.test.ts` - request body tests.
- `apps/guest-communication-agent/tests/agent/run-guest-turn.test.ts` - the pattern for an
  in-memory OTel exporter (`InMemorySpanExporter`, `BasicTracerProvider`) to assert span
  attributes.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the guard doc
  (Availability guard section, `MAX_CLAIMS`, `require_parameters`, accepted trade-offs, tests
  list); matches the `docs/conditional-docs.md` condition "When changing the availability guard
  (`availability-guard.ts` ...), the structured claims (`send_reply`, `availability_claims`,
  `reply-tool.ts`) ... the structured-data warning and `invalid_structured` span value".
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - matches "When changing
  the tenant agent in `src/tenant-agent/`"; read for the run's step layout.
- `apps/guest-communication-agent/AGENTS.md` - comment and tracing conventions (state a fact once,
  no narrative comments).
- `docs/conditional-docs.md` - documentation index; the existing entry already covers this work.

### New Files

None.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the conventions and docs

- Read root `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`,
  `app_docs/tenant-agent-availability-quote.md` (section "Availability guard") and
  `app_docs/tenant-agent-guest-reply.md`.

### 2. Write the failing guard tests first (`availability-guard.unit.test.ts`)

- Add `describe("a range the server checked must be claimed with a matching value (issue #228)")`:
  - Scenario B: "Yes, 3 to 6 February 2027 is available." with `claims: []`, `checked: [stay]`,
    `checkedResults: [NOT_AVAILABLE]` returns `{ action: "check", stays: [stay] }` (first pass:
    one regeneration).
  - Scenario A recheck: the January text with `claims: [{january, not_available}]`,
    `checked: [january, suggested]`, `checkedResults: [januaryTaken, suggestedTaken]`,
    `guardChecked: [suggested]` returns a decision other than `send` (`check` by rule 1, which the
    caller holds); and with `checkedResults` for the suggestion being `Available:` and the
    suggestion still unclaimed it returns `{ action: "escalate" }` (rule 3: a guard-checked range
    named in the text must be claimed).
  - Rule 3 matching value: the same text with the suggestion claimed `available` over a
    `Not available:` guard result returns `escalate`; claimed `not_available` with a reply that
    says so returns `send`.
  - A correct refusal that is claimed: "Sorry, 6 to 9 January 2027 is taken." with
    `claims: [{january, not_available}]` and `januaryTaken` returns `{ action: "send" }`.
  - An `Available:` result may stay unclaimed (today's behaviour): keep "sends a range that has an
    Available result in this run" and add the same with `guardChecked: []` explicit.
  - In the past / too far ahead: a named range with `stayErrorText("too_far_ahead")` (and one with
    `stayErrorText("in_the_past")`) and no claim returns `check` for that range; with a claim of
    either value returns `escalate`.
  - A guard-checked range the regenerated text no longer names does not block a send.
- Change the two #215 tests that encode the bug, renaming them to the new rule:
  "sends a refusal whose claim was left out after a Not available result" now expects
  `{ action: "check", stays: [stay] }`; "sends the too far ahead answer when the run has the too
  far result" now expects `{ action: "check", stays: [far] }`. This is the behaviour the issue asks
  for, not a weakened test.
- Extend the local `decide` helper to accept `guardChecked`.
- Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm the new tests fail.

### 3. Fix `decideAvailabilityGuard` (`availability-guard.ts`)

- Add to `GuardInput`: `guardChecked?: StayDates[]` with a one-line comment (stays the guard
  checked before this reply was regenerated; each one the reply names must be claimed).
- Replace the `unbacked` filter: keep a backstop range when it is not a claim, not an own stay, and
  its result is missing or does not start with `AVAILABLE_PREFIX`.
- Build `missing` as: claims and quoted stays without a result, plus every `unbacked` range
  (whether or not it has a result), de-duplicated by `stayKey`, in the current order. Return
  `{ action: "check", stays: missing }` when not empty.
- Then: if any `guardChecked` stay's key is in `parseStays(input.replyText, input.today)` and not in
  `claimKeys`, return `{ action: "escalate" }`.
- Keep the claims-vs-results `every` check unchanged.
- Rewrite the header comment to state the rule once: a claim must match its result exactly; an
  unclaimed range named next to an availability word is fine only with an `Available:` result,
  any other range is checked server-side first; after the guard's check every checked range the
  reply names must be claimed.

### 4. Wire the recheck (`guest-reply.ts`)

- In the recheck call after `model-call-guard`, pass `guardChecked: guard.decision.stays`.
  Nothing else in the flow changes: the first pass's `check` already runs the guard's server-side
  checks and one regeneration; the recheck's non-`send` already holds.
- In `modelStep`'s `callModel`, inside the existing `warnUnstructured && reply.availabilityClaims
=== null && (lastAttempt || !reply.truncated)` branch, add
  `span.setAttribute("gca.availability_guard", "invalid_structured")` so the `model-call-guard`
  span carries the same value as the guard span for the loop reply. Update the `warnUnstructured`
  comment to say it also sets the span value.

### 5. Update the run-level tests (`guest-reply.unit.test.ts`)

- Scenario A, hold: in `describe("an unclaimed suggestion next to a claimed refusal (issue #215)")`
  add "holds a regenerated reply that repeats the unclaimed suggestion after a Not available
  check": `suggestionRun(notAvailable, claimsReply(text, [{ ...january, claim: "not_available"
}]))`; expect `availability-guard-0` contains `Not available:`, `model-call-guard` ran once,
  `escalate` called once, `saveReply` with `HOLDING_REPLY_TEXT`.
- Change "checks the suggestion and sends the regenerated reply when it is Available": with
  `FRESH_AVAILABILITY` the regenerated reply that still leaves the suggestion unclaimed is now
  held (rule 3); add a sibling where the regenerated reply claims `{ ...suggested, claim:
"available" }` and is sent.
- Scenario B: change "saves a refusal with no claims after a Not available check without a guard
  check" into two tests: (a) a yes over the `Not available:` result with `[]` ("Yes, 3 to 6
  February 2027 is available.") runs `availability-guard-0` and `model-call-guard`, and a
  regenerated identical reply is held; (b) a correct refusal claimed `not_available` is saved
  without `availability-guard-0` and without `model-call-guard`.
- Span value: in "logs a regenerated reply without structured data once and holds it" (or a new
  test next to it) register an `InMemorySpanExporter` the way `tests/agent/run-guest-turn.test.ts`
  does and assert the finished `tenant_agent.model_call` span of step `model-call-guard` has
  `gca.availability_guard === "invalid_structured"`, and that a valid regenerated reply's span has
  no such attribute.

### 6. `MAX_CLAIMS` (`reply-tool.ts` and its test)

- `MAX_CLAIMS = 10`; remove `.max(MAX_CLAIMS)` from `availability_claims`; in `parseReplyOutput`
  return `claims: parsed.data.availability_claims.slice(0, MAX_CLAIMS)`. Update the comment: the
  first 10 claims are kept so a runaway list never fans out into more server-side checks; the
  ranges of dropped claims are judged like unclaimed ranges.
- `reply-tool.unit.test.ts`: replace "rejects more than 5 claims" with "keeps the first 10 of 11
  claims" (11 distinct claims, expect the first 10) and "accepts 10 claims".
- `availability-guard.unit.test.ts`: a reply naming 11 ranges, where the parsed output keeps 10
  claims, is held only through rule 1: the 11th range with an `Available:` result is sent; with a
  `Not available:` result or no result it is `check`.

### 7. `require_parameters` only on the reply call (`openrouter.ts`, `reply-model.ts`)

- `injectProviderExclusions(init, requireParameters: boolean)`: always `ignore` and `usage.include`;
  `require_parameters: true` only when `requireParameters` is true.
- A small internal factory `openRouterClient(requireParameters)` returning `createOpenAI({...})`
  with the same `apiKey`, `baseURL`, `headers` and a `fetch` calling
  `injectProviderExclusions(init, requireParameters)`. Export `openrouter =
openRouterClient(false)` and `openrouterToolChoice = openRouterClient(true)`.
- Move the `require_parameters` part of the LANDMINE comment to the factory and state it once:
  only the guest reply calls force a tool call, so only `openrouterToolChoice` asks OpenRouter to
  route to providers that honour every parameter. Update the `reply-model.ts` LANDMINE comment to
  name `openrouterToolChoice`.
- `reply-model.ts`: `model: openrouterToolChoice.chat(model)`.
- `tests/lib/openrouter.unit.test.ts`: the default body (`false`) has `provider: { ignore:
["streamlake"] }` and no `require_parameters`; the reply body (`true`) has
  `require_parameters: true`; other provider fields and `usage.include` kept in both.
- `tests/tenant-agent/reply-model.unit.test.ts`: mock `openrouterToolChoice` alongside
  `openrouter` (make the plain one a distinct `vi.fn` that tags `{ model, client: "plain" }`) and
  assert `generateText` received the tool-choice client's model for both `"any"` and `"reply"`.

### 8. Documentation

- `app_docs/tenant-agent-availability-quote.md`, "Availability guard": add issue #228 to the
  issue list; describe the new backstop rule (only an `Available:` result lets a named range stay
  unclaimed; any other definite result is re-checked and regenerated once, then held), the
  `guardChecked` recheck rule and the new input in the `decideAvailabilityGuard(...)` signature;
  replace "at most 5 (`MAX_CLAIMS`)" with "the first 10 are kept (`MAX_CLAIMS`)"; say
  `require_parameters` is sent only by `openrouterToolChoice` (the guest reply calls); remove the
  accepted trade-off "an unclaimed sentence whose range already has a result in this run, even if
  its wording contradicts that result"; note that `model-call-guard` also sets
  `gca.availability_guard = invalid_structured`; add an "Issue #228" line to the tests list.
- `docs/conditional-docs.md`: the existing entry already covers these files; add
  `require_parameters` / `openrouterToolChoice` to its condition only if it is not discoverable
  otherwise. No new doc.
- No em-dash anywhere; check with `yarn check:em-dash`.

### 9. Browser coverage

- None: the change is confined to `apps/guest-communication-agent`, a webhook service with no
  browser surface (profile Workspaces: ADW may start it "never"; Tests: E2E none).

### 10. Run the Validation Commands

- Run every command below from the worktree root; all must pass.

## Test Coverage

Vitest unit layer (`*.unit.test.ts`), no paid model calls:

- `tests/tenant-agent/availability-guard.unit.test.ts` "a range the server checked must be claimed
  with a matching value (issue #228)": scenario B (a yes with `[]` over `Not available:`) returns
  `check`, scenario A's recheck with `guardChecked` does not return `send`, a claimed correct
  refusal returns `send`. Each of the first two returns `send` on the unfixed code.
- `tests/tenant-agent/guest-reply.unit.test.ts`: scenario A with an identical regenerated reply is
  held (sent on unfixed code); scenario B is regenerated and held (sent on unfixed code); a claimed
  correct refusal is sent with no `availability-guard-0` and no `model-call-guard`; the
  `model-call-guard` span carries `invalid_structured` (absent on unfixed code).
- `tests/tenant-agent/reply-tool.unit.test.ts`: 11 claims keep the first 10 (`null` on unfixed code).
- `tests/lib/openrouter.unit.test.ts` and `tests/tenant-agent/reply-model.unit.test.ts`: the plain
  body has no `require_parameters`, the reply body has it, and the reply uses the tool-choice
  client (both fail on unfixed code).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - before the fix (after step 2)
  the new #228 tests fail; after the fix the whole Vitest suite passes, including the offline eval
  smoke test.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `GuardInput` field,
  the `injectProviderExclusions` signature and the new export type-check.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules.
- `yarn prettier --check .` - formatting of code, tests, spec and docs.
- `yarn knip` - the new `openrouterToolChoice` export is used and nothing became dead.
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace builds.

No `supabase/` change, so the database commands do not apply.

## Notes

- No new dependency, no migration.
- The "one regeneration asking for the claims" reuses the guard's existing path: the unclaimed
  refused range is re-checked server-side (database only) and its fresh result sits next to the
  forced `send_reply` call, whose description and the system prompt already require every stated
  stay in `availability_claims`. No synthetic user message is added to the saved turn, and no new
  decision shape or step id is introduced, so memoized runs replay unchanged.
- A named range with an in-the-past or too-far-ahead result can never be claimed correctly, so a
  reply that still names it after the regeneration is held for the host. This follows the issue's
  rule literally; the regeneration gives the model the chance to drop the dates from the text.
- `require_parameters` is sent on both guest reply tool choices (`required` and the forced
  `send_reply`): both force a tool call and `send_reply` is the only way a guest reply is answered;
  a provider that ignores the forced call would turn a reply into a hold. Embeddings, the M1 agent,
  judges and evals use the plain client.
- `guardChecked` is matched with `parseStays` on the regenerated text without the availability
  word gate on purpose: the range is already a fact the guard checked, so naming it at all is a
  statement the claims must cover.
