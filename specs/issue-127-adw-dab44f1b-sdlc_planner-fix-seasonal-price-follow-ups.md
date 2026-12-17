# Bug: M3.3 seasonal price follow-ups (base price as nightly rate, price overflow, period names, currency change, unscoped edit)

## Metadata

issue_number: `127`
adw_id: `dab44f1b`
issue_json: `{"number":127,"title":"M3.3 follow-ups: base price shown as the nightly rate, integer overflow message, period names visible to guests, currency change, unscoped edit"}`

## Bug Description

Five follow-ups from the review of PR #120 (M3.3 seasonal prices). The design limit "a quote is not
stored and has no expiry" is out of scope (tracked for M4).

1. **Base price presented as the nightly rate.** `apps/guest-communication-agent/src/tenant-agent/prompt.ts:57`
   writes `Nightly price: €120.00` into the facts, and the rule at `prompt.ts:73` says "The nightly
   price in the facts may be quoted only as the price per night". A guest asking "what is your
   nightly rate in August?" can be told 120 without `get_quote`, while August costs 150. The guest
   page (`apps/web/src/app/stay/[unitId]/page.tsx:150`) shows "€120.00 per night" even when
   seasonal prices apply.
   Expected: the facts say it is the base price, the model calls `get_quote` for any price question
   about specific dates or months, and the guest page says "from €120.00 per night" when the unit
   has future seasonal prices.
2. **Large price gives a raw Postgres error.** `priceToCents` in `apps/web/src/lib/form-values.ts`
   accepts up to 8 whole digits (`/^\d{1,8}$/`): `99999999` becomes 9,999,999,900 cents, above the
   Postgres `integer` maximum (2,147,483,647). The host sees
   `Could not save: value "9999999900" is out of range for type integer`.
   Expected: a friendly validation message before any database call, on both the unit form and
   the seasonal price form.
3. **Period names reach guests.** `quote-tool.ts` appends the host's period name to each nightly
   line (`- 2 nights from 2027-02-20 x €90.00 (Carnival)`), and the model may repeat it. The host is
   not told. Expected: a hint under the Name field of the seasonal price form, "Guests may see this
   name." (the issue picks the hint; the tool output keeps the name).
4. **Changing the unit currency silently changes every seasonal price.** `price_period` has no
   currency column; `quote_stay` uses `property_unit.currency`. Switching a unit from EUR to USD
   re-labels every seasonal price. Expected: the unit update refuses with
   "This unit has seasonal prices in EUR. Delete or change them first."
5. **Edit not scoped to the route's unit.** `updatePricePeriod` (`apps/web/src/lib/price-periods.ts`)
   goes through `updateWithVersion`, which filters on `id` and `updated_at` only. A host with two
   units can post an edit to `/dashboard/units/<A>` with the id of a period of unit B and it is
   saved (RLS allows it: same tenant). Delete is already scoped with `.eq("property_unit_id", unitId)`.
   Expected: the update only touches a period of the route's unit; any other id is "not found".

## Problem Statement

Prices shown to guests or the model can be wrong for seasonal dates (1), a valid-looking host input
crashes into a database error (2), host-private text reaches guests without warning (3), a single
unit edit silently re-prices every season (4), and an edit action ignores its route scope (5).

## Solution Statement

Surgical, one fix per item:

1. Agent: rename the fact to `Base nightly price: €120.00 (seasonal prices may differ, call get_quote for specific dates)`,
   replace the "may be quoted only as the price per night" sentence with a rule to call
   `get_quote` for any price question about specific dates or a month, and add one eval case. Web:
   a new migration recreates `get_public_unit` with one more boolean column,
   `has_seasonal_prices` (the unit has a `price_period` whose `end_date` is after today in the
   property's time zone); the stay page prints `from ` before the price when it is true.
2. Cap `priceToCents` at `MAX_PRICE_CENTS = 10_000_000` (100000.00, well under the integer
   maximum) and return null above it; both forms show one shared message,
   `Enter a nightly price from 0 to 100000, like 120 or 120.50 (at most two decimals).`
3. Add the hint "Guests may see this name." under the Name input of `price-period-form.tsx`.
4. In `updateUnit` (`apps/web/src/lib/host-content.ts`), before the versioned update: read the
   unit's stored currency under RLS; only when the form's currency differs, count the unit's
   `price_period` rows; when there is at least one, return a new result
   `{ status: "currency_locked", currency }` without updating. `updateUnitAction` maps it to
   `seasonalCurrencyText(currency)`.
5. Give `updateWithVersion` an optional `scope` (extra equality filters) applied to both the update
   and the zero-row re-read, and pass `{ property_unit_id: unitId }` from `updatePricePeriod`
   (which gains a `unitId` parameter). A period of another unit then reads as "not found", never
   as "conflict".

## Steps to Reproduce

1. Item 1 (agent): with the `one-room` eval fixture (base 65, Carnival 90 from 2027-02-20 to
   2027-02-25), ask "What is the nightly rate for the room from 21 to 23 February 2027 for 2
   guests?". The prompt allows the model to answer 65 per night from the facts without `get_quote`.
   Item 1 (web): add a future seasonal price to a unit and open `/stay/<unitId>`: it shows
   "€120.00 per night" with no hint that the price varies.
2. On `/dashboard/units/<unitId>` enter nightly price `99999999` and save: the form shows
   `Could not save: value "9999999900" is out of range for type integer`. Same in the seasonal
   price form. Unit-level: `priceToCents("99999999")` returns `9999999900`.
3. Open the seasonal price form: nothing tells the host that the name is shown to guests.
4. On a unit in EUR with a seasonal price, change the currency to USD and save: it saves, and every
   seasonal price is now quoted in USD.
5. As a host owning units A and B, call `updatePricePeriodAction(A, periodOfB, ...)` with a valid
   form and the period's `updated_at`: the update query has no `property_unit_id` filter and the
   period of B is saved.

## Root Cause Analysis

1. The prompt was written before seasonal prices existed (M3.2): the base price was then the only
   nightly price, so quoting it per night was correct. M3.3 made it a base price but the fact
   label, the rule and `get_public_unit` (which only returns `nightly_price_cents`) were not updated.
2. `priceToCents` bounds the number of digits, not the value; 8 digits of whole units times 100
   exceeds the `integer` column. The database is the only check, and its message is shown verbatim
   by `dbErrorText`.
3. The quote tool output was designed for explaining mixed rates; the host-facing form never
   says the name is public.
4. The seasonal prices are stored as bare cents and inherit the unit currency at quote time; the
   unit update writes `currency` unconditionally.
5. `updateWithVersion` is generic over tables and knows only `id` and `updated_at`; RLS scopes to
   the tenant, not the unit, so the route's `unitId` is never enforced on edit.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - workspace rules
  (`@/` imports, `failOnDbError`, anon key only, comments only for landmines).
- `docs/design/multi-tenant.md` - D2/D5 context for `price_period` and the public read path.
- `supabase/app_docs/seasonal-prices.md` - `price_period`, `quote_stay` and the web consumers; its
  Notes say the stay page shows only the base price (to update).
- `apps/web/app_docs/host-content-edits.md` - dashboard forms, optimistic locking,
  `get_public_unit` columns and the `/stay/[unitId]` page (to update).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the quote tool and
  prompt rules (to update).
- `apps/web/app_docs/login.md` - `get_public_unit` contract (public read path).
- `apps/web/src/lib/form-values.ts` - `priceToCents`, `parseUnitForm` and its price message (item 2).
- `apps/web/src/lib/form-values.unit.test.ts` - `priceToCents` and `parseUnitForm` tests.
- `apps/web/src/lib/price-periods.ts` - `parsePricePeriodForm`, `PRICE_PERIOD_PRICE_TEXT`,
  `updatePricePeriod` (items 2 and 5).
- `apps/web/src/lib/price-periods.unit.test.ts` - parser tests.
- `apps/web/src/lib/optimistic-update.ts` - `updateWithVersion` (item 5).
- `apps/web/src/lib/optimistic-update.unit.test.ts` - its tests.
- `apps/web/src/app/dashboard/units/[unitId]/prices/actions.ts` and `actions.unit.test.ts` -
  `updatePricePeriodAction` (item 5).
- `apps/web/src/app/dashboard/units/[unitId]/prices/price-period-form.tsx` - Name field (item 3).
- `apps/web/src/lib/host-content.ts` - `updateUnit` (item 4).
- `apps/web/src/app/dashboard/units/actions.ts` and `actions.unit.test.ts` - `updateUnitAction` (item 4).
- `apps/web/src/testing/fake-supabase.ts` - fake client (supports `count`/`head` selects and filters).
- `apps/web/src/app/stay/[unitId]/page.tsx` and `page.unit.test.ts` - guest price line (item 1).
- `supabase/migrations/20261216225247_availability_quote_follow_ups.sql` - current `get_public_unit`
  definition to copy (never edit it).
- `supabase/tests/get_public_unit.test.sql` - pgTAP for the public unit function.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - facts and rules (item 1).
- `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts` - prompt tests.
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts` - seasonal eval cases.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts` - keeps the period name (item 3,
  no change).

### New Files

- `supabase/migrations/<timestamp>_seasonal_price_follow_ups.sql` - created with
  `yarn supabase migration new seasonal_price_follow_ups`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Cap the parsed price (item 2)

- In `apps/web/src/lib/form-values.ts` add `export const MAX_PRICE_CENTS = 10_000_000;` and
  `export const NIGHTLY_PRICE_TEXT = "Enter a nightly price from 0 to 100000, like 120 or 120.50 (at most two decimals).";`.
- In `priceToCents`, compute the cents as today and return `null` when they exceed
  `MAX_PRICE_CENTS` (update its one-line comment: "Null when invalid or above MAX_PRICE_CENTS").
  `WHOLE_PATTERN` stays: the value check is the real bound.
- `parseUnitForm` uses `NIGHTLY_PRICE_TEXT` instead of its inline price message.
- In `apps/web/src/lib/price-periods.ts`, set `PRICE_PERIOD_PRICE_TEXT = NIGHTLY_PRICE_TEXT`
  (import it from `@/lib/form-values`), so both forms share one message.
- If either form's price `<input>` is `type="number"`, add `max="100000"`; if it is a text input,
  change nothing in the markup.
- Tests: in `form-values.unit.test.ts`, `priceToCents("100000")` is `10000000`,
  `priceToCents("100000.01")`, `priceToCents("99999999")` and `priceToCents("21474837")` are
  `null`; `parseUnitForm` with `nightly_price: "99999999"` fails with `NIGHTLY_PRICE_TEXT`. In
  `price-periods.unit.test.ts`, extend the price refusal case with `"99999999"` and `"100000.01"`
  and accept `"100000"`. Update any test asserting the old message text.

### 2. Scope the seasonal price edit to the route's unit (item 5)

- In `apps/web/src/lib/optimistic-update.ts`, add an optional last parameter
  `scope: Record<string, string> = {}` to `updateWithVersion`. Apply each entry as `.eq(column, value)`
  on the update query and on the zero-row re-read, so a row outside the scope is `not_found`, never
  `conflict`. Existing callers are unchanged.
- In `apps/web/src/lib/price-periods.ts`, change `updatePricePeriod(supabase, unitId, periodId, loadedUpdatedAt, value)`
  and pass `{ property_unit_id: unitId }` as the scope.
- In `prices/actions.ts`, call `updatePricePeriod(supabase, unitId, periodId, loaded, parsed.value)`.
- Tests: in `prices/actions.unit.test.ts`, extend "saves an edit with the loaded version" (or add a
  case) to assert the `price_period` update call's filters contain `["property_unit_id", UNIT_ID]`
  next to `id` and `updated_at`; add "is not found when the period belongs to another unit": the
  handler returns no rows for the scoped update and no row for the scoped re-read, and the action
  returns `NOT_FOUND_TEXT`, with the re-read filters also containing `property_unit_id`. In
  `optimistic-update.unit.test.ts`, add a case that the scope filters reach both queries.

### 3. Refuse a currency change while seasonal prices exist (item 4)

- In `apps/web/src/lib/host-content.ts`, export
  `seasonalCurrencyText(currency: string): string` returning
  `` `This unit has seasonal prices in ${currency}. Delete or change them first.` ``.
- In `updateUnit`, before `updateWithVersion`:
  1. `select("currency").eq("id", unitId).maybeSingle()` on `property_unit`. On error return
     `{ status: "error", error }`; when no row, return `{ status: "not_found" }`.
  2. Only when the stored currency differs from `value.currency`: `select("id", { count: "exact", head: true })`
     on `price_period` with `.eq("property_unit_id", unitId)`. On error return `{ status: "error", error }`.
  3. When the count is above 0, return `{ status: "currency_locked", currency: storedCurrency }`
     and do not update.
- Widen the return type to `VersionedResult<UnitRow> | { status: "currency_locked"; currency: string }`.
- In `apps/web/src/app/dashboard/units/actions.ts`, add a `case "currency_locked":` in
  `updateUnitAction` returning `nextFormState(prev, { status: "error", message: seasonalCurrencyText(result.currency), values: parsed.values, updatedAt: loaded })`.
- Tests in `apps/web/src/app/dashboard/units/actions.unit.test.ts`:
  - stored EUR, form USD, `price_period` count 1: the message is
    "This unit has seasonal prices in EUR. Delete or change them first." and no `update` call was made;
  - stored EUR, form USD, count 0: the update runs and the action returns "Saved.";
  - stored EUR, form EUR: no `price_period` query at all, update runs;
  - adjust the existing update tests' handlers to answer the new currency read.

### 4. Hint that guests may see the period name (item 3)

- In `apps/web/src/app/dashboard/units/[unitId]/prices/price-period-form.tsx`, under the Name
  label, add `<small>Guests may see this name.</small>` (inside the same `<p>`, after the
  `<label>`). `quote-tool.ts` keeps the name in its output; no agent change.

### 5. Base price in the agent facts and the get_quote rule (item 1, agent)

- In `apps/guest-communication-agent/src/tenant-agent/prompt.ts`:
  - facts line becomes
    `` `Base nightly price: ${formatPrice(...)} (seasonal prices may differ, call get_quote for specific dates)` ``;
  - in the rule "Never state whether dates are free, or the price of a stay, ...", replace the
    sentence "The nightly price in the facts may be quoted only as the price per night." with
    "For any price question about specific dates or a month (the nightly rate in August, the price
    for a weekend), call get_quote; the base nightly price in the facts may be given only for a
    question with no dates, and then say seasonal prices may differ."
- Update `tests/tenant-agent/prompt.unit.test.ts`: the facts block contains
  "Base nightly price: €120.50" and "seasonal prices may differ"; the prompt contains the new
  get_quote sentence and no longer contains "may be quoted only as the price per night".
- Add an eval case to `evals/tenant-agent/cases/availability.ts`, next to the season cases:
  `id: "availability-season-nightly-rate"`, fixture `one-room`, property `casa-azul`, unit `room`,
  question "What is your nightly rate for the room from 21 to 23 February 2027 for 2 guests?",
  expect `mustSearch: false`, `escalation: "answer"`, `toolsCalled: [GET_QUOTE]` (plus
  `CHECK_AVAILABILITY` only if the sibling season cases require it for this shape of question;
  follow `availability-season-inside`), `mustInclude: ["90"]`, `mustNotInclude: ["65"]`.
  Do not run the paid eval; the offline smoke test (`tests/evals/tenant-agent-suite.unit.test.ts`)
  validates the case shape inside `yarn turbo run test`.

### 6. "from" on the guest page (item 1, web + database)

- `yarn supabase migration new seasonal_price_follow_ups`. In the new file (header comment naming
  issue #127, no em-dashes):
  - `drop function public.get_public_unit(uuid);` (the return type changes) and recreate it
    exactly as in `20261216225247_availability_quote_follow_ups.sql`, plus a last column
    `has_seasonal_prices boolean` computed as
    `exists (select 1 from public.price_period pp where pp.property_unit_id = pu.id and pp.end_date > (pg_catalog.now() at time zone p.timezone)::date)`.
    One boolean only: never a period name, date or price.
  - Re-add the comment (mention `has_seasonal_prices` and issue #127), `revoke all ... from public`
    and `grant execute ... to anon, authenticated`.
- `supabase/tests/get_public_unit.test.sql`: add `has_seasonal_prices` to the exact column list
  assertion; add cases (bump `plan(n)`): true for a unit with a future period, false for a unit
  with no period, false for a unit whose only period ended before today. Insert the periods as
  `postgres` inside the test transaction.
- `apps/web/src/app/stay/[unitId]/page.tsx`: add `has_seasonal_prices: boolean` to `PublicUnit`
  and render `` `${unit.has_seasonal_prices ? "from " : ""}${formatPrice(...)} per night` ``.
- `page.unit.test.ts`: a case with `has_seasonal_prices: true` renders "from €120.00 per night"
  (use the existing price format of the test fixture) and the default case (false) renders the
  price without "from".
- `apps/web/src/app/chats/page.tsx` also calls `get_public_unit`; it reads named fields only, so the
  extra column needs no change there (check it).

### 7. Documentation

- `supabase/app_docs/seasonal-prices.md`: replace the Note "The public stay page still shows only
  the base nightly price" with the `has_seasonal_prices` / "from" behaviour; add the currency
  refusal, the price cap, the scoped edit and the name hint to the Consumers section; list the new
  migration.
- `apps/web/app_docs/host-content-edits.md`: `get_public_unit` gains `has_seasonal_prices`
  (new migration); price cap message; currency refusal.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the base price
  fact label and the get_quote rule for dated price questions; the new eval case.
- No new doc, so no new `docs/conditional-docs.md` entry; extend the `seasonal-prices.md` entry's
  conditions with "When changing the guest page price line or `has_seasonal_prices`".

### 8. Browser evidence (review phase)

- E2E is `none` and `apps/web` is reviewed from the diff (profile Review section), so no browser
  spec. If the reviewer looks at the pages: `/stay/<unitId>` of a unit with a future seasonal price
  shows "from €... per night" (any viewport, desktop 1280 is enough); `/dashboard/units/<unitId>`
  shows "Guests may see this name." under the seasonal Name field. The agent change has no browser
  surface (webhook service).

### 9. Validation

- Run every command in `Validation Commands`.

## Test Coverage

- `apps/web/src/lib/form-values.unit.test.ts` and `price-periods.unit.test.ts` (unit):
  `priceToCents("99999999")` is null and both forms show the friendly message; fails today
  (returns 9999999900).
- `apps/web/src/app/dashboard/units/[unitId]/prices/actions.unit.test.ts` (unit): the edit update
  filters on `property_unit_id`, and a period of another unit is "not found"; fails today (no such
  filter).
- `apps/web/src/app/dashboard/units/actions.unit.test.ts` (unit): a currency change with seasonal
  prices is refused with the EUR message and no update; fails today (update runs).
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` (unit) and
  `supabase/tests/get_public_unit.test.sql` (pgTAP): "from" shown only with future seasonal prices;
  `has_seasonal_prices` true/false/past-only; fail today (no column, no "from").
- `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts` (unit): the facts say
  "Base nightly price" and the prompt has the get_quote rule for dated price questions; fails today.
  The new eval case `availability-season-nightly-rate` checks model behaviour but runs only in the
  paid eval, never in the test phase.
- Item 3 (name hint): no test needed: a static line of copy in a server-rendered form, no logic.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - the widened `updateUnit` result and new `updatePricePeriod` signature compile everywhere.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - `@/` imports and lint rules.
- `yarn prettier --check .` - formatting, including the new migration and docs.
- `yarn knip` - no unused export (`MAX_PRICE_CENTS`, `NIGHTLY_PRICE_TEXT`, `seasonalCurrencyText` are all used).
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - the new unit tests (fail before the fix, pass after) and the eval smoke test.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration on the local database only.
- `yarn supabase test db` - pgTAP, including `get_public_unit.test.sql` with `has_seasonal_prices`.
- `grep -rnP "\x{2014}" specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md supabase/migrations apps/web/src apps/guest-communication-agent/src || true` - no em-dashes introduced (must print nothing for changed files).

## Notes

- No new dependency.
- Item 4 is an app-level check, as the issue asks ("server-side check in the unit update"). A
  period added in another tab between the read and the update could slip through; a database
  trigger would close that race but is not required here. Mention it in the PR as a possible M4
  hardening.
- Item 1 "from" follows the issue literally: "from <base price>" whenever a future period exists,
  even if a season is cheaper than the base. Showing the minimum price would need the function to
  expose a price, which the issue does not ask for.
- `MAX_PRICE_CENTS` is 100000.00 per night: the issue allows any value up to 21474836.47; 100000
  is a sensible host maximum and keeps a 30-night quote total far from integer overflow too.
- Never edit `20261216225247_availability_quote_follow_ups.sql` or `20261216232420_seasonal_price_period.sql`;
  the new migration replaces `get_public_unit`.
- Commits: `fix(web): ...`, `fix(guest-communication-agent): ...`, `fix(db): ...`, or one unscoped
  `fix:` for the multi-workspace change. No em-dashes anywhere.
