# Bug: Booking Checkout fails because Stripe no longer accepts `payment_method_types`

## Metadata

issue_number: `242`
adw_id: `0b060875`
issue_json: `{"number":242,"title":"Booking Checkout fails: Stripe no longer accepts payment_method_types (use allowed_payment_method_types)"}`

## Bug Description

No booking payment can start. When the guest presses Pay on `/book/[unitId]` (or Pay now on
`/trips/[bookingId]`), `openBookingCheckout` calls `stripe.checkout.sessions.create` with
`payment_method_types: ["card"]`. The installed `stripe` SDK (23.3.0) pins API version
`2026-11-18.endive` (`node_modules/stripe/esm/apiVersion.js`). Since `2026-09-30` Stripe refuses
that parameter on Checkout Session create:

> invalid_request_error, param `payment_method_types`: no longer supported when creating a
> Checkout Session. To limit a session to specific payment methods, use `allowed_payment_method_types`.

The create throws, the guest sees "Payment could not start. Please try again." and the hold is
released (`cancelled`, reason `checkout_not_started`).

- Expected: the Checkout Session is created (cards only) and the guest is redirected to Stripe.
- Actual: every create fails with the error above; no booking can ever be paid.

## Problem Statement

`BookingCheckoutParams` and `bookingCheckoutParams` in `apps/web/src/lib/booking-checkout.ts`
send a parameter the pinned Stripe API version rejects. Nothing catches this earlier: the unit
tests inject a fake Stripe client, and `BookingStripe` is a hand-written structural type that is
never compared with the SDK's `Stripe.Checkout.SessionCreateParams` (which, in 23.3.0, no longer
has `payment_method_types` at all and has `allowed_payment_method_types` instead).

## Solution Statement

1. Rename the field to `allowed_payment_method_types: ["card"]` in the type and in the builder.
   Cards only, as before.
2. Update the unit test to expect the new field, to assert `payment_method_types` is absent, and
   add a compile-time guard (`expectTypeOf`, checked by `tsc`) that every key of
   `BookingCheckoutParams` exists on the SDK's `Stripe.Checkout.SessionCreateParams`, so the next
   parameter Stripe drops from the SDK fails `typecheck` instead of production.
3. The repo-wide grep found no other `payment_method_types` in code: billing
   (`apps/web/src/lib/billing-checkout.ts`, used by `apps/web/src/app/dashboard/plan/actions.ts`)
   sends none, and Connect (`apps/web/src/app/dashboard/payouts/actions.ts`) creates no Checkout
   Session. Nothing to change there.
4. Update the docs that describe the booking Checkout parameters.

## Steps to Reproduce

1. `git grep -n "payment_method_types" -- apps/web/src` shows the parameter in
   `booking-checkout.ts` (lines 17 and 77) and its unit test (line 54).
2. `grep -n "allowed_payment_method_types\|^        payment_method_types" node_modules/stripe/esm/resources/Checkout/Sessions.d.ts`
   shows `SessionCreateParams` has `allowed_payment_method_types?` and no `payment_method_types`.
3. Live (owner only, the smoke test, Step 7): with the local stack and Stripe test key, book the
   Garden Apartment for 2027-02-21 to 2027-02-24 and press Pay: "Payment could not start. Please
   try again.", the hold becomes `cancelled` / `checkout_not_started`, and the Stripe request log
   shows the `invalid_request_error` on `payment_method_types`. ADW never runs this (no dev server).

## Root Cause Analysis

The booking Checkout was built (issue #162) against an older Stripe API version where
`payment_method_types` was valid. The SDK upgrade to 23.3.0 moved the pinned API version to
`2026-11-18.endive`, which includes the `2026-09-30` removal of `payment_method_types` from Checkout
Session create. The code did not notice because:

- `BookingStripe` declares its own parameter type, and TypeScript method parameters are checked
  bivariantly, so passing the real `Stripe` client where a `BookingStripe` is expected never
  compares `BookingCheckoutParams` with `SessionCreateParams`;
- the unit tests use a fake client that accepts anything.

## Relevant Files

Use these files to fix the bug:

- `apps/web/src/lib/booking-checkout.ts` - `BookingCheckoutParams` (line 17) and
  `bookingCheckoutParams` (line 77) send `payment_method_types`. The fix lives here.
- `apps/web/src/lib/booking-checkout.unit.test.ts` - expects `payment_method_types` (line 54);
  gets the new expectation, the absence assertion and the type guard.
- `apps/web/src/lib/stripe.ts` - `stripeClient` returns the SDK `Stripe` client passed as
  `BookingStripe`; shows how the SDK type is imported. Read only.
- `apps/web/src/lib/billing-checkout.ts` - the billing Checkout create (subscription); checked, no
  `payment_method_types`. Read only.
- `apps/web/src/app/dashboard/payouts/actions.ts` - Connect; checked, no Checkout Session. Read only.
- `node_modules/stripe/esm/resources/Checkout/Sessions.d.ts` - `SessionCreateParams`
  (`allowed_payment_method_types?: Array<AllowedPaymentMethodType>`, includes `'card'`). Read only.
- `apps/web/app_docs/guest-booking.md` - line 101 lists the booking Checkout parameters.
- `docs/design/multi-tenant.md` - line 562, "As built in M4.3", names the parameter.
- `docs/conditional-docs.md` - index; `guest-booking.md` entry matches ("When changing the
  Checkout session (`booking-checkout.ts` ...)"). No new doc, so no index change.
- `apps/web/AGENTS.md` - web rules (`@/` imports only, also in unit tests).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing test first

- In `apps/web/src/lib/booking-checkout.unit.test.ts`:
  - add `expectTypeOf` to the `vitest` import and `import type Stripe from "stripe";`;
  - in "builds the parameters from the booking row, its snapshot and the base URL only", replace
    `payment_method_types: ["card"],` with `allowed_payment_method_types: ["card"],`;
  - add a test in `describe("bookingCheckoutParams")`:
    `it("limits the session to cards with allowed_payment_method_types, never payment_method_types", ...)`
    asserting `params.allowed_payment_method_types` equals `["card"]` and
    `expect(params).not.toHaveProperty("payment_method_types")`;
  - add a test `it("sends only parameters the pinned Stripe SDK accepts on Checkout Session create", ...)`
    with
    `expectTypeOf<Exclude<keyof BookingCheckoutParams, keyof Stripe.Checkout.SessionCreateParams>>().toBeNever();`
    (import `type BookingCheckoutParams` from `@/lib/booking-checkout`). It is checked by
    `tsc --noEmit` (`apps/web/tsconfig.json` includes `**/*.ts`), so `typecheck` fails while
    `payment_method_types` is in the type.
- Run `yarn turbo run test --filter=./apps/web` and `yarn turbo run typecheck --filter=./apps/web`:
  both must fail against the unfixed code.

### 2. Fix the parameter

- In `apps/web/src/lib/booking-checkout.ts`:
  - `BookingCheckoutParams`: `payment_method_types: ["card"];` becomes
    `allowed_payment_method_types: ["card"];`;
  - `bookingCheckoutParams`: `payment_method_types: ["card"],` becomes
    `allowed_payment_method_types: ["card"],`.
- Keep the field order, the idempotency key and every other parameter unchanged. Leave the header
  comment's "cards only" as is.

### 3. Confirm no other occurrence

- `git grep -n "payment_method_types" -- apps packages` must return only
  `allowed_payment_method_types` lines. Old specs under `specs/` are history; do not edit them.

### 4. Update docs

- `apps/web/app_docs/guest-booking.md` line 101: `allowed_payment_method_types: ["card"]` (cards
  only; Stripe removed `payment_method_types` from Checkout Session create in API version
  `2026-09-30`, issue #242).
- `docs/design/multi-tenant.md` line 562: `Card payments only (\`allowed_payment_method_types: ["card"]\`, issue #242).`
- No em-dash anywhere.

### 5. Browser coverage

- None. E2E is `none` in the profile and `web` is reviewed from the diff. The visible symptom only
  appears against real Stripe, which no automated layer calls; the regression is caught by the unit
  and type tests above. The owner's manual check is the smoke test, Step 7 (Checkout opens for the
  Garden Apartment, 2027-02-21 to 02-24).

### 6. Run the Validation Commands

- Run every command below; all must pass.

## Test Coverage

- Unit (`apps/web/src/lib/booking-checkout.unit.test.ts`, Vitest): the parameters contain
  `allowed_payment_method_types: ["card"]` and no `payment_method_types`; fails against the unfixed
  builder.
- Type guard in the same file (`expectTypeOf(...).toBeNever()`, run by `yarn turbo run typecheck`):
  every key of `BookingCheckoutParams` exists on the SDK's `Stripe.Checkout.SessionCreateParams`;
  fails against the unfixed type and catches any future parameter the pinned SDK drops.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `git grep -n "payment_method_types" -- apps packages` - before: bare `payment_method_types` in `booking-checkout.ts` and its test; after: only `allowed_payment_method_types`.
- `yarn turbo run typecheck --filter=./apps/web` - the SDK type guard passes and the type change compiles.
- `yarn turbo run lint --filter=./apps/web` - lint, including `@/` imports in the test.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused export or dependency.
- `yarn check:em-dash` - no em-dash in the changed files and docs.
- `yarn turbo run test --filter=./apps/web` - the booking Checkout unit tests (and the rest of web) pass.
- `yarn turbo run build --filter=./apps/web` - the app builds.

## Notes

- No new dependency. `stripe` 23.3.0 is already a dependency of `web`.
- No `supabase/` change, so the database test sequence is not required.
- Idempotency: Stripe does not store a result for a request that fails validation, and the failed
  holds are already released (new holds get new `booking-checkout-<booking_id>` keys), so changing
  the parameters causes no `idempotency_error`.
- `allowed_payment_method_types` keeps the same behaviour as before: cards only, no dynamic payment
  methods.
- Commit scope: `web` workspace changes as `fix(web): ...`; the plan file has no scope.
