# Guest booking: the booking page, the hold and Stripe Checkout (test mode)

**Specifications:**

- specs/issue-162-adw-37037e26-sdlc_planner-booking-hold-stripe-checkout.md
- specs/patch/patch-adw-37037e26-add-booking-hold-docs.md

Issue #162 (M4.3). Design: `docs/design/multi-tenant.md` D2, D4 and D5. The database side is in
`supabase/app_docs/booking-schema.md`.

## Overview

A logged-in guest opens a booking link (`/book/<unitId>?from=..&to=..&guests=..`, sent by the agent
with a quote or typed by hand), sees the nights and their prices, the total and the host's
cancellation policy, and presses Pay. The server holds the nights for 36 minutes
(`create_booking_hold`), opens a Stripe Checkout session built only from the booking row, records
it (`record_booking_checkout`) and redirects the guest to Stripe. Stripe returns to
`/trips/<bookingId>`, which shows the booking's state.

Nothing confirms a booking yet: the webhook that marks it paid is M4.4. The whole flow is behind
`BOOKINGS_ENABLED`, off by default.

## The booking page `/book/[unitId]`

`src/app/book/[unitId]/page.tsx`.

- 404 while `BOOKINGS_ENABLED` is off or the unit id is not a UUID.
- Query: `from` and `to` (real ISO dates) and `guests` (an integer from 1 to 100), read by
  `parseStayQuery` in `src/lib/bookings.ts`. Anything else shows "This booking link is not valid."
- Login required: `/book` and `/trips` are protected prefixes in `src/lib/routes.ts`, and the page
  itself redirects a visitor without a user to `/login?next=<bookPath(unitId, stay)>`, so the
  whole query survives the login. It then runs `ensure_guest` so the user has a guest row.
- Refresh on open: the page calls `request_booking_calendar_refresh(unit_id)` and sends one
  `notifyIcalSync` event per returned feed (feed id, source, slot, sync version). Two opens in one
  minute return the same slots, so a guest causes at most one sync per feed per minute. A failure
  is logged and never breaks the page; the scheduler syncs anyway.
- Then `booking_page(unit_id, check_in, check_out, guests)` (42501 is a 404) and
  `parseBookingPage`. A bookable page without a readable quote is treated as not bookable.
- It shows: the property and unit name; "Check-in <date>, check-out <date>" (`formatStayDate`,
  the property's calendar dates, never shifted by a time zone); the guest count; each night with
  its price and season name; "Total <price>"; the cancellation policy text, or "The host has not
  set a cancellation policy."
- Bookable: "Your dates are held for 36 minutes while you pay." (`hold_minutes` from
  `booking_page`) and the Pay form (`pay-form.tsx`), a button "Pay <total>" ("Opening payment..."
  while pending).
- Not bookable: the sentence of `bookingReasonText(reason)` (`BOOKING_REASON_TEXT`):

| Reason                         | Sentence                                                         |
| ------------------------------ | ---------------------------------------------------------------- |
| `bookings_off_for_unit`        | This host cannot take bookings online yet. Message them instead. |
| `own_unit`                     | This is your property, so you cannot book it.                    |
| `unavailable`                  | These dates are not available.                                   |
| `calendar_not_confirmed`       | We are checking the host's calendars. This takes up to a minute. |
| `too_far_ahead_for_booking`    | Bookings open 90 days ahead. Please pick an earlier stay.        |
| `too_far_ahead`                | These dates are too far ahead. Please pick an earlier stay.      |
| `in_the_past`                  | These dates are in the past. Please pick other dates.            |
| `invalid_dates`                | These dates are not valid. Please pick other dates.              |
| `check_out_not_after_check_in` | The check-out date must be after the check-in date.              |
| `invalid_guests`               | Please choose at least one guest.                                |
| `too_many_guests`              | This place does not take that many guests.                       |
| any other                      | These dates cannot be booked.                                    |

- `calendar_not_confirmed` also mounts `CalendarRecheck` (`calendar-recheck.tsx`): it reloads the
  server page every 10 seconds (`RECHECK_INTERVAL_MS`) and after 12 reloads (2 minutes,
  `RECHECK_LIMIT`) gives up with "We could not confirm the host's calendars. Please try again
  later."

## The Pay flow

`payForStay` in `src/app/book/[unitId]/actions.ts`, logic in `holdAndCheckout`
(`src/lib/bookings.ts`).

1. Only the unit id, the stay (`from`, `to`, `guests`) and `client_request_id` leave the browser.
   `client_request_id` is a UUID rendered once per page load. A bad unit id, request id or stay
   returns "This page is out of date. Please reload it."
2. Logged-in check (else redirect to login with `next`), `ensure_guest`.
3. `create_booking_hold(unit_id, check_in, check_out, guests, client_request_id)`: the hold, priced
   by the database (see `supabase/app_docs/booking-schema.md`, "The hold transaction").
4. `guest_booking(booking_id)` reloads the booking row.
5. `openBookingCheckout` (`src/lib/booking-checkout.ts`) creates the Checkout session from that row
   only, so the browser never sets a price:
   - `mode: "payment"`, one line item: the total in the booking's currency (lower case), named
     `<unit name>, <n> nights, <start> to <end>`;
   - `payment_method_types: ["card"]` (cards only);
   - `customer_email` = the user's email when known;
   - `client_reference_id` = the booking id, `metadata` `{booking_id, tenant_id}`,
     `payment_intent_data` `{transfer_group: booking_id, metadata: {booking_id}}`;
   - `expires_at` = the hold's `created_at` + 31 minutes (`CHECKOUT_MINUTES_AFTER_HOLD`);
   - `success_url` `<WEB_APP_URL>/trips/<id>?checkout=success`, `cancel_url`
     `<WEB_APP_URL>/trips/<id>?checkout=cancelled` (`tripReturnPath`);
   - idempotency key `booking-checkout-<booking_id>` (`bookingCheckoutIdempotencyKey`): a double
     press, a browser retry and Pay now all get the same session.
   - A session without a URL is an error. The URL is never logged or stored.
6. `record_booking_checkout(booking_id, checkout_session_id)` stores the `cs_` id as an open
   `payment` and writes `checkout_opened`.
7. Redirect to the Checkout URL.

The real Stripe client comes from `bookingStripe()` (`src/lib/booking-stripe.ts`): `stripeClient`
with `STRIPE_SECRET_KEY` (test mode only) and `WEB_APP_URL` as the return base, read at call time.
A missing Stripe env is therefore a failed payment start (logged, the hold released), not a crash.

## Failure paths

- Overlap: another guest holds or booked some of the nights. `create_booking_hold` raises 23P01
  `booking_no_overlap`; `isBookingOverlap` (`src/lib/db-errors.ts`) maps it to "Someone has just
  reserved some of these nights. Please pick other dates."
- Refusal codes: `create_booking_hold` raises P0001 with the code as the message (`own_unit`,
  `bookings_off_for_unit`, a quote error, `too_far_ahead_for_booking`, `calendar_not_confirmed`,
  `unavailable`); `holdErrorText` shows the sentence from the table above. Any other error is
  "Payment could not start. Please try again."
- The 60 second rule: Stripe needs `expires_at` at least 30 minutes ahead, and `expires_at` is the
  hold's creation + 31 minutes. A hold without a payment that is older than 60 seconds
  (`isHoldTooOld`) never opens a session: it is released and the guest sees "This took too long.
  Please press Pay again."
- Stripe error: a fresh hold (created by this press) without a payment is released with
  `release_booking_hold` (`cancelled`, reason `checkout_not_started`), so its nights are free again
  at once; the guest sees "Payment could not start. Please try again." A hold this press did not
  create is kept.
- Database error after Stripe: `record_booking_checkout` failed, so the hold stays. Pay again opens
  the same session (same idempotency key) and records it.
- Double press: the same `client_request_id` finds the stored booking (`created` false) and
  reuses it and its session. When that booking is no longer on hold (released, expired or
  confirmed), the guest sees "This took too long. Please press Pay again."
- Every message that leaves no live hold of the old request id returns a fresh `client_request_id`
  to the form (`PayFormState.requestId`), so the next press is a new request.
- An auth error (unusable session) goes through `failOnDbError`.

## Timing

- Hold: 36 minutes from `create_booking_hold` (`hold_expires_at`).
- Checkout session: expires 31 minutes after the hold's creation.
- Why: Stripe's minimum `expires_at` is 30 minutes from now, so a session opened within 60 seconds
  of the hold, expiring at hold creation + 31 minutes, is always valid. The hold outlives the
  session by 5 minutes, so a payment finished at the last second of Checkout still lands inside
  the hold.
- Stripe keeps an idempotency key for 24 hours, far longer than a hold, so the same key always
  returns the same session.

## `/trips/[bookingId]`

`src/app/trips/[bookingId]/page.tsx`.

- 404 while `BOOKINGS_ENABLED` is off, for a non-UUID id, and when `guest_booking` returns no row
  (anyone but the booking's guest).
- Shows the unit name, the dates, the guest count, the total and one state (`tripView`, from
  `guest_booking` only; the `?checkout=` value only chooses what to show and nothing is written
  from it):
  - held (a live hold without a payment, or the guest cancelled Checkout): "Your dates are held
    until <HH:MM>" in the property's time zone (`formatHoldUntil`, UTC fallback) and the Pay now
    form ("Pay now <total>");
  - "Waiting for payment confirmation": a live hold with an open payment, unless the return said
    `checkout=cancelled`;
  - "Confirmed", "Cancelled", or "Expired" (also a hold past `hold_expires_at`).
- While `status = 'hold'`, `HoldRefresh` (`hold-refresh.tsx`) reloads the server page every 5
  seconds (`HOLD_REFRESH_MS`), so the guest sees the confirmation or the hold's end.
- Pay now (`payNow` in `actions.ts`, `checkoutExistingHold`): the same Checkout session of a hold
  that is still held or waiting (same idempotency key), recorded once. A hold that ended shows "This
  hold has ended. Please start a new booking." Pay now never releases a hold that has a payment.

## The flag `BOOKINGS_ENABLED`

- `bookingsEnabled()` in `src/lib/env.ts`: on only when `BOOKINGS_ENABLED` is exactly `"true"`.
  Server only, never `NEXT_PUBLIC_`, read at call time. Off by default (`.env.example` has
  `false`).
- Off: `/book`, `/trips` and both actions are 404.
- The agent has its own `BOOKINGS_ENABLED` for the booking link in `get_quote`
  (`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`).
- It stays off until the confirming webhook (M4.4) exists.

## Tests

- Web unit: `src/lib/bookings.unit.test.ts`, `src/lib/booking-checkout.unit.test.ts`,
  `src/lib/db-errors.unit.test.ts`, `src/lib/routes.unit.test.ts`,
  `src/app/book/[unitId]/actions.unit.test.ts`, `src/app/book/[unitId]/page.unit.test.ts` and
  `src/app/trips/[bookingId]/page.unit.test.ts` (a fake Stripe, never the real API).
- Web DOM: `src/app/book/[unitId]/calendar-recheck.dom.test.tsx` and
  `src/app/trips/[bookingId]/hold-refresh.dom.test.tsx`.
- Web integration: `tests/integration/booking.integration.test.ts` (local stack): holds a stay,
  records one payment and refuses a second guest on the same nights.
- pgTAP: `supabase/tests/booking_hold.test.sql` and `supabase/tests/booking_hold_concurrent.test.sql`
  (see `supabase/app_docs/booking-schema.md`).

## Manual test steps (local, Stripe test mode)

1. `yarn supabase start`; root `yarn dev`. A human runs it, never ADW.
2. In `apps/web/.env.development` set `BOOKINGS_ENABLED=true`, a test mode `STRIPE_SECRET_KEY` and
   `WEB_APP_URL=http://localhost:3011`; restart web. Run the Stripe CLI (`stripe listen`, as in
   `apps/web/app_docs/host-payouts-connect.md`) to watch the events.
3. As a host, finish a test Connect account on `/dashboard/payouts` until it shows "Ready to
   receive payouts" (see `host-payouts-connect.md`).
4. Log in as another user (a guest) and open
   `/book/<unitId>?from=<date>&to=<date>&guests=2` with dates inside the next 90 days. If the unit
   has calendar feeds, wait until the page stops saying it is checking the calendars.
5. Press Pay, pay with card `4242 4242 4242 4242`, any future date and any CVC.
6. Back on `/trips/<bookingId>`: "Waiting for payment confirmation" (nothing confirms it until
   M4.4).
7. Open `/stay/<unitId>` as another guest: the held nights show as busy until the hold expires.

## Known limits

- No webhook until M4.4: a paid booking stays `hold` with an open payment, and the trip page waits.
- No hold sweeper and no refunds until M4.5: a stale hold is expired only by the next hold of the
  same unit; until then it stops being busy at `hold_expires_at`.
- Bookings open 90 days ahead (`too_far_ahead_for_booking`); quotes keep the 365 day window.
- The platform fee snapshot is 0 (`private.platform_fee_bps`) until the fee is decided.
- Test mode keys only.
