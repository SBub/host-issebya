# Tenant core schema, RLS and isolation tests

**ADW ID:** b827ac78
**Date:** 2026-12-10
**Specifications:**

- `specs/issue-1-adw-b827ac78-sdlc_planner-tenant-core-schema-rls-tests.md`
- `specs/issue-6-adw-6d57bca7-sdlc_planner-lock-billing-immutable-tenant-owners.md`
- `specs/issue-19-adw-47bcedd1-sdlc_planner-open-redirect-profiles-chat-optin.md`
- `specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md`
- `specs/issue-300-adw-f0601bb7-sdlc_planner-retry-supabase-start-fewer-images.md`
- `specs/issue-316-adw-57fa6ae0-sdlc_planner-cache-supabase-docker-images.md`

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
- `supabase/migrations/20261210174336_tenant_core_invariants.sql`: billing column privileges,
  immutable `tenant_id`, at least one owner per tenant (issue #6, see Invariants).

## Tables

- `tenant`: `name` (1 to 200 visible characters), `plan` (free text, default `free`),
  `stripe_account_id` UNIQUE (one Connect account per tenant), linked only by
  `public.apply_stripe_account_state` (only while null, never relinked). The five readiness
  columns of that account (`stripe_account_transfers_active`, `stripe_account_payouts_enabled`,
  `stripe_account_details_submitted`, `stripe_account_disabled_reason`,
  `stripe_account_synced_at`) are written only by the service role through that function (issue
  #161). The bookable rule is `private.tenant_can_take_bookings` (linked, transfers active, payouts
  enabled), with the member wrapper `public.tenant_bookings_ready`. See
  `apps/web/app_docs/host-payouts-connect.md`.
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
| `tenant`        | members | none   | owners (name only)         | none   |
| `tenant_member` | members | owners | owners                     | owners |
| `property`      | members | owners | members (owners and staff) | owners |
| `property_unit` | members | owners | members (owners and staff) | owners |

- A tenant is created only through `public.create_tenant(name)`: `security definer`,
  `search_path = ''`, inserts the tenant and the caller as `owner` in one statement, executable by
  `authenticated` only, and refuses a session without a `sub` claim with `42501`.
- Tenant deletion is an offboarding job for the service role, not a dashboard action.

## Invariants

Enforced by the database, independently of any application code:

- Owners update `name` only. `authenticated` has a column privilege on `tenant (name)` and no
  table-wide UPDATE, so an owner setting `plan`, `stripe_account_id` or one of the five
  `stripe_account_*` readiness columns (`stripe_account_transfers_active`,
  `stripe_account_payouts_enabled`, `stripe_account_details_submitted`,
  `stripe_account_disabled_reason`, `stripe_account_synced_at`) fails with `42501`. Those columns
  change only through the service role (billing and Connect jobs, D8, issue #161). A future owner-editable
  column of `tenant` needs its own `grant update (<column>)`.
- `tenant_id` is immutable on `tenant_member`, `property` and `property_unit`, for every role,
  including `postgres`. The `<table>_tenant_id_immutable` BEFORE UPDATE triggers call
  `private.prevent_tenant_id_change()`, which raises `tenant_id is immutable` with `42501`.
- Every existing tenant keeps at least one owner. The `tenant_member_keep_one_owner` AFTER UPDATE
  OR DELETE trigger calls `private.ensure_tenant_has_owner()` (`security definer`, locks the tenant
  row), which raises `a tenant must keep at least one owner` with `23514`. One statement that
  demotes or deletes every owner is refused too. Deleting the tenant itself still cascades to its
  memberships. Consequence: deleting the `auth.users` row of a tenant's only owner fails; transfer
  ownership or delete the tenant first.
- A login owns at most one tenant. The partial unique index
  `tenant_member_one_owned_tenant_per_user_key` on `tenant_member (user_id) where role = 'owner'`
  enforces it; staff memberships are unconstrained. `public.create_tenant` checks first and
  raises 23505 "this login already owns a tenant"; under a race the index raises the same errcode
  and the whole call rolls back, so no orphan tenant is left (migration
  `20261214081135_host_profiles_chat_opt_in.sql`).
- Members update `property_unit` only through column grants (issue #197,
  `20261218083610_property_unit_column_update_grants.sql`): `name`, `type`, `description`,
  `max_guests`, `nightly_price_cents`, `currency`, `check_in_time`, `check_out_time`, `amenities`,
  `house_rules`, `chat_enabled`, `cancellation_policy_type`, `cancellation_policy_text`,
  `tenant_id`, `property_id`. Not `id`, `ical_export_token` (only `rotate_ical_export_token`),
  `ical_export_last_fetched_at` (only `ical_export`), `created_at` or `updated_at` (set by the
  moddatetime trigger). `tenant_id` and `property_id` stay granted so the immutability trigger and
  the composite foreign key refuse a move with their own errors (42501 `tenant_id is immutable`)
  instead of a bare permission error. The row policy `property_unit_update_member` still decides
  which rows. A new member-editable column of `property_unit` needs its own
  `grant update (<column>)`.

## Adding a new tenant table

1. A `tenant_id uuid not null` column, directly on the table.
2. UNIQUE (`tenant_id`, `id`) so its own children can reference it.
3. A composite foreign key (`tenant_id`, `<parent>_id`) to the parent's (`tenant_id`, `id`).
4. `alter table ... enable row level security` in the same migration set.
5. Policies in the member and owner shapes above, `to authenticated`, `using` plus `with check` on
   UPDATE.
6. Agent policies where the agent run needs the table: `tenant_id = (select private.agent_tenant_id())`,
   `to authenticated`, only the commands the agent run needs (see `guest-conversation-agent-rls.md`).
7. A `<table>_tenant_id_immutable` trigger:
   `before update of tenant_id on public.<table> for each row execute function private.prevent_tenant_id_change()`.
8. Extend `tests.seed_two_tenants()` in `supabase/tests/00000-test-helpers.sql` with one row per
   tenant. The two seeded tenants are on `free` after the call (the function seeds them as `pro` and
   switches them back), so a guest message inserted afterwards goes to the Inbox and may open a
   direct item. A test that means the AI path sets the plan to `pro` first (issue #267).
9. A new `supabase/tests/<table>.test.sql` copying the structure of `property_unit.test.sql`:
   cross-tenant select, insert, update and move; anon and a stranger; staff limits; each UNIQUE
   and check constraint.

`supabase/tests/one_owned_tenant.test.sql` covers the one owned tenant per login rule (a second
`create_tenant` and a second owner row refused, staff rows allowed); `create_tenant.test.sql` and
`tenant_invariants.test.sql` were adapted to it.

`supabase/tests/rls_enabled.test.sql` fails for any table in `public` without RLS, for any
policy opened to `anon` or `public`, and for any `public` table with a `tenant_id` column that
lacks its `<table>_tenant_id_immutable` trigger. `supabase/tests/agent_token.test.sql` checks every
`public` table from the catalog for cross-tenant agent reads.

Guest and agent policies, the agent token and the guest-side tables are described in
[`guest-conversation-agent-rls.md`](guest-conversation-agent-rls.md).

## Running the tests

Against this project's own local database only (ports 5453x):

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```

The `db` job in `.github/workflows/ci.yml` runs the same three commands on the CI runner's own
Docker database, with no secrets. CI starts the stack without the services the tests never use
(Studio, postgres-meta, imgproxy, edge-runtime, logflare, vector, supavisor) and tries the start up
to three times, waiting 20 s and then 60 s, with `supabase stop --no-backup` in between. A test that
needs one of them must remove it from the `-x` list in `scripts/ci-start-supabase.sh`, which holds this
step for the `db` and `old-code-new-schema` jobs. Before the first attempt the script
reserves ports 54530 to 54539 on the runner, so an outgoing connection cannot take one of them.

Both jobs start the stack through `.github/actions/supabase-start`, which keeps the Docker images in
the GitHub Actions cache. The key is the runner OS, the Supabase CLI version, and hashes of
`supabase/config.toml` and `scripts/ci-start-supabase.sh`: a change to any of them gives a miss, a
download and a new cache. A cache saved by a pull request run is visible only to that pull request;
the ones saved by `develop` runs are shared. The log line starting with "Supabase image cache:" says
hit or miss and how long the start took. A cache is never overwritten. If loading keeps failing,
delete it in GitHub (Actions, Caches, keys starting with `supabase-images-`); the next run makes a
new one.
