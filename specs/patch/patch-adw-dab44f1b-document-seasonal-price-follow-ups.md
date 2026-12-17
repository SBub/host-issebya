# Patch: Document the seasonal price follow-ups (spec Step 7)

## Metadata

adw_id: `dab44f1b`
review_change_request: `Issue #1: Spec Step 7 (Documentation) is not in the diff: the branch changes no app_docs file and not docs/conditional-docs.md. supabase/app_docs/seasonal-prices.md:83 still says 'The public stay page still shows only the base nightly price.', which is now false. apps/web/app_docs/host-content-edits.md does not mention has_seasonal_prices, the price cap message or the currency refusal. apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md does not mention the 'Base nightly price' fact label, the get_quote rule for dated price questions or the new eval case. The seasonal-prices.md entry in docs/conditional-docs.md lacks the extra condition. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md`
**Issue:** The code of issue #127 is on the branch, but none of the documentation from spec Step 7
was written. One existing note is now false (the stay page does show "from <base price>" when a
seasonal price has not ended), and three feature docs plus the docs index miss the new behaviour.
**Solution:** Edit the three existing feature docs and the one `docs/conditional-docs.md` entry, in
place, to describe what the branch already does. No new doc, no code change, no em-dashes.

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/seasonal-prices.md`
- `apps/web/app_docs/host-content-edits.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `supabase/app_docs/seasonal-prices.md`

- Under `**Specifications:**` add `- specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md`.
- In "How it works", after the line `Migration: supabase/migrations/20261216232420_seasonal_price_period.sql.`,
  add a bullet or sentence for `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql`
  (issue #127): drops and recreates `public.get_public_unit(unit_id)` with one more column,
  `has_seasonal_prices` (boolean): true when the unit has a `price_period` that has not ended yet in
  the property's time zone. Only that boolean is exposed, never a period name, date or price; every
  other column is unchanged.
- In "Consumers", extend the `price-periods.ts` / `prices/` bullet (or add bullets) with:
  - Price cap: `priceToCents` in `apps/web/src/lib/form-values.ts` returns null above
    `MAX_PRICE_CENTS` (10 000 000 cents, 100000 per night); the unit form and the seasonal price form
    share the message `NIGHTLY_PRICE_TEXT` ("Enter a nightly price from 0 to 100000, like 120 or
    120.50 (at most two decimals)."); `PRICE_PERIOD_PRICE_TEXT` is the same text.
  - Scoped edit: `updatePricePeriod(supabase, unitId, periodId, ...)` passes
    `{ property_unit_id: unitId }` as the `scope` of `updateWithVersion`, so both the update and the
    conflict re-read filter on the unit; a period of another unit is "not found", never saved
    (RLS scopes to the tenant, not the unit).
  - Name hint: the seasonal price Name field shows "Guests may see this name." (the agent names the
    period in a quote).
  - Currency refusal: `updateUnit` in `apps/web/src/lib/host-content.ts` re-reads the stored
    currency; if the form changes it while the unit has any `price_period`, it returns
    `{ status: "currency_locked", currency }` and the unit action shows `seasonalCurrencyText`
    ("This unit has seasonal prices in <currency>. Delete or change them first."), with no update.
    It is an app-level check: a period added between the read and the update can still slip through.
  - Guest page: `apps/web/src/app/stay/[unitId]/page.tsx` shows "from <base price> per night" when
    `has_seasonal_prices` is true, otherwise "<base price> per night".
  - Agent: the facts label the unit price "Base nightly price" and the prompt sends dated price
    questions to `get_quote` (see `tenant-agent-availability-quote.md`).
- In "Testing" add `supabase/tests/get_public_unit.test.sql` (`has_seasonal_prices` true, false,
  past-only), `apps/web/src/app/stay/[unitId]/page.unit.test.ts`, `form-values.unit.test.ts`,
  `apps/web/src/app/dashboard/units/actions.unit.test.ts` (currency refusal) and
  `optimistic-update.unit.test.ts` (scope).
- In "Notes" replace `- The public stay page still shows only the base nightly price.` with:
  `- The public stay page shows "from <base price> per night" while the unit has a seasonal price that has not ended (\`has_seasonal_prices\`), even if a season is cheaper than the base price; it never shows a period price.`

### Step 2: Update `apps/web/app_docs/host-content-edits.md`

- Under `**Specifications:**` add `- specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md`.
- After the `20261216225247_availability_quote_follow_ups.sql` bullet add a bullet for
  `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql`: recreates `get_public_unit`
  with one more column, `has_seasonal_prices` (a seasonal price not yet ended in the property's time
  zone); the stay page then says "from <price> per night". Still never returns the iCal token,
  hashes, embeddings or `tenant_id`.
- In the `form-values.ts` bullet (or a new bullet) mention the price cap: `MAX_PRICE_CENTS`
  (100000 per night) and the shared message `NIGHTLY_PRICE_TEXT`, used by the unit form (input
  `max={100000}`) and the seasonal price form.
- In the `host-content.ts` bullet (or a new bullet) mention the currency refusal: `updateUnit`
  returns `currency_locked` when the currency changes while the unit has seasonal prices; the unit
  action shows `seasonalCurrencyText(currency)` and keeps the form values.
- In the `optimistic-update.ts` bullet add: an optional `scope` adds equality filters to both the
  update and the re-read, so a row outside it is `not_found`, never a conflict.

### Step 3: Update `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

- Under `**Specifications:**` add `- specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md`.
- In the `src/tenant-agent/prompt.ts` bullet add: the unit facts label the price
  `Base nightly price: <price> (seasonal prices may differ, call get_quote for specific dates)`;
  the rule says that any price question about specific dates or a month (the nightly rate in August,
  the price for a weekend) calls `get_quote`, and the base nightly price may be given only for a
  question with no dates, saying seasonal prices may differ.
- In "Testing": `prompt.unit.test.ts` checks the label and the rule; the offline `availability`
  cases include `availability-season-nightly-rate` (a nightly rate inside the Carnival season must
  come from `get_quote`: includes 90, never the base 65). It runs only in the paid eval.

### Step 4: Update `docs/conditional-docs.md`

- In the `supabase/app_docs/seasonal-prices.md` entry, append a fourth condition after
  "When handling the 23P01 overlap error ...":
  `    - When changing the guest page price line or \`has_seasonal_prices\``

### Step 5: Format and check

- Run `yarn prettier --write` on the four files if `--check` fails, then the Validation commands.
- Use plain hyphens or commas only; no em-dash character in any edited file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `grep -n $'\xe2\x80\x94' supabase/app_docs/seasonal-prices.md apps/web/app_docs/host-content-edits.md apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md docs/conditional-docs.md specs/patch/patch-adw-dab44f1b-document-seasonal-price-follow-ups.md || true` (must print nothing)
- `grep -n "still shows only the base nightly price" supabase/app_docs/seasonal-prices.md || true` (must print nothing)
- `grep -n "has_seasonal_prices" supabase/app_docs/seasonal-prices.md apps/web/app_docs/host-content-edits.md docs/conditional-docs.md` and `grep -n "availability-season-nightly-rate\|Base nightly price" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (each file matches)
- `yarn knip` (unchanged; docs only)

## Patch Scope

**Lines of code to change:** about 40 lines of Markdown across 4 files, no code
**Risk level:** low
**Testing required:** formatting check and grep checks only; no code, migration or test changes
