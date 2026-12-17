# Seasonal prices: price_period and the seasonal quote_stay

**Specifications:**

- specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md
- specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md

## Overview

Milestone M3.3. A host sets a different nightly price for a date range of one unit (summer,
Christmas, a festival week). The table `price_period` stores those ranges as `[start_date, end_date)`,
with the same exclusive end as `blocked_date`. The database refuses two overlapping periods of one
unit, so every night has at most one seasonal price, even when two browser tabs save at the same
moment. `quote_stay` (M3.2) prices each night with the period that contains it.

## How it works

Migration: `supabase/migrations/20261216232420_seasonal_price_period.sql`.

Migration `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql` (issue #127) drops and
recreates `public.get_public_unit(unit_id)` with one more column, `has_seasonal_prices` (boolean):
true when the unit has a `price_period` that has not ended yet in the property's time zone. Only that
boolean is exposed, never a period name, date or price; every other column is unchanged.

- `price_period`: `tenant_id`, `property_unit_id` (composite foreign key `(tenant_id, property_unit_id)`
  to `property_unit (tenant_id, id)`, on delete cascade), `name` (1 to 100 characters after trim),
  `start_date`, `end_date` (exclusive), `nightly_price_cents` (>= 0), `created_at`, `updated_at`.
  `end_date > start_date` is checked.
- `price_period_no_overlap`: `EXCLUDE USING gist (property_unit_id WITH =, daterange(start_date,
end_date, '[)') WITH &&)` (needs `btree_gist`). Back-to-back periods are allowed. An overlap fails
  with SQLSTATE `23P01` and a message naming this constraint; the web app matches both.
- Triggers: `moddatetime` on `updated_at` (the compare-and-set token of edits) and
  `private.prevent_tenant_id_change()`.
- RLS: four policies for members of the tenant (select, insert, update, delete). No guest, anon or
  agent policy. Grants: select and delete; insert on the six writable columns; update only on
  `name`, `start_date`, `end_date` and `nightly_price_cents` (a period never moves to another unit:
  delete and add again).
- `public.quote_stay(unit_id, check_in, check_out, guests)`: recreated with the same signature,
  access check, error codes and grants. It left-joins the period containing each night
  (`start_date <= night < end_date`) and uses `coalesce(period price, base price)`, so a price of 0
  is a free night, not a fallback. Each `nightly` row is `{date, price_cents, period}`, `period`
  being the period name or null for the base price. It stays `security definer`, which is why the
  agent token needs no policy on `price_period`.
- M4 note: a booking will copy the quoted nightly rows, so a later period change does not change
  an existing booking.

Consumers:

- `apps/web/src/lib/price-periods.ts` and `apps/web/src/app/dashboard/units/[unitId]/prices/`: the
  "Seasonal prices" section of the unit page (list, add, edit, delete). `tenant_id` always comes from
  the unit row re-read under RLS. There is no overlap pre-check: the insert or update runs, and only
  on `23P01` with the constraint name does a lookup find the overlapping period for the message
  "These dates overlap <name>." (a fallback text when the lookup finds nothing). Edits use
  `updateWithVersion` on `updated_at`; a stale edit shows the existing conflict message.
  `isPricePeriodOverlap` is in `apps/web/src/lib/db-errors.ts`.
- Price cap (issue #127): `priceToCents` in `apps/web/src/lib/form-values.ts` returns null above
  `MAX_PRICE_CENTS` (10 000 000 cents, 100000 per night); the unit form and the seasonal price form
  share the message `NIGHTLY_PRICE_TEXT` ("Enter a nightly price from 0 to 100000, like 120 or
  120.50 (at most two decimals)."); `PRICE_PERIOD_PRICE_TEXT` is the same text.
- Scoped edit: `updatePricePeriod(supabase, unitId, periodId, ...)` passes
  `{ property_unit_id: unitId }` as the `scope` of `updateWithVersion`, so both the update and the
  conflict re-read filter on the unit; a period of another unit is "not found", never saved (RLS
  scopes to the tenant, not the unit).
- Name hint: the seasonal price Name field shows "Guests may see this name." (the agent names the
  period in a quote).
- Currency refusal: `updateUnit` in `apps/web/src/lib/host-content.ts` re-reads the stored currency;
  if the form changes it while the unit has any `price_period`, it returns
  `{ status: "currency_locked", currency }` and the unit action shows `seasonalCurrencyText`
  ("This unit has seasonal prices in <currency>. Delete or change them first."), with no update. It
  is an app-level check: a period added between the read and the update can still slip through.
- Guest page: `apps/web/src/app/stay/[unitId]/page.tsx` shows "from <base price> per night" when
  `has_seasonal_prices` is true, otherwise "<base price> per night".
- Agent: the facts label the unit price "Base nightly price" and the prompt sends dated price
  questions to `get_quote` (see `tenant-agent-availability-quote.md`).
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts` and `agent-db.ts`: parse `period`
  and explain a mixed stay; see `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`.
- `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts`: mirrors the SQL rule for the
  offline eval cases.

## How to Use

1. Open `/dashboard/units/<unitId>` and use the "Seasonal prices" section.
2. Enter a name, a start date, an end date (the first night at the base price again) and a nightly
   price, then save.
3. Nights inside a period use its price; every other night uses the unit's nightly price.

## Configuration

None. `btree_gist` is enabled by the migration.

## Testing

- `supabase/tests/price_period.test.sql`: schema, checks, overlap refused with `23P01` naming the
  constraint, back-to-back allowed, RLS, isolation, grants, cascade.
- `supabase/tests/price_period_concurrent.test.sql`: two real sessions (dblink) insert overlapping
  periods; exactly one commits.
- `supabase/tests/quote_stay_seasonal.test.sql`: quote inside a season, across a boundary, ending on
  a season start, starting on a season end, free nights, agent token.
- `supabase/tests/quote_stay.test.sql` and `rls_enabled.test.sql`: updated for the `period` key and
  the new table.
- `apps/web/src/lib/price-periods.unit.test.ts`, `prices/actions.unit.test.ts` and
  `apps/web/tests/integration/price-periods.integration.test.ts`.
- Issue #127: `supabase/tests/get_public_unit.test.sql` (`has_seasonal_prices` true, false,
  past-only), `apps/web/src/app/stay/[unitId]/page.unit.test.ts`, `form-values.unit.test.ts` (price
  cap), `apps/web/src/app/dashboard/units/actions.unit.test.ts` (currency refusal) and
  `optimistic-update.unit.test.ts` (scope).

Run with `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`.

## Notes

- The public stay page shows "from <base price> per night" while the unit has a seasonal price that
  has not ended (`has_seasonal_prices`), even if a season is cheaper than the base price; it never
  shows a period price.
- Never edit the applied migration; change the table or `quote_stay` with a new migration.
- This change also touched `apps/web` (unit page section) and `apps/guest-communication-agent`
  (quote formatting, evals); `docs/design/multi-tenant.md` lists the exclusion constraint.
