# Chore: M2.2 follow-ups: outbox reclaim limit, test isolation, concurrent claim test, production email guard

## Metadata

issue_number: `62`
adw_id: `bd75e05f`
issue_json: `{"number":62,"title":"M2.2 follow-ups: outbox reclaim limit, test isolation, concurrent claim test, production email guard","body":"Follow-ups from the review of #52 (M2.2 outbox, PR #57). None blocks M2. 1. A row that crashes the worker loops forever. 2. The outbox integration test touches rows that are not its own. 3. The concurrent claim guarantee is tested in CI. 4. Production must not fall back to SMTP silently. 5. Small items (lost lease warning in updateClaimed, app docs). Done when: all of the above, all tests, typecheck, lint, build pass, no applied migration edited, no em-dashes."}`

## Chore Description

Five follow-ups from the review of the M2.2 outbox (#52, PR #57). None changes the outbox design; each closes a gap.

1. **Reclaim limit.** `public.claim_outbox` (migration `20261215164115_outbox_notifications.sql`, section 6) reclaims `sending` rows whose lease (`locked_until`) expired, with no attempts limit. The worker only checks `attempts` after a failed send (`failureOutcome` in `src/outbox/backoff.ts`, `MAX_ATTEMPTS = 5`), so a row whose processing kills the worker every time is reclaimed every 5 minutes forever. A **new** migration replaces `claim_outbox` so that a due row that is `sending` with an expired lease and `attempts >= 5` is set to `failed` with `last_error = 'lease expired too often'` and `locked_until = null` (attempts unchanged) instead of being returned. Applied migrations are never edited.
2. **Integration test isolation.** `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` calls `claim_outbox(100)` against the shared local stack, so real due rows (from manual testing, or rows an escalation wrote) are left `sending` with extra attempts, and it hardcodes the seed tenant `5eed0000-...-000000000001`. It must create its own tenant and rows, claim only rows it can identify, and delete everything afterwards, leaving every other outbox row unchanged.
3. **Concurrent claim in CI.** The current "concurrent" integration test fires two RPCs with `Promise.all`, which does not guarantee overlap, and is skipped in CI anyway (CI's `check` job has no Supabase; only the `db` job runs `supabase test db`). Add a pgTAP test that really overlaps two claims with `dblink`: a second session holds an open claim transaction while the test session claims, and the two claimed sets are disjoint.
4. **Production email guard.** `src/outbox/providers.ts` defaults `EMAIL_PROVIDER` to `smtp`. With `NODE_ENV=production`, require `EMAIL_PROVIDER=resend` and `RESEND_API_KEY` (plus the `EMAIL_FROM` and `WEB_APP_URL` Resend already needs) and fail at startup (the Next.js `register()` hook in `src/instrumentation.ts`, which already fails loud in production for missing Axiom config) with a clear error. Unit test.
5. **Small items.** `updateClaimed` in `src/outbox/outbox-db.ts` logs a warning with the outbox id when it updates zero rows (a lost lease). App docs name the second duplicate path (a slow send that outlives its 5 minute lease is reclaimed and sent again; the Resend idempotency key covers it) and fix manual step 4 (stopping the worker and creating a question through escalation cannot work, since escalation itself runs on Inngest: insert the question with SQL instead).

Target workspaces: `supabase` (migration + pgTAP) and `apps/guest-communication-agent` (worker code, tests, docs).

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - ADW profile: commands, the local-only Supabase rules, "never edit an applied migration", no em-dashes.
- `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - repo and workspace rules (comments only for genuine landmines, no narrative comments).
- `docs/conditional-docs.md` - documentation index; its `apps/guest-communication-agent` section holds the `outbox-email-notifications.md` entry to extend.
- `docs/design/multi-tenant.md` - D4 (service role worker) and D6 (outbox) decisions the claim implements.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - the feature doc to update (Claim, Environment and providers, Remaining gap, Manual test, Tests).
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` - how a question is escalated (context for manual step 4).
- `supabase/app_docs/unanswered-question-inbox.md` - the `unanswered_question` table (columns needed for the SQL insert in manual step 4).
- `supabase/migrations/20261215164115_outbox_notifications.sql` - current `claim_outbox` (section 6), table, grants. Read only, never edit.
- `supabase/tests/outbox.test.sql` - existing claim tests (rows `...000c-00000000000N`, the `for update skip locked` assertion that must keep passing).
- `supabase/tests/00000-test-helpers.sql` - fixture ids (tenants A `...00000000000a`, B `...00000000000b`), helpers.
- `supabase/config.toml` - `project_id = "host-issebya"` (the db container is `supabase_db_host-issebya`, the dblink host).
- `.github/workflows/ci.yml` - `db` job runs `supabase test db`; `check` job runs `yarn turbo run test` without Supabase (integration tests skip there).
- `apps/guest-communication-agent/src/outbox/backoff.ts` - `MAX_ATTEMPTS = 5`, the number the SQL limit mirrors.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` - `updateClaimed` (lost-lease warning).
- `apps/guest-communication-agent/src/outbox/providers.ts` - `providerName`, `emailProviderFromEnv`, `webAppUrlFromEnv` (production guard).
- `apps/guest-communication-agent/src/outbox/outbox-worker.ts` - reads env per call (build must pass without env).
- `apps/guest-communication-agent/src/instrumentation.ts` - `register()`, the startup hook; already throws in production for missing Axiom config.
- `apps/guest-communication-agent/src/lib/supabase.ts` - `createAdminClient` (mocked in the new unit test).
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` - test to rewrite.
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - local-only service role access for the integration test.
- `apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts` - pattern for a test-owned tenant created with the service role and deleted afterwards (cascade deletes its outbox rows).
- `apps/guest-communication-agent/tests/outbox/providers.unit.test.ts` - extend with the production guard cases.
- `apps/guest-communication-agent/.env.example` - `EMAIL_PROVIDER` comment block (about line 187) to state the production requirement.
- `knip.json` - `tests/**/*.test.ts` are entries; a new exported helper must be used.

### New Files

- `supabase/migrations/<timestamp>_outbox_claim_lease_limit.sql` - created with `yarn supabase migration new outbox_claim_lease_limit` (timestamp after `20261215193307`); replaces `claim_outbox`.
- `supabase/tests/outbox_claim_lease_limit.test.sql` - pgTAP for item 1.
- `supabase/tests/outbox_claim_concurrent.test.sql` - pgTAP with `dblink` for item 3.
- `apps/guest-communication-agent/tests/outbox/outbox-db.unit.test.ts` - unit test of the lost-lease warning.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: `claim_outbox` fails exhausted expired leases

- Run `yarn supabase migration new outbox_claim_lease_limit`. Never edit `20261215164115_outbox_notifications.sql`.
- Header comment: issue #62, D6; one line stating the rule: a `sending` row whose lease expired with `attempts >= 5` (mirrors `MAX_ATTEMPTS` in `apps/guest-communication-agent/src/outbox/backoff.ts`) is marked `failed`, `last_error = 'lease expired too often'`, and is not returned.
- `create or replace function public.claim_outbox(batch_size integer default 20) returns setof public.outbox language sql volatile security invoker set search_path = ''` with one statement, so the batch ordering and `FOR UPDATE SKIP LOCKED` cover both the failing and the claiming:
  ```sql
  with due as (
    select o.id, (o.status = 'sending' and o.attempts >= 5) as exhausted
    from public.outbox o
    where (o.status = 'pending' and o.send_after <= now())
      or (o.status = 'sending' and o.locked_until < now())
    order by o.send_after, o.created_at
    limit least(greatest(claim_outbox.batch_size, 1), 100)
    for update skip locked
  ),
  updated as (
    update public.outbox o
      set status = case when due.exhausted then 'failed' else 'sending' end,
        locked_until = case when due.exhausted then null else now() + interval '5 minutes' end,
        attempts = case when due.exhausted then o.attempts else o.attempts + 1 end,
        last_error = case when due.exhausted then 'lease expired too often' else o.last_error end
      from due
      where o.id = due.id
      returning o.*
  )
  select u.* from updated u where u.status = 'sending';
  ```
  (Adjust the final select if Postgres needs explicit column order; it must return `setof public.outbox`.) Only expired `sending` rows can be exhausted: a `pending` row with `attempts >= 5` is not touched by this rule (the worker never leaves one; it fails at attempt 5).
- Restate `comment on function public.claim_outbox(integer)` to mention the limit, then `revoke all ... from public, anon, authenticated; grant execute ... to service_role;` (same as the original).

### 2. pgTAP: `supabase/tests/outbox_claim_lease_limit.test.sql`

- `begin; select plan(N); select tests.seed_two_tenants();` then insert rows of tenant A with fixed ids (for example `00000000-0000-0000-000d-00000000000N`, not used elsewhere), `send_after = now() - interval '10 minutes'`:
  1. `sending`, attempts 5, lease expired 1 second ago (exhausted).
  2. `sending`, attempts 7, lease expired (exhausted beyond the limit).
  3. `sending`, attempts 4, lease expired (one attempt left).
  4. `sending`, attempts 5, lease still valid (held by a live worker).
- As `service_role` (`select set_config('role', 'service_role', true)`), assert with `set_eq` on `claim_outbox(100)` filtered to these ids that only row 3 is returned; `reset role`.
- `results_eq`: rows 1 and 2 are `failed`, attempts unchanged (5, 7), `last_error = 'lease expired too often'`, `locked_until` null, `sent_at` null; row 3 is `sending`, attempts 5, `locked_until = now() + interval '5 minutes'`; row 4 unchanged (`sending`, attempts 5).
- A second `claim_outbox(100)` returns none of rows 1 to 4.
- Assert the function still contains `for update skip locked` and stays service-role only (`has_function_privilege('authenticated', 'public.claim_outbox(integer)', 'execute')` is false, `service_role` true).
- `select * from finish(); rollback;`
- Confirm `supabase/tests/outbox.test.sql` still passes unchanged (its expired-lease row has attempts 2).

### 3. pgTAP with `dblink`: `supabase/tests/outbox_claim_concurrent.test.sql`

- Landmine comment at the top: a second session cannot see the test transaction's uncommitted rows, so the fixture is committed through a `dblink` session and deleted at the end; dblink as a non-superuser needs a password connection, so it connects to the db container by name (`supabase_db_host-issebya`, from `project_id`) with the local-only default password `postgres` (the `127.0.0.1` trust rule is refused by dblink for non-superusers). Verified during planning: `host=supabase_db_host-issebya port=5432 dbname=postgres user=postgres password=postgres` connects from inside the db; the CI `db` job uses the same `project_id`, so the same container name.
- `begin; create extension if not exists dblink with schema extensions; select plan(N);`
- Connection `setup` (`extensions.dblink_connect('setup', <conn>)`), autocommitting via `extensions.dblink_exec`:
  - First delete any leftover of a previous aborted run: `delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c2'` (fixed test tenant id, not used by the fixture; cascade removes its outbox rows).
  - Insert tenant `...0000000000c2` (`name 'Concurrent claim test'`), then 6 outbox rows of that tenant, fixed ids (for example `00000000-0000-0000-000e-00000000000N`), `kind 'host_new_question'`, unique `dedupe_key 'concurrent-claim-test-N'`, `send_after` far in the past and increasing (`'2000-01-01'::timestamptz + N * interval '1 second'`), so they are the oldest due rows and `claim_outbox` takes them first.
- Connection `holder`: `dblink_exec('holder', 'begin')`, `dblink_exec('holder', 'set local role service_role')`, then capture its claim into a temp table: `create temp table held as select id from extensions.dblink('holder', 'select id from public.claim_outbox(3)') as t(id uuid);` The `holder` transaction stays open, so its 3 rows stay locked.
- Test session: `set local role service_role` (or `set_config('role', ...)`), `create temp table mine as select id from public.claim_outbox(100) where id in (<the 6 ids>)`, `reset role`.
- Assertions:
  - `held` has 3 rows, all among the 6 fixture ids (the oldest three).
  - `mine` has the other 3 fixture ids.
  - `is_empty('select id from held intersect select id from mine')`: the two claimed sets are disjoint.
  - `held` union `mine` equals the 6 fixture ids.
- Teardown, in order: `dblink_exec('holder', 'rollback')`, `dblink_disconnect('holder')`; `dblink_exec('setup', 'delete from public.tenant where id = ''...c2''')`, `dblink_disconnect('setup')`. Then `select * from finish(); rollback;` (rolls back the test session's claim and the extension).
- If `dblink_connect` fails in a given environment, do not weaken the test: report it.

### 4. Lost-lease warning in `updateClaimed` (`src/outbox/outbox-db.ts`)

- Pass `{ count: "exact" }` to `.update(values, { count: "exact" })`; after the error check, when `count === 0` call `console.warn(\`[outbox] ${what} updated no row, lease lost: outbox ${row.id}\`)`. Keep throwing on `error`. Update the comment above `updateClaimed` to say a lost lease is logged and otherwise ignored.

### 5. Unit test: `tests/outbox/outbox-db.unit.test.ts`

- `vi.mock("@/lib/supabase", ...)` so `createAdminClient()` returns a fake whose `from("outbox").update(values, opts).eq().eq().eq()` resolves to `{ error: null, count }`.
- Cases: `count: 0` → `markSent` (and one of `markFailed`/`markRetry`) resolves and `console.warn` is called once with a message containing the row id and `lease lost`; `count: 1` → no warning; `error: { message: "boom" }` → rejects with `[outbox] markSent failed: boom`. Assert `update` was called with `{ count: "exact" }` and the `eq` filters `id`, `status = 'sending'`, `attempts`.

### 6. Production email guard (`src/outbox/providers.ts`)

- In `providerName(env)`: when `env.NODE_ENV === "production"` and `EMAIL_PROVIDER` is not `resend` (unset included), throw `EMAIL_PROVIDER must be resend in production (got <value or "unset">)`. This also covers the per-call `emailProviderFromEnv` / `webAppUrlFromEnv`.
- Export `assertEmailEnv(env: Env = process.env): void`: when `env.NODE_ENV === "production"`, call `emailProviderFromEnv(env)` and `webAppUrlFromEnv(env)` (so a missing `RESEND_API_KEY`, `EMAIL_FROM` or `WEB_APP_URL` throws the existing `Missing environment variable: <NAME>`); otherwise do nothing. Never include a value of `RESEND_API_KEY` in an error.
- In `src/instrumentation.ts` `register()`, right after the `NEXT_RUNTIME !== "nodejs"` early return and the registered guard, `const { assertEmailEnv } = await import("@/outbox/providers"); assertEmailEnv();` with a short comment: production refuses to boot without Resend, like the Axiom check. `register()` runs at server start, not during `next build`, so the build still passes without env (as the Axiom throw already proves).
- `.env.example`: in the `EMAIL_PROVIDER` comment block, add that production (`NODE_ENV=production`, Vercel previews included) refuses to start unless `EMAIL_PROVIDER=resend` with `RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL`. No values.

### 7. Unit test: extend `tests/outbox/providers.unit.test.ts`

- New `describe("production email guard")`:
  - `assertEmailEnv({ NODE_ENV: "production" })` throws `/EMAIL_PROVIDER must be resend in production/`.
  - `{ NODE_ENV: "production", EMAIL_PROVIDER: "smtp" }` throws the same.
  - `{ NODE_ENV: "production", EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@b", WEB_APP_URL: "https://x" }` throws `Missing environment variable: RESEND_API_KEY`.
  - Full Resend config in production does not throw.
  - `{ NODE_ENV: "development" }` and `{}` do not throw (local SMTP stays the default).
  - `emailProviderFromEnv({ NODE_ENV: "production" })` throws (per-call guard).

### 8. Rewrite `tests/outbox/outbox.integration.test.ts`

- Keep the `localServiceStack()` skip. Remove `DEMO_TENANT_ID` and `CLAIM_BATCH = 100`. Update the header comment: the test owns its tenant and rows; it claims only its own rows because they are the oldest due rows (`send_after` in 2000) and each claim's `batch_size` equals the number of its own due rows; the overlap guarantee lives in `supabase/tests/outbox_claim_concurrent.test.sql`; it never calls a provider.
- `beforeAll`: insert a tenant with the service role client (`id: randomUUID()`, `name: "Outbox test <short id>"`), as in `fixture-tenant.ts` (no members needed). `afterAll`: delete the tenant (cascade deletes its outbox rows) and assert no outbox row with that `tenant_id` remains.
- `insertRows` uses the test tenant and `send_after` `2000-01-01T00:00:00Z` plus an index offset; `afterEach` deletes that test's rows by id so the next test's rows are again the only ancient ones.
- Snapshot guard: before each claim, read `id, status, attempts, locked_until, last_error` of the rows of **other** tenants that are due at most by the year 2001 (expected none) and assert the claim result contains only this test's ids; this proves the claim touched nothing else, since `claim_outbox` changes only rows inside its batch.
- Tests:
  1. "claims its own due rows": insert 3 pending rows, `claim_outbox(3)` returns exactly those 3, each `sending`, attempts 1.
  2. "claims a sending row again once its lease expired": `sending`, attempts 2, expired lease; `claim_outbox(1)` returns it with attempts 3.
  3. "fails a row whose lease expired too often": `sending`, attempts 5, expired lease; `claim_outbox(1)` returns nothing; the row reads back `failed`, `last_error = 'lease expired too often'`, attempts 5.
- Drop the `Promise.all` "concurrent" test (replaced by the pgTAP dblink test).
- Note in the header: the local `outbox-worker`, if running, could claim the ancient rows in the milliseconds between insert and claim; it only ever touches this test's rows (which are deleted), never others.

### 9. App docs and index

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`:
  - Add the new migration and issue #62 spec to the header list.
  - Claim: a `sending` row whose lease expired with `attempts >= 5` is set `failed` with `last_error = 'lease expired too often'` and not returned (a row that crashes the worker every time stops after 5 claims).
  - Retries and failure: add `lease expired too often` to the reasons a row is `failed`.
  - Attempts guard: a guarded update that matches no row logs `[outbox] <what> updated no row, lease lost: outbox <id>`.
  - Environment and providers: production (`NODE_ENV=production`) refuses to start (`register()` in `src/instrumentation.ts`) unless `EMAIL_PROVIDER=resend` with `RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL`; SMTP is the default only outside production.
  - Remaining gap: name both duplicate paths: (1) a crash after the provider accepted the email but before `sent`; (2) a slow send that outlives its 5 minute lease is reclaimed and sent again by the next run (the late worker's update then matches no row and logs the lost lease). Resend's `Idempotency-Key` (the outbox id) covers both within its 24 hour window.
  - Manual test step 4: stop the agent dev stack (the worker); create a question with SQL in Studio (insert a guest `message` into the demo conversation, then an `unanswered_question` row for it with `status 'open'`, using the columns in `supabase/app_docs/unanswered-question-inbox.md`); the trigger writes the `uq-notify-<id>` row; start the stack again; the email arrives once.
  - Tests: add `outbox_claim_lease_limit.test.sql`, `outbox_claim_concurrent.test.sql` (dblink, real overlap), `outbox-db.unit.test.ts`, and describe `outbox.integration.test.ts` as owning its tenant and rows.
- `docs/conditional-docs.md`: extend the existing `outbox-email-notifications.md` conditions (do not add a second entry) with "When changing the claim's lease or attempts limit, or the production email provider requirement".

### 10. Validation

- Run every command in `Validation Commands`. Check no em-dash in any changed file: `LC_ALL=C git grep -n $'\xe2\x80\x94' -- supabase specs docs apps/guest-communication-agent/app_docs apps/guest-communication-agent/src/outbox apps/guest-communication-agent/tests/outbox` returns nothing for the new or changed lines. Confirm `git diff --name-only origin/develop -- supabase/migrations` lists only the new migration.

## Test Coverage

- `supabase/tests/outbox_claim_lease_limit.test.sql` (pgTAP): an expired `sending` row with `attempts >= 5` becomes `failed` with `lease expired too often` and is not returned, while attempts 4 is still reclaimed. Fails today: the current `claim_outbox` returns the attempts 5 row with attempts 6.
- `supabase/tests/outbox_claim_concurrent.test.sql` (pgTAP, `dblink`): two claims that really overlap (one transaction held open) return disjoint sets, in CI's `db` job. Nothing covers a true overlap today; it would fail if `SKIP LOCKED` were dropped (the second claim would block, or return rows already claimed).
- `apps/guest-communication-agent/tests/outbox/providers.unit.test.ts` (Vitest unit): production without `EMAIL_PROVIDER=resend` or without `RESEND_API_KEY` throws. Fails today: production silently uses SMTP.
- `apps/guest-communication-agent/tests/outbox/outbox-db.unit.test.ts` (Vitest unit): a zero-row guarded update logs the lost lease with the outbox id. Fails today: nothing is logged.
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` (Vitest integration, local stack): claims through the service role RPC return only the test's own rows, including the new `failed` path; leaves no rows behind. Fails today on the lease-limit case and on the isolation (it claims other rows and uses the seed tenant).
- Docs and `.env.example`: no test needed, documentation only.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types of the provider guard, `updateClaimed` change and tests.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - ESLint (security, no-secrets) on changed code and tests.
- `yarn prettier --check .` - formatting of every changed file, the plan and docs included.
- `yarn knip` - `assertEmailEnv` is used (instrumentation) and nothing else became dead.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unit tests, and the integration test against the local stack (run after the database steps below so the new `claim_outbox` is applied).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - `next build` still passes without email env (the guard runs only in `register()`).
- `yarn supabase start` - local stack (idempotent, local Docker only).
- `yarn supabase db reset` - rebuild the local database with the new migration (local only).
- `yarn supabase test db` - every pgTAP file, including `outbox.test.sql` unchanged and the two new files.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - rerun after the reset so the integration test runs against the new migration and is not skipped.

## Notes

- Never run `supabase link`, `db push`, anything `--linked` or `--db-url`; never start the `guest-communication-agent` dev server (the integration test needs only Supabase). Never edit `20261215164115_outbox_notifications.sql`.
- The `5` in the SQL duplicates `MAX_ATTEMPTS` in `backoff.ts`; keep both comments pointing at each other so a change to one is not missed.
- The `dblink` password `postgres` is the well-known local default of the Supabase CLI Docker database, not a secret, and the connection only reaches this project's local container. If the CLI ever changes the default password or container naming, the concurrent test fails loudly at `dblink_connect`.
- Vercel preview deployments also run with `NODE_ENV=production`, so they need the Resend env too; this is intended (no silent SMTP anywhere outside local).
- Commits: `db` scope for the migration and pgTAP, `guest-communication-agent` scope for the worker, tests and its app doc; no scope for `specs/` or `docs/`.
- E2E: none. This is a backend and test change; no user-visible flow changes and no browser review is needed.
