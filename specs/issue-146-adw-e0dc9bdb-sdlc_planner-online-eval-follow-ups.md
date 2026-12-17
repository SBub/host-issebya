# Chore: Online eval follow-ups: per-judge re-score check, log once per run, judge_version index, lighter consent lock

## Metadata

issue_number: `146`
adw_id: `e0dc9bdb`
issue_json: `{"number":146,"title":"Online eval follow-ups: per-judge re-score check, log once per run, judge_version index, lighter consent lock"}`

## Chore Description

Four small follow-ups from the code review of PR #144 (issue #126), all in the online evals of
`apps/guest-communication-agent` and their database (`supabase/`):

1. **Per-judge re-score check.** `hasScoresFor(versions)` in `src/online-evals/eval-db.ts:193-201`
   runs `eval_score ... .in("judge_version", Object.values(versions)).limit(1)`: true as soon as
   ANY judge has a score at ANY current version. When only the groundedness prompt changes, the
   escalation scores still match, so the sampler logs nothing while it re-judges 48 hours of
   groundedness. Replace it with a per-judge check (`judge = X and judge_version = versions[X]`
   for each judge in `JUDGES`) that returns the judges with no score at their current version, and
   name only those judges (with their versions) in the log line. Fix the fake in
   `tests/online-evals/fakes.ts` the same way, and add a test where only one judge's version
   changes.
2. **Log once per run.** The note is printed outside `step.run` (`src/online-evals/sampler.ts:42-48`),
   so every Inngest replay of the function prints it again. Log inside the `has-current-scores`
   step (a memoized step does not run again on replay) and return the result from it. Do the same
   for the sampler's two cap warnings by moving `planSample` and its warnings into a `plan` step.
3. **Index for the check.** Add `eval_score (judge, judge_version)` in a new migration, so the
   per-judge `limit 1` probe never scans all of `eval_score` when no row matches (the hourly
   "no match" case after a version change).
4. **Lighter lock in `public.set_eval_consent`.** It takes `FOR UPDATE` on the tenant row
   (`supabase/migrations/20261217124915_online_eval_consent_lock.sql:108`), which conflicts with
   the `FOR KEY SHARE` lock every FK insert referencing the tenant takes (messages, `llm_call`,
   ...), so those inserts wait for the length of a revoke. `FOR NO KEY UPDATE` still conflicts
   with the `FOR SHARE` that `private.eval_candidate_after_answer` takes (so the race in
   `eval_consent_concurrent.test.sql` still serializes) but not with `FOR KEY SHARE`. Redefine the
   function in a new migration; keep `eval_consent_concurrent.test.sql` green and extend it.

Rules from the issue: new migrations only (never edit an applied one), no em-dashes in any file,
no paid runs (never `yarn workspace guest-communication-agent eval`).

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md`, `.adw/project.md` - repo conventions, test commands, protected actions.
- `apps/guest-communication-agent/AGENTS.md` - workspace conventions (comments only for landmines,
  no narrative comments, integration test rules).
- `docs/conditional-docs.md` - index; the matching entry is
  `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` (changing the sampler,
  `eval_score`, `tenant.eval_consent`).
- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` - feature doc; its
  "re-judges the last 48 hours" paragraph (lines ~43-48) and cap/log section describe the log
  lines and indexes this chore changes.
- `apps/guest-communication-agent/src/online-evals/eval-db.ts` - `EvalScoreStore` interface
  (line ~144) and `hasScoresFor` (lines 193-201), the store's returned object (line 230).
- `apps/guest-communication-agent/src/online-evals/sampler.ts` - `runSampler`: the
  `has-current-scores` step, the info log, `planSample` and the cap warnings.
- `apps/guest-communication-agent/src/online-evals/sample.ts` - `planSample`, `JudgeVersions`
  (`Record<JudgeName, string>`); the plan's `events` and `stopped` must be JSON-serializable to
  pass through a step (they are: plain objects, strings, booleans).
- `apps/guest-communication-agent/src/online-evals/events.ts` - `JUDGES` and `JudgeName`.
- `apps/guest-communication-agent/tests/online-evals/fakes.ts` - `fakeScoreStore().hasScoresFor`
  fake (line ~65), same any-judge bug.
- `apps/guest-communication-agent/tests/online-evals/online-evals-smoke.unit.test.ts` - the whole
  path test with `runSampler`; asserts the info log once and no info on the second run.
- `apps/guest-communication-agent/tests/online-evals/score-reply.unit.test.ts` - line ~186 asserts
  the exact key list of `deps.scoreStore` (contains `hasScoresFor`).
- `apps/guest-communication-agent/tests/online-evals/online-evals.integration.test.ts` - line ~215
  calls `scoreStore.hasScoresFor(VERSIONS)` against the local stack.
- `apps/guest-communication-agent/tests/tenant-agent/memoizing-step.ts` - Inngest-like memoizing
  `step.run`; reusing one `memo` map across two `runSampler` calls simulates a replay.
- `supabase/migrations/20261216161407_online_evals.sql` - `eval_score` table and its indexes
  (lines ~60-69); naming pattern `eval_score_<cols>_idx`.
- `supabase/migrations/20261217124915_online_eval_consent_lock.sql` - current
  `public.set_eval_consent` (lines ~97-140) with its comment, revoke and grant; and the
  `FOR SHARE` read in `private.eval_candidate_after_answer`.
- `supabase/tests/eval_consent_concurrent.test.sql` - the dblink race test (plan(8)) to keep green
  and extend.
- `supabase/tests/set_eval_consent.test.sql` - has the index/definition style assertions
  (`has_index`, `matches` on `pg_indexes.indexdef`); add the function definition check here.
- `supabase/tests/eval_score.test.sql` - `eval_score` catalog assertions; add the new index here.

### New Files

- `supabase/migrations/<timestamp>_online_eval_judge_version_index_consent_lock.sql` - created
  with `yarn supabase migration new online_eval_judge_version_index_consent_lock` (the CLI picks
  the timestamp; it must sort after `20261217143203_busy_rows_single_source.sql`).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: judge index and lighter consent lock

- Run `yarn supabase migration new online_eval_judge_version_index_consent_lock`.
- Header comment (no em-dashes), e.g.:
  `-- Online eval follow-ups (issue #146, D10):` then
  `--   1. an index on eval_score (judge, judge_version) for the sampler's per-judge check of the current judge versions;`
  `--   2. public.set_eval_consent locks the tenant row FOR NO KEY UPDATE instead of FOR UPDATE, so inserts that reference the tenant (FOR KEY SHARE) do not wait for a revoke.`
- `create index eval_score_judge_judge_version_idx on public.eval_score (judge, judge_version);`
- `create or replace function public.set_eval_consent(p_tenant_id uuid, p_consent boolean)` with
  the body copied verbatim from `20261217124915_online_eval_consent_lock.sql`, except the lock line
  becomes `perform 1 from public.tenant t where t.id = p_tenant_id for no key update;` and its
  comment becomes a LANDMINE comment, e.g.:
  `-- LANDMINE: FOR NO KEY UPDATE conflicts with the FOR SHARE of private.eval_candidate_after_answer,`
  `-- so answers add no candidate between the count and the delete, but not with the FOR KEY SHARE`
  `-- of an insert referencing the tenant. FOR UPDATE would block those inserts for the whole revoke.`
- Re-state after the function, as the previous migration does: the `comment on function
public.set_eval_consent(uuid, boolean) is '...'` (same text, issue list extended with `#146`),
  `revoke all on function public.set_eval_consent(uuid, boolean) from public, anon, authenticated;`
  and `grant execute on function public.set_eval_consent(uuid, boolean) to service_role;`.
- Do NOT touch `20261217124915_online_eval_consent_lock.sql` or any other applied migration.
- Note: the `update public.tenant set eval_consent = ...` inside the function changes no key
  column, so it also takes only a `FOR NO KEY UPDATE` row lock; nothing else in the function needs
  to change.

### 2. pgTAP: index, definition and the non-blocking insert

- `supabase/tests/eval_score.test.sql`: bump `plan(23)` by 2 and add in the Catalog block
  `has_index('public', 'eval_score', 'eval_score_judge_judge_version_idx', ...)` and a `matches` on
  `pg_indexes.indexdef` for `\(judge, judge_version\)`.
- `supabase/tests/set_eval_consent.test.sql`: bump `plan(18)` by 2 and add
  `ok(pg_get_functiondef('public.set_eval_consent(uuid, boolean)'::regprocedure) ilike '%for no key update%', ...)`
  and `ok(... not ilike '%for update;%', ...)` (pattern as in `outbox.test.sql:322`).
- `supabase/tests/eval_consent_concurrent.test.sql`: add case "C. An insert referencing the
  tenant does not wait for a revoke", between A and B or after B (consent must be `true` at its
  start: after B consent is off, so run `update public.tenant set eval_consent = true` through
  `setup` first, as before B):
  - `holder`: `begin`, then `select deleted_candidates from public.set_eval_consent(<tenant c7>, false)`
    (holds the tenant row lock, uncommitted).
  - `racer`: `dblink_send_query` of an `insert into public.llm_call (tenant_id, run_id, purpose,
model, status, started_at, finished_at) values (<tenant c7>, 'eval-consent-race', 'eval_judge',
'judge-model', 'ok', now(), now()) returning '1'` (copy the column list from
    `eval_reply_candidates.test.sql:175`; `conversation_id` may be null).
  - Assert the racer did NOT wait: record `pg_temp.waited_for_lock(racer pid)` into `outcome`
    BEFORE committing the holder, and `is(..., 'false', 'an insert referencing the tenant does not wait for a revoke')`.
    `waited_for_lock` returns false only after about 10 s; to keep the test fast add a
    `pg_temp.finished(conn text)` helper looping on `extensions.dblink_is_busy(conn) = 0` (same
    200 x 0.05 s bound) and assert that instead: `is(pg_temp.finished('racer'), true, ...)` while
    the holder still holds the lock. Then `dblink_get_result` the racer (twice, as the file does),
    commit the holder, and `is` the racer result `'1'`.
  - Bump `plan(8)` by 2. Without the migration the racer blocks on the `FOR UPDATE` row lock, so
    the "finished while the revoke is open" assertion fails.
  - The fixture tenant's `llm_call` row is removed by the existing cleanup (`delete from
public.tenant` cascades to `llm_call`). Update the file's header comment to mention case C.
- Cases A and B must stay unchanged and green: they prove `FOR NO KEY UPDATE` still serializes
  with the trigger's `FOR SHARE`.

### 3. Store: per-judge check

- In `apps/guest-communication-agent/src/online-evals/eval-db.ts` replace
  `hasScoresFor(versions: JudgeVersions): Promise<boolean>` (interface and implementation) with
  `judgesWithoutScores(versions: JudgeVersions): Promise<JudgeName[]>`:
  - for each `judge` of `JUDGES` (import from `@/online-evals/events`, or the existing import
    path the file already uses for `JudgeName`), in parallel with `Promise.all`, query
    `.from("eval_score").select("id").eq("judge", judge).eq("judge_version", versions[judge]).limit(1)`,
    `failOn(error, "reading the eval scores of the current judge versions")`;
  - return the judges whose query returned no row, in `JUDGES` order.
- Update the returned object at the end of `createEvalScoreStore`.

### 4. Sampler: log inside steps

- In `src/online-evals/sampler.ts`:
  - `const newJudges = await step.run("has-current-scores", findNewJudges)` where `findNewJudges`
    is a named function declared just above the call (workspace AGENTS.md rule) that calls
    `deps.scoreStore.judgesWithoutScores(deps.versions)` and, when the list is non-empty, logs
    `[online-evals] no eval_score for the current judge versions (<judge>=<version>, ...): this run re-judges the last 48 hours of replies for these judges, within the caps`
    listing only the new judges, then returns the list. Keep the step id `has-current-scores`.
  - Move `planSample(...)` and the two `console.warn` cap warnings into
    `const plan = await step.run("plan", planAndWarn)` (named function above the call, closing over
    `candidates` and `budget`), returning the plan. Keep `step.sendEvent("send-eval-events", plan.events)`
    outside, unchanged. Check that the `step.run` return type still types `plan.events` for
    `sendEvent` (Inngest's `Jsonify` of the plan); if the jsonified type does not fit, return
    `{ events, stopped }` explicitly typed and cast nothing that weakens types.
  - Replace the header comment's "A reached cap is logged" sentence only if it becomes wrong; add
    one short landmine comment at the first log, e.g. `// Logs live inside the steps: a memoized step does not run again on an Inngest replay, so each line prints once per run.`
- `SamplerResult` stays the same.

### 5. Fake and tests

- `tests/online-evals/fakes.ts`: replace the `hasScoresFor` fake with
  `judgesWithoutScores: vi.fn(async (versions: JudgeVersions) => JUDGES.filter((judge) => ![...scores.values()].some((row) => row.judge === judge && row.judgeVersion === versions[judge])))`.
- `tests/online-evals/score-reply.unit.test.ts` (~line 189): replace `"hasScoresFor"` with
  `"judgesWithoutScores"` in the sorted key list (keep it sorted: it goes after `"isScored"`).
- `tests/online-evals/online-evals.integration.test.ts` (~line 215): after the groundedness insert
  assert `expect(await scoreStore.judgesWithoutScores(VERSIONS)).not.toContain("groundedness")`;
  after the escalation insert (below) add `expect(await scoreStore.judgesWithoutScores(VERSIONS)).toEqual([])`
  (both stable on a shared stack: the probe is global, and these versions now have rows). Keep
  the "global across tenants" comment accurate.
- `tests/online-evals/online-evals-smoke.unit.test.ts`:
  - Existing test: the first run's info assertion should now also check both judges are named
    (`expect.stringContaining("groundedness=")` and `"escalation="`).
  - New test "logs only the judge whose version changed": run a first sample with
    `currentJudgeVersions("judge-model")` (to fill scores), clear the `info` spy, then run a
    second sample whose `deps.versions` keeps `escalation` and replaces `groundedness` with
    `"groundedness-v2"` (extend `harness`/`sample` with an optional versions override). Assert
    `info` was called exactly once, its message contains `groundedness=groundedness-v2` and does
    not contain `escalation=`, and that the sent events are all `judge === "groundedness"`.
    This fails before the change (the old any-version check found escalation scores and logged
    nothing).
  - New test "replays log once": build one `memoizingStep(memo)` map, call `runSampler` twice with
    the same `memo` (an Inngest replay of one run; `sendEvent` mocked as in `sample()`), with a
    budget/candidates setup that triggers both the re-judge info and a tenant cap warning (e.g.
    the 5-reply tenant A with `tenantDailyCap: 3`). Assert `info` and `warn` were each called once
    in total and both calls returned the same `SamplerResult`. Fails before the change (logs ran
    outside steps on every execution). Add an optional `memo` parameter to `sample()` or write the
    call inline.
- Every new unit test stays offline (no `fetch`, no paid judge).

### 6. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`:
  - Rewrite the version-change paragraph: the sampler checks each judge separately; when a judge
    has no `eval_score` at its current version, the run re-judges the last 48 hours for that judge
    and logs `[online-evals] no eval_score for the current judge versions (<judge>=<version>, ...): this run re-judges the last 48 hours of replies for these judges, within the caps`
    naming only the new judges; the check uses the index `eval_score_judge_judge_version_idx`.
  - State that the sampler's log lines (the re-judge note and the two cap warnings) print once per
    run because they are written inside steps.
  - Where consent revoke locking is described, say `public.set_eval_consent` locks the tenant row
    `FOR NO KEY UPDATE`, which still serializes with a host answer (the trigger's `FOR SHARE`) but
    does not block inserts that reference the tenant. Add this chore's spec to the doc's spec links
    if the doc lists them (it does at line ~7).
- `docs/conditional-docs.md`: the existing entry already covers it; no new entry (no new doc).
- No em-dashes anywhere (`grep -rn $'\xe2\x80\x94'` on the changed files must print nothing).

### 7. Validation

- Run every command in `Validation Commands` below, in order, and fix anything that fails without
  weakening a test, a type or a lock.

## Test Coverage

- `apps/guest-communication-agent/tests/online-evals/online-evals-smoke.unit.test.ts` (Vitest unit),
  new "logs only the judge whose version changed": catches the any-judge check that stays silent
  when only one judge's version changes (issue item 1).
- Same file, new "replays log once": catches the re-judge note and cap warnings printing on every
  Inngest replay (item 2), via a shared `memoizingStep` memo.
- `apps/guest-communication-agent/tests/online-evals/online-evals.integration.test.ts` (Vitest
  integration, local Supabase): the real per-judge query returns no judge once both current
  versions have rows, and excludes groundedness after its insert.
- `supabase/tests/eval_score.test.sql` (pgTAP): the `eval_score (judge, judge_version)` index
  exists (item 3).
- `supabase/tests/set_eval_consent.test.sql` (pgTAP): the function definition locks
  `FOR NO KEY UPDATE`, not `FOR UPDATE` (item 4).
- `supabase/tests/eval_consent_concurrent.test.sql` (pgTAP, dblink), new case C: an `llm_call`
  insert for the tenant completes while a revoke is open; fails with the old `FOR UPDATE`. Cases
  A and B keep proving the revoke and an answer still serialize (item 4).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the renamed store method and the step-returned plan type-check.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint of the changed source and tests.
- `yarn prettier --check .` - formatting of TS, SQL-adjacent docs and the spec.
- `yarn knip` - no dead export left behind by the removed `hasScoresFor`.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unit tests (smoke, score-reply) and the integration test when the local stack runs.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace still builds.
- `yarn supabase start` - local Docker Supabase of this project only (idempotent).
- `yarn supabase db reset` - applies the new migration on the local database (local only, never `--linked`).
- `yarn supabase test db` - every pgTAP file, including the extended `eval_score`, `set_eval_consent` and `eval_consent_concurrent` tests.
- `grep -rn $'\xe2\x80\x94' supabase/migrations supabase/tests apps/guest-communication-agent/src/online-evals apps/guest-communication-agent/tests/online-evals apps/guest-communication-agent/app_docs specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md` - must print nothing (no em-dashes).

## Notes

- Never edit `20261217124915_online_eval_consent_lock.sql` or any applied migration; never run
  `supabase link`, `db push` or anything `--linked`. Never run the paid `eval` script or a dev server.
- Why `FOR NO KEY UPDATE` is enough: Postgres row lock conflicts are FOR KEY SHARE vs FOR UPDATE
  only; FOR SHARE conflicts with both FOR NO KEY UPDATE and FOR UPDATE. The answer trigger uses
  FOR SHARE, FK checks use FOR KEY SHARE.
- Inngest step results are JSON: `judgesWithoutScores` returns a string array and the plan holds
  plain objects, so both pass through `step.run` unchanged. Changing step ids (`plan` is new) only
  affects runs in flight at deploy time, which is acceptable for an hourly cron.
- Commit scopes: `db` for `supabase/`, `guest-communication-agent` for the app; one multi-workspace
  commit takes no scope.
