# Seasonal prices: price_period and the seasonal quote_stay

**Specifications:**

- specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md

## Overview

Milestone M3.3. A host sets a different nightly price for a date range of one unit (summer,
Christmas, a festival week). The table `price_period` stores those ranges as `[start_date, end_date)`,
with the same exclusive end as `blocked_date`. The database refuses two overlapping periods of one
unit, so every night has at most one seasonal price, even when two browser tabs save at the same
moment. `quote_stay` (M3.2) prices each night with the period that contains it.

## How it works

Migration: `supabase/migrations/20261216232420_seasonal_price_period.sql`.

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

Run with `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`.

## Notes

- The public stay page still shows only the base nightly price.
- Never edit the applied migration; change the table or `quote_stay` with a new migration.
- This change also touched `apps/web` (unit page section) and `apps/guest-communication-agent`
  (quote formatting, evals); `docs/design/multi-tenant.md` lists the exclusion constraint.
