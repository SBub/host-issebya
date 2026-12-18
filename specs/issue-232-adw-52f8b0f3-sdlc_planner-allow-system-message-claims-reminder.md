# Chore: allow the server-built claims reminder system message in the reply model call

## Metadata

issue_number: `232`
adw_id: `52f8b0f3`
issue_json: `{"number":232,"title":"tech debt: guest-reply.ts now puts a { role: \"system\", content: claimsReminder(required) } message into messages ...","body":"Raised by the ADW review of PR #231 (run 3edc38e5). The installed AI SDK (ai 6.0.230, standardizePrompt) prints console.warn(\"AI SDK Warning: System messages in the prompt or messages fields can be a security risk ...\") whenever messages contains a system message and allowSystemInMessages is not set. reply-model.ts passes system and messages straight to generateText, so every real guard regeneration prints this warning. Suggested resolution: Option 1 pass allowSystemInMessages: true to the generateText call in reply-model.ts (safe: the only system message is the server-built claimsReminder string made only from dates in the guard decision), or Option 2 send the reminder another way. Add a unit test in tests/tenant-agent/reply-model.unit.test.ts that checks the generateText options. Run the paid eval only if the owner wants to. Original issue: #230."}`

## Chore Description

Since issue #230, `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` (around line 499)
pushes `{ role: "system", content: claimsReminder(required) }` into `messages` right before the
`model-call-guard` regeneration. `reply-model.ts` hands `system` and `messages` straight to
`generateText`. The installed `ai` 6.0.230 (`node_modules/ai/dist/index.mjs`, `standardizePrompt`,
around line 2168) checks `messages.some((m) => m.role === "system")` and, when
`allowSystemInMessages` is `undefined`, calls `console.warn("AI SDK Warning: System messages in the
prompt or messages fields can be a security risk ...")`. Nothing in the app sets that option, so
every real guard regeneration prints this warning in production logs. The unit tests miss it because
`generateText` / `generateReply` are mocked.

Decision: Option 1. Pass `allowSystemInMessages: true` to the single `generateText` call in
`createGenerateReply` (`reply-model.ts`). Reasons:

- The model input stays byte-identical to what #230 shipped and evaluated: the reminder keeps its
  position at the end of the conversation (after the guard's tool call and result), where it is most
  salient for the forced `send_reply`. Option 2 (appending to `system`) would move the instruction
  away from the tool results, change the system prompt per call (breaking the stable prompt prefix)
  and would need a new parameter on `generateReply` plus a re-run of the paid eval to trust it.
- It is safe: `allowSystemInMessages` only governs the warning/throw; it does not change what is
  sent. The only `role: "system"` message any caller puts into `messages` is the server-built
  `claimsReminder` string (built only from `StayDates` in the guard decision, never from guest text);
  guest text always arrives as `role: "user"`, and the reminder is never written to
  `turn.messages`, so no stored history ever replays a system message.
- `allowSystemInMessages?: boolean` is a typed `generateText` option in the installed SDK
  (`node_modules/ai/dist/index.d.ts` line 497), so no type cast is needed.

State the safety argument once as a short `LANDMINE` comment at the option, per the app's comment
rule (only genuine landmines, no narrative). Update the feature doc so the next reader knows why the
option is set.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - the `generateText` call in
  `createGenerateReply`; the option and its comment go here.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - read only: line ~499 is the
  only place that pushes a `role: "system"` message into `messages`, before `model-call-guard`.
  Confirms the safety argument; no change.
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - read only:
  `claimsReminder(stays)` (line ~130) builds the reminder only from stay dates.
- `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts` - existing unit tests
  that mock `generateText` and assert its options (`maxRetries`, `maxOutputTokens`, `toolChoice`);
  the new assertion goes here.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the availability
  guard section (around line 183) describes the `claimsReminder` system message; add one sentence
  on `allowSystemInMessages: true`. Matches the conditional-docs condition "When changing the
  availability guard ... the structured claims".
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - matches the condition
  "When changing the reply model's tool choice or the structured final reply (`reply-model.ts`)";
  its `reply-model.ts` paragraph (around line 40) lists the `generateText` options; mention the new
  one there in a few words if that paragraph lists options.
- `apps/guest-communication-agent/AGENTS.md` - app conventions (comments: landmines only, stated once).
- `docs/conditional-docs.md` - index; the entries above are already listed. Optionally append
  "or `allowSystemInMessages` in `reply-model.ts`" to the availability-quote entry's guard condition;
  no new entry (no new doc).
- `node_modules/ai/dist/index.mjs` (around line 2168) and `node_modules/ai/dist/index.d.ts` (line 497)
  - read only, the SDK behaviour and type being relied on.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Set `allowSystemInMessages: true` in the reply model call

- In `apps/guest-communication-agent/src/tenant-agent/reply-model.ts`, inside `generateReplyWith`,
  add `allowSystemInMessages: true,` to the `generateText({...})` options, right after `messages,`.
- Put a short comment above it, for example:
  `// LANDMINE: the only system message in messages is guest-reply.ts's claimsReminder, built from`
  `// the guard's stay dates only, never from guest text. Unset, the SDK warns on every guard call.`
  No em-dash; no history/narrative wording.
- Do not change `system`, `messages`, `guest-reply.ts` or `claimsReminder`.

### 2. Add the unit test

- In `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts`, inside
  `describe("generateReply", ...)`, add a test named like
  `"allows the server-built system message in messages (issue #232)"`:
  - `generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."))`.
  - Call `generateReply("system", [{ role: "user", content: "Is 1 to 3 May free?" }, { role: "system", content: "In availability_claims, list these stays ..." }], { toolChoice: "reply" })`
    (typed as `ModelMessage[]` via `import type { ModelMessage } from "ai"` if needed).
  - `expect(generateTextMock).toHaveBeenCalledWith(expect.objectContaining({ allowSystemInMessages: true }))`.
  - Optionally also assert the `messages` passed through unchanged (`expect.objectContaining({ messages: <same array> })`).
- The test fails on the current code because the option is absent.

### 3. Update the feature docs

- In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, after the sentence
  that describes the `claimsReminder(required)` system message (around line 183 to 186), add one
  sentence: `reply-model.ts` passes `allowSystemInMessages: true` to `generateText`, because this
  server-built reminder is the only system message in `messages` and the SDK otherwise logs a
  prompt-injection warning on every `model-call-guard` call (issue #232).
- In the issue tests list of that doc (around line 243), append: Issue #232:
  `reply-model.unit.test.ts` "allows the server-built system message in messages (issue #232)".
- In `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`, if the `reply-model.ts`
  paragraph enumerates the `generateText` options (`maxRetries: 0`, tool choice), add
  `allowSystemInMessages: true` (see the availability guard doc) there.
- Optionally extend the availability-quote condition in `docs/conditional-docs.md` with
  "or `allowSystemInMessages` in `reply-model.ts`". Keep entries' format.

### 4. Run the validation commands

- Run every command in `Validation Commands` below, fix anything they report, and leave the tree
  passing the lefthook pre-commit and pre-push checks. Do not run the paid eval.

## Test Coverage

- Unit (Vitest, `*.unit.test.ts`): `tests/tenant-agent/reply-model.unit.test.ts`
  "allows the server-built system message in messages (issue #232)" asserts `generateText` receives
  `allowSystemInMessages: true`. It catches a regression to the SDK default (unset), which today
  nothing catches because `generateText` is mocked and the warning is only a `console.warn` at runtime.
  This is the cheapest layer that proves the change; no integration or pgTAP test applies (no
  database or network behaviour changes).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new option type-checks against the installed `ai` types.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules on the changed source and test.
- `yarn prettier --check .` - formatting of the source, test and docs.
- `yarn knip` - no dead code or unused import introduced.
- `yarn check:em-dash` - no em-dash in the changed files and spec (also run by lefthook).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the new unit test passes and nothing regresses.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app still builds.

No `supabase/` change, so the database commands are not required.

## Notes

- Option 2 (moving the reminder into `system` for the `model-call-guard` call) was rejected: it
  changes the evaluated model input, needs a new `generateReply` parameter and its plumbing through
  `guest-reply.ts`'s `deps`, and would justify a paid eval re-run. Option 1 changes no model input.
- Never set `allowSystemInMessages: false`: that makes the SDK throw on the guard call.
- If a future caller ever puts guest-derived text into a `role: "system"` message, this option would
  hide the SDK's warning; the landmine comment exists so that change is noticed.
- The paid eval (`yarn workspace guest-communication-agent eval`) is not part of this chore; run it
  only if the owner asks.
- Commit scope: `guest-communication-agent` (for example
  `chore(guest-communication-agent): allow the claims reminder system message in the reply call`).
