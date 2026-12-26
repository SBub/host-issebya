# Guest booking: the booking page, the hold and Stripe Checkout (test mode)

**Specifications:**

- specs/issue-162-adw-37037e26-sdlc_planner-booking-hold-stripe-checkout.md
- specs/patch/patch-adw-37037e26-add-booking-hold-docs.md
- specs/issue-163-adw-0cc7c2cc-sdlc_planner-confirm-booking-payment-webhook.md
- specs/patch/patch-adw-0cc7c2cc-booking-payment-docs.md
- specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md
- specs/issue-197-adw-bef39617-sdlc_planner-booking-db-switch-hold-cap.md
- specs/patch/patch-adw-bef39617-booking-switch-hold-cap-docs.md
- specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md
- specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md
- specs/patch/patch-adw-111dcee8-refund-disputed-docs.md
- specs/issue-242-adw-0b060875-sdlc_planner-fix-booking-checkout-allowed-payment-method.md

Issues #162 (M4.3) and #163 (M4.4). Design: `docs/design/multi-tenant.md` D2, D4 and D5. The database side is in
`supabase/app_docs/booking-schema.md`.

## Overview

A logged-in guest opens a booking link (`/book/<unitId>?from=..&to=..&guests=..`, sent by the agent
with a quote or typed by hand), sees the nights and their prices, the total and the host's
cancellation policy, and presses Pay. The server holds the nights for 36 minutes
(`create_booking_hold`), opens a Stripe Checkout session built only from the booking row, records
it (`record_booking_checkout`) and redirects the guest to Stripe. Stripe returns to
`/trips/<bookingId>`, which shows the booking's state.

The Stripe payment webhook confirms a paid booking (M4.4, see "The payment webhook"); the host
sees it on `/dashboard/bookings` and the guest on `/trips`. The whole flow is behind
`BOOKINGS_ENABLED`, off by default.

The stay page booking card (`src/app/stay/[unitId]/booking-card.tsx`, issue #255) is a second
entry point: it does a GET to `bookPath` with the chosen dates and guests, computes no pricing,
and is shown only when `showBookingCard` is true (`BOOKINGS_ENABLED` on and the viewer is not the
unit's host). See `stay-listing.md`.

## The booking page `/book/[unitId]`

`src/app/book/[unitId]/page.tsx`.

- 404 while `BOOKINGS_ENABLED` is off or the unit id is not a UUID.
- Query: `from` and `to` (real ISO dates) and `guests` (an integer from 1 to 100), read by
  `parseStayQuery` in `src/lib/bookings.ts`. Anything else shows "This booking link is not valid."
- Login required: `/book` and `/trips` are protected prefixes in `src/lib/routes.ts`, and the page
  itself redirects a visitor without a user to `/login?next=<bookPath(unitId, stay)>`, so the
  whole query survives the login. It then runs `ensure_guest` so the user has a guest row.
- Refresh on open: the page calls `request_booking_calendar_refresh(unit_id)` and sends one
  `notifyIcalSync` event per returned feed (feed id, source, slot, sync version). It returns no
  rows while bookings are off, and at most one refresh per unit per minute gets rows, whoever the
  caller is (issue #217); an empty result sends no event. A failure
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

| Reason                         | Sentence                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `bookings_disabled`            | Online booking is not open yet. Message the host instead.                      |
| `bookings_off_for_unit`        | This host cannot take bookings online yet. Message them instead.               |
| `own_unit`                     | This is your property, so you cannot book it.                                  |
| `unavailable`                  | These dates are not available.                                                 |
| `calendar_not_confirmed`       | We are checking the host's calendars. This takes up to a minute.               |
| `too_far_ahead_for_booking`    | Bookings open 90 days ahead. Please pick an earlier stay.                      |
| `too_far_ahead`                | These dates are too far ahead. Please pick an earlier stay.                    |
| `in_the_past`                  | These dates are in the past. Please pick other dates.                          |
| `invalid_dates`                | These dates are not valid. Please pick other dates.                            |
| `check_out_not_after_check_in` | The check-out date must be after the check-in date.                            |
| `invalid_guests`               | Please choose at least one guest.                                              |
| `too_many_guests`              | This place does not take that many guests.                                     |
| `too_many_holds`               | You already have dates on hold. Finish paying or wait until they are released. |
| any other                      | These dates cannot be booked.                                                  |

- Own hold (issue #197): when `booking_page` returns `own_hold_id` (the guest's own live hold of
  this unit overlapping the stay), the page shows "You already hold these dates." (`OWN_HOLD_TEXT`)
  and a link "Go to your booking" (`OWN_HOLD_LINK_TEXT`) to `/trips/<own_hold_id>` (`tripPath`)
  instead of the Pay form or the reason.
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
     `checkout_item_name` from `guest_booking` (`<unit name>, <N night|N nights>, <start> to
<end>`, the snapshot written by the hold, issue #197);
   - `allowed_payment_method_types: ["card"]` (cards only; Stripe removed `payment_method_types`
     from Checkout Session create in API version `2026-09-30`, issue #242);
   - `customer_email` = `checkout_customer_email` from `guest_booking` (the snapshot), omitted
     when null;
   - `client_reference_id` = the booking id, `metadata` `{booking_id, tenant_id}`,
     `payment_intent_data` `{transfer_group: booking_id, metadata: {booking_id}}`;
   - `expires_at` = the floor of the hold's `created_at` in seconds + 33 minutes
     (`CHECKOUT_MINUTES_AFTER_HOLD`, `checkoutExpiresAt`);
   - `success_url` `<WEB_APP_URL>/trips/<id>?checkout=success`, `cancel_url`
     `<WEB_APP_URL>/trips/<id>?checkout=cancelled` (`tripReturnPath`);
   - idempotency key `booking-checkout-<booking_id>` (`bookingCheckoutIdempotencyKey`): a double
     press, a browser retry and Pay now all get the same session.
   - A session without a URL is an error. The URL is never logged or stored.
   - A hold without a snapshot cannot open Checkout (`openBookingCheckout` throws, the guest sees
     "Payment could not start. Please try again.").
   - The params depend only on the stored booking and its snapshot, so a renamed unit or a changed
     login email never changes them under the same idempotency key (Stripe refuses other params
     for a key it has seen).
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
  `bookings_disabled`, `bookings_off_for_unit`, a quote error, `too_far_ahead_for_booking`,
  `too_many_holds`, `calendar_not_confirmed`, `unavailable`); `holdErrorText` shows the sentence from the table above. Any other error is
  "Payment could not start. Please try again."
- The 90 second rule: Stripe needs `expires_at` at least 30 minutes ahead, and `expires_at` is the
  hold's creation + 33 minutes. A hold without a payment that is older than 90 seconds
  (`isHoldTooOld`, `HOLD_MAX_AGE_SECONDS = 90`) never opens a session: it is released and the guest sees "This took too long.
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

## The payment webhook

`POST /api/stripe/webhook` (`src/app/api/stripe/webhook/route.ts`, logic in
`src/lib/stripe-webhook.ts`) verifies the signature, then tries the billing normalizer
(`normalizeStripeEvent`, see `host-billing.md`). An event billing does not handle goes to
`normalizeBookingPaymentEvent`:

- Only `checkout.session.completed` and `checkout.session.expired` with `mode: "payment"` and a
  UUID `metadata.booking_id`. Anything else is 200 `ignored`. An expired session is forwarded and
  the agent job releases the hold (`release_booking_hold_system`, reason `session_expired`).
- `payment_status` other than `paid` is 200 `ignored` with a warning log (event and session ids
  only).
- A session without a payment intent id, an integer `amount_total` or a currency is 200 `ignored`.
- The currency is uppercased (Stripe sends lowercase; `payment.currency` is uppercase).
- The record (`BookingStripeEventData` in `src/lib/booking-events.ts`: event id, type, created,
  checkout session id, booking id, payment intent id, amount in integer cents, currency; never the
  raw payload or card data) is sent as `booking/stripe-event.received` with the Inngest id
  `stripe-booking-<evt_id>`, so a redelivery within Inngest's dedupe window is one run. A failed
  send answers 500 so Stripe retries.

The agent job `stripe-booking-event`
(`apps/guest-communication-agent/src/bookings/stripe-booking-event.ts`, event schema in
`src/bookings/events.ts`) applies it with the service role (D4):

- Validates the data; invalid data is a `NonRetriableError`.
- Step `charge`: reads the payment intent's latest charge id from Stripe (null when none yet; a
  Stripe error retries the step).
- Step `apply`: calls `apply_booking_payment_event` (see `supabase/app_docs/booking-schema.md`); a
  database error or an unknown result throws so Inngest retries.
- Concurrency 1 per `event.data.booking_id`: one run per booking at a time.
- On `refund_required`, step `refund-target` reads the booking that owns the session's payment
  (`booking_of_checkout_session`; it can differ from `metadata.booking_id` on a mismatch) and the
  job sends `booking/refund.requested` for that booking, falling back to the metadata booking when
  no payment has the session (issue #205).
- Logs the outcome with event, booking and session ids only; `unknown_booking` and
  `refund_required` are warnings.

| Outcome             | What it writes                                                                                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `duplicate`         | Nothing (the Stripe event id was seen before).                                                                                                                                                                                                                                                          |
| `confirmed`         | Booking `hold` to `confirmed`, payment `paid` (payment intent, charge, `paid_at`), one `booking_event` `paid`, two outbox rows (`guest_booking_confirmed`, `host_new_booking`).                                                                                                                         |
| `already_confirmed` | Nothing new (the booking was already confirmed).                                                                                                                                                                                                                                                        |
| `reconfirmed`       | A late payment of an expired booking whose nights are still free (the unit's stale holds are expired first): booking `confirmed`, payment `paid`, one `paid {late: true}` event and the two confirmation outbox rows.                                                                                   |
| `refund_required`   | The payment becomes `refund_pending` with `conflict {reason}` and `refund_requested {reason}` events (reasons: `booking_cancelled`, `check_in_passed`, `bookings_off`, `blocked_date_overlap`, `nights_taken`, `payment_mismatch`); the job sends `booking/refund.requested` for the payment's booking. |
| `already_refunded`  | Nothing new (the payment was already refunded).                                                                                                                                                                                                                                                         |
| `unknown_booking`   | Only the `stripe_event` row. When a payment has the session but it is neither open nor expired, also one `payment_failed` `{reason: mismatch}` event on that booking. Never confirms.                                                                                                                   |

## Booking lists

- `/dashboard/bookings` (`src/app/dashboard/bookings/page.tsx`, loader `loadHostBookings` in
  `src/lib/booking-lists.ts`): the bookings of the caller's tenants, read only. RLS decides the
  tenant (no tenant filter); the latest 100 by check-in date, newest first. Columns: unit,
  check-in, check-out, guests, total, status, guest. A hold shows "Waiting for payment"
  (`bookingStatusText`), and since issue #200 a hold past its `hold_expires_at` that the sweeper
  has not expired yet shows "Expired" (see "A hold past its time" below). Guest names come from `booking_guest_names` (members only, names never
  emails; "Guest" when unnamed). A login without a membership is redirected to `/host/start`.
- `/trips` (`src/app/trips/page.tsx`, loader `loadGuestTrips`): the guest's own bookings through
  `guest_trips`, newest stay first, each linking to `/trips/<id>` with its dates and status. A
  login without a guest row gets "No trips yet."
- A hold past its time (issue #200): `bookingStatusText(status, holdExpiresAt, now)` in
  `src/lib/booking-lists.ts` returns "Expired" for a `hold` whose `hold_expires_at` has passed,
  through the shared `holdIsPast(holdExpiresAt, now)` rule of `src/lib/bookings.ts` (true at and
  after `hold_expires_at`, false before and without one). `tripView` on `/trips/<id>` uses the
  same rule, so `/trips`, `/dashboard/bookings`, `/dashboard/bookings/<id>` and `/trips/<id>`
  agree. Each page takes `now` once per render; `loadHostBookings` and `loadHostBooking` select
  `hold_expires_at` (`HostBookingRow.hold_expires_at`), and `guest_trips` already returns it.
- The account menu shows "My trips" (`/trips`) to a user with a guest row, and the dashboard
  header shows a "Bookings" link (`bookingsPath`). Both paths come from `src/lib/routes.ts`.
- While `BOOKINGS_ENABLED` is off both pages are 404 and both links are hidden.
- Since issue #166 the unit cell of each row links to the booking page (`bookingPath(id)` in
  `src/lib/routes.ts`) and shows a **Conflict** badge when the booking has an open
  `booking_conflict` (embedded through `booking_conflict_booking_fkey`) or a payment conflict
  event (a `booking_event` `conflict` with a `reason`), field `has_conflict` of `HostBookingRow`.

## The host booking page `/dashboard/bookings/[bookingId]`

Issue #166, `src/app/dashboard/bookings/[bookingId]/` (`page.tsx`, `actions.ts`,
`booking-actions.tsx`), loader and texts in `src/lib/booking-detail.ts`. Database side:
`supabase/app_docs/booking-conflict.md`.

- 404 while `BOOKINGS_ENABLED` is off, for a non-UUID id, and when RLS returns no booking (a guest,
  a stranger or another tenant's member). A logged-out visitor goes to `/login?next=...`; a login
  without a membership to `/host/start`.
- `loadHostBooking` reads, under RLS and with no tenant filter: the booking (as in the list), its
  `booking_event` history (oldest first), its `booking_conflict` rows with the feed's source
  (`booking_conflict_ical_feed_fkey`) and the guest name (`booking_guest_names`). Never a feed URL,
  a UID or a Stripe id.
- Shows the unit and dates, guest, guests, total, status (while a cancelled booking's payment is
  `refund_pending`, issue #225, `refundProblemText`: a `payment_failed` `refund_failed` event with
  `cause = disputed` shows "Cancelled. This booking's payment is disputed in Stripe. Handle it in
  the Stripe dashboard."; one without `cause` "Cancelled. The refund failed. A manual refund is
  needed."; otherwise "Cancelled. The refund is being processed."; "Expired" for a hold past its
  `hold_expires_at`, issue #200, as in the lists) and payout; "Open conflicts" (one line per
  open conflict: "<platform> shows <start> to <end>"); "Payment notices" (`paymentConflictText`,
  one per payment conflict event); and the "History" of events with their UTC time (`eventText`;
  since issue #225 the disputed event reads "The payment is disputed in Stripe. No refund was
  made.").
- Each open conflict offers **Cancel and refund <guest>** (only when `canCancel`: confirmed and
  `transfer_status` `none` or `skipped`) and **Keep this booking (I will cancel on <platform>)**.
  Without an open conflict the cancel button is shown alone when `canCancel`. A booking already
  paid out says "This booking was already paid out to you. To cancel it, contact support."
- `BookingActionForm` (`booking-actions.tsx`): one button per action with `useActionState`; the
  button stays disabled after a saved outcome.
- `cancelBookingAction(bookingId, guestName)` calls `cancel_booking_by_host` with reason
  `host_cancelled`. On success: "Cancelled. <guest> will get a full refund.", and, when a payment
  waits for its refund, sends `booking/refund.requested` with id `booking-refund-<booking_id>`
  (`src/lib/booking-refund-events.ts`, a LANDMINE pair with the agent's `src/bookings/events.ts`).
  When the send fails the cancel stands and the message is "Cancelled. The refund is being
  retried." (the hold sweeper re-sends a refund waiting for more than 10 minutes). Errors
  (`cancelErrorText`): `booking_transferred` "This booking was already paid out to you, so it
  cannot be cancelled here. Contact support."; `booking_not_confirmed` "Only a confirmed booking
  can be cancelled."; `42501` "You cannot cancel this booking."; a bad id "This booking could not
  be found."; an auth error goes through `failOnDbError`.
- `keepBookingAction(bookingId, conflictId, source)` calls `keep_booking_despite_conflict`: "Kept.
  Cancel the other booking on <platform>." Both actions revalidate the booking page and the list.
- `src/lib/booking-refund-events.ts` builds the event at call time with
  `new Inngest({ id: "host-issebya-web" })`, so env is read per call and `next build` passes
  without it.

## Timing

- Hold: 36 minutes from `create_booking_hold` (`hold_expires_at`).
- Checkout session: expires 33 minutes after the hold's creation (issue #197).
- Why: Stripe's minimum `expires_at` is 30 minutes from now. At the latest open (90 seconds after
  the hold) `expires_at` is at least 33 min - 90 s - 1 s (the floor) = 31 min 29 s ahead, 89
  seconds of slack above Stripe's minimum. The hold outlives the session by 3 minutes, so a
  payment finished at the last second of Checkout still lands inside the hold.
- Pay now window: `isPayNowOpen` is true only while at least 45 seconds of the session remain.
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
    form ("Pay now <total>") while `isPayNowOpen`; after that "Your payment window has closed. The
    dates are released at <HH:MM>." (`paymentWindowClosedText` with `formatHoldUntil` of
    `hold_expires_at`, issue #197);
  - "Waiting for payment confirmation": a live hold with an open payment, unless the return said
    `checkout=cancelled`;
  - "Confirmed", "Cancelled", or "Expired" (also a hold past `hold_expires_at`).
- A paid booking (confirmed by the webhook) shows "Confirmed" with its stay, guests and total, and
  no "Pay now".
- While `status = 'hold'`, `HoldRefresh` (`hold-refresh.tsx`) reloads the server page every 5
  seconds (`HOLD_REFRESH_MS`), so the guest sees the confirmation or the hold's end.
- Pay now (`payNow` in `actions.ts`, `checkoutExistingHold`): the same Checkout session of a hold
  that is still held or waiting (same idempotency key), recorded once. A hold that ended shows "This
  hold has ended. Please start a new booking." Pay now never releases a hold that has a payment.
  A page loaded early and pressed after the window closed gets the payment window sentence from
  `checkoutExistingHold`, without calling Stripe.

## The flag `BOOKINGS_ENABLED`

- `bookingsEnabled()` in `src/lib/env.ts`: on only when `BOOKINGS_ENABLED` is exactly `"true"`.
  Server only, never `NEXT_PUBLIC_`, read at call time. Off by default (`.env.example` has
  `false`).
- Off: `/book`, `/trips` and both actions are 404.
- The agent has its own `BOOKINGS_ENABLED` for the booking link in `get_quote`
  (`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`).
- Off also hides `/dashboard/bookings`, `/trips` and their links.
- The database switch `platform_setting.bookings_enabled` (issue #197, default off, see
  `supabase/app_docs/booking-schema.md`) also gates every hold: both must be on for a booking.

## Tests

- Web unit: `src/lib/bookings.unit.test.ts`, `src/lib/booking-checkout.unit.test.ts`,
  `src/lib/db-errors.unit.test.ts`, `src/lib/routes.unit.test.ts`,
  `src/app/book/[unitId]/actions.unit.test.ts`, `src/app/book/[unitId]/page.unit.test.ts` and
  `src/app/trips/[bookingId]/page.unit.test.ts` (a fake Stripe, never the real API).
- Web unit (issue #163): `src/lib/stripe-webhook.unit.test.ts` (the booking cases of
  `normalizeBookingPaymentEvent` and the dispatch), `src/app/api/stripe/webhook/route.unit.test.ts`,
  `src/lib/booking-lists.unit.test.ts`, `src/app/dashboard/bookings/page.unit.test.ts`,
  `src/app/trips/page.unit.test.ts` and `src/lib/routes.unit.test.ts` (My trips, the paths).
- Agent: `tests/bookings/stripe-booking-event.unit.test.ts` and
  `tests/bookings/stripe-booking-event.integration.test.ts` (local stack).
- Web DOM: `src/app/book/[unitId]/calendar-recheck.dom.test.tsx` and
  `src/app/trips/[bookingId]/hold-refresh.dom.test.tsx`.
- Web integration: `tests/integration/booking.integration.test.ts` (local stack): holds a stay,
  records one payment and refuses a second guest on the same nights.
- Web unit (issue #166): `src/lib/booking-detail.unit.test.ts`,
  `src/lib/booking-refund-events.unit.test.ts`, `src/lib/booking-lists.unit.test.ts` (the
  conflict badge), `src/app/dashboard/bookings/page.unit.test.ts` (the link and badge),
  `src/app/dashboard/bookings/[bookingId]/page.unit.test.ts` and
  `src/app/dashboard/bookings/[bookingId]/actions.unit.test.ts`.
- pgTAP: `supabase/tests/booking_hold.test.sql`, `supabase/tests/booking_hold_concurrent.test.sql`,
  `supabase/tests/booking_payment.test.sql` and `supabase/tests/booking_payment_concurrent.test.sql`
  (see `supabase/app_docs/booking-schema.md`).
- Issue #197: the timing invariant and the snapshot replay (`booking-checkout.unit.test.ts`), the
  Pay now window, `isHoldTooOld`, `own_hold_id` and the `too_many_holds` and `bookings_disabled`
  sentences (`bookings.unit.test.ts`, `src/app/trips/[bookingId]/page.unit.test.ts`), the own-hold
  link (`src/app/book/[unitId]/page.unit.test.ts`), and `booking.integration.test.ts`, which turns the database switch on in
  `beforeAll` and restores it in `afterAll`. pgTAP: `supabase/tests/booking_switch_hold_cap.test.sql`.
- Issue #200: `holdIsPast` is true at and after `hold_expires_at`, false before and without one
  (`bookings.unit.test.ts`); `bookingStatusText` shows a hold past its time as "Expired", like the
  trip page, and `parseHostBookings` keeps `hold_expires_at` (`booking-lists.unit.test.ts`).
- Issue #225: `refundProblemText` and the disputed `eventText` (`booking-detail.unit.test.ts`); the
  host booking page shows the disputed and the failed refund status lines
  (`src/app/dashboard/bookings/[bookingId]/page.unit.test.ts`).

## Manual test steps (local, Stripe test mode)

1. `yarn supabase start`; root `yarn dev`. A human runs it, never ADW.
2. Turn the database switch on (again after every `yarn supabase db reset`):
   `psql postgresql://postgres:postgres@127.0.0.1:54532/postgres -c "update public.platform_setting set bookings_enabled = true"`.
3. In `apps/web/.env.development` set `BOOKINGS_ENABLED=true`, a test mode `STRIPE_SECRET_KEY` and
   `WEB_APP_URL=http://localhost:3011`; restart web. Run the Stripe CLI (`stripe listen`, as in
   `apps/web/app_docs/host-payouts-connect.md`) to watch the events.
4. As a host, finish a test Connect account on `/dashboard/payouts` until it shows "Ready to
   receive payouts" (see `host-payouts-connect.md`).
5. Log in as another user (a guest) and open
   `/book/<unitId>?from=<date>&to=<date>&guests=2` with dates inside the next 90 days. If the unit
   has calendar feeds, wait until the page stops saying it is checking the calendars.
6. Press Pay, pay with card `4242 4242 4242 4242`, any future date and any CVC.
7. Back on `/trips/<bookingId>`: "Waiting for payment confirmation" until the webhook lands.
8. Open `/stay/<unitId>` as another guest: the held nights show as busy until the hold expires.

Payment webhook (test mode only):

1. `stripe listen --forward-to localhost:3011/api/stripe/webhook`; put the printed `whsec_` secret
   in `STRIPE_WEBHOOK_SECRET` and restart web. The agent and the Inngest Dev Server run under
   root `yarn dev`.
2. Book and pay as above with card `4242 4242 4242 4242`.
3. In Mailpit (`http://localhost:54534`): the guest's "Your stay at <unit> is confirmed" and the
   host's "New booking: <unit>, <dates>".
4. `/trips/<bookingId>` shows "Confirmed" without "Pay now"; `/trips` lists the stay; the host
   sees it on `/dashboard/bookings`.
5. `stripe events resend <evt_id>` (the `checkout.session.completed` id): the job logs
   `duplicate` and no second email arrives.

## Known limits

- A payment after the hold expired or was cancelled is reconfirmed when the nights are free, else
  refunded in full (M4.5, issue #164). `payment_after_expiry` stays only on rows stored before
  M4.5.
- The hold sweeper (`apps/guest-communication-agent/src/bookings/hold-sweeper.ts`, every 10 minutes)
  isolates each booking: a failing check counts as `error` and the others go on; after 5 failures
  in a row the booking is skipped for 1 hour (`booking_sweeper_failure`). The refund event of a
  `refund_required` booking is sent right after its check, so a later failure never loses it
  (#202). The refund event of a mismatched session names the booking that owns the payment (#203).
- The sweeper re-sends a stale refund with the same event id `booking-refund-<booking_id>`, which
  Inngest drops within its 24-hour dedupe window.
- Bookings open 90 days ahead (`too_far_ahead_for_booking`); quotes keep the 365 day window.
- The platform fee snapshot is 10 percent of the total, truncated to whole cents
  (`private.platform_fee_bps`, issue #263). The guest pays the listed price. Bookings made before the
  fee was turned on keep 0.
- Test mode keys only.
