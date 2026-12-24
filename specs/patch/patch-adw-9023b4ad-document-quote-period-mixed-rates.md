# Patch: Document the quote `period` field and the mixed-rates line in the agent feature doc

## Metadata

adw_id: `9023b4ad`
review_change_request: `Issue #1: Spec step 12 requires apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md to document the new period field of each nightly quote row and the 'Mixed rates: ... Explain this briefly to the guest.' line that formatQuote now adds. The doc is stale: it still lists "M3.3 adds seasonal prices inside quote_stay" as a future extension point and never mentions period or mixed rates. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md`
**Issue:** Step 12 of the spec requires the agent's feature doc `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` to describe the `period` field on each nightly quote row and the mixed-rates line that `formatQuote` adds. The file is not in the branch diff: it never mentions `period` or mixed rates, and line 63 still calls seasonal prices (M3.3) a future extension point of `quote_stay`.
**Solution:** Edit only that markdown file. Add the issue #96 spec to its Specifications list. Describe the `period` key (required by `quoteRowSchema`), the grouping by price and period in `nightlyLines`, the mixed-rates line from `mixedRatesLine`, and the new prompt rule. Mention the unit tests that cover them. Replace the M3.3 extension-point sentence. No code changes. `supabase/app_docs/seasonal-prices.md` and its `docs/conditional-docs.md` entry belong to the document phase and are out of scope.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the spec reference and update the `quote_stay` description

- Under `**Specifications:**`, append a bullet: `- specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md`.
- In "How it works", after the `public.quote_stay(...)` bullet, add a bullet or sentence saying that since issue #96 `quote_stay` prices each night by the `price_period` that contains it (migration `supabase/migrations/20261216232420_seasonal_price_period.sql`). The unit's base price applies when no period contains the night. Each `nightly` row is `{date, price_cents, period}`, where `period` is the name of the `price_period` that applied, or null for the base price.

### Step 2: Document the agent side of `period` and the mixed-rates line

- In the `src/tenant-agent/agent-db.ts` bullet, add: `quoteRowSchema` requires the `period` key on every `nightly` row (`z.string().nullable()`), and `quoteStay` maps it to `period: string | null` on each night of `QuoteResult`.
- In the `src/tenant-agent/quote-tool.ts` bullet, add:
  - `nightlyLines` groups consecutive nights with the same price and the same period into one line and puts the period name in brackets, for example `- 2 nights from 2027-02-20 x €90.00 (Carnival)`. Base-price nights carry no name.
  - `mixedRatesLine`: when a stay has more than one nightly price, `formatQuote` adds one line before the total, for example `Mixed rates: 2 nights at €100.00 and 1 night at €140.00. Explain this briefly to the guest.` It lists the nights per price in order of first appearance. A stay with a single price gets no such line.
- In the `src/tenant-agent/prompt.ts` bullet, add the new rule: when a quote has mixed rates (seasonal prices), give the split in one short sentence, then the total.

### Step 3: Update Testing and Notes

- In "Testing", add that `tests/tenant-agent/quote-tool.unit.test.ts` covers the period names in the nightly lines and the mixed-rates line, and that `tests/tenant-agent/agent-db.unit.test.ts` covers the `period` field. Also add that `supabase/tests/quote_stay_seasonal.test.sql` covers seasonal pricing across a period boundary.
- In "Notes", replace `M3.3 adds seasonal prices inside \`quote_stay\``with a statement that seasonal prices are now applied inside`quote_stay`(issue #96,`price_period`). Keep the M4 `booking`sentence and`Public signatures stay.` as they are.
- Use no em-dashes anywhere in the file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the edited markdown is formatted (run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` first if it fails).
- `grep -nP "\x{2014}" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md || true` - must print nothing (no em-dashes).
- `grep -n "period\|Mixed rates\|issue #96" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - shows the new content. `grep -n "M3.3" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` must print nothing.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unchanged code still passes (sanity check; the lefthook push hook runs the tests too).

## Patch Scope

**Lines of code to change:** about 10 to 15 lines of markdown, no code
**Risk level:** low
**Testing required:** Formatting and em-dash checks on the edited doc. The existing agent unit tests are re-run only as a sanity check.
