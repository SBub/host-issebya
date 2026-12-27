# Chore: Document Supabase default grants for staging and fail fast when they are missing

## Metadata

issue_number: `343`
adw_id: `e8e1f070`
issue_json: `{"number":343,"title":"Staging: document Supabase default grants and fail fast when they are missing"}` (body: GitHub issue #343, restated in full below)

## Chore Description

The migrations rely on Supabase's classic default grants: every new table, sequence and function in
`public` is granted to `anon`, `authenticated` and `service_role`, and row level security limits what
they see. The staging project was created without those defaults. After `staging-migrate` even the service
role got `permission denied for table tenant`, and the browser tests failed without naming the cause. The
owner repaired staging by hand. A new project, or a restore into one, would break the same way.

Three deliverables:

1. `docs/staging.md`: keep the setting that exposes new tables when creating the project, and a "Default
   grants" section with the SQL that restores the defaults and the way to copy the grants of objects that
   already exist.
2. `scripts/print-local-grants.sh`: prints those `grant` statements from the local database.
3. `scripts/check-staging-grants.sh`: the first real step of the `staging-e2e` job. On permission denied it
   fails with exactly
   `Staging grants missing: the service role cannot read public.tenant. See docs/staging.md, "Default grants".`
   Any other error fails with its own text. It skips when the staging secrets are missing.

Out of scope: existing migrations, production, any new migration.

## Relevant Files

Use these files to resolve the chore:

- `.github/workflows/staging-e2e.yml` - gets the new step in the `staging-e2e` job.
- `docs/staging.md` - step 1 (Supabase), the jobs table and "When it fails".
- `scripts/check-staging-secrets.sh`, `scripts/wait-for-vercel-preview.sh` - the style to follow: header
  comment, `set -euo pipefail`, `::error::`.
- `packages/dev-stack/src/staging-e2e.unit.test.ts` - tests the staging scripts and workflow with
  `runScript` and a fake command in `PATH`. The new tests go here.
- `packages/dev-stack/AGENTS.md` - rules of the workspace that holds the tests.
- `turbo.json` - `dev-stack#test` lists every script it tests as an input, or a cached result hides a change.
- `docs/conditional-docs.md` - the `docs/staging.md` entry names the staging scripts.
- `supabase/migrations/20261226154905_scheduled_jobs_due.sql` - defines `public.outbox_due()`, the RPC of
  the check: read only, no arguments, `stable` (so a GET works), service role only. Read only, do not edit.

### New Files

- `scripts/check-staging-grants.sh`
- `scripts/print-local-grants.sh`

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add `scripts/check-staging-grants.sh`

Bash with `curl` and `jq` (both on the GitHub runner), so it runs before Node and the dependencies are
installed. Mode as the other scripts in `scripts/`. This version was tried against the local stack:

```bash
#!/usr/bin/env bash
# First step of the staging-e2e job (.github/workflows/staging-e2e.yml): can the service role use the
# staging Data API? A project created without Supabase's classic default grants answers "permission
# denied" to everything, and the browser tests then fail without naming the cause.
#
# Two read-only calls: one row of public.tenant and the RPC public.outbox_due(). Prints no key, no URL
# and no row.
#
# Environment: STAGING_SUPABASE_URL, STAGING_SUPABASE_SERVICE_ROLE_KEY.
set -euo pipefail

: "${STAGING_SUPABASE_URL:?}" "${STAGING_SUPABASE_SERVICE_ROLE_KEY:?}"

fail() {
  echo "::error::$1"
  exit 1
}

# A new secret key (sb_secret_) goes in `apikey` only. A legacy service role key is a JWT and is also the
# bearer token.
headers="apikey: $STAGING_SUPABASE_SERVICE_ROLE_KEY"
if [[ "$STAGING_SUPABASE_SERVICE_ROLE_KEY" == eyJ* ]]; then
  headers="$headers"$'\n'"Authorization: Bearer $STAGING_SUPABASE_SERVICE_ROLE_KEY"
fi

check() {
  local name="$1" path="$2" response status body code message
  # The headers come from stdin, so the key is not in the process list.
  response="$(curl -s --max-time 20 --retry 3 -H @- -w '\n%{http_code}' \
    "${STAGING_SUPABASE_URL%/}/rest/v1/$path" <<< "$headers")" ||
    fail "Staging grants check: no answer from the Data API for $name (curl exit code $?)."
  status="${response##*$'\n'}"
  body="${response%$'\n'*}"
  if [ "$status" = "200" ]; then
    return
  fi
  code="$(jq -r '.code? // ""' <<< "$body" 2>/dev/null || true)"
  message="$(jq -r '.message? // "" | gsub("\\s+"; " ")' <<< "$body" 2>/dev/null || true)"
  if [ "$code" = "42501" ]; then
    echo "$name: $message"
    fail 'Staging grants missing: the service role cannot read public.tenant. See docs/staging.md, "Default grants".'
  fi
  fail "Staging grants check: $name answered $status: ${message:-no message}"
}

check "public.tenant" "tenant?select=id&limit=1"
check "public.outbox_due()" "rpc/outbox_due"
echo "Staging grants: ok"
```

- Permission denied is the Postgres code `42501` in the JSON answer, not the HTTP status: a wrong key is
  also a 401, and must keep its own text.
- The denied call and Postgres's text go on a plain line before the error, because the same message covers
  the table and the RPC.
- Never print curl's own error text: it holds the host name, and the logs are public.

### 2. Call it from the workflow

- In `.github/workflows/staging-e2e.yml`, job `staging-e2e`, directly after "Check the staging secrets" and
  before "Wait for the Vercel preview" (which can take 15 minutes):

```yaml
# Before the wait for Vercel: without the default grants every test would fail.
- name: Check the grants of the staging database
  if: steps.secrets.outputs.ready == 'true'
  env:
    STAGING_SUPABASE_URL: ${{ secrets.STAGING_SUPABASE_URL }}
    STAGING_SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.STAGING_SUPABASE_SERVICE_ROLE_KEY }}
  run: bash scripts/check-staging-grants.sh
```

- The job already has `needs: staging-migrate`, so the order "after the migrations" holds. Do not run the
  workflow by hand.

### 3. Add the unit tests

In `packages/dev-stack/src/staging-e2e.unit.test.ts`, a `describe("check-staging-grants.sh")` that puts a
fake `curl` in the temporary `dir` (as the fake `gh` does). It saves its arguments and stdin per call and
prints the prepared body, a newline and the status, or exits with a given code. Use made-up keys. Cases:

- Both calls answer 200: exit 0, stdout `Staging grants: ok`, and the two URLs are
  `/rest/v1/tenant?select=id&limit=1` and `/rest/v1/rpc/outbox_due`.
- `tenant` answers 403 with `{"code":"42501","message":"permission denied for table tenant"}`: exit 1,
  stdout has the exact message of the issue as an `::error::` line, and there is no second call.
- `tenant` answers 200 and the RPC answers 403 with code `42501`: exit 1, the same message, and stdout
  names `public.outbox_due()`.
- Another error (401, `{"message":"Invalid API key"}`): exit 1, stdout has `401` and `Invalid API key`,
  and not `Staging grants missing`.
- An answer that is not JSON (502, HTML): exit 1, stdout has `502`, not `Staging grants missing`.
- `curl` exits with 6: exit 1, stdout has `curl exit code 6`.
- A `sb_secret_` key is sent as `apikey` only; a key that starts with `eyJ` also as the bearer token. In
  both cases the key is in neither the arguments nor stdout.

In `describe("staging-e2e.yml")`: the step `bash scripts/check-staging-grants.sh` comes after
`needs: staging-migrate` and before `bash scripts/wait-for-vercel-preview.sh`, and its block has
`if: steps.secrets.outputs.ready == 'true'`.

In `describe("docs/staging.md")`: the doc has the heading `### Default grants` and the three
`alter default privileges` statements. The error message points at that heading.

### 4. Register the script as a test input

- In `turbo.json`, `dev-stack#test`, `inputs`: add `$TURBO_ROOT$/scripts/check-staging-grants.sh`.

### 5. Add `scripts/print-local-grants.sh`

```bash
#!/usr/bin/env bash
# Prints the grants of the LOCAL database as SQL: schemas public and private with their tables, columns,
# sequences and functions, for anon, authenticated, service_role and PUBLIC. For a hosted project that
# was created without Supabase's default grants, see docs/staging.md, "Default grants".
#
# Reads only, and only this project's own Docker container: it takes no URL and no argument.
set -euo pipefail

docker exec -i supabase_db_host-issebya \
  psql -U postgres -X -q -At -v ON_ERROR_STOP=1 <<'SQL'
set search_path = '';
select 'begin;';
with acl as (
  select 1 as rank, format('schema %I', n.nspname) as object, a.grantee, a.privilege_type as privilege
  from pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a
  where n.nspname in ('public', 'private')
  union all
  select case c.relkind when 'S' then 3 else 2 end,
    format('%s %I.%I', case c.relkind when 'S' then 'sequence' else 'table' end, n.nspname, c.relname),
    a.grantee, a.privilege_type
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
    pg_catalog.aclexplode(c.relacl) a
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  union all
  select 4, format('table %I.%I', n.nspname, c.relname), a.grantee,
    format('%s (%I)', a.privilege_type, t.attname)
  from pg_catalog.pg_attribute t
  join pg_catalog.pg_class c on c.oid = t.attrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
    pg_catalog.aclexplode(t.attacl) a
  where n.nspname in ('public', 'private') and not t.attisdropped
  union all
  select 5, format('routine %s', p.oid::regprocedure), a.grantee, a.privilege_type
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace,
    pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
  where n.nspname in ('public', 'private')
),
named as (
  select acl.*, case when grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(grantee)::text end as role
  from acl
)
select format('grant %s on %s to %s;', string_agg(privilege, ', ' order by privilege), object, role)
from named
where role in ('PUBLIC', 'anon', 'authenticated', 'service_role')
group by rank, object, role
order by rank, object, role;
select 'commit;';
SQL
```

- Column grants are needed: several tables grant `insert` or `update` on single columns only.
- Verify it on the local stack (`yarn supabase start` first). Save the output outside the repository. Then,
  in one transaction that ends in `rollback`, revoke everything in both schemas from the four roles, run the
  printed grants without their `begin;` and `commit;`, run the query of the script again and compare: the
  two lists must be equal. The query passed this test during planning, with about 280 statements.

### 6. Update `docs/staging.md`

- Jobs table, `staging-e2e`: it first checks that the service role can read the database.
- Step 1, a new first item, **New project:** keep the Data API option that exposes new tables automatically
  turned on. Say what it does (grants for `anon`, `authenticated` and `service_role` on everything new in
  `public`), that Supabase turns it off by default for new projects since 2026-05-30, that its label in the
  dashboard may change, and that a project without it needs "Default grants" below.
- After "Before each release", still in step 1, a section `### Default grants`, in this order:
  - When it applies: the project was created without the option, or a backup was restored into such a project.
  - The SQL for the SQL Editor of the staging project:

    ```sql
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;
    ```

  - It changes only objects created later. On an empty project, run it before the first `staging-migrate`
    and nothing else is needed.
  - Objects that already exist need their grants copied from the local schema. Check out the commit whose
    migrations staging has, run `yarn supabase start` and `yarn supabase migration up --local`, then
    `bash scripts/print-local-grants.sh`, and run the output in the staging SQL Editor. Say what the script
    reads: the access lists (ACLs) of `public` and `private`, for `anon`, `authenticated`, `service_role`
    and `PUBLIC`.
  - It is one transaction: "does not exist" means the local schema and staging differ, and nothing changed.
  - Never use `grant all on all tables` instead. Migrations revoke some rights on purpose, and that would
    give them back.
  - Then re-run the workflow: the check must pass.
- "When it fails", two entries:
  - **"Staging grants missing"**: see "Default grants". If the grants are right,
    `STAGING_SUPABASE_SERVICE_ROLE_KEY` may hold the publishable key: that role may read `tenant` but not
    call `outbox_due`. The line above the error names the call.
  - **"Staging grants check: ..."**: the Data API gave another error, or no answer. Look at the URL, the key
    and whether the project is paused.

### 7. Update the index

- `docs/conditional-docs.md`, entry `docs/staging.md`: add `scripts/check-staging-grants.sh` and
  `scripts/print-local-grants.sh` to the first condition, and a condition for creating a hosted Supabase
  project or restoring into a new one.

### 8. Validate

- Run every command under `Validation Commands`.

## Test Coverage

- Unit (`packages/dev-stack/src/staging-e2e.unit.test.ts`, Vitest), the check: catches a permission denied
  that is reported as something else, another error reported as missing grants, and a key in the output.
- Unit, same file, the workflow: catches the step being moved behind the wait for Vercel or losing its skip.
- Unit, same file, the doc: catches a renamed heading, which would make the error message point nowhere.
- `scripts/print-local-grants.sh`: no automated test. It needs the local database, `dev-stack` has unit tests
  only, and a fake `docker` would prove nothing about the SQL. The round trip in task 5 proves it once.
- No E2E spec: no user-visible flow changes. No pgTAP test: the schema does not change.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck` - types, unfiltered because the change is at the repository root.
- `yarn turbo run lint` - lint.
- `yarn prettier --check .` - format, the workflow and docs included.
- `yarn knip` - dead code.
- `yarn check:em-dash` - no em-dash in tracked files; run it after `git add`.
- `yarn turbo run test` - all unit tests, the new ones in `dev-stack` included.
- `yarn turbo run build` - build.
- `actionlint .github/workflows/staging-e2e.yml` - the workflow, when `actionlint` is installed.
- `bash scripts/print-local-grants.sh` - prints the grants; needs the local Supabase.

## Notes

- `supabase/` does not change, so no database reset, pgTAP run or E2E run is needed for this chore.
- Never run the check or the printed SQL against a hosted project from here: GitHub runs the check, and the
  owner runs the SQL.
- `anon` can call `select` on `tenant` (row level security returns no rows), so the table alone would not
  notice a publishable key in the wrong secret. The RPC does.
- Commit scope: none (repository root, docs and one workspace). No `Co-Authored-By` line (root `AGENTS.md`).
- Supabase's change of the default: https://supabase.com/changelog/45329
