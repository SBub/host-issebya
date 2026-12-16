# Feature: M3.3 Seasonal prices with a no-overlap constraint

## Metadata

issue_number: `96`
adw_id: `9023b4ad`
issue_json: `{"number":96,"title":"M3.3 Seasonal prices with a no-overlap constraint"}`

## Feature Description

A host sets a different nightly price for a date range of one unit (summer, Christmas, a festival
week). A new table `price_period` stores those ranges, `[start_date, end_date)` with the same
exclusive end as `blocked_date`. The database refuses two overlapping periods of one unit with a
GiST exclusion constraint, so every night has at most one seasonal price, even when two browser
tabs save at the same moment. Back-to-back periods are allowed.

The unit page of the dashboard gets a "Seasonal prices" section to list, add, edit and delete
periods. An overlap shows "These dates overlap <name>.", taken from the constraint error (SQLSTATE
`23P01`) followed by a lookup of the overlapping period; no pre-check decides it. An edit uses
compare-and-set on `updated_at`, like the unit form, and a stale edit shows the existing "Someone
else changed this. Reload to see their version." message.

`quote_stay` (M3.2) prices each night with the period that contains it, otherwise the unit's base
price, and each `nightly` row names the period that applied (`period`, null for the base price).
The agent's `get_quote` explains a mixed stay briefly ("2 nights at €100.00 and 1 night at
€140.00"). Offline eval cases cover a stay inside a season, a stay across a boundary and a stay
ending on a season's start date.

## User Story

As a host
I want to set a different nightly price for date ranges of a unit
So that guests are quoted the right price for every night, including stays that cross a season
boundary, without me answering by hand.

## Problem Statement

Today a unit has one `nightly_price_cents`. Hosts charge more in high season and on holidays, so
the agent's quote is wrong for those dates. Seasonal prices need a single source of truth per
night: two overlapping periods would make a night's price ambiguous, and an application pre-check
cannot prevent that under concurrent saves (two tabs both see "no overlap", both insert).

## Solution Statement

- One new migration: `btree_gist`, table `price_period` with `tenant_id`, composite foreign key
  `(tenant_id, property_unit_id)` to `property_unit (tenant_id, id)` on delete cascade,
  `check (end_date > start_date)`, `check (nightly_price_cents >= 0)`, a name check, the exclusion
  constraint `price_period_no_overlap EXCLUDE USING gist (property_unit_id WITH =,
daterange(start_date, end_date, '[)') WITH &&)`, `moddatetime` and tenant_id immutability
  triggers, RLS for members (select, insert, update, delete), column-level grants, and
  `create or replace function public.quote_stay` (same signature) pricing night by night with a
  `left join` on the containing period.
- The web app follows the Calendars section pattern (lib + server actions + section + client
  form): tenant_id always from the unit row re-read under RLS, overlap detected from the 23P01
  error and the constraint name (like `isDuplicateIcalFeed`), then one lookup query for the name of
  the overlapping period for the message. Edits go through `updateWithVersion` (adding
  `price_period` to `VersionedTable`).
- The agent parses the new `period` field, and `formatQuote` adds one summary line for a stay with
  more than one nightly price. The eval fixture store mirrors the SQL rule.
- pgTAP proves the constraint (including a real two-session race through dblink, modelled on
  `stripe_event_concurrent.test.sql`), the quote across a boundary and tenant isolation.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repository rules (yarn only, no em-dashes, never edit
  an applied migration, Conventional Commits with workspace scope).
- `docs/design/multi-tenant.md`: D2 (constraints table, "Other database rules": price copied into
  the booking), D5 (exclusion constraint pattern with `btree_gist` and `'[)'`), build plan section 9
  (M3). Add the `price_period` exclusion constraint to the database rules.
- `docs/conditional-docs.md`: index; entries for the new docs go at the end of the `supabase`,
  `apps/web` and `apps/guest-communication-agent` sections as appropriate.
- `supabase/app_docs/tenant-core-schema.md`: rules for a new tenant table, RLS, isolation tests.
- `supabase/app_docs/ical-import-schema.md`: the closest sibling table (`ical_feed`,
  `blocked_date`): composite FKs, triggers, grants pattern.
- `supabase/migrations/20261216194421_ical_import_sync.sql`: model for the table definition,
  composite FK to `property_unit (tenant_id, id)`, triggers, policies and column grants.
- `supabase/migrations/20261216203321_availability_quote.sql`: current `public.quote_stay`
  (to recreate with `create or replace`, same signature, comment, grants), `private.stay_error`,
  `private.assert_unit_calendar_access`.
- `supabase/migrations/20261216225247_availability_quote_follow_ups.sql`: latest migration; the new
  one must sort after it.
- `supabase/migrations/20261210140106_tenant_core_schema.sql`: extension style
  (`create extension if not exists ... with schema extensions`), `private.member_tenant_ids()`,
  `private.prevent_tenant_id_change()`.
- `supabase/tests/00000-test-helpers.sql`: `tests.seed_two_tenants`, `tests.authenticate_as`,
  `tests.authenticate_as_agent`, `tests.authenticate_as_anon`, `tests.clear_authentication`.
- `supabase/tests/quote_stay.test.sql`: exact jsonb expectation of a quote; gains the `period` key
  (an intended shape change, not a weakened test).
- `supabase/tests/availability_isolation.test.sql`, `supabase/tests/ical_feed.test.sql`,
  `supabase/tests/blocked_date.test.sql`: isolation test style.
- `supabase/tests/stripe_event_concurrent.test.sql`, `supabase/tests/outbox_claim_concurrent.test.sql`:
  dblink two-session pattern (connection string from `PGHOST`/`PGPORT`/`PGPASSWORD`,
  `pg_temp.wait_for_lock`, committed fixture through a `setup` session, cleanup at start and end).
- `supabase/tests/rls_enabled.test.sql`: catalog check; add `has_table('public', 'price_period')`
  and bump the plan count.
- `supabase/tests/optimistic_update.test.sql`: `updated_at` compare-and-set behaviour at SQL level.
- `apps/web/AGENTS.md`: anon key only, writes through server actions, `isUuid`, `failOnDbError`,
  `@/` imports only, never send `tenant_id` from the browser.
- `apps/web/app_docs/host-content-edits.md`: optimistic locking, `formView`, conflict and stale form
  messages.
- `apps/web/app_docs/unit-calendars.md`: the Calendars section of the unit page, the pattern this
  section copies.
- `apps/web/app_docs/integration-test-fixture.md`: rules for integration tests.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx`: the unit page; renders the new section.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.ts`,
  `calendars-section.tsx`, `ical-feed-form.tsx`, `actions.unit.test.ts`: the pattern to copy
  (section component, bound server actions, unit test with `fakeSupabase`).
- `apps/web/src/app/dashboard/units/actions.ts`: `updateUnitAction`, the stale-edit flow to mirror
  (`readLoadedVersion`, `STALE_FORM_TEXT`, `CONFLICT_TEXT`, `NOT_FOUND_TEXT`).
- `apps/web/src/app/dashboard/kb-form.tsx`, `form-message.tsx`: a client form with
  `useActionState`, `formView` and the hidden `loaded_updated_at`.
- `apps/web/src/lib/optimistic-update.ts`: `updateWithVersion`, `VersionedTable` (add
  `"price_period"`).
- `apps/web/src/lib/db-errors.ts`: add `isPricePeriodOverlap` next to `isDuplicateIcalFeed`.
- `apps/web/src/lib/form-values.ts`: `priceToCents`, `Parsed`, `RawValues`.
- `apps/web/src/lib/unit-display.ts`: `priceInputValue` (cents to input string).
- `apps/web/src/lib/ical-feeds.ts`: `addIcalFeed` (tenant_id from the unit row), `removeIcalFeed`.
- `apps/web/src/lib/form-state.ts`: `FormState`, `nextFormState`, `formView`.
- `apps/web/src/testing/fake-supabase.ts`: fake client for action unit tests.
- `apps/web/tests/integration/host-content.integration.test.ts`, `local-supabase.ts`: integration
  test pattern against the local stack (`skipOrFail`).
- `apps/guest-communication-agent/AGENTS.md`, `ENGINEERING.md`: tool tiers, comment rules.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the quote tool and
  SQL; it names M3.3 as the extension point inside `quote_stay`.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`: how to add eval cases.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts`: `QuoteResult`, `quoteRowSchema`,
  `quoteStay` mapping.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts`: `formatQuote`, `nightlyLines`.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts`: `formatPrice`; the quote rules.
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`,
  `agent-db.unit.test.ts`, `fake-agent-db.ts`: tests to extend.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts`, `fixture-store.ts`,
  `fixtures/one-room.ts`, `cases/availability.ts`: eval fixture, SQL mirror and cases.

### New Files

- `supabase/migrations/<timestamp>_seasonal_price_period.sql` (created with
  `yarn supabase migration new seasonal_price_period`).
- `supabase/tests/price_period.test.sql`: schema, constraints, back-to-back, RLS, isolation,
  privileges.
- `supabase/tests/price_period_concurrent.test.sql`: two sessions insert overlapping periods,
  exactly one commits.
- `supabase/tests/quote_stay_seasonal.test.sql`: quote inside, across and ending on a season start.
- `apps/web/src/lib/price-periods.ts` and `apps/web/src/lib/price-periods.unit.test.ts`.
- `apps/web/src/app/dashboard/units/[unitId]/prices/actions.ts` and `actions.unit.test.ts`.
- `apps/web/src/app/dashboard/units/[unitId]/prices/seasonal-prices-section.tsx`.
- `apps/web/src/app/dashboard/units/[unitId]/prices/price-period-form.tsx`.
- `apps/web/tests/integration/price-periods.integration.test.ts`.
- `supabase/app_docs/seasonal-prices.md` (feature doc, written by the document phase; listed here so
  the index entry is not forgotten).

## Implementation Plan

### Phase 1: Foundation

The migration: extension, table, constraint, triggers, RLS, grants, and the new `quote_stay`. Then
the pgTAP tests that prove the constraint, the race, the quote and isolation. Everything else reads
from this.

### Phase 2: Core Implementation

The web lib (parse, load, create, update with version, delete, overlap lookup and message) and the
server actions, then the section and the client form on the unit page.

### Phase 3: Integration

The agent: parse `period`, summarise a mixed stay in `formatQuote`, mirror the rule in the eval
fixture store, add the three eval cases. Update the design doc and the docs index.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration

- Run `yarn supabase migration new seasonal_price_period`. Never edit an existing migration.
- Header comment in the style of the other migrations (issue #96, D2 and D5), no em-dashes.
- `create extension if not exists btree_gist with schema extensions;`
- `create table public.price_period`:
  - `id uuid primary key default gen_random_uuid()`
  - `tenant_id uuid not null references public.tenant (id) on delete cascade`
  - `property_unit_id uuid not null`
  - `name text not null`, `constraint price_period_name_check check (char_length(btrim(name)) between 1 and 100)`
  - `start_date date not null`, `end_date date not null` (exclusive, comment it)
  - `nightly_price_cents integer not null`, `constraint price_period_price_check check (nightly_price_cents >= 0)`
  - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`
  - `constraint price_period_end_after_start check (end_date > start_date)`
  - `constraint price_period_unit_fkey foreign key (tenant_id, property_unit_id) references public.property_unit (tenant_id, id) on delete cascade`
  - `constraint price_period_no_overlap exclude using gist (property_unit_id with =, daterange(start_date, end_date, '[)') with &&)`
    (the web app matches this name; comment that `'[)'` allows back-to-back periods).
- `create index price_period_tenant_id_idx on public.price_period (tenant_id);` (the GiST index of the
  constraint serves the per-unit lookup by date).
- Triggers: `price_period_updated_at` (`extensions.moddatetime (updated_at)`) and
  `price_period_tenant_id_immutable` (`private.prevent_tenant_id_change()`), as on `ical_feed`.
- `comment on table` naming the constraint and the RLS rule.
- RLS: `alter table public.price_period enable row level security;` and four policies `to
authenticated` (`price_period_select_member`, `_insert_member`, `_update_member` with `using` and
  `with check`, `_delete_member`), each on `tenant_id in (select private.member_tenant_ids())`.
  No agent, guest or anon policy (`quote_stay` is security definer and reads the table itself).
- Privileges: `revoke all on table public.price_period from anon, authenticated;`
  `grant select, delete on table public.price_period to authenticated;`
  `grant insert (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents) on public.price_period to authenticated;`
  `grant update (name, start_date, end_date, nightly_price_cents) on public.price_period to authenticated;`
  (a period never moves to another unit; delete and re-add instead).
- `create or replace function public.quote_stay(unit_id uuid, check_in date, check_out date, guests integer)`
  with the same body as in `20261216203321_availability_quote.sql` except the nightly aggregation:
  ```sql
  select
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'date', n.day,
          'price_cents', coalesce(pp.nightly_price_cents, v_unit.nightly_price_cents),
          'period', pp.name
        )
        order by n.day
      ),
      count(*)::integer,
      sum(coalesce(pp.nightly_price_cents, v_unit.nightly_price_cents)::bigint)::bigint
    into v_nightly, v_nights, v_total
    from pg_catalog.generate_series(0, quote_stay.check_out - quote_stay.check_in - 1) as g (i)
    cross join lateral (select quote_stay.check_in + g.i as day) as n
    left join public.price_period pp
      on pp.property_unit_id = quote_stay.unit_id
     and pp.start_date <= n.day
     and pp.end_date > n.day;
  ```
  At most one period matches a night because of `price_period_no_overlap`. Keep `security definer`,
  `set search_path = ''`, the access check first, the error order, and repeat the `comment on
function` (mention the `period` key: the period name or null for the base price), `revoke` and
  `grant execute ... to authenticated` exactly as before.
- Comment in the migration: M4's booking copies the quoted nightly rows, so a later period change
  does not change an existing booking.

### 2. pgTAP: table, constraint and isolation (`supabase/tests/price_period.test.sql`)

- `tests.seed_two_tenants()`; insert as owner A on unit A.
- Schema: `has_table`, `col_not_null` for each required column, the `end_date > start_date` check
  (`throws_ok ... '23514'` for equal and reversed dates), the price check (`-1` refused, `0` allowed),
  a blank name refused.
- Constraint: a period overlapping an existing one by one night is refused with `'23P01'` and the
  message containing `price_period_no_overlap` (pins the name the web app matches); a period fully
  inside another refused; back-to-back (`end_date` of the first = `start_date` of the second)
  allowed; the same dates on another unit (unit A3 created in the test, or unit B as owner B)
  allowed; an update that moves a period onto another is refused with `'23P01'`.
- RLS and isolation: owner A and staff A select, insert, update and delete periods of unit A; owner
  B sees zero rows of tenant A and an update or delete by owner B affects zero rows; owner A cannot
  insert with `tenant_id` of B or for unit B (`42501`, or the composite FK `23503` for a mismatched
  pair); a stranger, guest X, the agent token (with and without conversation) and anon read nothing
  (anon gets `42501` from the missing grant); `tenant_id` cannot be changed (immutability trigger);
  `property_unit_id` is not updatable (`42501` from the column grant).
- Cascade: deleting unit A (as service role / cleared auth) deletes its periods.

### 3. pgTAP: concurrent insert (`supabase/tests/price_period_concurrent.test.sql`)

- Copy the header LANDMINE comment and connection setup of `stripe_event_concurrent.test.sql`
  (`\getenv` of `PGHOST`, `PGPORT`, `PGPASSWORD`, defaults `supabase_db_host-issebya`, `5432`,
  `postgres`), `create extension if not exists dblink with schema extensions`,
  `pg_temp.wait_for_lock`.
- Through the `setup` connection, delete then commit a fixture tenant, property and unit with fixed
  UUIDs unique to this file (cleanup at start and at the end).
- `holder`: `begin`, insert period "Summer" `[2030-07-01, 2030-08-01)`, keep the transaction open.
- `racer`: create `pg_temp.try_insert()` returning `'committed'` after inserting "Peak"
  `[2030-07-15, 2030-07-20)`, or `'23P01'` on `exclusion_violation`; `dblink_send_query('racer',
'select pg_temp.try_insert()')`; `wait_for_lock(racer pid)` proves the racer waits on the
  holder's uncommitted row; `holder` commits; read the racer's result with `dblink_get_result`
  (and the extra clearing call).
- Assert: holder committed; racer got `23P01`; through `setup`, exactly one period exists for the
  unit and it is "Summer".
- Clean up through `setup`, `dblink_disconnect` all connections, `finish()`, `rollback`.

### 4. pgTAP: seasonal quote (`supabase/tests/quote_stay_seasonal.test.sql`)

- Reuse the `tests.local_day(offset)` helper (create it in the file as `quote_stay.test.sql` does).
- Unit A base 10000 cents; insert period "Christmas" `[local_day(20), local_day(25))` at 14000.
- Stay `[local_day(18), local_day(21))`: nightly rows 10000 null, 10000 null, 14000 "Christmas";
  `total_cents` 34000 (exact jsonb with `is`).
- Stay fully inside `[local_day(21), local_day(23))`: two nights at 14000, total 28000, both
  `period` "Christmas".
- Stay ending exactly on the season start `[local_day(17), local_day(20))`: no seasonal night,
  total 30000, every `period` null.
- Stay starting on the season end day `[local_day(25), local_day(27))`: base price (exclusive end).
- Two back-to-back periods inside one stay are each applied to their own nights.
- A period with price 0 gives a free night (coalesce does not fall back on 0).
- The agent token of conversation A gets the seasonal price (security definer reads the table even
  though the agent has no policy on it); unit B's periods never affect unit A's quote.

### 5. Update existing pgTAP tests

- `supabase/tests/quote_stay.test.sql`: add `'period', null` to each expected nightly object of the
  first assertion (the return shape gained a key on purpose). Nothing else changes.
- `supabase/tests/rls_enabled.test.sql`: add `has_table('public', 'price_period', ...)` and increase
  `plan(...)` by one.

### 6. Web lib (`apps/web/src/lib/price-periods.ts`)

- Constants: `PRICE_PERIOD_NAME_TEXT`, `PRICE_PERIOD_DATES_TEXT` ("Enter a start date and an end
  date after it."), `PRICE_PERIOD_PRICE_TEXT` (reuse the unit price wording),
  `PRICE_PERIOD_ADDED_TEXT`, `OVERLAP_FALLBACK_TEXT` ("These dates overlap another seasonal
  price.").
- `overlapText(name: string): string` returns `` `These dates overlap ${name}.` ``.
- `parsePricePeriodForm(formData): Parsed<PricePeriodValue>`: `name` trimmed 1 to 100 chars;
  `start_date` and `end_date` real ISO dates (`YYYY-MM-DD`, round-trip checked) and `end > start`;
  `nightly_price` through `priceToCents` from `form-values.ts`. Never reads `tenant_id`,
  `property_unit_id` or `id`.
- `pricePeriodFormValues(row)`: raw values for an edit form (`priceInputValue`).
- `PricePeriodRow` type: `id, name, start_date, end_date, nightly_price_cents, updated_at`.
- `loadPricePeriods(supabase, unitId)`: ordered by `start_date`; errors through `failOnDbError`.
- `addPricePeriod(supabase, unitId, value)`: re-read the unit under RLS for `tenant_id` (as
  `addIcalFeed`), insert; returns `created | not_found | error`.
- `updatePricePeriod(supabase, periodId, loadedUpdatedAt, value)`: `updateWithVersion(supabase,
"price_period", ...)` with the four editable columns.
- `removePricePeriod(supabase, unitId, periodId)`: delete by id and unit, `removed | not_found | error`.
- `findOverlappingPeriodName(supabase, unitId, start, end, excludeId?)`: one select of `name` where
  `property_unit_id = unitId`, `start_date < end`, `end_date > start`, `id <> excludeId` when given,
  order by `start_date`, limit 1; returns the name or null (null on a read error too: the message
  falls back).
- `pricePeriodErrorText(supabase, unitId, value, error, excludeId?)`: when
  `isPricePeriodOverlap(error)`, looks up the name and returns `overlapText(name)` or
  `OVERLAP_FALLBACK_TEXT`; otherwise `dbErrorText(error)`. Only called after the database refused
  the write.
- In `apps/web/src/lib/db-errors.ts`: `isPricePeriodOverlap(error)` = `code === "23P01"` and the
  message includes `"price_period_no_overlap"` (pinned by `price_period.test.sql`).
- In `apps/web/src/lib/optimistic-update.ts`: add `"price_period"` to `VersionedTable`.
- Add the date-range display helper if needed (for example "1 Jul 2030 to 1 Aug 2030 (end not
  included)").

### 7. Server actions (`apps/web/src/app/dashboard/units/[unitId]/prices/actions.ts`)

- `"use server"`. Every route id through `isUuid` (`notFound()` otherwise).
- `addPricePeriodAction(unitId, prev, formData)`: parse; `addPricePeriod`; `created` revalidates
  `unitPath(unitId)` and returns `saved`; `not_found` returns `NOT_FOUND_TEXT`; `error` returns the
  text from `pricePeriodErrorText` with the user's values kept.
- `updatePricePeriodAction(unitId, periodId, prev, formData)`: mirror `updateUnitAction`: missing
  `loaded_updated_at` returns `STALE_FORM_TEXT` without a database call; `conflict` returns
  `CONFLICT_TEXT` and keeps `updatedAt: loaded`; `not_found` returns `NOT_FOUND_TEXT`; `error`
  through `pricePeriodErrorText(..., excludeId = periodId)`; `saved` revalidates and returns the new
  `updated_at`.
- `removePricePeriodAction(unitId, periodId)`: as `removeIcalFeedAction` (`failOnDbError` on error,
  `notFound()` when nothing was deleted, revalidate).

### 8. Section and form

- `price-period-form.tsx` (`"use client"`): like `kb-form.tsx`, `useActionState` + `formView`,
  hidden `loaded_updated_at` when editing; inputs `name` (text, required, maxLength 100),
  `start_date` and `end_date` (`type="date"`, required; label the end "End date (not included: the
  first night at the base price again)"), `nightly_price` (text, like the unit form), submit button,
  `FormMessage`. An add form keys on `view.key` so it resets after a save.
- `seasonal-prices-section.tsx`: `<section aria-labelledby="seasonal-prices-heading">`, `<h2>Seasonal
prices</h2>`, one sentence explaining that a night inside a period uses its price and every other
  night the unit's nightly price; the add form; "No seasonal prices yet." when empty; otherwise a
  list with name, dates and price (format cents with the unit's currency), an "Edit" `<details>`
  holding an edit `PricePeriodForm` bound to `updatePricePeriodAction`, and a "Delete" form bound
  to `removePricePeriodAction`.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx`: `loadPricePeriods(supabase, unit.id)` and
  render `<SeasonalPricesSection unitId currency periods />` between the unit form and the
  Calendars section.

### 9. Web tests

- `apps/web/src/lib/price-periods.unit.test.ts`: parse (blank name, end not after start, invalid
  date like `2030-02-30`, bad price, a forged `tenant_id` field ignored); `overlapText`;
  `isPricePeriodOverlap` true only for 23P01 with the constraint name (false for 23505, for 23P01
  with another constraint).
- `apps/web/src/app/dashboard/units/[unitId]/prices/actions.unit.test.ts` (copy the mocks of the
  calendars test):
  - add: `tenant_id` comes from the unit row, never from the form;
  - add overlap: the insert returns `{ code: "23P01", message: '... "price_period_no_overlap" ...' }`,
    the lookup returns `{ name: "Summer" }`: state is `error` with "These dates overlap Summer." and
    the values are kept; assert the lookup ran only after the insert (no pre-check: the first call
    on `price_period` is the insert);
  - add overlap with an empty lookup: the fallback text;
  - edit overlap: the lookup excludes the edited period id;
  - stale edit: update returns zero rows, the re-read finds the row: `conflict` with `CONFLICT_TEXT`
    and `updatedAt` equal to the loaded value;
  - missing `loaded_updated_at`: `STALE_FORM_TEXT` and no database call;
  - deleted period on edit: `NOT_FOUND_TEXT`;
  - remove: not found calls `notFound()`;
  - a non-uuid unit or period id: `notFound()`.
- `apps/web/tests/integration/price-periods.integration.test.ts`: against the local stack (skip via
  `skipOrFail`), signed in as the seeded host as `host-content.integration.test.ts` does, on a
  property and unit the test creates and deletes in `finally`: add "Summer", add an overlapping
  "Peak" and get "These dates overlap Summer." from the real PostgREST 23P01 error; add a
  back-to-back period successfully; two edits from the same loaded `updated_at`: the second gets
  `conflict`.

### 10. Agent: parse and explain a mixed stay

- `src/tenant-agent/agent-db.ts`: `quoteRowSchema` nightly item gains `period: z.string().nullable()`
  (required: the database always sends it now); `QuoteResult.nightly` items gain
  `period: string | null`; map it in `quoteStay`. Update `tests/tenant-agent/fake-agent-db.ts` and
  any fixtures constructing `nightly`.
- `src/tenant-agent/quote-tool.ts`:
  - `nightlyLines` groups consecutive nights with the same price and the same period, and names the
    period: `- 2 nights from 2027-02-20 x €90.00 (Carnival)`; the base price stays unnamed.
  - When the stay has more than one distinct nightly price, add one line before the total:
    `Mixed rates: 2 nights at €100.00 and 1 night at €140.00. Explain this briefly to the guest.`
    (counts per price in order of first appearance, joined with ", " and a final " and ").
  - Keep `NOT_A_BOOKING_TEXT` and the availability gate unchanged.
- `src/tenant-agent/prompt.ts`: in the quote rules, one sentence: when a quote has mixed rates,
  give the split in one short sentence, then the total.
- `tests/tenant-agent/quote-tool.unit.test.ts`: a single-price quote has no "Mixed rates" line; a
  stay across a boundary lists both groups with the period name and the line "2 nights at €100.00
  and 1 night at €140.00"; three prices produce "a, b and c"; two separate base-price runs around a
  season are grouped per price in the summary.
- `tests/tenant-agent/agent-db.unit.test.ts`: `quoteStay` maps `period`, and a row without `period`
  is refused as an unexpected result.

### 11. Evals

- `evals/tenant-agent/types.ts`: `FixtureUnit` gains `pricePeriods?: { name: string; start: string;
end: string; nightlyPriceCents: number }[]` (end exclusive).
- `evals/tenant-agent/fixture-store.ts`: `quoteStay` prices each night with the period containing
  it (`start <= date < end`), else the base price, and sets `period`; update the comment that it
  mirrors the seasonal `quote_stay`.
- `evals/tenant-agent/fixtures/one-room.ts`: Blue Room gains `pricePeriods: [{ name: "Carnival",
start: "2027-02-20", end: "2027-02-25", nightlyPriceCents: 9000 }]` (after the busy range, so
  the existing cases do not change).
- `evals/tenant-agent/cases/availability.ts` (update the header comment):
  - `availability-season-inside`: 21 to 23 February 2027, 2 guests: `toolsCalled` both tools,
    `mustInclude: ["180"]`.
  - `availability-season-boundary`: 18 to 21 February 2027, 2 guests: two nights at 65 and one at
    90: `mustInclude: ["220"]`, `mustIncludeAny: ["90"]`.
  - `availability-season-ends-on-start`: 17 to 20 February 2027, 2 guests: three base nights,
    `mustInclude: ["195"]`, `mustNotInclude: ["90", "Carnival"]`.
- Do not run the real-model eval (`yarn workspace guest-communication-agent eval` costs money); the
  offline smoke test inside `yarn turbo run test` covers the cases' shape. Note in the PR that the
  owner may refresh `evals/baseline.json`.

### 12. Documentation

- `docs/design/multi-tenant.md`: under "Other database rules", add the `price_period` exclusion
  constraint (`EXCLUDE USING gist (property_unit_id WITH =, daterange(start_date, end_date, '[)')
WITH &&)`) and that `quote_stay` prices each night by the containing period.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the `period` field
  and the mixed-rates line.
- The document phase writes `supabase/app_docs/seasonal-prices.md` and appends its
  `docs/conditional-docs.md` entry at the end of the `supabase` section (when changing
  `price_period`, its constraint or RLS; when changing how `quote_stay` picks a night's price; when
  handling the 23P01 overlap message on the unit page). No em-dashes anywhere.

### 13. Browser review evidence (no E2E suite)

The profile has no E2E suite and `web` is not started by ADW, so no spec is added. The reviewer
checks from the diff and test output. For when the app is opened locally: `/dashboard/units/<unitId>`
(seeded demo unit), desktop 1280 px and mobile 390 px: the "Seasonal prices" section below the unit
form lists name, dates and price, adds a period, shows "These dates overlap <name>." for an
overlapping one, and "Someone else changed this. Reload to see their version." when an edit is
saved from a second, older tab.

### 14. Run the validation commands

Run every command in `Validation Commands` and fix any failure without weakening a rule, type,
policy or test.

## Testing Strategy

### Unit Tests

- `apps/web/src/lib/price-periods.unit.test.ts`: parsing, overlap detection by SQLSTATE and
  constraint name, the overlap message.
- `apps/web/src/app/dashboard/units/[unitId]/prices/actions.unit.test.ts`: overlap message from the
  23P01 error plus lookup (no pre-check), fallback text, stale edit conflict, stale form, not found,
  tenant_id from the unit row.
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`: mixed-rate summary
  and period names in the nightly lines.
- `apps/guest-communication-agent/tests/tenant-agent/agent-db.unit.test.ts`: the `period` field.

### Test Coverage

- `supabase/tests/price_period.test.sql` (pgTAP): an overlapping insert or update is refused with
  23P01 naming `price_period_no_overlap`, back-to-back is allowed, RLS isolates tenants; nothing
  covers this table today.
- `supabase/tests/price_period_concurrent.test.sql` (pgTAP, dblink): two sessions inserting
  overlapping periods let exactly one commit; would fail with any application-level check instead of
  the constraint.
- `supabase/tests/quote_stay_seasonal.test.sql` (pgTAP): a stay across a boundary is priced night by
  night with the period name, a stay ending on the season start has no seasonal night; fails on the
  current base-price-only `quote_stay`.
- `supabase/tests/quote_stay.test.sql` and `rls_enabled.test.sql` (pgTAP, updated): the `period`
  key in the quote shape and RLS on the new table.
- `apps/web/src/app/dashboard/units/[unitId]/prices/actions.unit.test.ts` (Vitest unit): the
  overlap message and the stale-edit path required by the issue.
- `apps/web/src/lib/price-periods.unit.test.ts` (Vitest unit): form parsing and error mapping.
- `apps/web/tests/integration/price-periods.integration.test.ts` (Vitest integration): the real
  PostgREST 23P01 error is recognised and turned into the named message; a real lost update is a
  conflict.
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts` and
  `agent-db.unit.test.ts` (Vitest unit): the mixed-stay explanation and the parsed `period`.
- Eval cases in `evals/tenant-agent/cases/availability.ts`: real-model behaviour, run by the owner
  only; the offline smoke test checks they load.

### Edge Cases

- Back-to-back periods (`end_date` of one = `start_date` of the next) are allowed and each prices
  its own nights.
- A stay ending on a season's start date has no seasonal night; a stay starting on a season's end
  date is at the base price.
- A period with price 0 (free nights) is applied, not treated as missing.
- Editing a period onto another period's dates is refused (23P01) and the message names the other
  period, never the edited one (lookup excludes its id).
- The overlapping period is deleted between the error and the lookup: fallback text.
- Two tabs insert overlapping periods at the same moment: exactly one commits.
- A stale edit (another tab saved first) and an edit of a deleted period.
- End date equal to or before start date; impossible dates (`2030-02-30`); a blank name; a negative
  or three-decimal price.
- Another tenant's period never affects a quote; the agent token prices with periods it cannot
  read directly.
- Deleting a unit cascades its periods.
- Quote of 365 nights with periods still sums in `bigint` without overflow.

## Acceptance Criteria

- One new migration; no applied migration edited; `btree_gist` enabled; `price_period` has
  `tenant_id`, composite FK, `end_date > start_date`, `nightly_price_cents >= 0`, the
  `price_period_no_overlap` exclusion constraint, RLS enabled with member policies and column
  grants.
- pgTAP: overlapping insert refused, back-to-back allowed, concurrent overlapping inserts in two
  sessions let exactly one commit, a quote across a boundary is priced night by night, isolation
  holds; all of `yarn supabase test db` passes.
- `quote_stay` keeps its signature, access rule and error codes; each nightly row has `period`.
- The unit page shows "Seasonal prices" with list, add, edit and delete; an overlap shows "These
  dates overlap <name>." from the 23P01 error and a lookup, never a pre-check; a stale edit shows
  "Someone else changed this. Reload to see their version."
- `get_quote` explains a mixed stay briefly ("2 nights at €100.00 and 1 night at €140.00").
- Three eval cases added (inside, across, ending on the start date).
- Unit tests for the overlap message and the stale-edit path exist and pass.
- Typecheck, lint, format, knip, tests and build pass. No em-dashes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of the web lib, actions, section and the agent's quote types.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint rules including `@/` imports in `apps/web/src`.
- `yarn prettier --check .` - formatting of every changed file, including the plan and SQL.
- `yarn knip` - no unused export (new lib helpers must all be used).
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit tests, the eval smoke test, and the integration tests when the local stack runs.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - production build of both apps.
- `yarn turbo run build` - unfiltered build, since `supabase/` changed.
- `yarn supabase start` - start (or reuse) this project's local database.
- `yarn supabase db reset` - apply every migration, including the new one, to the local database.
- `yarn supabase test db` - all pgTAP tests, including the new constraint, race, quote and isolation tests.
- `grep -rnP "\x{2014}" supabase/migrations apps/web/src apps/guest-communication-agent/src apps/guest-communication-agent/evals specs docs supabase/tests || true` - must print nothing (no em-dashes).

## Notes

- New dependency: none. `btree_gist` is a Postgres contrib extension enabled in the migration, not
  a package.
- Commits: `db` scope for `supabase/`, `web` changes under `apps/web` scope name as the workspace
  (`web`), `guest-communication-agent` for the agent; a multi-workspace commit has no scope.
- M4: the booking copies the quoted nightly rows (`date`, `price_cents`, `period`) into the booking,
  so a later period change does not change an existing booking (D2 "Price copied into the
  booking").
- `quote_stay` remains security definer: the agent token needs no policy on `price_period`; members
  read the table directly under RLS for the dashboard.
- The public stay page does not show seasonal prices in this issue; it still shows the base nightly
  price. A later issue may show "from" prices.
- `evals/baseline.json` has no row for the new cases until the owner runs the eval with
  `--update-baseline`.
