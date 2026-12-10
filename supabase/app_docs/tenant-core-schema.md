# Tenant core schema, RLS and isolation tests

**ADW ID:** b827ac78
**Date:** 2026-12-10
**Specification:** `specs/issue-1-adw-b827ac78-sdlc_planner-tenant-core-schema-rls-tests.md`

## Overview

Milestone M0.1 creates the first tables of the multi-tenant schema (`tenant`, `tenant_member`,
`property`, `property_unit`), Row Level Security on every one of them, the `create_tenant(name)`
function and the start of the pgTAP tenant isolation test library. It implements D1 (shared tables,
`tenant_id` on every row, RLS), the tenant side of D2 (tables, UNIQUE constraints, composite foreign
keys, money as integer cents) and the tenant member row of D4 in `docs/design/multi-tenant.md`.

Migrations, in order:

- `supabase/migrations/20261210140106_tenant_core_schema.sql`: extensions, `private` schema, tables.
- `supabase/migrations/20261210140108_tenant_core_rls.sql`: RLS, membership helpers, policies.
- `supabase/migrations/20261210140110_create_tenant_function.sql`: `public.create_tenant(name)`.

## Tables

- `tenant`: `name` (1 to 200 visible characters), `plan` (free text, default `free`),
  `stripe_account_id` UNIQUE (one Connect account per tenant).
- `tenant_member`: UNIQUE (`tenant_id`, `user_id`), `role` is `owner` or `staff`, index on
  `user_id` (the policy subquery filters by it). Cascades from `tenant` and `auth.users`.
- `property`: `timezone` must be an IANA name (`private.is_iana_timezone`), UNIQUE (`tenant_id`,
  `id`) as the target of the composite foreign key.
- `property_unit`: composite foreign key (`tenant_id`, `property_id`) to `property (tenant_id, id)`,
  so a unit can never point at another tenant's property; `nightly_price_cents >= 0`,
  `max_guests > 0`, `currency` three uppercase letters; `ical_export_token` generated and UNIQUE
  globally (the export URL carries no tenant); `embedding vector(1536)`; `updated_at` maintained by
  a `moddatetime` trigger; UNIQUE (`tenant_id`, `id`) for future child tables.

## Policy shape

- Member shape (D4): `tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))`.
  Owner shape: the same plus `and role = 'owner'`. `auth.uid()` is wrapped in `select` so Postgres
  evaluates it once per query instead of once per row.
- `tenant_member` policies call `private.member_tenant_ids()` and `private.owner_tenant_ids()`
  instead: a policy on a table that selects from the same table raises `42P17` (infinite
  recursion). The helpers are `security definer`, scoped to the caller, and live in the `private`
  schema, which PostgREST does not expose.
- Every policy is `to authenticated`; there is no policy for `anon`, so anon reads 0 rows.
- Every UPDATE policy has both `using` and `with check`, so a row can be neither targeted in nor
  moved into another tenant.

| Table           | Read    | Insert | Update                     | Delete |
| --------------- | ------- | ------ | -------------------------- | ------ |
| `tenant`        | members | none   | owners                     | none   |
| `tenant_member` | members | owners | owners                     | owners |
| `property`      | members | owners | members (owners and staff) | owners |
| `property_unit` | members | owners | members (owners and staff) | owners |

- A tenant is created only through `public.create_tenant(name)`: `security definer`,
  `search_path = ''`, inserts the tenant and the caller as `owner` in one statement, executable by
  `authenticated` only, and refuses a session without a `sub` claim with `42501`.
- Tenant deletion is an offboarding job for the service role, not a dashboard action.

## Adding a new tenant table

1. A `tenant_id uuid not null` column, directly on the table.
2. UNIQUE (`tenant_id`, `id`) so its own children can reference it.
3. A composite foreign key (`tenant_id`, `<parent>_id`) to the parent's (`tenant_id`, `id`).
4. `alter table ... enable row level security` in the same migration set.
5. Policies in the member and owner shapes above, `to authenticated`, `using` plus `with check` on
   UPDATE.
6. Extend `tests.seed_two_tenants()` in `supabase/tests/00000-test-helpers.sql` with one row per
   tenant.
7. A new `supabase/tests/<table>.test.sql` copying the structure of `property_unit.test.sql`:
   cross-tenant select, insert, update and move; anon and a stranger; staff limits; each UNIQUE
   and check constraint.

`supabase/tests/rls_enabled.test.sql` fails for any table in `public` without RLS and for any
policy opened to `anon` or `public`.

## Running the tests

Against this project's own local database only (ports 5453x):

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```

The `db` job in `.github/workflows/ci.yml` runs the same three commands on the CI runner's own
Docker database, with no secrets.
