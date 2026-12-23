# Feature: Platform fee of 10 percent and a live "Guests see / You receive" preview

## Metadata

issue_number: `263`
adw_id: `94c3ecfe`
issue_json: `{"number":263,"title":"Platform fee: turn on 10 percent and show \"Guests see / You receive\" when the host sets a price","body":"## Goal\n\nHosts set a nightly price but never see the platform fee or what they will be paid. The fee is also still 0 in the code: private.platform_fee_bps() returns 0 (\"until the fee is decided\"), so every booking has platform_fee_cents = 0 and the platform pays Stripe's processing fees itself. Owner decision: the platform fee is **10 percent of the price the guest sees**, taken from the host's side (the guest pays the listed price). The unit form must show, live, what guests see and what the host receives, so the fee is visible before the host lists.\n\n## Do\n\n1. **Fee on.** A new migration (never edit applied ones) replaces private.platform_fee_bps() so it returns 1000 (10 percent) and updates its comment. Existing bookings and holds keep their snapshot in booking.platform_fee_cents; private.booking_refuse_frozen_change already refuses any change to it. Bookings created after the migration snapshot 10 percent. The Stripe transfer to the host stays total_cents - platform_fee_cents, computed by the database as today.\n2. **Rate readable by hosts.** A read-only way for signed-in tenant members to read the current fee in basis points (for example public.platform_fee_bps(), security definer, granted to authenticated only, returning the private value). No literal 0.1, 10 or 1000 for the fee anywhere in apps/web/src.\n3. **One payout rule.** A shared helper in apps/web/src/lib (for example payoutPreview(totalCents, feeBps) returning { feeCents, payoutCents }) that uses the database's rule exactly: whole cents, fee = floor(total_cents * bps / 10000), payout = total - fee, integer arithmetic only (no floating point). A test runs the helper and the SQL expression on edge totals (for example 1, 9, 10, 1085, 3255, 11111, 99999 cents and the largest allowed price) and requires equal results.\n4. **Unit form** (dashboard/unit-form.tsx) and **seasonal price form** (dashboard/units/[unitId]/prices): under the price field, updating as the host types, grey text: \"Guests see €108.00 per night · You receive €97.20 per night after the 10% platform fee.\" Use the unit's currency and the existing formatPrice. Empty or invalid price: no line. Per-night amounts are a preview; the booking page keeps showing the exact amounts for the whole stay.\n5. **\"I want to receive\" helper** on the unit form: an optional amount field (not saved). It suggests the **smallest price in whole cents whose payout is at least that amount**, found with the helper from step 3 (not by dividing by 0.9), for example \"Set your price to €111.11 to receive €100.00 per night\", with a **Use this price** button that fills the price field.\n6. **Docs:** add the fee rule and the preview to apps/web/app_docs/host-content-edits.md (or the closest existing doc) and to apps/web/app_docs/host-payouts-connect.md.\n\n## Rules\n\n- Radix Themes; no Tailwind. No em-dashes.\n- Tests: the parity test (step 3); unit tests for the inverse helper (the suggested price pays at least the target and one cent less pays less); a DOM test that the form line updates as the price changes; a pgTAP or integration test that a new hold snapshots 10 percent and that the read-only rate function is not callable by anon.\n- Update tests that assumed a 0 fee.\n- Never touch a hosted Supabase project.\n"}`

(Backticks inside the issue body are dropped above so the inline code span stays valid.)

## Feature Description

The platform fee becomes 10 percent of the price the guest sees, taken from the host's side. The
guest still pays the listed price. New booking holds snapshot the fee; existing bookings keep
theirs. While a host types a nightly price (unit form and seasonal price form), a grey line shows
what guests see and what the host receives. On the unit form an optional "I want to receive" amount
suggests the smallest price that pays at least that much and can fill the price field.

## User Story

As a host
I want to see the platform fee and my payout while I set a nightly price
So that I know what I will be paid before I list my unit

## Problem Statement

`private.platform_fee_bps()` returns 0, so every booking has `platform_fee_cents = 0` and the
platform pays Stripe's processing fees itself. No dashboard page shows the fee or the payout, so
turning the fee on alone would surprise hosts.

## Solution Statement

- One migration: replace `private.platform_fee_bps()` (returns 1000) and add
  `public.platform_fee_bps()`, `security definer`, executable by `authenticated` only.
  `create_booking_hold` already computes `(v_total * private.platform_fee_bps()) / 10000`, and
  `claim_due_transfers` already uses `total_cents - platform_fee_cents`: neither changes.
- `apps/web/src/lib/platform-fee.ts`: pure helpers for the payout, its inverse and the texts.
  The rate is always an argument. A separate server loader reads it through the RPC.
- The two pages load the rate and pass `feeBps` to the forms. The forms compute the line in the
  browser from the typed price, with the same `priceToCents` parser the server action uses.
- Parity is proved against real holds: an integration test creates one-night holds at the edge
  totals and compares the stored `platform_fee_cents` with the helper.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `apps/web/AGENTS.md`: conventions (anon key only, `failOnDbError`,
  `@/` imports, Radix Themes only, DOM and integration test rules).
- `docs/conditional-docs.md`: documentation index; matching docs are the next six entries.
- `docs/design/multi-tenant.md`: D5 (money flow); line 568 says the fee is 0 until decided.
- `supabase/app_docs/booking-schema.md`: the `private.platform_fee_bps()` section (line 430).
- `supabase/app_docs/seasonal-prices.md`: the price cap and form rules.
- `apps/web/app_docs/host-content-edits.md`, `apps/web/app_docs/host-payouts-connect.md`: docs the
  issue names. `apps/web/app_docs/guest-booking.md` line 408 also says the fee is 0.
- `apps/web/app_docs/ui-shell.md`: dashboard form styling and `src/testing/radix.ts`.
- `apps/web/app_docs/integration-test-fixture.md`: fixture tenants and cleanup.
- `supabase/migrations/20261218020029_booking_hold_checkout.sql`: original fee function, comment
  and revoke style. Read only, never edit.
- `supabase/migrations/20261218105855_booking_switch_follow_ups.sql`: the current
  `create_booking_hold`, with the fee expression. Read only.
- `supabase/tests/booking_hold.test.sql`: asserts a 0 fee (line 236) and restores the replaced
  function to `select 0` (line 269).
- `apps/web/src/lib/form-values.ts`: `priceToCents`, `MAX_PRICE_CENTS`.
- `apps/web/src/lib/unit-display.ts`: `formatPrice`, `priceInputValue`.
- `apps/web/src/lib/form-state.ts`: `formView`; its `key` remounts a form after every response.
- `apps/web/src/app/dashboard/unit-form.tsx`, `apps/web/src/app/dashboard/form-select.tsx`
  (`onValueChange`).
- `apps/web/src/app/dashboard/units/[unitId]/prices/price-period-form.tsx` and
  `seasonal-prices-section.tsx`.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx` and
  `apps/web/src/app/dashboard/properties/[propertyId]/units/new/page.tsx`: the only pages that
  render the forms.
- `apps/web/src/app/dashboard/form-reload.dom.test.tsx`: renders `UnitForm`, needs the new prop.
- `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts`: renders the unit page with
  `fakeSupabase`, needs an answer for the new RPC.
- `apps/web/src/app/dashboard/kb-form.tsx`: precedent for live state in a child of the keyed form.
- `apps/web/tests/integration/booking.integration.test.ts`: pattern for a tenant ready for
  bookings, guests and holds.

### New Files

- `supabase/migrations/<timestamp>_platform_fee_ten_percent.sql`
- `supabase/tests/platform_fee.test.sql`
- `apps/web/src/lib/platform-fee.ts` and `apps/web/src/lib/platform-fee.unit.test.ts`
- `apps/web/src/lib/platform-fee-loader.ts` and `apps/web/src/lib/platform-fee-loader.unit.test.ts`
- `apps/web/src/app/dashboard/payout-line.tsx`
- `apps/web/src/app/dashboard/unit-price-fields.tsx`
- `apps/web/src/app/dashboard/payout-preview.dom.test.tsx`
- `apps/web/tests/integration/platform-fee.integration.test.ts`

## Implementation Plan

### Phase 1: Foundation

The migration, its pgTAP tests, and the pure helpers with unit tests.

### Phase 2: Core Implementation

The rate loader, the payout line, the unit form's price fields with the "I want to receive"
helper, and the seasonal price field.

### Phase 3: Integration

The pages pass the rate, the parity test runs against the local database, and the docs that say
the fee is 0 are corrected.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration

- `yarn supabase migration new platform_fee_ten_percent`; check that its timestamp sorts after
  `20261221130000`.
- `create or replace function private.platform_fee_bps()`: same signature, language, volatility
  and `search_path`, body `select 1000;`. New comment: 10 percent of the guest's price, taken from
  the host's side, snapshotted by `create_booking_hold` (integer division, truncated); existing
  bookings keep their snapshot (issue #263). `create or replace` keeps the revokes; repeat the
  `revoke all ... from public, anon, authenticated` anyway.
- `create function public.platform_fee_bps() returns integer language sql stable security definer
set search_path = ''` with body `select private.platform_fee_bps();`. Comment it, then
  `revoke all ... from public, anon, authenticated, service_role` and
  `grant execute ... to authenticated`. The definer is needed because `authenticated` may not
  execute the private function.
- No update of `booking`; no change to `create_booking_hold` or the transfer functions.

### 2. pgTAP

- `supabase/tests/booking_hold.test.sql`: the hold of 40002 cents now expects `4000::bigint`
  ("the platform fee is 10 percent, truncated"). Restore the replaced function to `select 1000`
  after the 1234 case, then add one assertion that the hold made at 1234 still has 3702. Raise the
  plan from 96 to 97.
- `supabase/tests/platform_fee.test.sql` (begin, plan, finish, rollback):
  - `private.platform_fee_bps()` is 1000.
  - As an authenticated user (`tests.authenticate_as`, after `tests.seed_two_tenants()`),
    `public.platform_fee_bps()` returns 1000.
  - `has_function_privilege`: `authenticated` may execute it; `anon` and `service_role` may not.
  - A real call as `anon` throws `42501`.
  - `(total * private.platform_fee_bps()) / 10000` with bigint totals gives this table:

    | total    | fee     | payout  |
    | -------- | ------- | ------- |
    | 0        | 0       | 0       |
    | 1        | 0       | 1       |
    | 9        | 0       | 9       |
    | 10       | 1       | 9       |
    | 1085     | 108     | 977     |
    | 3255     | 325     | 2930    |
    | 10800    | 1080    | 9720    |
    | 11111    | 1111    | 10000   |
    | 99999    | 9999    | 90000   |
    | 10000000 | 1000000 | 9000000 |

- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix any other test
  that assumed a 0 fee by correcting its expected value, never by loosening it.

### 3. Pure helpers: `apps/web/src/lib/platform-fee.ts`

- No server imports: client components use this file. Name the denominator `BPS_DENOMINATOR`
  (10000, the definition of a basis point, not the fee).
- `payoutPreview(totalCents, feeBps): { feeCents, payoutCents }`:
  `const scaled = totalCents * feeBps;`
  `feeCents = (scaled - (scaled % BPS_DENOMINATOR)) / BPS_DENOMINATOR`. The division is exact, so
  no fraction ever exists, and the largest product (10 000 000 \* 10 000) is a safe integer.
- `priceForPayout(targetCents, feeBps): number | null`: binary search from 0 to `MAX_PRICE_CENTS`
  for the smallest price with `payoutPreview(price, feeBps).payoutCents >= targetCents`; null when
  even the maximum pays less. The search is valid because one more cent of price raises the fee by
  0 or 1 cent, so the payout never falls. Never divide by a rate.
- `feePercentText(feeBps)`: "10%" for 1000, "12.5%" for 1250, "12.34%" for 1234. Display only.
- `payoutLineText(price, currency, feeBps): string | null`: null when `priceToCents(price)` is
  null, else exactly "Guests see €108.00 per night · You receive €97.20 per night after the 10%
  platform fee." using `formatPrice`.
- `priceSuggestion(amount, currency, feeBps)`: null for an empty, invalid or zero amount;
  `{ kind: "too_high", text }` when no allowed price reaches it, for example "No price up to
  €100,000.00 per night pays that much."; else `{ kind: "price", priceCents, text }` with "Set your
  price to €111.11 to receive €100.00 per night". The stated amount is the host's target.

Unit tests (`platform-fee.unit.test.ts`):

- The table from step 2, plus 30002 at 1234 gives 3702. Rates 0 and 10000 give a fee of 0 and of
  the total.
- For several rates (0, 1, 1000, 1234, 2500) and targets (1, 9, 10, 9000, 10000, 97777, 9000000
  where reachable): the suggested price pays at least the target and one cent less pays less.
- 10000 at 1000 gives 11111; 9000001 at 1000 gives null.
- Both texts, in EUR and one other currency; null for "", "abc", "1.234", "-5" and "100000.01".

### 4. Rate loader: `apps/web/src/lib/platform-fee-loader.ts`

- `loadPlatformFeeBps(supabase): Promise<number>` calls `supabase.rpc("platform_fee_bps")`. An error
  goes to `failOnDbError({ status, error }, "Could not load the platform fee")`. A value that is
  not an integer from 0 to 10000 throws; never fall back to a default rate.
- It is separate from the helpers because `failOnDbError` imports `next/headers`, which must not
  reach a client component.
- Unit test with `fakeSupabase`: the value is returned, an error throws, a null value throws.

### 5. Payout line and unit form

- `payout-line.tsx`: `PayoutLine({ id, price, currency, feeBps })` renders
  `<Text as="p" id={id} size="1" color="gray">` with `payoutLineText`, or nothing.
- `unit-price-fields.tsx` (client): the existing Nightly price and Currency grid moves here from
  `unit-form.tsx`. Props: `defaultPrice`, `defaultCurrency`, `feeBps`.
  - It is rendered inside `<form key={view.key}>`, so its state restarts from the new values after
    each response and after Reload. Do not keep this state in `UnitForm`, which never remounts, and
    do not sync it with an effect.
  - The price input is controlled (`value`, `onChange`) and keeps its name, type, min, max, step,
    `required` and label. Currency uses `FormSelect` with `defaultValue` and `onValueChange`.
  - Put `PayoutLine` outside the `<label>`, under the price field, so the accessible name stays
    "Nightly price". Point `aria-describedby` at it (`useId`) only while a line is shown.
  - "I want to receive" is a labelled `TextField.Root` with "(optional)" and a small grey hint that
    it is per night and not saved. Give it no `name`, so it is never submitted. Use
    `inputMode="decimal"` and no `type="number"`, so an odd value cannot block saving the unit.
    Prevent the default on Enter, so it does not submit the form.
  - Under it show the suggestion text and, for a price, a `type="button"` soft Button "Use this
    price" that sets the price state to `priceInputValue(priceCents)`. The payout line follows.
- `UnitForm` takes a required `feeBps: number` and renders `UnitPriceFields`.
- Pass the prop in `form-reload.dom.test.tsx`; its assertions stay unchanged.

### 6. Seasonal price form

- `PricePeriodForm` takes required `currency` and `feeBps`. A small child component in the same
  file, inside the keyed form, holds the typed price and renders the input and `PayoutLine` with
  the same label and `aria-describedby` rules. There is no "I want to receive" field here.
- `SeasonalPricesSection` takes `feeBps` and passes it with `currency` to the add form and to every
  edit form.

### 7. Pages

- `units/[unitId]/page.tsx`: load the rate with the other loaders, after the role check; pass it to
  `UnitForm` and `SeasonalPricesSection`.
- `properties/[propertyId]/units/new/page.tsx`: load it after the property check; pass it to
  `UnitForm`.
- `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts`: its fake client throws on an
  unexpected call, so answer the `platform_fee_bps` RPC. Add one assertion that the rendered page
  shows the payout line for the loaded price of 120.50 (at 1000 bps: €120.50 and €108.45), which
  proves that the page passes the loaded rate to the form.

### 8. DOM tests: `payout-preview.dom.test.tsx`

Follow `form-reload.dom.test.tsx`: `Theme` wrapper, `afterEach(cleanup)`, mocked `next/navigation`.

- Unit form at 1000 bps: price 108 shows the exact line; typing 120 updates it; empty removes it.
- Another currency (`chooseOption`) changes the line. Another `feeBps` changes percent and payout,
  which proves that the rate is not hard-coded.
- Receive 100 shows the €111.11 suggestion; "Use this price" sets the input to `111.11`, updates
  the line and does not call the action.
- Submitting sends the filled `nightly_price`, and the `FormData` has no entry for the receive
  amount.
- After an error response with submitted values, the line matches the restored price.
- Seasonal form: no line when empty, the line in the unit's currency once a price is typed.

### 9. Parity integration test: `platform-fee.integration.test.ts`

- Set up as in `booking.integration.test.ts`: `skipOrFail`, `createFixtureTenant`, the tenant made
  ready for payouts, `setBookingsEnabled` restored in `afterAll`, `deleteFixture` with no leftovers.
- `loadPlatformFeeBps` with the host's session returns 1000; an `anonClient` RPC call fails with
  `42501`.
- For each total 1, 9, 10, 1085, 3255, 11111, 99999 and `MAX_PRICE_CENTS`: the host's session sets
  the unit's `nightly_price_cents`, a guest creates a one-night hold with `create_booking_hold`, and
  the host reads `total_cents` and `platform_fee_cents`. Require the total to be the edge value and
  the fee to equal `payoutPreview(total, bps).feeCents`. Then the guest calls
  `release_booking_hold`, which must return true: a guest may have only two live holds.
- This runs the database's real expression, not a copy of it.

### 10. Documentation

- `apps/web/app_docs/host-content-edits.md`: add this spec to the list and a section on the fee
  rule, the preview line, "I want to receive", where the rate comes from, and the tests. State that
  per-night amounts are a preview: the fee of a stay is truncated once on its total, so nights times
  the per-night payout can differ by some cents.
- `apps/web/app_docs/host-payouts-connect.md`: the 10 percent rule, the snapshot at hold time and
  `payout = total_cents - platform_fee_cents`.
- Replace "0 until the fee is decided" in `apps/web/app_docs/guest-booking.md`,
  `supabase/app_docs/booking-schema.md` (also document `public.platform_fee_bps()`) and
  `docs/design/multi-tenant.md`. Leave old specs and applied migrations alone.
- `docs/conditional-docs.md`: add a condition to the existing `host-content-edits.md` entry (the
  payout preview or `platform-fee.ts`) and to `host-payouts-connect.md` (the platform fee).

### 11. Review evidence

- The profile has no E2E suite and ADW may not start `apps/web`, so no spec or screenshot is
  planned. The DOM tests cover the interaction; the reviewer uses the diff and the test output.
- For a human check later: `/dashboard/units/<unitId>` and
  `/dashboard/properties/<propertyId>/units/new`, at desktop width and at 375 px. The line must sit
  under the price field and wrap without overflow.

### 12. Validate

- Check that no fee literal is in app code:
  `git grep -nE "0\.1\b|0\.9\b|\b1000\b" -- apps/web/src`, and read each hit. Test files may use
  rates as inputs.
- Run every command under Validation Commands.

## Testing Strategy

### Unit Tests

`platform-fee.unit.test.ts` (payout, inverse, texts) and `platform-fee-loader.unit.test.ts` (value,
error, malformed value).

### Test Coverage

- pgTAP, `platform_fee.test.sql`: catches a wrong rate, a rate `anon` can read, and a changed
  rounding rule.
- pgTAP, `booking_hold.test.sql`: catches a new hold that does not snapshot 10 percent, and a rate
  change that alters an existing snapshot.
- Vitest unit: catches rounding errors in the helper and a suggestion that is one cent too low or
  too high.
- Vitest DOM, `payout-preview.dom.test.tsx`: catches a line that does not follow the typed price or
  currency, a hard-coded rate, and a receive amount that is submitted.
- Vitest integration, `platform-fee.integration.test.ts`: catches any difference between the helper
  and the fee the database really stores.

All of them fail without this feature.

### Edge Cases

- Price empty, invalid, above the maximum (no line) and 0 (valid today: both amounts are zero).
- Totals of 1 to 9 cents, where the fee truncates to 0.
- Receive amount empty, invalid, zero, or above what the maximum price pays.
- Several prices with the same payout: the smallest is suggested.
- Save error, conflict and Reload: the line follows the values shown in the form.
- A double press on an existing hold returns the stored booking with its old fee.

## Acceptance Criteria

- `private.platform_fee_bps()` returns 1000 through a new migration; no applied migration changed.
- A new hold stores `floor(total_cents * 1000 / 10000)`; existing bookings keep their fee; the
  transfer stays `total_cents - platform_fee_cents`.
- `public.platform_fee_bps()` is executable by `authenticated` and refused for `anon`.
- `apps/web/src` app code has no literal for the fee rate.
- Both forms show the exact line from the issue while the host types, and none for an empty or
  invalid price.
- Receive 100.00 suggests 111.11, and "Use this price" fills the field without saving.
- Helper and database agree on every listed total.
- The docs no longer say that the fee is 0.
- Every validation command passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web`: the new required props and helpers.
- `yarn turbo run lint --filter=./apps/web`: import and code rules.
- `yarn prettier --check .`: formatting, this plan and the docs included.
- `yarn knip`: no unused export or file.
- `yarn check:em-dash`: no em-dash in tracked files (stage new files first).
- `yarn supabase start`: the local database, needed by the next commands.
- `yarn supabase db reset`: applies the new migration from scratch, local only.
- `yarn supabase test db`: every pgTAP file.
- `REQUIRE_LOCAL_STACK=1 yarn workspace web test`: all web tests; the parity test must run, not skip.
- `yarn turbo run test`: every workspace, including the agent's booking and transfer tests.
- `yarn turbo run build --filter=./apps/web`: the client components pull in no server-only import.

## Notes

- No new dependency.
- Release order: apply the migration before deploying the web app. Without
  `public.platform_fee_bps()` the unit pages fail to load, on purpose: a guessed rate would show a
  wrong payout.
- `authenticated` includes guests, so a signed-in guest can also read the rate. The issue asks for
  this grant, and the rate is not secret.
- A later rate change needs only a new migration that replaces the private function, plus the tests
  that name the rate. The forms follow without a code change.
- Stripe's processing fees are still paid by the platform, now out of its 10 percent.
