# Patch: Document the seasonal currency foreign key (issue #151, spec step 9)

## Metadata

adw_id: `92e5ce66`
review_change_request: `Issue #1: Spec step 9 (Documentation) is not implemented. git diff origin/develop --stat touches no documentation file. supabase/app_docs/seasonal-prices.md still describes only the app-level currency check and says the race remains; docs/design/multi-tenant.md has no "Seasonal prices keep their unit's currency" bullet; the seasonal-prices entry in docs/conditional-docs.md has no condition for a unit currency change, price_period.currency or price_period_unit_currency_fkey. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-151-adw-92e5ce66-sdlc_planner-enforce-seasonal-currency-foreign-key.md`
**Issue:** The code, migration and tests of issue #151 are on the branch, but step 9 (Documentation)
was skipped. The feature doc still says the currency refusal is app-level only and that a season
added between the read and the update can slip through, which is no longer true. The design doc and
the docs index do not mention the new constraint.
**Solution:** Docs-only change in three files: update `supabase/app_docs/seasonal-prices.md`
(Specifications, How it works, Currency refusal bullet, Testing), add one bullet to
`docs/design/multi-tenant.md`, add one condition to `docs/conditional-docs.md`. No code, migration
or test changes. No em-dashes anywhere.

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/seasonal-prices.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `supabase/app_docs/seasonal-prices.md`

- **Specifications** (after line 6): add
  `- specs/issue-151-adw-92e5ce66-sdlc_planner-enforce-seasonal-currency-foreign-key.md`.
- **How it works**: after the issue #127 migration paragraph (line 20 to 23), add a paragraph for
  migration `supabase/migrations/20261217184603_seasonal_price_currency_fkey.sql` (issue #151),
  describing, from the migration itself:
  - `price_period.currency` (text, not null, backfilled from the unit): always the unit's currency.
    The `BEFORE INSERT` trigger `price_period_set_currency` (function
    `private.price_period_set_currency()`, security definer) reads the unit's currency `FOR KEY SHARE`
    and sets it; clients never send or update it (not in the update grant). A unit that is not the
    tenant's raises `23503` naming `price_period_unit_fkey`.
  - `property_unit_tenant_id_id_currency_key`: unique `(tenant_id, id, currency)` on
    `property_unit`. It is the target of the new foreign key and makes `currency` a key column, so a
    currency change takes `FOR UPDATE` on the unit row (an edit that keeps the currency still takes
    only `FOR NO KEY UPDATE`).
  - `price_period_unit_currency_fkey`: `price_period (tenant_id, property_unit_id, currency)` to
    `property_unit (tenant_id, id, currency)`, `ON UPDATE RESTRICT ON DELETE CASCADE`, served by
    index `price_period_tenant_id_unit_id_currency_idx`. A unit currency change while any season
    exists fails with `23503` naming this constraint. `price_period_unit_fkey` is unchanged.
  - Why the race is closed in both orders: season first, the currency update waits on the
    uncommitted season's `KEY SHARE` lock, then the `RESTRICT` check sees the committed season and
    refuses it; currency first, the season insert waits on the uncommitted currency update, then
    reads the new currency and commits in it. A pre-check or a `BEFORE UPDATE` trigger on
    `property_unit` could not do this under READ COMMITTED.
- Optionally add `currency` to the `price_period` columns bullet (line 25 to 28) so the column list
  stays complete.
- **Currency refusal bullet** (line 66 to 70): rewrite. `updateUnit` in
  `apps/web/src/lib/host-content.ts` keeps the pre-check (re-reads the stored currency and counts the
  unit's `price_period` rows) as a fast path that avoids a write already known to fail. The database
  refusal (`23503` on `price_period_unit_currency_fkey`, matched by `isSeasonalCurrencyLocked` in
  `apps/web/src/lib/db-errors.ts`) is mapped to the same `{ status: "currency_locked", currency }`,
  so the unit action shows `seasonalCurrencyText` ("This unit has seasonal prices in <currency>.
  Delete or change them first.") in both cases. Remove the sentence saying a period added between
  the read and the update can still slip through: no race remains.
- **Testing** (after the issue #127 bullet, line 103 to 106): add an "Issue #151" bullet:
  `supabase/tests/price_period_currency.test.sql` (column, not null, foreign key, trigger sets the
  currency and ignores a client value, currency change refused with `23503` naming the constraint,
  same-currency edit and change without seasons still work, cascade);
  `supabase/tests/price_period_currency_concurrent.test.sql` (two dblink sessions, season first is
  refused, currency first saves the season in the new currency);
  `apps/web/src/lib/db-errors.unit.test.ts` (`isSeasonalCurrencyLocked` cases);
  `apps/web/src/app/dashboard/units/actions.unit.test.ts` (database refusal after the pre-check);
  `apps/web/tests/integration/price-periods.integration.test.ts` (currency change refused while the
  unit has a season).
- **Notes**: change "`docs/design/multi-tenant.md` lists the exclusion constraint" to also mention
  the currency foreign key.

### Step 2: Add the design bullet in `docs/design/multi-tenant.md`

- Directly after the "**No overlapping seasonal prices:**" bullet (ends line 303, "(issue #96)."),
  add:
  `- **Seasonal prices keep their unit's currency:** composite foreign key \`price_period
  (tenant_id, property_unit_id, currency)\` to \`property_unit (tenant_id, id, currency)\` \`ON UPDATE
  RESTRICT\` (\`price_period_unit_currency_fkey\`, target unique key
  \`property_unit_tenant_id_id_currency_key\`). \`currency\` is set from the unit on insert; a unit
  currency change is refused while any season exists, also under concurrent saves (issue #151).`

### Step 3: Add the condition in `docs/conditional-docs.md`

- In the `supabase/app_docs/seasonal-prices.md` entry, append after the last condition (line 90):
  `    - When changing a unit's currency, \`price_period.currency\` or \`price_period_unit_currency_fkey\``

### Step 4: Format and check for em-dashes

- `yarn prettier --write supabase/app_docs/seasonal-prices.md docs/design/multi-tenant.md docs/conditional-docs.md`
- `grep -nP "\x{2014}" supabase/app_docs/seasonal-prices.md docs/design/multi-tenant.md docs/conditional-docs.md`
  must print nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `git diff origin/develop --stat` lists the three documentation files.
- `grep -n "price_period_unit_currency_fkey" supabase/app_docs/seasonal-prices.md docs/design/multi-tenant.md docs/conditional-docs.md` matches in all three files, and `grep -n "can still slip through" supabase/app_docs/seasonal-prices.md` prints nothing.

## Patch Scope

**Lines of code to change:** about 40 lines of Markdown, no code
**Risk level:** low
**Testing required:** formatting check only (`yarn prettier --check .`); no code, migration or test
changed, so typecheck, lint, unit, build and pgTAP results are unaffected.
