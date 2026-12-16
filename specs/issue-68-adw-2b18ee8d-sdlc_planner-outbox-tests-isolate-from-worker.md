# Chore: M2.2 nits: outbox tests immune to the running worker, preview env docs

## Metadata

issue_number: `68`
adw_id: `2b18ee8d`
issue_json: `{"number":68,"title":"M2.2 nits: outbox tests immune to the running worker, preview env docs"}`

## Chore Description

Three review nits from #62 (PR #67):

1. `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` claims through the
   worker's own `claim_outbox(batch_size)`. Its header comment (lines 11-12) says a running local
   outbox worker "would touch only this test's rows", which is wrong: if the worker claims the
   test's ancient rows between insert and the test's claim, the test's `claim(3)` takes the next
   oldest real due rows and marks them `sending`. The test must be immune, and the comment fixed.
2. `supabase/tests/outbox_claim_concurrent.test.sql` commits its fixture through a dblink session
   (lines 16 and 42 connect). A local worker that is up can claim those committed rows and the test
   fails. It must use the same isolation as point 1.
3. Docs: a Vercel preview runs with `NODE_ENV=production`, so `EMAIL_PROVIDER=resend`,
   `RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL` must be set in the Vercel Preview environment,
   or the preview fails at startup (same as the Axiom check).

### Design (read before implementing)

A tenant filter alone (`only_tenant uuid default null`, as the issue suggests) stops the test from
ever touching another tenant's rows, but it does not stop the worker from taking the test's own
rows: the worker's unfiltered claim still sees them, the test then claims fewer rows than expected
and fails. "Cannot see or lose rows to the worker" needs both halves:

- `only_tenant uuid default null`: when set, the claim considers only that tenant's rows. The test
  can never claim, fail or re-lease another tenant's row.
- `as_of timestamptz default null`: the claim's clock (`coalesce(as_of, now())`) for "due"
  (`send_after <= clock`), "lease expired" (`locked_until < clock`) and the new lease
  (`clock + 5 minutes`). The tests put their rows in the far future (`send_after` and expired
  `locked_until` in 2999) and claim with `as_of` in 2999. The worker (clock `now()`) never sees them
  as due, so it cannot take them, and rows claimed by the tests get a lease in 2999, so the worker
  never reclaims them before teardown either.
- `as_of` without `only_tenant` raises `22023` (invalid_parameter_value), so a virtual clock can
  never sweep every tenant's rows early.
- The worker keeps calling `rpc("claim_outbox", { batch_size })`; both new params default to null,
  so its behaviour is unchanged. Service role only, as before.

Both params are additions to the one `claim_outbox` function (no second copy of the claim SQL that
could drift). Because a new signature `(integer, uuid, timestamptz)` alongside the old
`(integer)` would make `claim_outbox(20)` ambiguous, the new migration drops `claim_outbox(integer)`
and creates the three-argument function. `20261215201023_outbox_claim_lease_limit.sql` and
`20261215164115_outbox_notifications.sql` are applied migrations and are not edited.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - profile: commands, Protected rules (never edit an applied migration, no
  em-dashes, local Supabase only).
- `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - conventions; comments only for real
  landmines, no narrative/changelog comments.
- `docs/conditional-docs.md` - the `outbox-email-notifications.md` entry matches ("When changing
  ... `claim_outbox`", "the production email provider requirement").
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - feature doc: `## Claim`
  documents the signature, `## Tests` describes the integration test, `## Environment and
providers` the production guard. Update all three.
- `docs/design/multi-tenant.md` - D4 (service role for cross-tenant system jobs) and D6 (outbox);
  the reviewer checks DB work against it.
- `supabase/migrations/20261215201023_outbox_claim_lease_limit.sql` - current `claim_outbox` body
  (lease limit). Copy its logic into the new migration; do not edit it.
- `supabase/migrations/20261215164115_outbox_notifications.sql` - original `claim_outbox`, grants.
  Read only.
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` - point 1.
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - its local service role
  helper. Unchanged.
- `supabase/tests/outbox_claim_concurrent.test.sql` - point 2.
- `supabase/tests/outbox_claim_lease_limit.test.sql` - references
  `'public.claim_outbox(integer)'` in `pg_get_functiondef` and two `has_function_privilege` checks
  (lines 68, 73, 77); must move to the new signature.
- `supabase/tests/outbox.test.sql` - references `'public.claim_outbox(integer)'::regprocedure`
  (line 321); must move to the new signature. Its positional calls `claim_outbox(2)`, `(10)`, `(0)`
  keep working through the defaults.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` - `claimOutbox` calls
  `rpc("claim_outbox", { batch_size })`; must stay unchanged and still resolve.
- `apps/guest-communication-agent/src/outbox/providers.ts` and `src/instrumentation.ts` -
  `assertEmailEnv` and the Axiom production checks the docs describe. Read only.
- `apps/guest-communication-agent/README.md` (`## Setup and running`),
  `apps/guest-communication-agent/ENGINEERING.md` (`### Production vs. development` in section 8),
  `apps/guest-communication-agent/.env.example` (outbox block, lines 186-201) - the deploy docs for
  point 3. There is no separate deploy document; these are where deploy env facts live.

### New Files

- `supabase/migrations/<timestamp>_outbox_claim_test_scope.sql` - created with
  `yarn supabase migration new outbox_claim_test_scope`.
- `supabase/tests/outbox_claim_test_scope.test.sql` - pgTAP for the two new params.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: `claim_outbox(batch_size, only_tenant, as_of)`

- Run `yarn supabase migration new outbox_claim_test_scope`.
- Header comment: what it does (issue #68, D6): adds `only_tenant` and `as_of`, test-only scoping
  so the outbox tests never share rows with a running worker; the worker passes neither. State the
  landmine that the old `claim_outbox(integer)` is dropped because an overload with defaults would
  make `claim_outbox(n)` ambiguous.
- `drop function public.claim_outbox(integer);`
- `create function public.claim_outbox(batch_size integer default 20, only_tenant uuid default null, as_of timestamptz default null) returns setof public.outbox`,
  `language plpgsql volatile security invoker set search_path = ''`:
  - If `as_of is not null and only_tenant is null`: `raise exception 'claim_outbox: as_of needs only_tenant' using errcode = '22023';`
  - `return query` the same CTE as `20261215201023_outbox_claim_lease_limit.sql`, with
    `clock := coalesce(as_of, now())` (a declared variable) replacing every `now()`:
    `send_after <= clock`, `locked_until < clock`, new lease `clock + interval '5 minutes'`; plus
    `and (claim_outbox.only_tenant is null or o.tenant_id = claim_outbox.only_tenant)` in the `due`
    CTE's `where` (wrap the existing `or` in parentheses). Keep `order by o.send_after, o.created_at`,
    `limit least(greatest(batch_size, 1), 100)`, `for update skip locked`, the exhausted
    (`attempts >= 5`) branch and `where u.status = 'sending'` exactly as they are. Qualify parameter
    names with the function name (`claim_outbox.batch_size`) and table columns with aliases so
    plpgsql does not hit an ambiguous column/variable reference.
- `comment on function public.claim_outbox(integer, uuid, timestamptz)`: the existing comment plus
  "only_tenant and as_of are for tests: only that tenant's rows, judged at as_of (as_of requires
  only_tenant). The worker passes neither."
- `revoke all on function public.claim_outbox(integer, uuid, timestamptz) from public, anon, authenticated;`
  `grant execute on function public.claim_outbox(integer, uuid, timestamptz) to service_role;`
- No em-dashes.

### 2. Move existing pgTAP references to the new signature

- `supabase/tests/outbox.test.sql` line 321: `'public.claim_outbox(integer, uuid, timestamptz)'::regprocedure`.
- `supabase/tests/outbox_claim_lease_limit.test.sql` lines 68, 73, 77: same signature string.
- Do not change any assertion's expectation; the default-arg calls keep their meaning.

### 3. New pgTAP test `supabase/tests/outbox_claim_test_scope.test.sql`

Model on `outbox_claim_lease_limit.test.sql` (`begin; select plan(n); select tests.seed_two_tenants(); ... finish(); rollback;`,
ids under a new prefix such as `00000000-0000-0000-000f-...`, tenants
`...000a` and `...000b`). Fixture rows (`host_new_question`, distinct `dedupe_key`s):

- A1: tenant a, pending, `send_after now() - 10 minutes` (due now).
- B1: tenant b, pending, `send_after now() - 10 minutes` (due now).
- A2: tenant a, pending, `send_after '2999-01-01'` (due only at the virtual clock).
- A3: tenant a, sending, attempts 1, `locked_until '2999-01-01'` (lease expired only at the virtual clock).

Assertions (as `service_role` via `set_config('role', 'service_role', true)`, `reset role` after):

1. `claim_outbox(100, '<tenant a>')` filtered to the fixture prefix returns exactly A1 (B1 is
   another tenant; A2 and A3 are not due at `now()`). B1 is still `pending`, attempts 0.
2. `claim_outbox(100)` (worker call) filtered to the prefix returns B1 only: A2 and A3 are
   invisible to the worker's clock.
3. `claim_outbox(100, '<tenant a>', '2999-06-01')` returns exactly A2 and A3; both are `sending`
   with `locked_until = '2999-06-01'::timestamptz + interval '5 minutes'` (lease from the virtual
   clock).
4. `throws_ok($$select * from public.claim_outbox(10, null, '2999-06-01')$$, '22023', ...)`: a
   virtual clock without a tenant is refused.
5. `not has_function_privilege('authenticated', 'public.claim_outbox(integer, uuid, timestamptz)', 'execute')`
   and the same for `anon`; `has_function_privilege('service_role', ...)`.
6. `hasnt_function('public', 'claim_outbox', array['integer'])` (the one-argument overload is gone).

### 4. Integration test: claim only its own tenant, in the future

In `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts`:

- Replace `ANCIENT` / `ANCIENT_CUTOFF` with `FUTURE = Date.parse("2999-01-01T00:00:00Z")` and
  `AS_OF = "2999-06-01T00:00:00Z"`.
- `insertRows`: `send_after` from `FUTURE + index * 1000`.
- Rewrite `claim(batchSize, ownIds)` to call
  `rpc("claim_outbox", { batch_size: batchSize, only_tenant: tenantId, as_of: AS_OF })` and keep
  the "every claimed row is one of `ownIds`" check. Delete `otherAncientRows()` and its call (the
  tenant filter makes it moot).
- The two lease-expired cases: `locked_until: new Date(FUTURE).toISOString()` instead of
  `Date.now() - 1000` (expired at `AS_OF`, still live for the worker).
- Optionally assert in "claims its own due rows" that each row's `locked_until` (select it back)
  equals `AS_OF + 5 minutes`, proving the lease comes from the virtual clock.
- Replace the header comment with a correct, short one: the test owns its tenant and rows and
  deletes them; it claims through `claim_outbox`'s test-only `only_tenant` and `as_of`, so it only
  ever claims its own rows, and its rows are due (and its leases expire) only in 2999, so a running
  local outbox worker never sees or takes them. Keep the pointer to
  `outbox_claim_concurrent.test.sql` and "never calls a provider". No narrative history.

### 5. Concurrent pgTAP test: same isolation

In `supabase/tests/outbox_claim_concurrent.test.sql`:

- Fixture `send_after`: `'2999-01-01'::timestamptz + n * interval '1 second'`.
- Holder: `select id from public.claim_outbox(3, '00000000-0000-0000-0000-0000000000c2', '2999-06-01')`.
- Claimer: `select id from public.claim_outbox(100, '00000000-0000-0000-0000-0000000000c2', '2999-06-01')`
  (the `where id::text like ...` filter can go; keep it only if it adds clarity).
- Extend the header comment by one plain fact: the fixture rows are due only in 2999 and every
  claim is scoped to the fixture tenant at that virtual clock, so a running local worker can
  neither take the committed rows nor be the source of any claimed row.
- All 5 assertions stay as they are.

### 6. Docs: claim signature and tests

`apps/guest-communication-agent/app_docs/outbox-email-notifications.md`:

- `## Claim`: signature `claim_outbox(batch_size default 20, only_tenant default null, as_of default null)`;
  one bullet: `only_tenant` and `as_of` are for tests only (that tenant's rows, judged at `as_of`;
  `as_of` without `only_tenant` raises 22023); the worker passes neither. Name the migration.
- `## Tests`: add `supabase/tests/outbox_claim_test_scope.test.sql`; say the integration test and
  the concurrent test claim only their own tenant's rows, due in 2999, so a running worker cannot
  interfere.

### 7. Docs: Vercel preview needs the production env (point 3)

- `apps/guest-communication-agent/README.md`, `## Setup and running`: add a short paragraph
  "Vercel previews": a preview deployment runs with `NODE_ENV=production`, so the boot checks that
  guard production apply to it too. Set in the Vercel **Preview** environment, not only
  Production: `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL` (the
  preview's own web URL or a staging one), and the Axiom config (`AXIOM_TOKEN`, `AXIOM_DATASET`).
  Otherwise the preview fails at startup. Point to `app_docs/outbox-email-notifications.md` and
  `ENGINEERING.md` section 8.
- `apps/guest-communication-agent/ENGINEERING.md`, `### Production vs. development`: one sentence
  that "production" includes Vercel previews (`NODE_ENV=production`), so the Preview environment
  needs the Axiom config and the email env (`assertEmailEnv`) as well.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `## Environment and
providers`: after "Vercel previews included", add that those vars must therefore be set in the
  Vercel Preview environment.
- `.env.example` outbox block: append "Set them in the Vercel Preview environment too." to the
  production comment line. Never put a value.
- `docs/conditional-docs.md`: add a condition to the `outbox-email-notifications.md` entry: "When
  setting up a Vercel preview or production environment for the agent". No new entry (no new doc).

### 8. Validate

- Run every command under `Validation Commands`. Run `grep -rn $'\xe2\x80\x94'` (the em-dash character, U+2014) over the changed files to
  confirm no em-dashes. Confirm `git diff --stat origin/develop -- supabase/migrations` shows only
  the new migration file.

## Test Coverage

- `supabase/tests/outbox_claim_test_scope.test.sql` (pgTAP): proves `only_tenant` excludes other
  tenants' due rows, the worker's default call does not see rows due only at a future `as_of`, the
  lease comes from `as_of`, `as_of` without `only_tenant` is refused, and grants on the new
  signature. Fails without the change (the three-argument function does not exist).
- `supabase/tests/outbox_claim_concurrent.test.sql` and
  `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` (pgTAP; Vitest
  integration against the local stack): updated to claim through the scoped path; they now hold
  with a local worker running, which nothing currently guarantees.
- Docs (point 3): no test needed, documentation only.
- No E2E or screenshot: no user-visible flow changes; `guest-communication-agent` is never started
  by ADW.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the integration test's new RPC args typecheck.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint the changed test.
- `yarn prettier --check .` - formatting of the test, docs and plan.
- `yarn knip` - no dead code left by removing `otherAncientRows` / `ANCIENT_CUTOFF`.
- `yarn supabase start` - local stack (idempotent) for the database and integration tests.
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including the new one, the updated signature references and the concurrent test.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unit tests plus `outbox.integration.test.ts` against the reset stack; `outbox-db.unit.test.ts` confirms the worker's call is unchanged.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app still builds.
- `yarn turbo run build` - unfiltered, because `supabase/` changed.

## Notes

- Never edit `20261215164115_outbox_notifications.sql` or `20261215201023_outbox_claim_lease_limit.sql`;
  the change is a new migration only.
- Why not only a tenant filter (the issue's first suggestion): the worker's unfiltered claim would
  still take the test's rows, so the test would still flake; it would just no longer damage real
  rows. `as_of` closes the other half. Why not a kind the worker skips: `claim_outbox` returns every
  kind and the worker would claim and mark such a row anyway.
- PostgREST resolves `rpc("claim_outbox", { batch_size })` to the new function through its
  defaults; `db reset` reloads the schema cache. If the integration test reports "function not
  found", the PostgREST schema cache is stale: rerun `yarn supabase db reset`.
- Commits: `db` scope for the migration and pgTAP, `guest-communication-agent` for the test and
  app docs, or no scope for one multi-workspace commit.
