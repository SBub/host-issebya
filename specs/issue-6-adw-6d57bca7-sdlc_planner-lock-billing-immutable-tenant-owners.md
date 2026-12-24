# Bug: Owners can change billing fields, tenant_id is mutable, a tenant can lose its last owner

## Metadata

issue_number: `6`
adw_id: `6d57bca7`
issue_json: `{"number":6,"title":"M0.1b Lock billing fields, immutable tenant_id, at least one owner"}`

## Bug Description

Follow-up to #1 (M0.1). The tenant core schema (`tenant`, `tenant_member`, `property`,
`property_unit`) passes its 92 pgTAP tests and has no cross-tenant read path, but three invariants
are not enforced:

1. **Billing fields are writable by owners.** The `tenant_update_owner` policy
   (`supabase/migrations/20261210140108_tenant_core_rls.sql:61-74`) is row-level only, and Supabase
   grants table-wide `UPDATE` on every `public` table to `authenticated`. So an owner can run
   `update public.tenant set plan = 'pro'` or `set stripe_account_id = '...'` on their own tenant.
   `plan` sets the AI reply limit (`docs/design/multi-tenant.md` D8): this is a free upgrade.
   Expected: owners update `name` only; `plan` and `stripe_account_id` change only through the
   service role (billing jobs).
2. **`tenant_id` can change.** RLS `using` checks the old row and `with check` the new row, each
   against the caller's memberships. A user who is a member (or owner) of both A and B passes both,
   so they can move a `property`, a `property_unit` (with a matching `property_id`) or a
   `tenant_member` row from A to B. Expected: `tenant_id` never changes after insert, for any role.
3. **A tenant can end up with no owner.** An owner can `update tenant_member set role = 'staff'`
   or `delete` their own membership even when they are the only owner. Expected: any UPDATE or
   DELETE on `tenant_member` that would leave an existing tenant with zero owners is refused.

The issue also asks for missing test coverage: staff A against B's `property` and `property_unit`
(only owner A is tested today) and owner A against B's `tenant_member` rows.

## Problem Statement

The database must enforce, independently of any application code: column-level write limits on
`tenant` for `authenticated`, immutability of `tenant_id` on the three tenant-owned tables, and the
"at least one owner per tenant" rule on `tenant_member`; each with pgTAP tests that fail on the
current schema. Applied migrations must not be edited.

## Solution Statement

One new migration, created with `yarn supabase migration new tenant_core_invariants` (its timestamp
sorts after `20261210140110`), containing:

1. **Column privileges on `tenant`.**
   `revoke update on table public.tenant from anon, authenticated;`
   `grant update (name) on table public.tenant to authenticated;`
   The `tenant_update_owner` policy stays as is (it still limits which rows). `service_role` and
   `postgres` keep full `UPDATE`. An owner updating `plan` or `stripe_account_id` now fails with
   `42501` (permission denied for table tenant) before any row is touched. `anon` is included in the
   revoke for defence in depth (it has no policy and gets no column grant).
2. **Immutable `tenant_id`.** One shared trigger function
   `private.prevent_tenant_id_change()` (`language plpgsql`, `set search_path = ''`, security
   invoker) that does
   `if new.tenant_id is distinct from old.tenant_id then raise exception 'tenant_id is immutable' using errcode = '42501'; end if; return new;`
   attached as `before update of tenant_id ... for each row` on `public.tenant_member`,
   `public.property` and `public.property_unit` (triggers named `<table>_tenant_id_immutable`).
   `revoke all on function private.prevent_tenant_id_change() from public;` (trigger functions need
   no EXECUTE grant at run time).
   Errcode `42501` is deliberate: BEFORE ROW triggers run before the RLS `with check`, so the three
   existing "cannot move into tenant B" tests (which expect `42501`) keep passing unchanged, and the
   new tests assert the message `tenant_id is immutable` to prove the trigger (not RLS) refused it.
3. **At least one owner.** A trigger function `private.ensure_tenant_has_owner()`
   (`language plpgsql`, `security definer`, `set search_path = ''`) attached as
   `after update or delete on public.tenant_member for each row when (old.role = 'owner')`
   (trigger `tenant_member_keep_one_owner`). Body:
   - `perform 1 from public.tenant where id = old.tenant_id for update;` then
     `if not found then return null; end if;` The tenant row no longer exists when the delete is
     the `on delete cascade` from deleting the tenant (service-role offboarding), which must still
     work. The row lock also serialises concurrent demotions in one tenant (two owners demoting
     each other in parallel transactions cannot both succeed).
   - `if not exists (select 1 from public.tenant_member where tenant_id = old.tenant_id and role = 'owner') then raise exception 'a tenant must keep at least one owner' using errcode = '23514'; end if;`
   - `return null;`
     It must be `security definer`: as invoker, RLS on `tenant_member` and `tenant` would hide the
     rows (an owner deleting their own membership no longer passes `private.member_tenant_ids()`),
     and the count would wrongly read zero. It must be an AFTER row trigger: AFTER row triggers fire
     at the end of the statement and see all of its changes, so a single statement that demotes or
     deletes every owner is refused, while one that demotes one of two owners succeeds.
     `revoke all on function private.ensure_tenant_has_owner() from public;`

Then extend the pgTAP tests and document the three rules in
`supabase/app_docs/tenant-core-schema.md`.

## Steps to Reproduce

Against the local database only (`yarn supabase start`, `yarn supabase db reset`), inside a
`begin; ... rollback;` pgTAP file or `psql` session as `postgres`, after `select tests.seed_two_tenants();`
(the helpers file must have run, as it does during `yarn supabase test db`):

1. Billing: `select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');`
   `update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a' returning id;`
   returns one row (bug). Same with `stripe_account_id = 'acct_x'`.
2. tenant_id move: as `postgres`, add owner A to tenant B
   (`insert into public.tenant_member values ('...0b', '...a1', 'owner')`), insert an empty
   property `...0001-0000000000aa` in tenant A, then as owner A:
   `update public.property set tenant_id = '...0b' where id = '...0001-0000000000aa' returning id;`
   returns one row (bug). Same for
   `update public.property_unit set tenant_id = '...0b', property_id = '...0001-00000000000b' where id = '...0002-00000000000a'`
   and `update public.tenant_member set tenant_id = '...0b' where user_id = '...a2'`.
3. Last owner: as owner A, `update public.tenant_member set role = 'staff' where user_id = '...a1' returning user_id;`
   returns one row and tenant A has no owner (bug). Same with `delete from public.tenant_member where user_id = '...a1'`.

## Root Cause Analysis

1. RLS restricts rows, not columns. Supabase's default privileges grant `UPDATE` on all columns
   of `public` tables to `authenticated`, and the M0.1 migrations never narrowed it, so the owner
   policy authorises every column, including billing ones.
2. The UPDATE policies check `tenant_id` membership on the old row (`using`) and the new row
   (`with check`) independently. Nothing compares old and new, so a member of both tenants passes.
   The composite foreign key on `property_unit` only forces `property_id` to move with it.
3. The `tenant_member` owner policies allow an owner to update or delete any membership of their
   tenant, including their own, and no constraint counts owners per tenant. A count rule spans
   rows, so a CHECK constraint cannot express it; it needs a trigger.

## Relevant Files

Use these files to fix the bug:

- `.adw/project.md` - profile: database test commands, Protected rules (new migrations only, never
  edit applied ones, local Supabase only).
- `AGENTS.md` - repo conventions (yarn only, conventional commits, lefthook).
- `docs/conditional-docs.md` - index; the `supabase/app_docs/tenant-core-schema.md` and
  `docs/design/multi-tenant.md` entries match this task.
- `docs/design/multi-tenant.md` - D1 (tenant_id on every row, RLS), D2 (tables and constraints),
  D4 (tenant isolation, owners vs staff), D8 (plan drives the AI reply limit).
- `supabase/app_docs/tenant-core-schema.md` - feature doc for the tenant core; must gain the three
  rules (done-when criterion).
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - table definitions (read only; never
  edit). `private` schema and the `property_unit_set_updated_at` trigger pattern live here.
- `supabase/migrations/20261210140108_tenant_core_rls.sql` - current policies, including
  `tenant_update_owner` (lines 61-74) and the `private.*_tenant_ids()` security definer helper
  pattern (read only; never edit).
- `supabase/migrations/20261210140110_create_tenant_function.sql` - inserts tenant and owner
  membership; unaffected by the new triggers (inserts only), read to confirm.
- `supabase/tests/00000-test-helpers.sql` - fixture `tests.seed_two_tenants()` and the
  `authenticate_as` / `clear_authentication` helpers the new tests use. No change needed.
- `supabase/tests/tenant.test.sql` - extend with billing-column tests.
- `supabase/tests/tenant_member.test.sql` - extend with owner A vs B's memberships.
- `supabase/tests/property.test.sql` - extend with staff A cross-tenant tests.
- `supabase/tests/property_unit.test.sql` - extend with staff A cross-tenant tests.
- `.github/workflows/ci.yml` - `db` job runs `supabase start`, `db reset`, `test db`; no change.

### New Files

- `supabase/migrations/<timestamp>_tenant_core_invariants.sql` - the three fixes (created by
  `yarn supabase migration new tenant_core_invariants`).
- `supabase/tests/tenant_invariants.test.sql` - immutable `tenant_id` and at-least-one-owner tests.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the bug on the current schema

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`: all 92 tests pass today.
- Write the new tests (steps 3 to 7) first if convenient and run `yarn supabase test db` to see
  them fail before adding the migration; at minimum the plan, tenant_id move and last-owner cases
  must fail without the migration.

### 2. Add the migration

- `yarn supabase migration new tenant_core_invariants`; check the generated timestamp sorts after
  `20261210140110`.
- Header comment in the style of the existing migrations: `-- M0.1b tenant core invariants (docs/design/multi-tenant.md D1, D4, D8; issue #6).`
  with one short paragraph per rule.
- Section 1, billing columns: the `revoke update ... from anon, authenticated` and
  `grant update (name) ... to authenticated` statements from the Solution Statement, with a comment
  that `plan` and `stripe_account_id` are written only by the service role (billing jobs, D8).
- Section 2, immutable `tenant_id`: `create or replace function private.prevent_tenant_id_change()`
  as specified; `revoke all ... from public`; three
  `create trigger <table>_tenant_id_immutable before update of tenant_id on public.<table> for each row execute function private.prevent_tenant_id_change();`
- Section 3, at least one owner: `create or replace function private.ensure_tenant_has_owner()` as
  specified (security definer, `set search_path = ''`, tenant row `for update`, skip when the tenant
  is gone, raise `23514` with `a tenant must keep at least one owner`, `return null`);
  `revoke all ... from public`;
  `create trigger tenant_member_keep_one_owner after update or delete on public.tenant_member for each row when (old.role = 'owner') execute function private.ensure_tenant_has_owner();`
- No em-dashes anywhere in the file.

### 3. Extend `supabase/tests/tenant.test.sql` (billing columns)

- As owner A: `throws_ok` `update public.tenant set plan = 'pro' where id = '...0a'`, `'42501'`,
  "owner A cannot change tenant A's plan".
- As owner A: `throws_ok` `update public.tenant set stripe_account_id = 'acct_owner' where id = '...0a'`,
  `'42501'`, "owner A cannot change tenant A's Stripe account".
- Keep the existing "owner A can update tenant A" (name) test; it proves `name` stays writable.
- As `service_role` (`set local role service_role;`, then back with `tests.clear_authentication()`):
  `lives_ok` `update public.tenant set plan = 'pro' where id = '...0a'`, "the service role can change the plan".
- As postgres: `is(plan, 'pro')` for tenant A and `is(stripe_account_id, null)` for tenant A,
  proving the owner attempts did not land and the service-role one did.
- Update `select plan(n)` to the new count.

### 4. Extend `supabase/tests/property.test.sql` (staff A cross-tenant)

- As staff A (`...a2`): `is_empty` select of property B by id; `throws_ok` insert into tenant B with
  `'42501'`; `is_empty` `update public.property set name = 'Staff hack' where id = '...0001-00000000000b' returning id`.
- As postgres, the existing "property B unchanged" check (or a new one) confirms name is still
  `Property B`.
- Update `select plan(n)`.

### 5. Extend `supabase/tests/property_unit.test.sql` (staff A cross-tenant)

- Same three cases for unit B (`...0002-00000000000b`): select returns 0 rows, insert into tenant B
  (with `property_id` B) throws `'42501'`, update by id returns 0 rows; postgres check unit B name is
  still `Unit B` (existing check covers it if it runs after).
- Update `select plan(n)`.

### 6. Extend `supabase/tests/tenant_member.test.sql` (owner A vs B's memberships)

- As owner A: `is_empty` `update public.tenant_member set role = 'staff' where tenant_id = '...0b' returning user_id`
  and `is_empty` `delete from public.tenant_member where tenant_id = '...0b' returning user_id`.
- As postgres: `is` owner B's role in tenant B is still `owner`.
- Update `select plan(n)`.

### 7. Add `supabase/tests/tenant_invariants.test.sql`

`begin; select plan(n); select tests.seed_two_tenants();` then, as postgres, set up: owner A
(`...a1`) also an `owner` of tenant B, and an empty property `...0001-0000000000aa` in tenant A
(no units, so the property foreign key from `property_unit` cannot be what refuses the move).

Immutable `tenant_id` (owner A is now a member and owner of both tenants, so RLS allows each move;
only the trigger can refuse it). Use `throws_ok(sql, '42501', 'tenant_id is immutable', description)`:

- `update public.property set tenant_id = '...0b' where id = '...0001-0000000000aa'`.
- `update public.property_unit set tenant_id = '...0b', property_id = '...0001-00000000000b' where id = '...0002-00000000000a'`.
- `update public.tenant_member set tenant_id = '...0b' where tenant_id = '...0a' and user_id = '...a2'`.
- As postgres too (proves no role bypasses it): `update public.property set tenant_id = '...0b' where id = '...0001-0000000000aa'`
  throws `'42501'`, `'tenant_id is immutable'`.
- As postgres: `is` the tenant_id of each of the three rows is still tenant A.
- Sanity: as owner A, updating a non-tenant column on each table still `lives_ok` (e.g. property
  name), so the trigger only reacts to `tenant_id`.

At least one owner (tenant A has owner A as its only owner; staff A is staff):

- As owner A: `throws_ok` `update public.tenant_member set role = 'staff' where tenant_id = '...0a' and user_id = '...a1'`,
  `'23514'`, `'a tenant must keep at least one owner'`, "the last owner cannot demote themselves".
- As owner A: `throws_ok` `delete from public.tenant_member where tenant_id = '...0a' and user_id = '...a1'`,
  `'23514'`, same message, "the last owner cannot remove themselves".
- As owner A: `lives_ok` promote staff A: `update ... set role = 'owner' where tenant_id = '...0a' and user_id = '...a2'`.
- As owner A: `throws_ok` one statement that demotes both owners of A
  (`update ... set role = 'staff' where tenant_id = '...0a'`), `'23514'`.
- As owner A: `lives_ok` demoting owner A (one of two owners).
- As postgres: `is` tenant A owner count is 1 and it is `...a2`.
- As postgres: tenant B has two owners (B and A); `lives_ok` deleting owner A's tenant B membership,
  then `throws_ok` deleting owner B's (last owner, `'23514'`), so the rule holds for the service
  side too.
- Offboarding still works: as postgres, `lives_ok` `delete from public.tenant where id = '...0b'`
  (cascade deletes its last owner membership; the trigger skips because the tenant is gone), and
  `is_empty` select of tenant B memberships.
- `select * from finish(); rollback;`

### 8. Update the feature doc

- `supabase/app_docs/tenant-core-schema.md`: add the new migration to the "Migrations, in order"
  list, and a section "Invariants" stating the three rules: owners update `name` only
  (column privilege; `plan` and `stripe_account_id` through the service role, D8); `tenant_id` is
  immutable on `tenant_member`, `property` and `property_unit` (`private.prevent_tenant_id_change`,
  `42501`); every existing tenant keeps at least one owner (`private.ensure_tenant_has_owner`,
  `23514`, deleting the tenant itself still cascades). In the table under "Policy shape", change the
  `tenant` Update cell to `owners (name only)`.
- In "Adding a new tenant table", add a step: attach the `<table>_tenant_id_immutable` trigger.
- `docs/conditional-docs.md`: the existing `tenant-core-schema.md` entry already covers this; no
  new entry needed (no new doc file).

### 9. Run the validation commands

- Run every command under `Validation Commands`; all must pass. Leave the local Supabase running.

## Test Coverage

pgTAP (`supabase/tests/*.test.sql`), the database layer the profile names:

- `tenant.test.sql`: owner A updating `plan` or `stripe_account_id` throws `42501` (today it
  succeeds); catches any return of table-wide `UPDATE` for `authenticated`.
- `tenant_invariants.test.sql`: moving a row of each of the three tables to a tenant the caller
  also belongs to throws `tenant_id is immutable` (today it succeeds); demoting or deleting the last
  owner throws `23514` (today it succeeds); demoting one of two owners and deleting a whole tenant
  still succeed (guards against an over-eager trigger).
- `property.test.sql`, `property_unit.test.sql`, `tenant_member.test.sql`: staff A and owner A
  against tenant B rows. These pass today; they are requested coverage that pins existing isolation,
  not regression tests for this fix.
  No browser coverage: the change is confined to `supabase/`, which has no browser surface (profile
  Review section).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - start (or reuse) this project's local database on ports 5453x.
- `yarn supabase db reset` - rebuild the local database from all migrations, including the new one;
  proves the migration applies cleanly.
- `yarn supabase test db` - all pgTAP files; the new billing, immutability and last-owner tests
  fail before the migration (reproduce by running before step 2) and pass after.
- `yarn prettier --check .` - formatting of the spec and the updated doc.
- `yarn knip` - dead-code check stays clean (no TS change expected).
- `yarn turbo run typecheck` - repo-wide, as the change is `supabase/`-only.
- `yarn turbo run lint` - repo-wide, same reason.
- `yarn turbo run test` - unit tests unaffected (run by lefthook on push).
- `yarn turbo run build` - unfiltered build for a `supabase/`-only change, per the profile.

## Notes

- No new dependency.
- Commit scope: `db` (e.g. `fix(db): lock billing fields, immutable tenant_id, keep one owner`); the
  plan file itself has no scope.
- Never edit `20261210140106`, `20261210140108` or `20261210140110`; never run any `supabase`
  command with `--linked` or `--db-url`.
- `docs/conditional-docs.md` says of `supabase/config.toml` "Never plan a reset"; the profile's
  Tests section explicitly allows `yarn supabase db reset` on this project's own local database
  (5453x, no real data), and it is the done-when criterion, so the profile governs here.
- Consequence of rule 3: deleting the `auth.users` row of a tenant's only owner now fails (the
  cascade would leave the tenant ownerless). This is intended; account deletion must first transfer
  ownership or delete the tenant. Worth a sentence in the doc.
- `create_tenant` only inserts, so neither trigger affects it; `create_tenant.test.sql` must stay
  green unchanged.
- If a future column on `tenant` should be owner-editable, it needs its own `grant update (<col>)`;
  mention this in the doc's Invariants section.
