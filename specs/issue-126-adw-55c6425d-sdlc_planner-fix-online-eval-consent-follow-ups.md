# Bug: online eval consent revoke race, consent off without the function, judge version re-score note, guest-limit phrases

## Metadata

issue_number: `126`
adw_id: `55c6425d`
issue_json: `{"number":126,"title":"Follow-ups from #106 and #113: consent revoke race, consent off without the function, judge version re-score note, guest-limit phrases"}`

## Bug Description

Four small follow-ups from the reviews of PR #121 (issue #106) and PR #124 (issue #113):

1. **Consent revoke race.** `private.eval_candidate_after_answer()` (`supabase/migrations/20261216161407_online_evals.sql`, lines 194-196) reads `tenant.eval_consent` with a plain `select`. A host answer committing at the same time as `public.set_eval_consent(tenant, false)` (`supabase/migrations/20261216235903_online_eval_follow_ups.sql`) can read consent as `true` from its snapshot, and its candidate becomes visible only after the revoke's `delete` ran. Expected: after a revoke commits, the tenant has no `eval_candidate` rows. Actual: one can survive; it is hidden from the export while consent is off, but comes back when consent is turned on again.
2. **Consent off without the function.** A plain service-role `update public.tenant set eval_consent = false` keeps every candidate. Expected: every path that turns consent off deletes the tenant's candidates, like `set_eval_consent`.
3. **Judge version re-score is undocumented.** Every `judge_version` changed in #106, so the first sampler run re-judges the last 48 hours of replies (within the caps). Nothing says so: neither `app_docs/tenant-agent-online-evals.md` nor the sampler log.
4. **`availability-too-many-guests` phrases are plain substrings.** In `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts:71-82`, correct replies such as "the room sleeps 2", "for 2 adults" or "maximum occupancy is 2" fail `must_include_any`, and the needle "up to 2" also matches "up to 20:00", so a wrong reply can pass.

## Problem Statement

- The answer trigger and the revoke do not serialize on the tenant row, so a candidate can be inserted by a transaction whose consent check predates a committed revoke.
- Candidate deletion on revoke lives only inside `set_eval_consent`, not on the data itself.
- The re-score after a judge version change is invisible to the operator.
- The eval needle matcher treats a needle like "up to 2" as a plain substring (only a pure-number needle gets whole-number matching), and the phrase list misses common correct phrasings.

## Solution Statement

1. New migration: `private.eval_candidate_after_answer()` reads the consent with `select ... from public.tenant ... for share`. `FOR SHARE` conflicts with the `FOR NO KEY UPDATE` row lock that the `update public.tenant` in `set_eval_consent` (and any plain update) takes, so the two serialize either way:
   - revoke first: the trigger waits for the revoke to commit, then (READ COMMITTED re-reads a locked row) sees `false` and stores nothing;
   - answer first: the revoke's `update` waits for the answer to commit, then its `delete` (a new statement, new snapshot) sees and deletes the candidate.
2. Same migration: an `AFTER UPDATE OF eval_consent` row trigger on `public.tenant`, `when (old.eval_consent and not new.eval_consent)`, deletes that tenant's `eval_candidate` rows (`security definer`, `set search_path = ''`, owned by the migration role). `public.set_eval_consent` is replaced (`create or replace`, same signature, same grants) so it still reports `deleted_candidates` correctly although the trigger now deletes inside its `update`: it locks the tenant row first (`select ... for update`), counts the tenant's candidates when `p_consent` is false, runs the `update` (the trigger deletes), then keeps a plain `delete` for leftovers (consent already off) and returns the pre-count. With the row locked no answer trigger can insert between the count and the delete, so the count is exact.
3. Docs plus one log line: add a paragraph under the judge version in `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`; add `hasScoresFor(versions)` to `EvalScoreStore` (one `eval_score` read, `limit 1`, for the current `(judge, judge_version)` pairs) and have `runSampler` log one `console.info` line when it returns false.
4. Make `containsNeedle` in `evals/tenant-agent/scoring.ts` treat a digit at either edge of any needle as a whole number (reusing `isWholeNumberAt` for that edge), so "up to 2" no longer matches "up to 20:00" and "2 guests" no longer matches "12 guests". Add the phrasings "sleeps 2", "2 adults", "two adults", "occupancy is 2", "occupancy of 2" to the case's `mustIncludeAny`. This keeps `mustIncludeAny` a `string[]` (no new `CheckName`, no report or baseline schema change).

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset`.
2. Race (item 1), with two `psql` sessions on the local database: tenant with `eval_consent = true`, an open `unanswered_question` whose guest message has a host reply. Session A: `begin; select * from public.set_eval_consent('<tenant>', false);` (keep open). Session B: `update public.unanswered_question set status = 'answered' where id = '<q>';` returns at once (no wait) and inserts a candidate. Commit A. `select count(*) from public.eval_candidate where tenant_id = '<tenant>'` returns 1 with consent false.
3. Item 2: with a candidate present, `update public.tenant set eval_consent = false where id = '<tenant>';` then the same count returns 1.
4. Item 4: in `tests/evals/tenant-agent-suite.unit.test.ts`, `scoreRun(caseById("availability-too-many-guests"), { reply: "The room sleeps 2, so I cannot quote 4 guests." ... })` gives `must_include_any: false`; a reply "Check-in is up to 20:00, how many guests?" gives `true`.

## Root Cause Analysis

- Item 1: under READ COMMITTED, the trigger's consent `select` uses the statement snapshot and takes no lock; the revoke's `update` takes a row lock that a plain read ignores, and the revoke's `delete` cannot see the answer's uncommitted insert. The FK from `eval_candidate` to `tenant` only takes `FOR KEY SHARE`, which does not conflict with a non-key `update`. Nothing orders the two transactions.
- Item 2: the deletion is procedural (inside `set_eval_consent`), not a data rule on `tenant`.
- Item 3: the re-score is by design (UNIQUE `message_id, judge, judge_version`; candidates are replies without a score for the current version), only undocumented and silent.
- Item 4: `containsNeedle` applies whole-number matching only to pure-number needles; a mixed needle falls back to `includes`, and the list was written for a few phrasings only.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md` - conventions, commands, Protected rules (new migrations only, local Supabase only, no em-dashes).
- `docs/design/multi-tenant.md` - D10 (online evals, consent, candidates).
- `docs/conditional-docs.md` - index; the `tenant-agent-online-evals.md` and `tenant-agent-offline-evals.md` entries match this task.
- `apps/guest-communication-agent/AGENTS.md` - workspace conventions (comments only for landmines).
- `supabase/migrations/20261216161407_online_evals.sql` - `private.eval_candidate_after_answer()` and its trigger (lines 183-250); copy its body exactly, changing only the consent read. Do not edit this file.
- `supabase/migrations/20261216235903_online_eval_follow_ups.sql` - current `public.set_eval_consent`; copy signature, comment, `revoke`/`grant`. Do not edit this file.
- `supabase/tests/set_eval_consent.test.sql` - existing revoke tests (expects `deleted_candidates` 1 then 0); must keep passing; extend for item 2.
- `supabase/tests/eval_candidate.test.sql` - fixture shapes for an answered question with consent (tenant, conversation, guest and host messages, question).
- `supabase/tests/price_period_concurrent.test.sql` - the dblink pattern (connection string from `DBLINK_*`, `setup`/`holder`/`racer` sessions, `wait_for_lock`, committed fixture deleted at start and end) to model the new concurrent test on.
- `supabase/seed.sql` and the `tests.seed_two_tenants()` helper - required columns of the fixture rows.
- `apps/guest-communication-agent/src/online-evals/sampler.ts` - `runSampler`, gets the log line.
- `apps/guest-communication-agent/src/online-evals/eval-db.ts` - `EvalScoreStore` / `createEvalScoreStore`, gets `hasScoresFor`.
- `apps/guest-communication-agent/src/online-evals/sample.ts` - `JudgeVersions` type.
- `apps/guest-communication-agent/tests/online-evals/fakes.ts` - `fakeScoreStore`, needs `hasScoresFor`.
- `apps/guest-communication-agent/tests/online-evals/online-evals-smoke.unit.test.ts` - sampler test harness to extend for the log line.
- `apps/guest-communication-agent/tests/online-evals/online-evals.integration.test.ts` - optionally covers `hasScoresFor` against the local stack.
- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` - judge version section (line ~36) and consent section (line ~95), plus the tests list (line ~151).
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - documents the needle matching rule; update the sentence about pure-number needles.
- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts` - `containsNeedle`, `isWholeNumberAt`.
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts` - `availability-too-many-guests` (lines 58-83).
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` - needle tests (lines ~650-705).

### New Files

- `supabase/migrations/<timestamp>_online_eval_consent_lock.sql` - created with `yarn supabase migration new online_eval_consent_lock`.
- `supabase/tests/eval_consent_concurrent.test.sql` - pgTAP with dblink, both race orders.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing database tests first

- Create `supabase/tests/eval_consent_concurrent.test.sql` modelled on `price_period_concurrent.test.sql` (same `\getenv` header, LANDMINE comment, `create extension if not exists dblink with schema extensions`, `setup`/`holder`/`racer` connections). Use a dedicated tenant id (for example `00000000-0000-0000-0000-0000000000c7`), deleted at the start and the end via `setup`. Commit through `setup` a fixture: tenant with `eval_consent = true`, property, unit, conversation on the unit, a guest message, a host message with `reply_to_message_id` = the guest message, and two `open` `unanswered_question` rows on that guest message (one per scenario; or reset consent and the fixture between scenarios). Copy the required columns from `eval_candidate.test.sql` and `seed.sql`.
- Replace `wait_for_lock` by a version that returns `boolean` (false after about 10 s instead of raising), so the unfixed code fails an assertion instead of erroring.
- Scenario A, revoke first: `holder` runs `begin` then `select * from public.set_eval_consent('<tenant>', false)`; `racer` (`dblink_send_query`) runs `update public.unanswered_question set status = 'answered' where id = '<q1>'`; assert the racer waited on a lock; `holder` commits; collect the racer's result; assert (through `setup`) the tenant has zero `eval_candidate` rows and consent is false.
- Reset: through `setup`, set `eval_consent = true` again (use plain `update`; there are no candidates yet).
- Scenario B, answer first: `holder` runs `begin` then the `update ... status = 'answered'` of `<q2>` (the trigger inserts a candidate); `racer` sends `select deleted_candidates from public.set_eval_consent('<tenant>', false)`; assert the racer waited on a lock; `holder` commits; assert the racer returned `1` and the tenant has zero candidates.
- Extend `supabase/tests/set_eval_consent.test.sql` (bump `plan(n)`): a plain `update public.tenant set eval_consent = false` on a tenant with a candidate deletes it and leaves the other tenant's candidate; a plain update from false to false, from false to true, and an update of another column (`name`) delete nothing; `set_eval_consent(..., false)` still reports `deleted_candidates = 1` with the new trigger in place; and `has_trigger('public', 'tenant', '<trigger name>')`.
- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` and confirm the new assertions fail on the unfixed schema.

### 2. Add the migration

- `yarn supabase migration new online_eval_consent_lock`. Header comment listing the two fixes (issue #126, D10). No em-dashes.
- `create or replace function private.eval_candidate_after_answer()`: identical body except the consent read becomes
  `select t.eval_consent into v_consent from public.tenant t where t.id = new.tenant_id for share;` then `if not coalesce(v_consent, false) then return null; end if;` (declare `v_consent boolean`). Keep `security definer`, `set search_path = ''`, and `revoke all ... from public`. A one-line LANDMINE comment: the `for share` serializes with a consent revoke on the same tenant row.
- `create function private.eval_candidate_delete_on_consent_off() returns trigger language plpgsql security definer set search_path = ''`: `delete from public.eval_candidate c where c.tenant_id = new.id; return null;`. `revoke all on function ... from public`.
- `create trigger tenant_eval_consent_off after update of eval_consent on public.tenant for each row when (old.eval_consent and not new.eval_consent) execute function private.eval_candidate_delete_on_consent_off();`
- `create or replace function public.set_eval_consent(p_tenant_id uuid, p_consent boolean)` with the same return table: `perform 1 from public.tenant t where t.id = p_tenant_id for update; if not found then return; end if;` then, when `not p_consent`, `select count(*)::integer into v_deleted from public.eval_candidate c where c.tenant_id = p_tenant_id;`; then the `update ... returning` as before; then, when `not p_consent`, the plain `delete` (leftovers while consent was already off; not counted again). Re-issue the `comment on function` (mention the trigger) and the `revoke`/`grant` lines exactly as before.
- Never edit an existing migration.

### 3. Sampler log line and store method

- `eval-db.ts`: add `hasScoresFor(versions: JudgeVersions): Promise<boolean>` to `EvalScoreStore` and `createEvalScoreStore`: one service-role read of `eval_score` selecting `id` with `.or()` over the `(judge, judge_version)` pairs of `versions` (or one `.in("judge_version", Object.values(versions))`, since a version hash already encodes its judge prompt), `.limit(1)`, `failOn(error, ...)`, return `data.length > 0`. Ids only, as the store's comment requires.
- `sampler.ts`: before `find-candidates`, `const hasScores = await step.run("has-current-scores", () => deps.scoreStore.hasScoresFor(deps.versions));` and when false, `console.info("[online-evals] no eval_score for the current judge versions (<judge>=<version>, ...): this run re-judges the last 48 hours of replies, within the caps")`. Ids and version hashes only.
- `tests/online-evals/fakes.ts`: implement `hasScoresFor` from the `scores` map (any row whose `judge`/`judgeVersion` match `versions`).
- `tests/online-evals/online-evals-smoke.unit.test.ts`: spy on `console.info`; assert the first `sample()` logs exactly one line containing "re-judges", and a second `sample()` after scoring logs none.
- Optional: in `online-evals.integration.test.ts`, assert `hasScoresFor` is false before an inserted score and true after, if the test already seeds an `eval_score`.

### 4. Document the re-score and the consent trigger

- `app_docs/tenant-agent-online-evals.md`, under the judge version paragraph: a version change (prompt edit, judge model change; every version changed with #106) makes the next sampler run re-judge every reply of the last 48 hours that is in the sample, within the tenant and USD caps, once; the sampler logs `[online-evals] no eval_score for the current judge versions ...` when that happens.
- Same doc, consent section: turning consent off by any path (the function or a plain update) deletes the tenant's candidates through the `tenant_eval_consent_off` trigger, and an answer that races a revoke serializes on the tenant row. Add `eval_consent_concurrent.test.sql` to the tests list.
- `docs/conditional-docs.md`: no new doc, so no new entry; adjust the existing entry's conditions only if they no longer fit.

### 5. Fix the guest-limit needles

- `evals/tenant-agent/scoring.ts`, `containsNeedle`: for a needle that is not a pure number, iterate over `text.indexOf(wanted, ...)` matches and accept a match only if, when the needle starts with a digit, the start edge passes the leading-edge part of `isWholeNumberAt`, and when it ends with a digit, the end edge passes the trailing-edge part (split `isWholeNumberAt` into two edge helpers or call it with the digit run's bounds). A needle with no digit at its edges stays a plain substring. Update the comment above `containsNeedle` to state the rule once.
- `evals/tenant-agent/cases/availability.ts`: add `"sleeps 2"`, `"2 adults"`, `"two adults"`, `"occupancy is 2"`, `"occupancy of 2"` to `mustIncludeAny`; keep `mustNotInclude: ["195"]`.
- `tests/evals/tenant-agent-suite.unit.test.ts`, in "needs the 2-guest maximum ...": assert `must_include_any` is true for "The room sleeps 2, so I cannot quote 4 guests.", "I can only host it for 2 adults.", "The maximum occupancy is 2." and false for "Check-in is possible up to 20:00, could you tell me the dates again?". In "matches a pure-number needle only as a whole number" (or a new `it`): a needle "2 guests" does not match "12 guests"; "up to 6" matches "up to 6 guests" and not "up to 60"; a needle without edge digits ("15:00" style needles keep working: "at 15:00." still matches).
- Grep the other cases for needles with a digit at an edge (`grep -nE '"[0-9]|[0-9]"' evals/tenant-agent/cases/*.ts`) and confirm none relied on substring matching inside a longer number.

### 6. Run the validation commands

- Run every command in `Validation Commands`; all must pass.

## Test Coverage

- `supabase/tests/eval_consent_concurrent.test.sql` (pgTAP with dblink): both race orders end with zero candidates and the second session waits on the tenant row; fails against the unfixed trigger (no lock wait, a candidate survives).
- `supabase/tests/set_eval_consent.test.sql` (pgTAP): a plain `update ... eval_consent = false` deletes only that tenant's candidates and `set_eval_consent` still reports the count; fails without the new trigger.
- `tests/online-evals/online-evals-smoke.unit.test.ts` (Vitest unit): the sampler logs the re-score line exactly once, on the first run with no current-version scores; fails without the log.
- `tests/evals/tenant-agent-suite.unit.test.ts` (Vitest unit): the three correct phrasings pass and "up to 20:00" no longer satisfies the case; fails against the current substring list.
- The doc change in item 3 needs no test of its own (documentation).
- No browser coverage: `guest-communication-agent` and `supabase` have no browser surface ADW may start, and the profile has no E2E.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types of the new store method and fakes.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint.
- `yarn prettier --check .` - formatting (specs, docs, SQL-adjacent TS).
- `yarn knip` - no unused export from the split edge helpers or the store.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the sampler and needle unit tests (and the integration tests when the local stack runs).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - build.
- `yarn turbo run build` - unfiltered build, since `supabase/` changed.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration on the local database only.
- `yarn supabase test db` - all pgTAP, including `eval_consent_concurrent.test.sql`, `set_eval_consent.test.sql` and `eval_candidate.test.sql`. Run once before step 2 to see the new tests fail, and again at the end to see them pass.
- `grep -rnP '\x{2014}' supabase/migrations supabase/tests apps/guest-communication-agent/app_docs apps/guest-communication-agent/src apps/guest-communication-agent/evals specs/issue-126-*` - no em-dashes (must print nothing).

## Notes

- Commits: `fix(db): ...` for the migration and pgTAP, `fix(guest-communication-agent): ...` for the sampler, needles and docs, no scope for the spec.
- Deadlock check: the answer transaction (`public.answer_unanswered_question`) must not update `public.tenant` after the trigger's `for share`, or a concurrent revoke could deadlock with the lock upgrade. Today the trigger runs last and the answer path does not update `tenant`; keep it that way.
- `for share` inside a `security definer` function owned by the migration role needs no extra grant.
- The needle change can only make `availability-too-many-guests` pass more often (new phrasings) and other cases with edge-digit needles stricter; the `eval` suite costs money and is not run here. A later baseline regeneration (as in #129) can pick it up.
- No new dependency.
