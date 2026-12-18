# Patch: Write the step 26 docs for the booking hold and Stripe Checkout

## Metadata

adw_id: `37037e26`
review_change_request: `Issue #1: Spec step 26 (Docs) is not in the diff. git diff origin/develop...HEAD --name-only touches no documentation file except the spec itself. Missing: apps/web/app_docs/guest-booking.md; the supabase/app_docs/booking-schema.md update; the tenant-agent-availability-quote.md and tenant-agent-offline-evals.md updates; the "As built in M4.3 (issue #162)" bullets in D5 of docs/design/multi-tenant.md; the docs/conditional-docs.md entries. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-162-adw-37037e26-sdlc_planner-booking-hold-stripe-checkout.md`
**Issue:** Step 26 (Docs) of the spec was never done. The branch adds the booking page, the hold
transaction, `public.payment`, Stripe Checkout, `/trips`, the agent booking link and an eval case,
but no documentation describes them. The later document phase writes one feature doc and one index
line only, so it cannot cover the D5, booking-schema and agent doc updates.
**Solution:** Docs only, no code change. Write the one new feature doc, extend the four existing
docs and add the index entries, all from the code already on the branch (read it, do not invent
behaviour). Use no em-dash anywhere.

## Files to Modify

- `apps/web/app_docs/guest-booking.md` (new)
- `supabase/app_docs/booking-schema.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
- `docs/design/multi-tenant.md` (D5 only)
- `docs/conditional-docs.md`

Sources to read first (facts come from these, not from the spec alone):
`supabase/migrations/20261218020029_booking_hold_checkout.sql`, `apps/web/src/lib/bookings.ts`,
`apps/web/src/lib/booking-checkout.ts`, `apps/web/src/lib/booking-stripe.ts`,
`apps/web/src/lib/env.ts`, `apps/web/src/lib/routes.ts`, `apps/web/src/lib/db-errors.ts`,
`apps/web/src/app/book/[unitId]/*`, `apps/web/src/app/trips/[bookingId]/*`, `apps/web/.env.example`,
the agent's `src/tenant-agent/quote-tool.ts`, `prompt.ts`, `guest-reply.ts`, the booking link
module and its `.env.example`, `evals/tenant-agent/types.ts`, `fixture-store.ts`,
`cases/availability.ts`. Use `apps/web/app_docs/host-payouts-connect.md` as the style model.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create `apps/web/app_docs/guest-booking.md`

- Title "Guest booking: the booking page, the hold and Stripe Checkout (test mode)", then sections:
  Overview; The booking page `/book/[unitId]` (query `from`, `to`, `guests`, login required, what
  it shows: unit, dates in the property time zone, each night, total, cancellation policy text,
  "Pay <total>" or the reason sentence from `booking_page`, the calendar refresh on page open via
  `request_booking_calendar_refresh` and `calendar-recheck.tsx`); The Pay flow (`create_booking_hold`
  -> Checkout session from the booking row only, idempotency key `booking-checkout-<booking_id>`,
  `expires_at` = hold creation + 31 min, cards only -> `record_booking_checkout` -> redirect);
  Failure paths (overlap `23P01` `booking_no_overlap`, each refusal code `booking_refusal` returns,
  the 60 s rule, Stripe error releases the hold via `release_booking_hold`, DB error after Stripe
  keeps the hold, double press reuses the hold via `client_request_id`); Timing (hold 36 min,
  Checkout 31 min from the hold's creation, and why: Stripe's 30 minute minimum plus margin so the
  hold outlives the session); `/trips/[bookingId]` (`guest_booking`, state shown, `hold-refresh.tsx`,
  Pay now while on hold); The flag `BOOKINGS_ENABLED` (only `"true"` enables, off by default, stays
  off until M4.4); Tests (list the unit, dom and integration test files); Manual test steps (Stripe
  CLI test mode, a ready test Connect account via `/dashboard/payouts`, card 4242 4242 4242 4242,
  then check `/stay/<unitId>` shows the nights busy for another guest); Known limits (no webhook
  until M4.4, no sweeper or refunds until M4.5, 90 day limit).
- Take every name, code and number from the source files listed above.

### Step 2: Update `supabase/app_docs/booking-schema.md`

- Extend the title/overview to mention `payment` and the hold functions (M4.3, issue #162).
- New `## payment` section: columns, every UNIQUE and check constraint, indexes, RLS and grants, as
  in the migration's `create table public.payment` block.
- Under `## Functions` add one subsection each for `private.quote_stay_raw` (and `public.quote_stay`
  now wrapping it), `private.platform_fee_bps` (returns 0 until decided, snapshot on the booking),
  `private.unit_calendar_fresh_for_booking`, `private.current_guest_id`, `private.booking_refusal`,
  `public.unit_bookable`, `public.booking_page`, `public.request_booking_calendar_refresh`,
  `public.create_booking_hold`, `public.record_booking_checkout`, `public.release_booking_hold`,
  `public.guest_booking`, and the replaced `public.sync_blocked_dates`.
- New `## The hold transaction` section: the steps of `create_booking_hold` in order as the SQL
  runs them (lock, expire stale holds of the unit, refusals, `blocked_date` overlap, price copy from
  `quote_stay_raw`, insert with `status = 'hold'`, `booking_event` row, exclusion constraint as the
  last guard).
- New `## Lock order` section: feed row -> unit row -> booking/blocked_date rows, why
  (`sync_blocked_dates` and `create_booking_hold` must not deadlock), and that the unit `for update`
  briefly blocks FK inserts referencing the unit.
- Extend `## Web error mapping` and `## Tests` with the new error codes and
  `booking_hold.test.sql`, `booking_hold_concurrent.test.sql`.

### Step 3: Update both agent app_docs

- `tenant-agent-availability-quote.md`: in "How it works" describe the booking link at the end of
  the `get_quote` result (built from `WEB_APP_URL` when `BOOKINGS_ENABLED` is `"true"` and
  `unit_bookable` is true; otherwise the old "the host will confirm" text), `unit_bookable`,
  `quote_stay` now delegating to `private.quote_stay_raw`, and the prompt rule (never say the dates
  are held or booked). Add `BOOKINGS_ENABLED` to "Configuration" and the new tests
  (`booking-link.unit.test.ts`, the quote-tool and prompt test additions) to "Testing".
- `tenant-agent-offline-evals.md`: in "Adding a fixture and a case" document the fixture field
  `bookable` (served by `unitBookable`) and the case field `bookingLinks` (runner sets
  `bookingLinkBase = "https://book.example.test"`), and name the case
  `availability-quote-booking-link` with its `mustInclude` and `mustNotInclude`.

### Step 4: Add the M4.3 bullets to D5 in `docs/design/multi-tenant.md`

- Right after the "As built in M4.2 (issue #161)" bullet (before "Additions after review:"), add an
  "As built in M4.3 (issue #162):" bullet list: hold 36 min and Checkout 31 min from the hold's
  creation; card only; the 30 minute calendar freshness rule with the refresh on page open
  (replaces the inline 3 s fetch); the 90 day limit (`too_far_ahead_for_booking`, quotes keep 365);
  the fee snapshot (`platform_fee_bps`, 0 until decided); the lock order feed -> unit ->
  booking/blocked_date; pointer to `apps/web/app_docs/guest-booking.md` and
  `supabase/app_docs/booking-schema.md`. Touch nothing else in the file.

### Step 5: Update `docs/conditional-docs.md`

- Append at the end of the `## apps/web` section (after the
  `tenant-agent-availability-quote.md` entry, before `## apps/guest-communication-agent`) a
  `apps/web/app_docs/guest-booking.md` entry with three conditions: changing `/book/[unitId]`,
  `/trips/[bookingId]` or the Pay action; changing the Checkout session (`booking-checkout.ts`,
  timing, idempotency key) or `BOOKINGS_ENABLED`; testing the booking flow by hand in Stripe test
  mode.
- Extend the existing `supabase/app_docs/booking-schema.md` entry in `## supabase` with: When
  changing `payment`, `create_booking_hold`, `record_booking_checkout`, `release_booking_hold`,
  `booking_page` or `guest_booking`; When changing the lock order or `sync_blocked_dates`,
  `quote_stay_raw` or `platform_fee_bps`.
- Add to the agent's `tenant-agent-availability-quote.md` entry (agent section) a condition for
  the booking link in `get_quote` / `unit_bookable`, and to `tenant-agent-offline-evals.md` one for
  `bookingLinks` / bookable fixtures.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (fix with `yarn prettier --write .`)
- `yarn check:em-dash`
- `git diff origin/develop...HEAD --name-only` lists all six doc files above
- `grep -n "M4.3" docs/design/multi-tenant.md` and `grep -n "guest-booking" docs/conditional-docs.md` each return a match
- `yarn knip`

## Patch Scope

**Lines of code to change:** about 350 to 450 lines of Markdown, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code or SQL changes, so no unit or
database test rerun is needed
