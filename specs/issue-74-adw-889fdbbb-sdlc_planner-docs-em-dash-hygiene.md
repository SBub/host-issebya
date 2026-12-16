# Chore: docs and em-dash hygiene (Realtime docs section, repo-wide em-dash cleanup)

## Metadata

issue_number: `74`
adw_id: `889fdbbb`
issue_json: `{"number":74,"title":"tech debt: docs and em-dash hygiene (Realtime docs section, repo-wide em-dash cleanup)","body":"This issue replaces #36, #46 and #65. It brings one stale design doc up to date and removes the last em-dashes, so the \"no em-dashes in any file\" rule holds everywhere and the CI check can cover the whole repository. (Full body: Realtime docs section in supabase/app_docs/guest-conversation-agent-rls.md, drop the M1 Realtime line from Deliberately left out, add a conditional-docs condition, remove every em-dash in apps/guest-communication-agent/ including scripts/dev.ts lines 142 and 189 and the app_docs file quoting them, update any test asserting on changed strings, drop the ':!apps/guest-communication-agent' exclusion from the CI em-dash step.)"}`

## Chore Description

The profile rule "No em-dashes in any file" holds everywhere except `apps/guest-communication-agent/`
(the copied single-tenant code), which CI excludes from its em-dash check. Separately, the RLS design
doc for guests and the agent still lists the Realtime publication of `message` as "left out", although
migration `20261214195818_guest_send_message_realtime.sql` published it and added
`public.send_guest_message`. This chore:

1. Adds a "Guest send and Realtime (migration 20261214195818)" section to
   `supabase/app_docs/guest-conversation-agent-rls.md`, linked to `apps/web/app_docs/guest-messages.md`.
2. Removes the stale line "Realtime publication of `message` (M1)." from "Deliberately left out".
3. Adds a condition for that doc in `docs/conditional-docs.md`.
4. Replaces every em-dash (U+2014) in `apps/guest-communication-agent/` (89 files, 806 lines today)
   with a comma, colon, period or hyphen. Formatting only: no behaviour change.
5. Updates every test that asserts on a changed string, in the same commit.
6. Removes the `':!apps/guest-communication-agent'` exclusion and its comment from the CI em-dash
   step, so the check covers the whole repository.

### Traps found during research (must not change runtime behaviour)

A blind character replacement would change behaviour in three places. Each must keep its runtime
value by writing the character as the escape `\u2014` instead of the literal (the em-dash rule is
about the bytes in the file; `git grep $'\xe2\x80\x94'` does not match the six ASCII characters
`\u2014`):

- `apps/guest-communication-agent/src/agent/run-agent-turn.ts:93`, inside `sanitizeReplyText`:
  `.replace(/\s*\u2014\s*/g, ", ")` strips em-dashes from model output before a guest sees it. Replacing
  the literal with a hyphen would make it rewrite every hyphen (e.g. "18-20") into ", ". It must
  become `.replace(/\s*\u2014\s*/g, ", ")`. The comment above it says "no em dash" in words and is fine.
- The tests that feed an em-dash into the sanitizer must still feed one, or they stop testing it:
  - `tests/agent/run-agent-turn.test.ts:2143`: `sanitizeReplyText("Room 1 is available \u2014 book now")`
    (expected value `"Room 1 is available, book now"` unchanged).
  - `tests/agent/run-agent-turn.test.ts:452`: `textResponse("The **Hairdryer** is in the bathroom \u2014 just ask if you need help.")`
    (expected `"The Hairdryer is in the bathroom, just ask if you need help."` unchanged).
- Braintrust dataset names are identifiers of external data: changing them would point the evals
  and the row-push scripts at a new, empty dataset. Keep them as `\u2014`:
  - `evals/golden-dataset.eval.ts:44` `"GCA \u2014 Golden Dataset"`
  - `evals/prompt-injection.eval.ts:57` `"Prompt Injection \u2014 Golden Dataset"`
  - `scripts/push-ai-disclosure-rows.ts:34` and `scripts/push-date-resolution-rows.ts:31`
    `"GCA \u2014 Golden Dataset"`
  - Do NOT change `scripts/ci-gate-evals.ts` labels (lines 134, 140, 152, 156) to escapes: they are
    log labels, not identifiers; plain replacement (e.g. `"Golden Dataset: Tool Call Match"`) is
    fine. Verify first that none of them is passed as a dataset/experiment name lookup; if one is,
    use `\u2014` for it instead.

Strings whose visible text changes (all others are comments, docs, log text and test titles):

- `src/agent/run-agent-turn.ts:34` `FALLBACK_REPLY_TEXT` (sent to the guest): becomes
  `"Sorry, I couldn't process that. Please try again shortly."`. Update the three tests that hard-code it:
  `tests/agent/run-agent-turn.test.ts:637` and `:680`, `tests/agent/run-guest-turn.test.ts:399`
  (use the identical new literal).
- `scripts/braintrust-scorers/tool-calling.scorer.ts:180` and `:186` (`formatToolsCalled`): asserted in
  `tests/scripts/braintrust-scorers/tool-calling.scorer.test.ts:204`, `:217` and `:228`. Change both
  sides identically, e.g. `"(none: no tool was called this turn)"` and
  `"(no logged input/output, detected via turn tag only)"`.
- `scripts/dev.ts:142` and `:189` log strings, quoted verbatim by
  `app_docs/feature-9e5b865a-dev-gateway-tunnel-adoption.md:56` (and the ngrok one around line 60).
  Use the same replacement on both sides, e.g.
  `webhook gateway already listening on :${GATEWAY_PORT}, using it, not starting a second.` and
  `ngrok tunnel for ${host} already online, using it, not starting a second.`; the doc then reads
  `webhook gateway already listening on :3010, using it, not starting a second.`
- Test inputs that are plain fixtures (no assertion on the em-dash itself) may take any
  replacement: `tests/agent/memory.test.ts:887` `PLAIN_TEXT` (asserted only against itself; keep some
  punctuation, e.g. `"..., (refundable). See you then :)"`), `tests/scripts/braintrust-scorers/hitl-compliance.scorer.test.ts:23,257`,
  `tests/scripts/braintrust-scorers/tool-calling.scorer.test.ts:28`, the two `throw new Error(...)`
  fixture helpers (`run-agent-turn.test.ts:1830`, `tools/approval-gate.test.ts:348`).
- LLM prompt/rubric text and tool descriptions (`evals/evaluators.ts`,
  `scripts/braintrust-scorers/*.scorer.ts`, `src/agent/tools/*.ts` descriptions) and the
  `knowledge-base/*.md` content change by punctuation only. Note: `scripts/embed.ts` keys chunks by
  `content_hash`, so the next manual `embed` run re-embeds the four touched knowledge-base files.
  That is expected; no command in this plan runs `embed`.
- `scripts/braintrust-scorers/brand-alignment.scorer.ts:62` mentions "em dashes" in words; only its
  literal em-dash character is replaced.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - profile: the "No em-dashes in any file" rule, test/build commands, commit scopes.
- `AGENTS.md` - repo conventions (yarn only, conventional commits, lefthook).
- `apps/guest-communication-agent/AGENTS.md` - workspace conventions (comments style); read before editing.
- `docs/conditional-docs.md` - documentation index; the `supabase/app_docs/guest-conversation-agent-rls.md` entry (lines 52 to 63) gets one new condition.
- `supabase/app_docs/guest-conversation-agent-rls.md` - gets the new section (after "One conversation per guest per unit (migration 20261215104621_conversation_per_unit)", before "## Tests", around line 386) and loses line 241.
- `supabase/migrations/20261214195818_guest_send_message_realtime.sql` - source of truth for the new section's facts (read only; never edit an applied migration).
- `apps/web/app_docs/guest-messages.md` - the feature doc the new section links to.
- `.github/workflows/ci.yml` - lines 26 to 33, the "No em-dashes" step.
- `apps/guest-communication-agent/**` - the 89 files listed by `LC_ALL=C git grep -ln $'\xe2\x80\x94' -- apps/guest-communication-agent` (36 under `src/`, 25 under `tests/`, 10 under `scripts/`, 5 under `evals/`, 4 under `knowledge-base/`, plus `vitest.config.ts`, `tsconfig.json`, `package.json` (the `description` field), `next.config.ts`, `eslint.config.mjs`, `app_docs/feature-9e5b865a-dev-gateway-tunnel-adoption.md`, `ENGINEERING.md`, `.gitignore`, `.env.example`). Key ones:
  - `src/agent/run-agent-turn.ts` - `FALLBACK_REPLY_TEXT` (line 34) and `sanitizeReplyText` regex (line 93).
  - `scripts/dev.ts` and `app_docs/feature-9e5b865a-dev-gateway-tunnel-adoption.md` - quoted log strings.
  - `scripts/braintrust-scorers/tool-calling.scorer.ts` - `formatToolsCalled` strings asserted by tests.
  - `evals/golden-dataset.eval.ts`, `evals/prompt-injection.eval.ts`, `scripts/push-ai-disclosure-rows.ts`, `scripts/push-date-resolution-rows.ts` - external dataset names (keep value via `\u2014`).
  - `tests/agent/run-agent-turn.test.ts`, `tests/agent/run-guest-turn.test.ts`, `tests/agent/memory.test.ts`, `tests/scripts/braintrust-scorers/tool-calling.scorer.test.ts`, `tests/scripts/braintrust-scorers/hitl-compliance.scorer.test.ts` - assertions or fixtures with em-dashes.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the "Guest send and Realtime" section to the RLS doc

- In `supabase/app_docs/guest-conversation-agent-rls.md`, insert a new `##` section immediately
  before `## Tests` (after "One conversation per guest per unit (migration 20261215104621_conversation_per_unit)"):
  ```md
  ## Guest send and Realtime (migration 20261214195818)

  `supabase/migrations/20261214195818_guest_send_message_realtime.sql` (issue #28, D3). The web side
  is described in `apps/web/app_docs/guest-messages.md`.

  - `public.send_guest_message(conversation_id, client_message_id, content)` is security invoker
    and adds no rule of its own: RLS `message_insert_guest` stays the only gate. Execute is granted
    to `authenticated` only (revoked from `public` and `anon`).
  - On a retry it first looks up the caller's stored row for `(conversation_id, client_message_id)`
    and returns it, even when chat has since been turned off. Otherwise it reads `tenant_id` from the
    conversation row (never from the caller) and inserts with
    `on conflict on constraint message_conversation_id_client_message_id_key do nothing`, then returns
    the stored row, so a retry never duplicates or errors.
  - It raises 42501 when there is no logged-in user, when the conversation is not visible to the
    caller ("conversation not found"), or when the `message_insert_guest` policy refuses the insert.
  - `public.message` is in the `supabase_realtime` publication. Realtime evaluates the SELECT
    policies (`message_select_guest`, `message_select_member`, `message_select_agent`) for each
    subscriber, so a subscriber only receives rows they could read.
  - `public.message_turn` (the agent's tool results) is deliberately not published; see "Why guests
    neither read nor write message_turn" above.
  ```
  Use a relative markdown link `[apps/web/app_docs/guest-messages.md](../../apps/web/app_docs/guest-messages.md)`
  if the file already uses links; otherwise keep the backticked path as above. Match the surrounding
  style. No em-dashes.

### 2. Remove the stale "Deliberately left out" line

- Delete line 241, `- Realtime publication of \`message\` (M1).`, from "## Deliberately left out".
  Leave the other bullets untouched.

### 3. Add the conditional-docs condition

- In `docs/conditional-docs.md`, under `- supabase/app_docs/guest-conversation-agent-rls.md` →
  `Conditions:` (in `## supabase`), append after the last condition (line 62, "When relying on the
  conversation UNIQUE (one per guest per unit)"):
  `    - When changing \`send_guest_message\` or the \`supabase_realtime\` publication for \`message\``

### 4. Handle the behaviour-carrying em-dashes first (escapes, not replacements)

- `src/agent/run-agent-turn.ts:93`: `.replace(/\s*\u2014\s*/g, ", ")`.
- `tests/agent/run-agent-turn.test.ts:452` and `:2143`: replace the literal em-dash in the input
  string with `\u2014` (expected values unchanged).
- `evals/golden-dataset.eval.ts:44`, `evals/prompt-injection.eval.ts:57`,
  `scripts/push-ai-disclosure-rows.ts:34`, `scripts/push-date-resolution-rows.ts:31`: dataset name
  literals use `\u2014`. Before editing `scripts/ci-gate-evals.ts`, read how its labels are used;
  any label used to look up a dataset or experiment also keeps `\u2014`, the rest are plain text.

### 5. Change the asserted strings on both sides

- `src/agent/run-agent-turn.ts:34` `FALLBACK_REPLY_TEXT` → `"Sorry, I couldn't process that. Please try again shortly."`;
  same literal in `tests/agent/run-agent-turn.test.ts:637`, `:680` and `tests/agent/run-guest-turn.test.ts:399`.
- `scripts/braintrust-scorers/tool-calling.scorer.ts:180`, `:186` and
  `tests/scripts/braintrust-scorers/tool-calling.scorer.test.ts:204`, `:217`, `:228`: identical new strings.
- `scripts/dev.ts:142`, `:189` and `app_docs/feature-9e5b865a-dev-gateway-tunnel-adoption.md:56`
  (and the ngrok quote near line 60): identical replacement, so the doc still quotes the code exactly.

### 6. Replace every remaining em-dash in `apps/guest-communication-agent/`

- Work file by file through `LC_ALL=C git grep -ln $'\xe2\x80\x94' -- apps/guest-communication-agent`.
  For each occurrence pick what reads best: comma for an aside, colon before an explanation or list,
  period between two full sentences (capitalise the next word), hyphen inside a compact label.
  Paired asides (`X \u2014 aside \u2014 Y`) become `X (aside) Y` only if parentheses already fit; otherwise
  two commas.
- Edit by hand or with a careful per-file pass; do not run a single blanket `sed` over the tree
  (it would hit the escapes of step 4 conceptually and produce awkward text). Change only
  punctuation: no rewording, no comment cleanups, no code changes.
- Covers comments, JSDoc, markdown (`ENGINEERING.md`, `app_docs/`, `knowledge-base/`), `.gitignore`,
  `.env.example` comments, `package.json` `description`, config files, test titles, log strings,
  prompt/rubric strings.
- After this step, `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` must print nothing.

### 7. Search tests for any other assertion on a changed string

- For every changed string literal in `src/` and `scripts/` (not comments), grep `apps/guest-communication-agent/tests`
  and `apps/guest-communication-agent/evals` for its old and new text (e.g.
  `grep -rn "couldn't process that\|detected via turn tag\|no tool was called\|not starting a second\|Unauthorized\|not configured\|not set" apps/guest-communication-agent/tests`)
  and update any match in the same commit. No snapshot files exist (`git ls-files | grep -i snap` is empty).

### 8. Widen the CI em-dash check

- In `.github/workflows/ci.yml`, delete the two-line comment above the step that mentions the
  `apps/guest-communication-agent` exclusion (keep a one-line `# Profile rule: no em-dashes in any file.`
  comment if desired), and change the command to
  `if LC_ALL=C git grep -n $'\xe2\x80\x94' -- .; then`.

### 9. Format and run the validation commands

- Run `yarn prettier --write .` only if `yarn prettier --check .` fails (replacing `\u2014` with `,`
  can change line lengths and therefore wrapping); re-check after.
- Run every command in `Validation Commands`.
- Commit (Conventional Commits): e.g. `chore: replace em-dashes repo-wide and document guest send Realtime`
  (multi-workspace change, so no scope). No `Co-Authored-By` trailer. Never `--no-verify`.

## Test Coverage

No new test needed: this is a docs, CI-config and punctuation-only change with no new behaviour.
The existing tests already guard the only places where an em-dash carries behaviour, and the plan
keeps them meaningful: `sanitizeReplyText` (`tests/agent/run-agent-turn.test.ts`, "replaces em
dashes with a comma..." and "returns a sanitized final text reply...", Vitest unit layer) still feeds
a real U+2014 through the `\u2014` escape, so a sanitizer regex accidentally turned into a hyphen
would fail them. The strings whose text changes (`FALLBACK_REPLY_TEXT`, `formatToolsCalled`) are
covered by their existing assertions, updated in the same commit. The repository-wide rule itself is
enforced by the widened CI "No em-dashes" step and by validation command 1 below.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` - must print nothing (exit 1): the Done-when check and exactly what the widened CI step runs.
- `grep -n "guest-communication-agent" .github/workflows/ci.yml` - must not show the em-dash exclusion any more.
- `grep -n "Guest send and Realtime (migration 20261214195818)" supabase/app_docs/guest-conversation-agent-rls.md && ! grep -n "Realtime publication of \`message\` (M1)" supabase/app_docs/guest-conversation-agent-rls.md` - new section present, stale line gone.
- `grep -n "send_guest_message" docs/conditional-docs.md` - new condition present.
- `grep -n 'u2014' apps/guest-communication-agent/src/agent/run-agent-turn.ts` - the sanitizer still matches a real em-dash.
- `git diff --stat -- supabase/migrations` - must be empty: no applied migration edited.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - typecheck of the edited workspace.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint of the edited workspace.
- `yarn prettier --check .` - formatting across the repo (markdown, yaml, ts).
- `yarn knip` - dead-code check (no exports removed, should be unchanged).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unit tests, including the sanitizer, fallback and scorer tests touched here.
- `yarn turbo run build` - unfiltered build, since the change spans the agent workspace, `supabase/` docs, `docs/` and root CI config.

## Notes

- The `guest-send-message.md` named in #36 does not exist; link to `apps/web/app_docs/guest-messages.md`.
- The new RLS doc section goes after the last migration section even though 20261214195818 is
  older than some sections above it; that is what the issue asks for.
- `\u2014` inside a JS string or regex literal is six ASCII bytes, so it satisfies the byte-level
  CI check while preserving the runtime character. Use it only for the five behaviour-carrying
  places in step 4 (plus any `ci-gate-evals.ts` label that turns out to be an identifier).
- The database tests (`yarn supabase ...`) are not required: nothing under `supabase/` except an
  `app_docs` markdown file changes, and no migration or pgTAP test is touched.
- Touching `knowledge-base/*.md` changes their `content_hash`; the next manual `scripts/embed.ts`
  run will re-embed those chunks. No dev server or embed run is part of this plan.
- Do not start any dev server (profile Protected section).
