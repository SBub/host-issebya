# Bug: online eval follow-ups (unrecorded judge cost, judge version without model, export ignores revoked consent, budget index)

## Metadata

issue_number: `106`
adw_id: `f903a321`
issue_json: `{"number":106,"title":"M2.6 online eval follow-ups: unrecorded cost of failed judge calls, judge version without model, export ignores revoked consent, budget index"}`

## Bug Description

Four defects found in the code review of PR #102 (M2.6 online evals, issue #93), all in
`apps/guest-communication-agent` and `supabase/`:

1. **Failed judge calls are recorded with no cost.** `callJudge` (`src/judges/judge-call.ts`) calls
   `generateText` with `Output.object({ schema })`. When the model answers with invalid JSON (or
   JSON that does not match the schema), the AI SDK throws a `NoObjectGeneratedError` after the
   call was paid for. `withLlmCallRecord` (`src/tenant-agent/llm-calls.ts`) only keeps usage for a
   `PaidCallError`, so the `llm_call` row gets `input_tokens`, `output_tokens` and `cost_usd` null.
   With `retries: 2` on `online-eval-score`, one bad event makes 3 paid calls that count as 0 in
   `eval_budget_today`, so the global USD cap under-counts.
   Expected: the error row carries the tokens and the OpenRouter cost of the paid response.
2. **The judge version ignores the model.** `judgeVersion(prompt)` (`src/judges/version.ts`)
   hashes only the prompt. Changing `ONLINE_EVAL_JUDGE_MODEL` (`src/online-evals/config.ts`)
   keeps the same `judge_version`, so the report mixes scores from two models and replies already
   scored by the old model are never scored by the new one.
   Expected: a different model gives a different `judge_version`.
3. **Revoking consent does not stop the export.** `evals/online/export-candidates-cli.ts` exports
   every `eval_candidate` row with no check of the tenant's current `tenant.eval_consent`, and
   `eval:consent --off` (`evals/online/consent-cli.ts`) only flips the flag, so candidates stored
   while consent was on stay and are exported.
   Expected: revoking consent deletes the tenant's candidates in the same transaction, and the
   export only returns candidates of tenants whose consent is on now.
4. **`eval_budget_today` has no matching index.** The function in
   `supabase/migrations/20261216161407_online_evals.sql` (lines 382-386) sums `llm_call.cost_usd`
   filtered by `purpose = 'eval_judge'` and a `started_at` day range, with no `tenant_id`, before
   every judge call. Only (`tenant_id`, `started_at`) is indexed, so it scans `llm_call`.
   Expected: a partial index on `llm_call (started_at) WHERE purpose = 'eval_judge'`.

## Problem Statement

The online evals' cost accounting, version identity and consent handling are each wrong in one
place: the cost of a paid but unparseable judge response is dropped, the version hash omits the
model, the export and the consent command ignore a revoked consent, and the budget query has no
index to use.

## Solution Statement

1. In `callJudge`, capture the usage and OpenRouter cost of the completed model call through
   `generateText`'s `onFinish` callback (it fires with the step's `usage` and `response.body`
   before the SDK parses the output, verified in `node_modules/ai/dist/index.mjs`: the
   `onFinish` callbacks run, then `parseCompleteOutput` throws `NoObjectGeneratedError`). If
   anything throws after a paid response was seen, rethrow it as a `PaidCallError` carrying that
   usage (original error as `cause`), so `withLlmCallRecord` writes the cost on the error row.
2. Make `judgeVersion(prompt, model)` hash both, and replace the prompt-only constants with
   `currentJudgeVersions(model)` in `src/online-evals/versions.ts`, called with
   `config.judgeModel` by the sampler, the scorer and the report CLI.
3. Add a new migration with `public.set_eval_consent(p_tenant_id uuid, p_consent boolean)`
   (service role only): one function call, so one transaction, that updates
   `tenant.eval_consent` and, when consent is turned off, deletes the tenant's `eval_candidate`
   rows. `eval:consent` calls it. The export joins `tenant` (`tenant!inner(eval_consent)`) and
   keeps only rows whose tenant has `eval_consent = true`.
4. In the same new migration, add
   `create index llm_call_eval_judge_started_at_idx on public.llm_call (started_at) where purpose = 'eval_judge';`.

## Steps to Reproduce

1. Cost: in a Vitest test, make `openrouter.chat` return an `ai/test` `MockLanguageModelV3`
   whose `doGenerate` returns the text `not json`, `finishReason` stop, some usage and
   `response.body = { usage: { cost: 0.002 } }`. Run `withLlmCallRecord(..., () => callJudge(...))`:
   it throws `NoObjectGeneratedError` and the recorded row has `costUsd: null`.
2. Version: `judgeVersion` takes no model; `CURRENT_JUDGE_VERSIONS` is the same whatever
   `ONLINE_EVAL_JUDGE_MODEL` is set to.
3. Consent: on the local stack, set a tenant's `eval_consent` true, insert an `eval_candidate`
   for it (service role), run the consent update to false, then run the export query of
   `export-candidates-cli.ts`: the candidate is still there and is returned.
4. Index: `select indexname from pg_indexes where tablename = 'llm_call'` lists no index on
   `started_at` alone or with a `purpose` predicate.

## Root Cause Analysis

1. `withLlmCallRecord` only knows usage when the thrown error is a `PaidCallError`; `callJudge`
   never converts the SDK's post-response errors. `NoObjectGeneratedError.usage` exists, but its
   typed `response` has no `body`, so the OpenRouter cost cannot be read from the error; it must
   be captured from `onFinish` (whose event is a `StepResult` with `response.body`), the same body
   `openRouterCostUsd` reads on the success path. A `finishReason` other than stop also makes
   `result.output` throw `NoOutputGeneratedError` inside `callJudge` after a paid call; the same
   capture covers it.
2. `judgeVersion` was designed as "a hash of the prompt" and the versions are module-level
   constants computed at import time, so they cannot see the configured model.
3. The consent flag only gates the trigger that creates new candidates
   (`private.eval_candidate_after_answer`); nothing reads it at export time and nothing removes
   earlier candidates.
4. The online evals migration added no index for the global (cross-tenant) `eval_judge` cost
   query.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repository conventions, commands, protected actions
  (new migration only, no em-dashes, Yarn only).
- `apps/guest-communication-agent/AGENTS.md`: comment rules (landmines only, stated once) and
  integration test rules (`localServiceStack`, `probeFetch`).
- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`: the feature doc; update
  judge versions, consent and cost sections (the `docs/conditional-docs.md` entry for it matches
  "changing the online eval sampler, scorer, caps or judges").
- `supabase/app_docs/plan-limits-cost-tracking.md`: describes `llm_call` and its indexes; read for
  context, add one line about the new index if it lists indexes.
- `docs/design/multi-tenant.md`: D8 (cost tracking) and D10 (online evals, consent).
- `apps/guest-communication-agent/src/judges/judge-call.ts`: `callJudge`, fix 1.
- `apps/guest-communication-agent/src/tenant-agent/llm-calls.ts`: `PaidCallError`,
  `withLlmCallRecord`; give `PaidCallError` an optional `ErrorOptions` (`cause`).
- `apps/guest-communication-agent/src/lib/openrouter.ts`: `openRouterCostUsd(body)`.
- `apps/guest-communication-agent/src/judges/version.ts`: `judgeVersion`, fix 2.
- `apps/guest-communication-agent/src/judges/groundedness.ts`,
  `apps/guest-communication-agent/src/judges/escalation.ts`: drop the `*_JUDGE_VERSION`
  constants, export `GROUNDEDNESS_JUDGE_PROMPT` (escalation's prompt is already exported).
- `apps/guest-communication-agent/src/online-evals/versions.ts`: `CURRENT_JUDGE_VERSIONS` becomes
  `currentJudgeVersions(model)`.
- `apps/guest-communication-agent/src/online-evals/score-reply.ts`: stale version check (line 63).
- `apps/guest-communication-agent/src/online-evals/sampler.ts`: builds `versions` for its deps.
- `apps/guest-communication-agent/src/online-evals/config.ts`: `judgeModel` source.
- `apps/guest-communication-agent/evals/online/report-cli.ts`: passes the versions to
  `eval_online_report` and the formatter.
- `apps/guest-communication-agent/evals/online/consent-cli.ts`: fix 3, call the new RPC.
- `apps/guest-communication-agent/evals/online/export-candidates-cli.ts`: fix 3, query moves to a
  testable function.
- `apps/guest-communication-agent/src/online-evals/candidates.ts`: `EvalCandidateRow` (pure, keep
  it pure).
- `apps/guest-communication-agent/tests/online-evals/judges.unit.test.ts`,
  `score-reply.unit.test.ts`, `online-evals-smoke.unit.test.ts`,
  `online-evals.integration.test.ts`, `fakes.ts`: existing tests that use the versions; extend.
- `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts`: model for mocking
  `@/lib/openrouter` in Vitest.
- `supabase/migrations/20261216161407_online_evals.sql`: read only (never edit):
  `eval_candidate`, `tenant.eval_consent`, `eval_budget_today`.
- `supabase/tests/eval_candidate.test.sql`: style model for the new pgTAP test
  (`tests.seed_two_tenants()`, `tests.authenticate_as`).

### New Files

- `supabase/migrations/<timestamp>_online_eval_follow_ups.sql`: created with
  `yarn supabase migration new online_eval_follow_ups`; the partial index and
  `public.set_eval_consent`.
- `supabase/tests/set_eval_consent.test.sql`: pgTAP for the function and the index.
- `apps/guest-communication-agent/src/online-evals/candidate-export.ts`: the export query
  (`readExportCandidates(client, options)`), shared by the CLI and the integration test.
- `apps/guest-communication-agent/tests/online-evals/judge-call.unit.test.ts`: the cost test.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: budget index and `set_eval_consent`

- Run `yarn supabase migration new online_eval_follow_ups` (never edit an existing migration).
- Header comment listing the two changes and issue #106.
- Partial index:
  `create index llm_call_eval_judge_started_at_idx on public.llm_call (started_at) where purpose = 'eval_judge';`
  with a one-line comment that it serves `public.eval_budget_today`.
- Function `public.set_eval_consent(p_tenant_id uuid, p_consent boolean)` returning
  `table (name text, eval_consent boolean, deleted_candidates integer)` (or jsonb), `language
plpgsql`, `security invoker`, `set search_path = ''`:
  - `update public.tenant set eval_consent = p_consent where id = p_tenant_id returning ...`; if
    no row, return no rows (the CLI reports "No tenant").
  - when `p_consent` is false: `delete from public.eval_candidate where tenant_id = p_tenant_id`
    and return the deleted count; when true, delete nothing (count 0).
  - The whole body runs in the caller's single transaction, so the flag and the delete commit
    together.
- `revoke all on function public.set_eval_consent(uuid, boolean) from public, anon, authenticated;`
  `grant execute ... to service_role;` and a `comment on function` (service role only, issue #106,
  D10: revoking consent deletes the tenant's candidates).

### 2. pgTAP test for the migration

- Create `supabase/tests/set_eval_consent.test.sql` (begin, `plan(n)`, `tests.seed_two_tenants()`,
  `finish()`, rollback), modelled on `eval_candidate.test.sql`:
  - `has_index('public', 'llm_call', 'llm_call_eval_judge_started_at_idx', ...)` and that its
    predicate mentions `eval_judge` (`pg_indexes.indexdef`).
  - As service role: set consent on for tenant A and B, insert one `eval_candidate` for each
    (needs an `unanswered_question` per tenant, as in `eval_candidate.test.sql`).
  - `set_eval_consent(A, false)`: `eval_consent` of A is false, A has 0 candidates, B keeps its
    candidate, `deleted_candidates` is 1.
  - `set_eval_consent(B, true)` again keeps B's candidate (deleted 0).
  - An unknown tenant id returns no rows.
  - `authenticated` (a member of A via `tests.authenticate_as`) cannot execute the function
    (`throws_ok` with 42501).

### 3. Fix 4 and the consent function against the local database

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`; the new file passes.

### 4. Consent command uses the function

- `evals/online/consent-cli.ts`: replace the `.from("tenant").update(...)` call with
  `client.rpc("set_eval_consent", { p_tenant_id: tenant, p_consent: consent })`; keep the
  "No tenant" exit 2; print `eval_consent` and, when turning it off, the number of deleted
  candidates. Update the file's header comment: revoking consent deletes the tenant's candidates
  in the same transaction.

### 5. Export filters on current consent

- Create `src/online-evals/candidate-export.ts` with
  `readExportCandidates(client: SupabaseClient, options: { tenant?: string; since?: string }): Promise<EvalCandidateRow[]>`,
  moving the paging loop out of the CLI unchanged except for the filter:
  select the same columns plus `tenant!inner(eval_consent)` and add
  `.eq("tenant.eval_consent", true)`. `eval_candidate.tenant_id references public.tenant (id)` is
  the only FK to `tenant`, so the embed is unambiguous (use
  `tenant!eval_candidate_tenant_id_fkey!inner(...)` if PostgREST reports ambiguity). Strip the
  embedded `tenant` field before returning, so `EvalCandidateRow` and `toCandidateFixtures` stay
  unchanged.
- `evals/online/export-candidates-cli.ts` calls it. Header comment: only tenants whose consent is
  on now are exported.

### 6. Fix 1: record the cost of a paid judge call that fails to parse

- `src/tenant-agent/llm-calls.ts`: `PaidCallError` constructor takes an optional third argument
  `options?: ErrorOptions` passed to `super(message, options)`. Update the comment on
  `withLlmCallRecord` only if needed (it already says the error row keeps usage for a
  `PaidCallError`).
- `src/judges/judge-call.ts`:
  - Declare `let paid: LlmCallUsage | null = null;` before the call.
  - Pass `onFinish: (event) => { paid = { model: event.response.modelId || model, inputTokens: event.usage.inputTokens ?? 0, outputTokens: event.usage.outputTokens ?? 0, costUsd: openRouterCostUsd(event.response.body) ?? 0 }; }`
    to `generateText` (same values as the success path, so ok and error rows count alike).
  - Wrap the `generateText` call and the `result.output` read in `try`; in `catch`, if `paid` is
    set and the error is not already a `PaidCallError`, throw
    `new PaidCallError(llmCallError(error), paid, { cause: error })`; otherwise rethrow.
  - Replace the header comment with the landmine stated once: the SDK throws on invalid JSON after
    the response was paid for, so the usage captured in `onFinish` goes on a `PaidCallError` and
    the error row keeps the cost; the step still retries.
- `llmCallStatus` gives `"error"` for a `PaidCallError`, which is right (a timeout never reaches
  `onFinish`).

### 7. Fix 1 unit test

- Create `tests/online-evals/judge-call.unit.test.ts`:
  - `vi.mock("@/lib/openrouter", async (importOriginal) => ({ ...(await importOriginal()), openrouter: { chat: vi.fn(() => mockModel) } }))`
    keeping the real `openRouterCostUsd`, where `mockModel` is a `MockLanguageModelV3` from
    `ai/test` (the real SDK parses, so the test proves the `onFinish` ordering rather than
    assuming it).
  - Case "invalid JSON still records a non-null cost": `doGenerate` returns text `not json`,
    finish reason stop, input 100 / output 10 tokens, `response: { body: { usage: { cost: 0.002 } } }`.
    Run `withLlmCallRecord(base, record, () => judgeGroundedness("judge-model", input), usage)`
    (or `callJudge` directly) and assert: it rejects with a `PaidCallError` whose `cause` is a
    `NoObjectGeneratedError`, and the recorded row has `status: "error"`, `costUsd: 0.002`,
    `inputTokens: 100`, `outputTokens: 10`.
  - Case "schema mismatch" (`{"grounded":"yes"}`): same assertions.
  - Case "valid JSON": resolves with the output and `costUsd: 0.002` (no regression).
  - Case "a provider error before any response" (`doGenerate` throws): the rethrown error is not a
    `PaidCallError` and the row has `costUsd: null`.
  - Check the exact `MockLanguageModelV3` `doGenerate` result shape (usage and finish reason
    format) in `node_modules/ai/dist/test/index.d.ts` and `@ai-sdk/provider` V3 types. If the mock
    model cannot carry `response.body`, fall back to mocking `generateText` like
    `tests/tenant-agent/reply-model.unit.test.ts` and have the mock call `options.onFinish` then
    throw `new NoObjectGeneratedError(...)`.

### 8. Fix 2: the judge version includes the model

- `src/judges/version.ts`: `judgeVersion(prompt: string, model: string)`, hashing
  `JSON.stringify([prompt, model])` (unambiguous), first 12 hex chars of sha256 as before. Update
  the comment: a prompt edit or a different judge model is a new version.
- `src/judges/groundedness.ts`: export `GROUNDEDNESS_JUDGE_PROMPT`; delete
  `GROUNDEDNESS_JUDGE_VERSION` and the `judgeVersion` import. Same for
  `ESCALATION_JUDGE_VERSION` in `src/judges/escalation.ts`.
- `src/online-evals/versions.ts`: replace `CURRENT_JUDGE_VERSIONS` with
  `export function currentJudgeVersions(model: string): JudgeVersions` returning
  `{ groundedness: judgeVersion(GROUNDEDNESS_JUDGE_PROMPT, model), escalation: judgeVersion(ESCALATION_JUDGE_PROMPT, model) }`.
- `src/online-evals/score-reply.ts` line 63: compare with
  `currentJudgeVersions(deps.config.judgeModel)[data.judge]`; update its comment ("a prompt or
  model changed after the event was sent").
- `src/online-evals/sampler.ts`: in the cron function, read the config once and pass
  `versions: currentJudgeVersions(config.judgeModel)`.
- `evals/online/report-cli.ts`: `const versions = currentJudgeVersions(config.judgeModel);` used
  for both RPC arguments and `formatOnlineReport`.
- Update tests that imported the removed names: `judges.unit.test.ts`,
  `score-reply.unit.test.ts` (`event()` uses `currentJudgeVersions("judge-model")`),
  `online-evals-smoke.unit.test.ts`, `online-evals.integration.test.ts` (use the model their
  config uses).

### 9. Fix 2 unit tests

- `tests/online-evals/judges.unit.test.ts`:
  - `judgeVersion("prompt", "model-a")` is stable, differs from `judgeVersion("prompt.", "model-a")`
    and from `judgeVersion("prompt", "model-b")`, and matches `/^[0-9a-f]{12}$/`.
  - `currentJudgeVersions("model-a")` differs from `currentJudgeVersions("model-b")` for both
    judges, and the two judges differ from each other.
- `tests/online-evals/score-reply.unit.test.ts`: an event whose `judge_version` is
  `currentJudgeVersions("old-model")[judge]` with `config.judgeModel = "judge-model"` is skipped
  as `stale_version` and calls no judge.

### 10. Fix 3 integration test

- Extend `tests/online-evals/online-evals.integration.test.ts` (same skip rules, fixture tenant,
  cleanup via `deleteFixture`) with a test using the service role `admin` client:
  - set the fixture tenant's consent on with `admin.rpc("set_eval_consent", ...)`, insert one
    `eval_candidate` for it (create the `unanswered_question` it references through the fixture's
    conversation and message, or reuse helpers already in the file);
  - `readExportCandidates(admin, { tenant })` returns it;
  - set consent off by updating `tenant.eval_consent` directly (bypassing the function, to prove
    the export filter on its own) and assert `readExportCandidates` returns nothing while the row
    still exists;
  - set consent on, then `set_eval_consent(..., false)` and assert the row is gone and the RPC
    reported 1 deleted.

### 11. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`:
  - "The two judges": the version is a hash of the prompt and the judge model
    (`currentJudgeVersions(model)`); changing `ONLINE_EVAL_JUDGE_MODEL` scores the replies again
    and the report counts only the current model's versions.
  - "Caps": a paid judge response that fails to parse still records its tokens and cost on the
    error `llm_call` row, so retries count toward the USD cap; `eval_budget_today` uses the
    partial index `llm_call_eval_judge_started_at_idx`.
  - "Consent and candidates": `eval:consent --off` calls `public.set_eval_consent`, which turns
    consent off and deletes all the tenant's candidates in one transaction; the export only
    returns candidates of tenants whose consent is on now.
  - "Tests": add `judge-call.unit.test.ts` and `supabase/tests/set_eval_consent.test.sql`.
- If `supabase/app_docs/plan-limits-cost-tracking.md` lists the `llm_call` indexes, add the new
  one there. No em-dashes anywhere.

### 12. Run the validation commands

- Run every command in `Validation Commands`, in order, and fix anything that fails without
  weakening a test, type, rule or policy.

No browser coverage: the change is confined to `apps/guest-communication-agent` (a webhook
service with no browser surface), its operator CLIs and `supabase/`; `apps/web` is untouched.

## Test Coverage

- Unit (`tests/online-evals/judge-call.unit.test.ts`): a judge whose model returns invalid JSON
  records an error row with non-null `costUsd` and tokens; fails today because the row gets
  `costUsd: null`.
- Unit (`tests/online-evals/judges.unit.test.ts`, `score-reply.unit.test.ts`): two judge models
  give two versions, and an event versioned for another model is skipped as stale; fails today
  because `judgeVersion` ignores the model.
- Integration (`tests/online-evals/online-evals.integration.test.ts`): the export skips
  candidates of a tenant whose consent is off, and `set_eval_consent(false)` deletes them; fails
  today because the export has no consent filter and the function does not exist.
- pgTAP (`supabase/tests/set_eval_consent.test.sql`): the function updates the flag and deletes
  only that tenant's candidates in one call, is service-role only, and the partial index exists;
  fails today because neither exists. This also covers fix 3 when the local stack is not running
  for the Vitest integration test.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: the version API change
  and the new `PaidCallError` argument compile everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: lint rules.
- `yarn prettier --check .`: formatting of code, SQL comments and docs.
- `yarn knip`: the removed `*_JUDGE_VERSION` exports and the new module leave no dead code.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: the new and updated unit tests
  (and the integration tests when the local stack runs); before the fix the new
  `judge-call.unit.test.ts` and version tests fail.
- `yarn turbo run build`: unfiltered, since `supabase/` changed too.
- `yarn supabase start`: local stack (idempotent).
- `yarn supabase db reset`: applies the new migration on the local database only.
- `yarn supabase test db`: all pgTAP files, including `set_eval_consent.test.sql`.
- `yarn turbo run test --filter=./apps/guest-communication-agent` again after the reset, so
  `online-evals.integration.test.ts` runs against the migrated local stack (it skips if the stack
  does not publish this checkout's signing key; see the workspace `AGENTS.md`).

## Notes

- No new dependency: `MockLanguageModelV3` comes from `ai/test`, part of the installed `ai`
  package (6.0.x).
- Changing the version hash also changes the default model's versions, so after deploy the
  sampler scores replies of the last 48 hours again once, and the report shows only scores made
  after the deploy. This is the intended consequence of fix 2; mention it in the PR description.
  Old `eval_score` rows stay and are simply not counted.
- `NoObjectGeneratedError` exposes `usage` but its typed `response` has no `body`, which is why
  the cost comes from `onFinish` and not from the error.
- The cost on a failed parse uses `openRouterCostUsd(body) ?? 0`, the same rule as the success
  path, so both kinds of row count the same way in `eval_budget_today`.
- Out of scope (tracked separately as known limits): soft budget caps, oldest-first sampling,
  judging against live unit facts, regex-only redaction.
- Commits: `fix(db): ...` for the migration and pgTAP test, `fix(guest-communication-agent): ...`
  for the app, no scope for the plan file.
