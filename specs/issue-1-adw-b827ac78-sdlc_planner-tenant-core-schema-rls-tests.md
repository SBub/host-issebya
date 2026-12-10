# Feature: Tenant core schema, RLS and isolation tests (M0.1)

## Metadata

issue_number: `1`
adw_id: `b827ac78`
issue_json: `{"number":1,"title":"M0.1 Tenant core schema, RLS and isolation tests"}` (full body in the GitHub issue; summarised below)

## Feature Description

The first slice of milestone M0 (build plan, section 9 of `docs/design/multi-tenant.md`). It
creates a fresh database schema for the tenant core: `tenant`, `tenant_member`, `property` and
`property_unit`, with Row Level Security on every table, a `create_tenant(name)` function, and the
start of the pgTAP tenant isolation test library. Tests run locally (`yarn supabase test db`) and in
a new `db` CI job. It implements D1 (shared tables, `tenant_id` on every row, RLS), the tenant side
of D2 (tables, UNIQUE constraints, composite foreign keys, money as integer cents) and the tenant
member row of D4 (who sees what).

No application code changes. `supabase/legacy-migrations/` is reference only: nothing is applied or
copied from it.

## User Story

As a host (tenant owner or staff member)
I want my properties, units and team memberships stored so that only members of my tenant can read
or change them
So that no other host on the platform can ever see or alter my data, and the database itself
enforces that, not just application code.

## Problem Statement

`supabase/migrations/` is empty. Every later milestone (M1 dashboard, agent identity, knowledge
base, bookings) builds on `tenant_id` and RLS, and D1 names the main risk of shared tables: one
query without a tenant filter leaks data. That risk has to be closed, and proven closed by automated
tests, before any feature exists, because `tenant_id`, composite keys and policies are the most
expensive things to change later.

## Solution Statement

Three new migrations (created with `yarn supabase migration new`):

1. **Schema**: extensions (`vector`, `moddatetime`), a non-exposed `private` schema, the four
   tables with singular names, `tenant_id` directly on every tenant table, composite foreign keys
   (`property` UNIQUE (`tenant_id`, `id`), `property_unit (tenant_id, property_id)` references it),
   the UNIQUE constraints from D2, cheap check constraints, `user_id` index and an `updated_at`
   trigger.
2. **RLS**: RLS enabled on all four tables, no policy for `anon`, member policies of the exact D4
   shape `tenant_id IN (SELECT tenant_id FROM tenant_member WHERE user_id = (select auth.uid()))`,
   owner-only write policies, staff read and update only. Policies on `tenant_member` itself go
   through two small `security definer` helpers in `private` to avoid the infinite recursion
   Postgres raises when a table's policy selects from the same table.
3. **`create_tenant(name)`**: `security definer`, `set search_path = ''`, inserts the tenant and the
   caller as `owner` in one transaction, executable by `authenticated` only.

pgTAP tests in `supabase/tests/`: a helpers file (`tests` schema: create users, act as a user, act as
anon, reset, two-tenant fixture), one test file per table, one for `create_tenant`, and a catalog
test asserting every table in `public` has RLS enabled (catches future tables). A `db` job in
`.github/workflows/ci.yml` runs `supabase start`, `supabase db reset`, `supabase test db` against the
CI runner's own local Docker database. A short `supabase/app_docs/tenant-core-schema.md` documents
the tables, the policy shape and how to add isolation tests for a new table, indexed in
`docs/conditional-docs.md`.

## Relevant Files

Use these files to implement the feature:

- `.adw/project.md` - ADW profile: Tests (db reset/test commands), Protected (never `--linked`,
  `db push`, `link`; never edit an applied migration; no em-dashes), Documentation (where docs go,
  commit scope `db`).
- `AGENTS.md` - repo rules: yarn only, conventional commits, lefthook, local Supabase on 5453x only.
- `README.md` - repository overview; layout and status.
- `docs/design/multi-tenant.md` - D1 (lines ~188-227), D2 tables and UNIQUE table (~229-308), D4
  who sees what and rules (~376-412), testing plan section 7 (~687-700), build plan section 9.
  The source of every constraint and policy in this plan.
- `docs/conditional-docs.md` - documentation index; gains one line under `## supabase`.
- `supabase/config.toml` - local Supabase (`project_id = "host-issebya"`, ports 54530-54539,
  `[db.seed] sql_paths = ["./seed.sql"]`, Postgres 17). Not changed.
- `supabase/legacy-migrations/20260720150001_create_documents_pgvector.sql` - reference only, for
  the existing convention `vector` in schema `extensions` and 1536 dimensions
  (`openai/text-embedding-3-small`). Never applied or copied.
- `supabase/legacy-migrations/20260818100000_guest_memory_updated_at_trigger.sql` - reference only,
  for the `moddatetime` `updated_at` trigger convention.
- `.github/workflows/ci.yml` - gains the `db` job.
- `.prettierignore` - already ignores `supabase/migrations`; prettier does not parse `.sql`, but it
  does format the YAML and Markdown files this plan touches.
- `package.json` - `supabase` CLI is a root devDependency (`^2.116.0`, locked at `2.116.0` in
  `yarn.lock`); local commands go through `yarn supabase ...`.
- `lefthook.yml`, `knip.json`, `turbo.json` - commit/push hooks; no change, but the tree must keep
  passing them (no TypeScript is added, so knip/typecheck/lint are unaffected).

### New Files

- `supabase/migrations/<ts>_tenant_core_schema.sql` - extensions, `private` schema, four tables,
  constraints, indexes, trigger, timezone validator.
- `supabase/migrations/<ts>_tenant_core_rls.sql` - RLS enable, membership helper functions, grants,
  all policies.
- `supabase/migrations/<ts>_create_tenant_function.sql` - `public.create_tenant(name)`.
- `supabase/seed.sql` - comment-only local seed so `db reset` finds the file `config.toml` names
  (M1 seeds the two demo tenants here). No data.
- `supabase/tests/00000-test-helpers.sql` - `tests` schema and helper functions (runs first by
  file name).
- `supabase/tests/rls_enabled.test.sql` - catalog test: every table in `public` has RLS.
- `supabase/tests/tenant.test.sql`
- `supabase/tests/tenant_member.test.sql`
- `supabase/tests/property.test.sql`
- `supabase/tests/property_unit.test.sql`
- `supabase/tests/create_tenant.test.sql`
- `supabase/app_docs/tenant-core-schema.md` - feature doc.

## Implementation Plan

### Phase 1: Foundation

- Migration files created with the CLI so names carry ascending timestamps.
- Extensions in schema `extensions` (Supabase convention, already on `extra_search_path`):
  `vector`, `moddatetime`. `pgcrypto` is preinstalled in `extensions` on Supabase and gives
  `gen_random_bytes`.
- `private` schema (not in `config.toml`'s exposed `[api] schemas`, so never reachable via
  PostgREST) for helper functions.
- `supabase/seed.sql` placeholder.
- Test helpers file so every test file can act as owner A, staff A, owner B, a stranger or anon.

### Phase 2: Core Implementation

- Tables, constraints and indexes (schema migration).
- RLS and policies (RLS migration).
- `create_tenant` (function migration).
- One pgTAP file per table plus the catalog test and the `create_tenant` test.

### Phase 3: Integration

- `db` job in CI.
- `supabase/app_docs/tenant-core-schema.md` and its index line.
- Full validation: profile Tests commands, then `yarn supabase start`, `yarn supabase db reset`,
  `yarn supabase test db`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the sources

- Read `docs/design/multi-tenant.md` D1, D2, D4 and section 7 in full. Every constraint and policy
  below traces back to them; if anything here contradicts the design, the design wins and the
  deviation is reported.

### 2. Create the migration files

- From the worktree root, run in this order, one at a time:
  - `yarn supabase migration new tenant_core_schema`
  - `yarn supabase migration new tenant_core_rls`
  - `yarn supabase migration new create_tenant_function`
- Confirm `ls supabase/migrations` shows three files with strictly ascending timestamps in that
  order. These are new, unapplied files, so editing them is allowed.

### 3. Write `<ts>_tenant_core_schema.sql`

Use fully qualified names (`public.`, `extensions.`, `private.`) throughout. Content:

- `create extension if not exists vector with schema extensions;`
- `create extension if not exists moddatetime with schema extensions;`
- `create schema if not exists private;` and `revoke all on schema private from public;`
- `private.is_iana_timezone(tz text) returns boolean`, `language sql stable`,
  `set search_path = ''`: `select exists (select 1 from pg_catalog.pg_timezone_names where name = tz)`.
  Used by a CHECK on `property.timezone` (rejects `Mars/Olympus`, empty string, typos).
- `public.tenant`:
  - `id uuid primary key default gen_random_uuid()`
  - `name text not null check (char_length(btrim(name)) between 1 and 200)`
  - `plan text not null default 'free'` (plan names are not designed yet; no enum)
  - `stripe_account_id text null`, UNIQUE (one Stripe Connect account belongs to one tenant)
  - `created_at timestamptz not null default now()`
- `public.tenant_member`:
  - `tenant_id uuid not null references public.tenant (id) on delete cascade`
  - `user_id uuid not null references auth.users (id) on delete cascade`
  - `role text not null check (role in ('owner', 'staff'))`
  - `created_at timestamptz not null default now()`
  - `constraint tenant_member_tenant_id_user_id_key unique (tenant_id, user_id)` (the D2 UNIQUE;
    also serves as the primary key: declare it `primary key (tenant_id, user_id)` named
    `tenant_member_pkey` instead if preferred, either refuses a duplicate with `23505`)
  - `create index tenant_member_user_id_idx on public.tenant_member (user_id);` (D4: the policy
    subquery filters by `user_id`)
- `public.property`:
  - `id uuid primary key default gen_random_uuid()`
  - `tenant_id uuid not null references public.tenant (id) on delete cascade`
  - `name text not null check (char_length(btrim(name)) between 1 and 200)`
  - `address text null`
  - `timezone text not null check (private.is_iana_timezone(timezone))`
  - `created_at timestamptz not null default now()`
  - `constraint property_tenant_id_id_key unique (tenant_id, id)` (target of the composite FK;
    `tenant_id` first, D1, so it also serves tenant-filtered lookups)
- `public.property_unit`:
  - `id uuid primary key default gen_random_uuid()`
  - `tenant_id uuid not null`
  - `property_id uuid not null`
  - `constraint property_unit_property_fkey foreign key (tenant_id, property_id) references public.property (tenant_id, id) on delete cascade`
  - `type text not null` (unit kinds are not enumerated in the design yet)
  - `name text not null check (char_length(btrim(name)) between 1 and 200)`
  - `description text null`
  - `max_guests integer not null check (max_guests > 0)`
  - `nightly_price_cents integer not null check (nightly_price_cents >= 0)`
  - `currency text not null check (currency ~ '^[A-Z]{3}$')`
  - `check_in_time time null`, `check_out_time time null`
  - `amenities text[] not null default '{}'`
  - `house_rules text null`
  - `cancellation_policy_type text null`, `cancellation_policy_text text null`
  - `ical_export_token text not null default encode(extensions.gen_random_bytes(24), 'hex')`,
    `constraint property_unit_ical_export_token_key unique (ical_export_token)` (global, not per
    tenant: the export URL `/ical/<token>.ics` carries no tenant)
  - `content_hash text null`, `embedded_hash text null`
  - `embedding extensions.vector(1536) null` (matches `text-embedding-3-small`; no vector index
    yet, it arrives with retrieval in M1)
  - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`
  - `constraint property_unit_tenant_id_id_key unique (tenant_id, id)` (so future child tables such
    as `unit_image`, `ical_feed`, `booking` can use the same composite-FK pattern)
  - `create index property_unit_tenant_id_property_id_idx on public.property_unit (tenant_id, property_id);`
    (covers the composite FK)
  - `create trigger property_unit_set_updated_at before update on public.property_unit for each row execute procedure extensions.moddatetime (updated_at);`
- Add a one-line `comment on table` for each table naming its role (helps the generated API docs).

### 4. Write `<ts>_tenant_core_rls.sql`

- `alter table ... enable row level security;` on all four tables.
- Membership helpers (needed only by `tenant_member`'s own policies, because a policy on
  `tenant_member` that selects from `tenant_member` raises `42P17 infinite recursion detected in
policy`):
  - `private.member_tenant_ids() returns setof uuid`, `language sql stable security definer`,
    `set search_path = ''`:
    `select tenant_id from public.tenant_member where user_id = (select auth.uid())`
  - `private.owner_tenant_ids() returns setof uuid`, same, plus `and role = 'owner'`.
  - `revoke all on function ... from public;` then `grant usage on schema private to authenticated;`
    and `grant execute on function private.member_tenant_ids(), private.owner_tenant_ids() to authenticated;`
    Also `grant execute on function private.is_iana_timezone(text) to authenticated;` (the CHECK
    runs as the inserting role).
- Policies. All `to authenticated` (none `to anon`, none `to public`). Every UPDATE policy has both
  `using` and `with check` so a row can neither be targeted in nor moved into another tenant.
  Member shape below is `tenant_id IN (SELECT tenant_id FROM public.tenant_member WHERE user_id = (select auth.uid()))`;
  owner shape is the same plus `AND role = 'owner'`.
  - `tenant`:
    - `tenant_select_member` for select using `id in (<member subquery on tenant_id>)`
    - `tenant_update_owner` for update using/with check `id in (<owner subquery>)`
    - no insert policy (tenants are created only through `create_tenant`), no delete policy (tenant
      deletion is an offboarding job for the service role, not a dashboard action in M0)
  - `tenant_member` (uses the helpers, not the literal subquery):
    - `tenant_member_select_member` for select using `tenant_id in (select private.member_tenant_ids())`
    - `tenant_member_insert_owner` for insert with check `tenant_id in (select private.owner_tenant_ids())`
    - `tenant_member_update_owner` for update using and with check `tenant_id in (select private.owner_tenant_ids())`
    - `tenant_member_delete_owner` for delete using `tenant_id in (select private.owner_tenant_ids())`
    - staff therefore cannot insert, update or delete memberships.
  - `property` and `property_unit` (literal D4 shape):
    - `<table>_select_member` for select using member shape
    - `<table>_insert_owner` for insert with check owner shape
    - `<table>_update_member` for update using member shape, with check member shape (owners and
      staff)
    - `<table>_delete_owner` for delete using owner shape
- Do not change the default Supabase table grants: RLS is the gate, and the tests prove `anon`
  reads 0 rows through it.

### 5. Write `<ts>_create_tenant_function.sql`

- `create function public.create_tenant(name text) returns uuid`, `language plpgsql`,
  `security definer`, `set search_path = ''`:
  - `v_user uuid := (select auth.uid());` if null, `raise exception 'create_tenant requires an authenticated user' using errcode = '42501';`
  - `insert into public.tenant (name) values (create_tenant.name) returning id into v_tenant;`
  - `insert into public.tenant_member (tenant_id, user_id, role) values (v_tenant, v_user, 'owner');`
  - `return v_tenant;`
  - Both inserts run in the caller's single statement/transaction, so a failure in either leaves
    nothing behind.
- `revoke all on function public.create_tenant(text) from public, anon;`
  `grant execute on function public.create_tenant(text) to authenticated;`

### 6. Write `supabase/seed.sql`

- A short comment only: local-only seed run by `supabase db reset`, intentionally empty in M0.1, M1
  adds two demo tenants. No data, no secrets.

### 7. Write `supabase/tests/00000-test-helpers.sql`

- Runs first (pg_prove runs files in sorted order). Not wrapped in `begin`/`rollback`, so the
  helpers persist for the other files during the run; everything is `create or replace` /
  `if not exists`, so reruns are safe; `db reset` wipes it.
- `create extension if not exists pgtap with schema extensions;`
- `create schema if not exists tests;` `grant usage on schema tests to anon, authenticated;`
- Functions (all `set search_path = ''`, fully qualified):
  - `tests.create_user(p_id uuid, p_email text) returns uuid`, `security definer`: inserts into
    `auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)`
    with `aud = 'authenticated'`, `role = 'authenticated'`.
  - `tests.authenticate_as(p_user_id uuid)`: `perform set_config('role', 'authenticated', true);`
    `perform set_config('request.jwt.claims', json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);`
  - `tests.authenticate_as_anon()`: role `anon`, claims `{"role":"anon"}`.
  - `tests.clear_authentication()`: claims `null`, role `postgres`. `security invoker`; grant
    execute to `anon, authenticated` so a test can switch back from either role.
  - `tests.seed_two_tenants()` (called as `postgres` at the top of each test file, inside its
    transaction): fixed, readable UUIDs so files can refer to them directly:
    - users: owner A `...a1`, staff A `...a2`, owner B `...b1`, stranger `...c1` (no membership)
    - tenants A `...000a`, B `...000b`
    - memberships: owner A owner, staff A staff, owner B owner
    - one property per tenant (timezone `Europe/Lisbon`) and one unit per property, fixed ids and
      fixed distinct `ical_export_token`s
  - Grant execute on every `tests.*` function to `anon, authenticated` (they only touch session
    settings or a local throwaway database).
- End with `select plan(1); select ok(true, 'test helpers installed'); select * from finish();` so
  pg_prove reports it as a passing file.

### 8. Write `supabase/tests/rls_enabled.test.sql`

- `begin; select plan(N);`
- `has_table` for each of the four tables (fails before this feature exists).
- `is_empty($$ select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity $$, 'every table in public has RLS enabled')`
  (catches any future table added without RLS).
- `is_empty($$ select tablename from pg_policies where schemaname = 'public' and ('anon' = any(roles) or 'public' = any(roles)) $$, 'no policy grants anything to anon or public')`.
- `select * from finish(); rollback;`

### 9. Write the per-table isolation tests

Every file: `begin; select plan(N); select tests.seed_two_tenants();` ... `select * from finish(); rollback;`.
Switch identity with `tests.authenticate_as(...)` / `tests.authenticate_as_anon()` and back with
`tests.clear_authentication()` before any check that must read the true state as `postgres`. An
UPDATE or DELETE blocked by a `using` clause affects 0 rows without an error, so those cases are
proven by re-reading the row as `postgres` afterwards; an INSERT or an UPDATE blocked by
`with check` raises `42501`, proven with `throws_ok(..., '42501', ...)`.

- `supabase/tests/tenant.test.sql`:
  - owner A sees exactly tenant A (`results_eq` on `select id from public.tenant`)
  - owner A selecting tenant B by id: 0 rows; stranger: 0 rows; anon: 0 rows
  - owner A updating tenant B's name: as postgres, B's name unchanged
  - staff A updating tenant A's name: unchanged (owner-only)
  - owner A updating tenant A's name: changed
  - direct `insert into public.tenant` as owner A: `42501`
  - delete of tenant A as owner A: as postgres, tenant A still exists
  - `col_is_unique` / duplicate `stripe_account_id` refused with `23505`
- `supabase/tests/tenant_member.test.sql`:
  - owner A and staff A each see the 2 memberships of tenant A and none of tenant B
  - owner B sees only tenant B's membership; anon and stranger see 0
  - staff A inserting a membership into A (stranger as staff): `42501`
  - staff A updating owner A's role to `staff`: unchanged; staff A deleting owner A's membership:
    still there
  - owner A inserting a membership into tenant B: `42501`
  - owner A updating a tenant A membership's `tenant_id` to B: `42501`
  - owner A adding the stranger to A as staff: succeeds
  - duplicate (`tenant_id`, `user_id`) refused with `23505` (as postgres)
  - `role = 'admin'` refused with `23514`
  - `has_index` on `tenant_member (user_id)`
- `supabase/tests/property.test.sql`:
  - owner A and staff A see only A's property; anon and stranger 0 rows
  - owner A inserting a property with tenant B's id: `42501`
  - staff A inserting a property into A: `42501` (owner-only insert)
  - owner A updating B's property: B's row unchanged
  - owner A updating A's property to `tenant_id` B: `42501` (create a property with no units for
    this case so the composite FK does not fire first)
  - staff A updating A's property name: changed
  - staff A deleting A's property: still there; owner A deleting it: gone
  - invalid timezone `Mars/Olympus` refused with `23514`; `Europe/Lisbon` accepted
  - `col_is_unique('public', 'property', array['tenant_id', 'id'])`
- `supabase/tests/property_unit.test.sql`:
  - owner A and staff A see only A's unit; anon and stranger 0 rows
  - owner A inserting a unit with tenant B's id and B's property: `42501`
  - composite FK, as postgres (so RLS cannot be what refuses it): a unit with `tenant_id` A and
    B's `property_id` refused with `23503`
  - owner A updating B's unit: unchanged; owner A moving A's unit to tenant B: `42501`
  - staff A updating A's unit price: changed, and `updated_at` advanced (compare with a fixed
    earlier value set as postgres, since `now()` is constant inside one transaction)
  - staff A deleting A's unit: still there; owner A deleting it: gone
  - checks: `nightly_price_cents = -1`, `max_guests = 0`, `currency = 'eur'`, `currency = 'EURO'`
    each refused with `23514`
  - duplicate `ical_export_token` (unit of B given A's token) refused with `23505`
  - two units inserted without a token get two different generated tokens
- `supabase/tests/create_tenant.test.sql`:
  - as stranger, `select public.create_tenant('New tenant')` returns an id; as postgres, that tenant
    exists and the stranger is its only member, with role `owner`
  - stranger can now read the new tenant and its membership under RLS
  - as anon, calling it raises `42501` (execute revoked)
  - as an authenticated session with no `sub` claim, raises `42501`
  - empty name `'  '` refused with `23514`, and no orphan `tenant_member` row remains
  - `is_definer('public', 'create_tenant', array['text'])` and the function's `proconfig` contains
    `search_path=""`

### 10. Add the `db` job to `.github/workflows/ci.yml`

- New job `db` next to `check` (independent, runs in parallel):
  - `runs-on: ubuntu-latest`
  - `actions/checkout@v4`
  - `supabase/setup-cli@v1` with `version: 2.116.0` (the version locked in `yarn.lock`, so CI and
    local behave the same)
  - `supabase start` (uses `supabase/config.toml` from the checkout; the runner's own Docker)
  - `supabase db reset` (local; rebuilds from `supabase/migrations/` and `supabase/seed.sql`)
  - `supabase test db`
- No secrets, no `env:` with keys, never `--linked`, `--db-url`, `link` or `db push`.
- Run `yarn prettier --write .github/workflows/ci.yml`.

### 11. Write `supabase/app_docs/tenant-core-schema.md`

Short, in the style of the existing `app_docs` files (title, ADW ID, date 2026-12-10,
specification path), sections:

- Overview: what M0.1 adds and which decisions (D1, D2, D4) it implements.
- Tables: one line each, with the constraints that matter (composite FK, UNIQUEs, checks).
- Policy shape: the member and owner subqueries, why `(select auth.uid())`, why `tenant_member`
  uses the `private` helpers (recursion), the owner/staff matrix, no `anon` policy, `create_tenant`.
- Adding a new tenant table, as a checklist: `tenant_id` column, UNIQUE (`tenant_id`, `id`), composite
  FK to its parent, RLS enabled, policies in the same shape, then a new
  `supabase/tests/<table>.test.sql` copying the structure of `property_unit.test.sql` (cross-tenant
  select, insert, update, move; anon; staff limits; each UNIQUE), extending
  `tests.seed_two_tenants()` with one row per tenant.
- Running tests: `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`.
- No em-dashes. Run `yarn prettier --write supabase/app_docs/tenant-core-schema.md`.

### 12. Index the doc in `docs/conditional-docs.md`

- Append to the end of the `## supabase` section:
  - `supabase/app_docs/tenant-core-schema.md` with conditions: when adding or changing a tenant
    table, an RLS policy or a migration; when writing a pgTAP isolation test or touching
    `supabase/tests/00000-test-helpers.sql`; when calling `create_tenant` or deciding what owners
    versus staff may do.
- Run `yarn prettier --write docs/conditional-docs.md`.

### 13. Browser coverage

- None. This change is confined to `supabase/` and CI; no workspace with a browser surface exists
  (profile Review: no browser surface yet). No E2E spec, no screenshots.

### 14. Run the Validation Commands

- Run every command in `Validation Commands` below, in order, and fix anything that fails without
  weakening a test, a policy or a constraint.

## Testing Strategy

### Unit Tests

None. No TypeScript changes; the pure logic here is SQL, covered by pgTAP.

### Test Coverage

All in the pgTAP layer (`supabase/tests/*.test.sql`), the one layer the profile lists for schema,
constraints, RLS and tenant isolation. Every file fails today because the tables do not exist.

- `rls_enabled.test.sql`: catches any table in `public` created without RLS, now or in any later
  migration, and any policy opened to `anon` or `public`.
- `tenant.test.sql`, `tenant_member.test.sql`, `property.test.sql`, `property_unit.test.sql`: catch
  a cross-tenant read, a cross-tenant insert, update or move, an `anon` read, staff deleting units
  or editing memberships, and a lost UNIQUE or check constraint.
- `property_unit.test.sql` composite FK case: catches a unit pointing at another tenant's property.
- `create_tenant.test.sql`: catches a tenant created without its owner, an `anon` or claimless
  call succeeding, or the function losing `security definer` / its fixed `search_path`.

### Edge Cases

- Policy recursion on `tenant_member` (would surface as `42P17` on every query touching it).
- UPDATE that changes `tenant_id` of an own row to another tenant (must hit `with check`).
- UPDATE or DELETE on another tenant's row (silently 0 rows; verified by re-reading as postgres).
- A user who belongs to no tenant (stranger) sees nothing anywhere.
- `create_tenant` with whitespace-only name rolls back both inserts.
- `ical_export_token` uniqueness is global, across tenants.
- Lowercase or 4-letter currency, negative price, zero guests, non-IANA timezone.
- `updated_at` advances on update, `created_at` does not.
- Deleting a property cascades to its units (owner delete).

## Acceptance Criteria

- Three new migrations in `supabase/migrations/`, nothing applied or copied from
  `supabase/legacy-migrations/`, no app code changed.
- Tables `tenant`, `tenant_member`, `property`, `property_unit` with every column from the issue,
  singular names, `tenant_id` on each tenant table, money as integer cents plus currency.
- UNIQUE (`tenant_id`, `user_id`) on `tenant_member`, index on `tenant_member (user_id)`, UNIQUE
  `property_unit.ical_export_token`, UNIQUE `property (tenant_id, id)`, composite FK
  `property_unit (tenant_id, property_id)` to it, checks on price, guests and currency.
- RLS enabled on all four tables, no `anon` policy, policies use `(select auth.uid())`, owners
  insert/update/delete, staff read and update `property`/`property_unit` only and cannot change
  `tenant_member`.
- `public.create_tenant(name)` is `security definer` with `search_path` set, creates tenant plus
  owner membership atomically, callable by `authenticated` only.
- `yarn supabase db reset` and `yarn supabase test db` pass locally; the CI `db` job runs the same
  three Supabase commands with no secrets and no `--linked`.
- `supabase/app_docs/tenant-core-schema.md` exists and has one entry in `docs/conditional-docs.md`.
- Format, lint, typecheck, knip, unit tests and build still pass; no em-dashes in any new file.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

The change is `supabase/`-only plus root CI and docs, so the profile prescribes the unfiltered form.

- `yarn turbo run typecheck` - no regression (no TypeScript changed).
- `yarn turbo run lint` - no regression.
- `yarn prettier --check .` - the new Markdown and the edited `ci.yml` are formatted.
- `yarn knip` - no dead code or dependency drift introduced.
- `yarn turbo run test` - existing Vitest suites still pass.
- `yarn turbo run build` - build unaffected.
- `yarn supabase start` - local database on 5453x (idempotent; reuses a running instance).
- `yarn supabase db reset` - all three migrations and `seed.sql` apply cleanly from scratch
  (local only).
- `yarn supabase test db` - every pgTAP file passes, including the isolation tests.
- `LC_ALL=C grep -rn $'\xe2\x80\x94' supabase/migrations supabase/tests supabase/app_docs supabase/seed.sql specs docs/conditional-docs.md .github/workflows/ci.yml`
  - must print nothing (no em-dashes).

Leave the local Supabase running at the end.

## Notes

- No new dependency. The `supabase` CLI is already a root devDependency; CI installs the same
  version through `supabase/setup-cli@v1`. `pgtap`, `vector`, `moddatetime` and `pgcrypto` ship
  with the Supabase Postgres image.
- Deliberate choices, open to review:
  - Staff cannot insert `property`/`property_unit` (the issue grants staff read and update only).
  - No insert policy on `tenant` (only `create_tenant`) and no delete policy (offboarding is a
    service-role job).
  - `plan`, `type` and `cancellation_policy_type` are free text: the design does not enumerate them
    yet; add CHECKs when M1 settles them.
  - `stripe_account_id` is UNIQUE (one Connect account per tenant), beyond the D2 table; cheap to
    drop if a reason appears.
  - Nothing stops an owner from removing or demoting the last owner of a tenant. Worth a trigger
    before the invite UI in M5.
- `anon` keeps Supabase's default table grants; RLS returns 0 rows. M1's public listing goes
  through a `security_invoker` view without secret columns (D4).
- Test helpers live in a `tests` schema created by `00000-test-helpers.sql` at test time, not in a
  migration, so they never reach a hosted database. If pg_prove ever stops running files in sorted
  order, move the helper definitions into each file's transaction.
- `docs/conditional-docs.md`, under "Cross-cutting constraints", still says of
  `supabase/config.toml` "The repository runs a single shared local database. Never plan a reset",
  which contradicts the profile's Tests section (resets of this project's own local database are
  allowed). Not changed here to keep scope; worth a follow-up docs fix.
- Commits: scope `db` for `supabase/`; the CI and docs parts are root changes (no scope), or one
  multi-workspace commit without a scope.
