# Chore: Enforce the seasonal price currency lock in the database (composite foreign key)

## Metadata

issue_number: `151`
adw_id: `92e5ce66`
issue_json: `{"number":151,"title":"tech debt: The currency-change refusal (item 4) is an app-level check in updateUnit (apps/web/src/lib/host-cont","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/148 (run dab44f1b) ... Owner decision (required): use option a: add currency to price_period (backfilled from its unit), a unique key (tenant_id, id, currency) on property_unit, and a composite foreign key price_period (tenant_id, property_unit_id, currency) referencing it with ON UPDATE RESTRICT ... Map the FK error to the existing message ... Add a pgTAP test for the refusal and a dblink race test like eval_consent_concurrent.test.sql. New migration only."}`

## Chore Description

Seasonal prices (`public.price_period`) are bare integer cents in the currency of their unit
(`public.property_unit.currency`). Issue #127 added a refusal in `updateUnit`
(`apps/web/src/lib/host-content.ts`): it reads the stored currency, counts the unit's
`price_period` rows, and only then runs the versioned update. That is a check-then-act race: a
season added in another tab between the count and the update is silently relabelled by the currency
change. A `BEFORE UPDATE` trigger on `property_unit` does not close it either, because under READ
COMMITTED it cannot see a season inserted by another transaction that has not committed yet.

The owner decided on option a, enforced by the database with foreign key locks:

1. `price_period.currency text not null`, backfilled from its unit.
2. A unique key `(tenant_id, id, currency)` on `property_unit`. This puts `currency` in the
   table's key columns, so an `UPDATE` that changes `currency` takes `FOR UPDATE` on the row and
   conflicts with the `FOR KEY SHARE` lock that every foreign key check on `price_period` takes. An
   update that leaves `currency` unchanged still takes only `FOR NO KEY UPDATE` (no new contention
   for ordinary unit edits).
3. A composite foreign key `price_period (tenant_id, property_unit_id, currency)` referencing
   `property_unit (tenant_id, id, currency)` with `ON UPDATE RESTRICT` (and `ON DELETE CASCADE`, so
   deleting a unit still removes its seasons). The database then refuses any currency change while
   a season exists (SQLSTATE `23503`, message naming the constraint), and the row locks close the
   race in both orders:
   - season first: the uncommitted insert holds `KEY SHARE` on the unit row; the currency update
     waits, then its `RESTRICT` check (which uses a fresh snapshot) sees the committed season and
     fails with `23503`.
   - currency first: the uncommitted currency update holds the row; the season insert waits, then
     gets the new currency (see the trigger below) and commits consistently.
4. Clients never send `currency` (the insert grant does not include it, and every existing insert
   in the app and the tests omits it). A `BEFORE INSERT` trigger sets `NEW.currency` from the unit
   with `select ... for key share`, so the season always carries its unit's currency, and in the
   "currency first" order it waits for the update and reads the new value.
5. `apps/web` maps the new foreign key error to the existing message
   `seasonalCurrencyText(currency)` ("This unit has seasonal prices in EUR. Delete or change them
   first."). The app-level pre-check stays as the fast path (no write when the refusal is already
   visible); the database is now the authority.

New migration only; no applied migration is edited.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - profile: Tests (database commands), Protected (new migration only, local
  Supabase only, no em-dashes), Documentation (commit scope `db`, docs index).
- `AGENTS.md` - repository rules.
- `docs/design/multi-tenant.md` - the constraints list (D2) next to `price_period_no_overlap`
  (around line 300); add the new currency invariant there.
- `docs/conditional-docs.md` - the `supabase/app_docs/seasonal-prices.md` entry (around line 85);
  add a "when to read" condition for the currency lock.
- `supabase/app_docs/seasonal-prices.md` - feature doc; its "Currency refusal" bullet says the race
  remains. Must be updated.
- `supabase/migrations/20261216232420_seasonal_price_period.sql` - the `price_period` table, its
  `price_period_unit_fkey (tenant_id, property_unit_id)`, grants (insert grant has no `currency`),
  `price_period_tenant_id_immutable` trigger style. Read only; never edit.
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property_unit` definition
  (`currency text not null check (currency ~ '^[A-Z]{3}$')`, `property_unit_tenant_id_id_key`).
  Read only.
- `supabase/migrations/20261217124915_online_eval_consent_lock.sql` - recent example of a
  `security definer` function with `set search_path = ''` and comment style.
- `supabase/tests/price_period.test.sql` - existing schema/RLS tests (`plan(41)`); includes the
  `23503` "Crossed" test (tenant A, unit B) and the `42501` "Sneaky" test (tenant B, unit B as owner
  A), both of which must keep passing unchanged.
- `supabase/tests/price_period_concurrent.test.sql` - the dblink race pattern for `price_period`
  (setup/holder/racer connections, `pg_temp.wait_for_lock`, DBLINK_* env defaults, cleanup).
- `supabase/tests/eval_consent_concurrent.test.sql` - the two-order (A/B) race pattern the owner
  names as the model.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants()`, `tests.authenticate_as()`.
- `supabase/tests/quote_stay_seasonal.test.sql`, `supabase/tests/get_public_unit.test.sql` - insert
  `price_period` rows without `currency`; must keep passing (proves the trigger fills it).
- `apps/web/src/lib/db-errors.ts` - add the constraint name and an `isSeasonalCurrencyLocked`
  matcher next to `isPricePeriodOverlap`.
- `apps/web/src/lib/db-errors.unit.test.ts` - unit tests for the matchers.
- `apps/web/src/lib/host-content.ts` - `updateUnit` and `seasonalCurrencyText`; map the
  `updateWithVersion` error to `currency_locked`; update the comment.
- `apps/web/src/lib/optimistic-update.ts` - `updateWithVersion` returns `{ status: "error", error }`
  with the PostgREST error (code and message).
- `apps/web/src/app/dashboard/units/actions.ts` - already renders `currency_locked` with
  `seasonalCurrencyText`; no change expected.
- `apps/web/src/app/dashboard/units/actions.unit.test.ts` - fake Supabase helpers (`storedUnit`,
  `isCurrencyRead`); add the database-refusal case.
- `apps/web/tests/integration/price-periods.integration.test.ts` - real local Supabase test for
  seasonal prices; add the end-to-end currency refusal through PostgREST.
- `apps/web/src/lib/price-periods.ts` - inserts periods without `currency`; confirm no change needed.

### New Files

- `supabase/migrations/<timestamp>_seasonal_price_currency_fkey.sql` - created with
  `yarn supabase migration new seasonal_price_currency_fkey`.
- `supabase/tests/price_period_currency.test.sql` - pgTAP: column, backfill/trigger, unique key,
  foreign key, refusal, allowed changes.
- `supabase/tests/price_period_currency_concurrent.test.sql` - pgTAP dblink race test, both orders.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration file

- Run `yarn supabase migration new seasonal_price_currency_fkey` from the worktree root.
- Header comment: issue #151 (follow-up of #127), what it adds and why (the READ COMMITTED reason a
  trigger on `property_unit` is not enough; the foreign key lock closes the race in both orders).
  No em-dashes.

### 2. Write the migration body, in this order

- Unique key on the parent:
  `alter table public.property_unit add constraint property_unit_tenant_id_id_currency_key unique (tenant_id, id, currency);`
  Comment: target of `price_period_unit_currency_fkey`; it also makes `currency` a key column, so
  a currency change takes `FOR UPDATE` and conflicts with the `KEY SHARE` lock of every season's
  foreign key check.
- Column and backfill:
  - `alter table public.price_period add column currency text;`
  - `update public.price_period pp set currency = pu.currency from public.property_unit pu where pu.tenant_id = pp.tenant_id and pu.id = pp.property_unit_id;`
  - `alter table public.price_period alter column currency set not null;` (must be NOT NULL: with
    the default MATCH SIMPLE a null `currency` would skip the foreign key check entirely).
- Trigger function `private.price_period_set_currency()` returning `trigger`, `language plpgsql`,
  `security definer`, `set search_path = ''`:
  - `select pu.currency into v_currency from public.property_unit pu where pu.tenant_id = new.tenant_id and pu.id = new.property_unit_id for key share;`
  - When not found: `raise exception using errcode = '23503', message = 'insert or update on table "price_period" violates foreign key constraint "price_period_unit_fkey"';`
    (the NOT NULL check runs before the foreign key triggers, so without this a missing unit would
    surface as `23502` instead of the `23503` that `supabase/tests/price_period.test.sql` pins for
    the "Crossed" case. The lookup is by `(tenant_id, id)`, so it reveals nothing about another
    tenant's unit.)
  - Otherwise `new.currency := v_currency; return new;` (always overwrites: a season's currency is
    its unit's).
  - `security definer` so the lookup does not depend on RLS ordering (BEFORE triggers run before
    the RLS `WITH CHECK`); the RLS insert policy still refuses a foreign tenant (`42501`, the
    "Sneaky" case keeps passing).
  - `revoke all on function private.price_period_set_currency() from public;` and add a `comment on function`.
- `create trigger price_period_set_currency before insert on public.price_period for each row execute function private.price_period_set_currency();`
  Do not fire on update: `property_unit_id` and `currency` are not in the update grant, and the
  foreign key keeps them consistent.
- Foreign key:
  `alter table public.price_period add constraint price_period_unit_currency_fkey foreign key (tenant_id, property_unit_id, currency) references public.property_unit (tenant_id, id, currency) on update restrict on delete cascade;`
  Comment: the web app matches this constraint name (`23503`). Keep the existing
  `price_period_unit_fkey` (unchanged, harmless; dropping it is out of scope).
- Index for the `RESTRICT`/cascade checks:
  `create index price_period_tenant_id_unit_id_currency_idx on public.price_period (tenant_id, property_unit_id, currency);`
- Grants: do not add `currency` to the insert or update grants of `authenticated` (the trigger
  sets it). `select` is table-wide already.
- Update `comment on table public.price_period` (and add `comment on column public.price_period.currency`)
  to say: currency is always the unit's (set on insert), and `price_period_unit_currency_fkey`
  refuses a unit currency change while any season exists (issue #151).
- Do not touch `quote_stay` or `get_public_unit`.

### 3. pgTAP: `supabase/tests/price_period_currency.test.sql`

Model on `supabase/tests/price_period.test.sql` (`begin; select plan(N); select tests.seed_two_tenants(); ... select * from finish(); rollback;`). Cover:

- `has_column` and `col_not_null` for `price_period.currency`.
- `col_is_unique('public', 'property_unit', array['tenant_id','id','currency'])` (or check
  `pg_constraint` for `property_unit_tenant_id_id_currency_key`).
- `fk_ok('public','price_period',array['tenant_id','property_unit_id','currency'],'public','property_unit',array['tenant_id','id','currency'])`
  and a query on `pg_constraint` asserting `confupdtype = 'r'` and `confdeltype = 'c'` for
  `price_period_unit_currency_fkey`.
- As owner A (`tests.authenticate_as`): insert a season without `currency` on unit A; it gets the
  unit's currency (`is(...)`); an insert listing `currency` explicitly is refused `42501` (no column
  privilege).
- The refusal: `throws_like` an `update public.property_unit set currency = 'USD'` on that unit,
  as owner A, with `'%price_period_unit_currency_fkey%'`, and `throws_ok(..., '23503', null, ...)`
  (pin both the code and the name the web app matches). Assert the unit is still `EUR`.
- Allowed: after deleting the unit's seasons, the currency change succeeds; a unit edit that keeps
  the currency (for example `name`) succeeds while a season exists; deleting a unit with seasons
  still cascades.
- Trigger edge: an insert of tenant A on unit B still fails `23503` (same as "Crossed").
- Confirm the exact SQLSTATE for an `ON UPDATE RESTRICT` violation on the local database before
  pinning it (expected `23503`, `foreign_key_violation`).

### 4. pgTAP race test: `supabase/tests/price_period_currency_concurrent.test.sql`

Copy the scaffolding of `supabase/tests/price_period_concurrent.test.sql` verbatim (the LANDMINE
comment, `\getenv DBLINK_*` defaults, `setup`/`holder`/`racer` connections, `pg_temp.wait_for_lock`,
`dblink_get_result` clearing, cleanup at start and end). Use a new fixed tenant id not used by any
other test (check with `grep -rn "0000000000c7" supabase/tests`, pick an unused suffix). Structure it
in two orders like `eval_consent_concurrent.test.sql`:

- A. season first: holder `begin`, inserts a season on the EUR unit, keeps it open. Racer (a
  `pg_temp` function returning `'committed'` or `'23503'` via `exception when foreign_key_violation`)
  runs `update public.property_unit set currency = 'USD' where id = ...`. `wait_for_lock(racer)`
  proves the racer blocked. Holder commits. Assert the racer got `'23503'`, the unit is still `EUR`
  and the season's currency is `EUR` (read through `setup`).
- B. currency first: reset the fixture (delete seasons, currency back to `EUR` through `setup`).
  Holder `begin`, updates the unit currency to `USD`, keeps it open. Racer inserts a season (no
  `currency`). `wait_for_lock(racer)`. Holder commits. Assert the racer's insert committed and the
  season's currency is `USD`, equal to the unit's.
- Final assertion: no `price_period` row of the fixture unit has a currency different from the
  unit's.
- Header comment explains both orders and why an app pre-check or a `BEFORE UPDATE` trigger could
  not do this (READ COMMITTED does not see the other uncommitted season).

### 5. Web: map the foreign key error (`apps/web/src/lib/db-errors.ts`)

- Add `const SEASONAL_CURRENCY_CONSTRAINT = "price_period_unit_currency_fkey";` and
  `export function isSeasonalCurrencyLocked(error: DbError | null | undefined): boolean` returning
  `error?.code === "23503" && error.message.includes(`"${SEASONAL_CURRENCY_CONSTRAINT}"`)`, with a
  comment that `supabase/tests/price_period_currency.test.sql` pins the name.

### 6. Web: `updateUnit` (`apps/web/src/lib/host-content.ts`)

- Keep the stored-currency read and the count pre-check (fast path, no write when the refusal is
  already visible).
- After `updateWithVersion`, if `result.status === "error" && isSeasonalCurrencyLocked(result.error)`,
  return `{ status: "currency_locked", currency: storedCurrency }`; otherwise return the result.
- Rewrite the comment above `updateUnit`: the database refuses the change
  (`price_period_unit_currency_fkey`, `ON UPDATE RESTRICT`), including a season added in another tab
  after the pre-check; the pre-check only avoids a doomed write. Remove the "can still slip through"
  wording. No change to `apps/web/src/app/dashboard/units/actions.ts` (it already renders
  `currency_locked`).

### 7. Web unit tests

- `apps/web/src/lib/db-errors.unit.test.ts`: `isSeasonalCurrencyLocked` is true for `23503` with
  the quoted constraint name (use the real Postgres message:
  `update or delete on table "property_unit" violates foreign key constraint "price_period_unit_currency_fkey" on table "price_period"`),
  false for `23503` naming `price_period_unit_fkey`, false for another code, false for null.
- `apps/web/src/app/dashboard/units/actions.unit.test.ts`: new case "refuses a currency change the
  database rejects after the pre-check (a season added in another tab)": `storedUnit("EUR", 0, { data: null, error: { code: "23503", message: <message above> } })`,
  form currency `USD`; expect `status: "error"`, `message: seasonalCurrencyText("EUR")`,
  `updatedAt: VERSION`, `values: { currency: "USD" }`. Existing cases stay unchanged.

### 8. Web integration test (`apps/web/tests/integration/price-periods.integration.test.ts`)

- Add an `it` (same fixture and cleanup pattern as the existing case): owner creates a property, a
  `EUR` unit and a season through `addPricePeriod`; then a direct `owner.from("property_unit").update({ currency: "USD" }).eq("id", unitId)`
  (bypassing the pre-check, as a racing tab would) returns an error for which
  `isSeasonalCurrencyLocked` is true; the unit is still `EUR`; and `loadPricePeriods` or a select of
  `currency` on `price_period` shows `EUR`. This proves the PostgREST error shape the matcher relies
  on.

### 9. Documentation

- `supabase/app_docs/seasonal-prices.md`: add the issue #151 spec to Specifications; under How it
  works add the migration, the `currency` column (set by the `BEFORE INSERT` trigger with
  `for key share`, not client-writable), `property_unit_tenant_id_id_currency_key`,
  `price_period_unit_currency_fkey` (`ON UPDATE RESTRICT`, `ON DELETE CASCADE`) and why it closes
  the race in both orders; rewrite the "Currency refusal" bullet (pre-check plus database refusal
  mapped by `isSeasonalCurrencyLocked` to `seasonalCurrencyText`, no remaining race); add the two
  new pgTAP files and the new web tests under Testing. No em-dashes.
- `docs/design/multi-tenant.md`: next to "No overlapping seasonal prices", add a bullet "Seasonal
  prices keep their unit's currency": composite FK `price_period (tenant_id, property_unit_id, currency)`
  to `property_unit (tenant_id, id, currency)` `ON UPDATE RESTRICT` (issue #151).
- `docs/conditional-docs.md`: in the `supabase/app_docs/seasonal-prices.md` entry add a condition
  "When changing a unit's currency, `price_period.currency` or `price_period_unit_currency_fkey`".

### 10. Run the Validation Commands

- Run every command below from the worktree root, in order, and fix any failure without weakening a
  test, rule, type or policy.

## Test Coverage

- `supabase/tests/price_period_currency.test.sql` (pgTAP): the database refuses a unit currency
  change while a season exists (`23503` naming `price_period_unit_currency_fkey`), fills
  `price_period.currency` from the unit, and still allows a currency change with no seasons and
  same-currency edits. Fails today: the column and constraint do not exist and the update succeeds.
- `supabase/tests/price_period_currency_concurrent.test.sql` (pgTAP with dblink): in both orders a
  season and a currency change can never end with mismatched currencies. This is the race the
  issue tracks; nothing catches it today (the app pre-check cannot).
- `apps/web/src/lib/db-errors.unit.test.ts` and `apps/web/src/app/dashboard/units/actions.unit.test.ts`
  (`*.unit.test.ts`, Vitest): the foreign key error from the update maps to the existing
  `seasonalCurrencyText` message instead of a generic "Could not save". Fails today (no matcher; the
  action shows the raw database error).
- `apps/web/tests/integration/price-periods.integration.test.ts` (`*.integration.test.ts`, local
  Supabase): the real PostgREST error for a currency change on a unit with a season matches
  `isSeasonalCurrencyLocked`. Fails today (the update succeeds).
- Existing `price_period.test.sql`, `price_period_concurrent.test.sql`, `quote_stay_seasonal.test.sql`
  and `get_public_unit.test.sql` must pass unchanged (they insert seasons without `currency`).
- No E2E or screenshot: no user-visible flow changes (same message, same form), and the profile has
  no E2E suite.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - the new matcher and `updateUnit` change type-check.
- `yarn turbo run lint --filter=./apps/web` - lint of the changed web files.
- `yarn prettier --check .` - formatting of TS, SQL-adjacent docs and the spec.
- `yarn knip` - `isSeasonalCurrencyLocked` is used, nothing dead.
- `yarn turbo run test --filter=./apps/web` - web unit tests (and the integration tests when the local stack is up).
- `yarn turbo run build` - unfiltered, because `supabase/` changed as well as `apps/web`.
- `yarn supabase start` - local Docker database only (idempotent).
- `yarn supabase db reset` - local only: applies every migration including the new one, proving the backfill and constraints apply cleanly.
- `yarn supabase test db` - all pgTAP files, including the two new ones and the unchanged seasonal tests.
- `yarn turbo run test --filter=./apps/web` - rerun with the local stack up so `price-periods.integration.test.ts` runs instead of skipping.

## Notes

- Never edit `20261216232420_seasonal_price_period.sql` or any applied migration; everything goes
  in the new migration. Never run any `supabase` command with `--linked` or `--db-url`.
- Why the unique key matters: without `currency` in a unique index, a currency update takes only
  `FOR NO KEY UPDATE`, which does not conflict with `KEY SHARE`, and the race would remain.
- Postgres reports an `ON UPDATE RESTRICT` violation with SQLSTATE `23503` and a message naming the
  constraint ("update or delete on table "property_unit" violates foreign key constraint
  "price_period_unit_currency_fkey" on table "price_period""); verify on the local database before
  pinning it in the tests.
- In the rare "currency first" race the season is saved in the new currency (the price cents keep
  their number); the host sees it in the list. That is consistent data, which is what the owner
  asked for; the pre-check message still covers the common case.
- The PR description must mention the race this closes (the issue asks for it).
- Commit scopes: `db` for `supabase/`, `web` changes in a multi-workspace commit without scope, or
  split commits; no `Co-Authored-By` line (profile rule).
