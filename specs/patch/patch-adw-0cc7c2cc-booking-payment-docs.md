# Patch: document the booking payment webhook (spec step 27)

## Metadata

adw_id: `0cc7c2cc`
review_change_request: `Issue #1: Spec step 27 (Documentation) is not implemented. The branch diff against origin/develop touches no documentation file. Carry out spec step 27 as written in the six files it names: apps/web/app_docs/guest-booking.md, apps/web/app_docs/host-billing.md, apps/guest-communication-agent/app_docs/outbox-email-notifications.md, supabase/app_docs/booking-schema.md, docs/design/multi-tenant.md (D5) and docs/conditional-docs.md. No em-dash; run yarn prettier --check . and yarn check:em-dash afterwards. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-163-adw-0cc7c2cc-sdlc_planner-confirm-booking-payment-webhook.md`
**Issue:** Step 27 of the spec was skipped. No documentation file changed on the branch, so D5 in the design doc still shows the old in-route webhook transaction, the four feature docs never mention `apply_booking_payment_event`, `private.confirm_booking_payment`, `stripe-booking-event`, the booking email kinds or `/dashboard/bookings` / `/trips`, and the index does not point anyone at them.
**Solution:** Edit the six existing documents (no new doc files) with exactly the content step 27 lists, taking every name, outcome, dedupe key and skip reason from the code already on the branch (read the code, never invent behaviour). Documentation only: no code, SQL or test changes.

## Files to Modify

- `apps/web/app_docs/guest-booking.md`
- `apps/web/app_docs/host-billing.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `supabase/app_docs/booking-schema.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

Read-only sources for the facts (do not edit): `supabase/migrations/20261218025442_booking_payment_confirm.sql`, `apps/web/src/lib/stripe-webhook.ts`, `apps/web/src/lib/booking-events.ts`, `apps/web/src/lib/booking-lists.ts`, `apps/web/src/lib/routes.ts`, `apps/web/src/app/dashboard/bookings/page.tsx`, `apps/web/src/app/trips/page.tsx`, `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts`, `apps/guest-communication-agent/src/bookings/events.ts`, `apps/guest-communication-agent/src/outbox/emails.ts`, `apps/guest-communication-agent/src/outbox/process-outbox.ts`, `apps/guest-communication-agent/src/outbox/outbox-db.ts`.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Read the facts from the branch code

- Read the migration and the source files listed above. Note the exact names: the event name `booking/stripe-event.received`, the send id `stripe-booking-<evt_id>`, the function id `stripe-booking-event` and its steps (`charge`, `apply`) and per-booking concurrency, the outcome values (`duplicate`, `confirmed`, `already_confirmed`, `payment_after_expiry`, `unknown_booking`), the outbox kinds `guest_booking_confirmed` / `host_new_booking`, dedupe keys `booking-confirmed-<booking_id>` / `booking-host-new-<booking_id>`, skip reasons `booking_gone` / `booking_not_confirmed` / `no_recipients`, and the SQL objects `apply_booking_payment_event`, `private.confirm_booking_payment`, `booking_guest_names`, `guest_trips`, `outbox_booking_email`, plus `grant usage on schema private to service_role`.
- Wherever the code differs from the spec text, document the code.

### Step 2: Web feature docs

- `apps/web/app_docs/guest-booking.md`:
  - New section `## The payment webhook` after `## Failure paths`: `/api/stripe/webhook` now dispatches a payment-mode `checkout.session.completed` with a UUID `metadata.booking_id` to `normalizeBookingPaymentEvent`; `payment_status` other than `paid` is ignored (logged); `checkout.session.expired` in payment mode is ignored in this slice; currency is uppercased; the event is sent as `booking/stripe-event.received` with id `stripe-booking-<evt_id>`, and a failed send answers 500 so Stripe retries.
  - Same section: the agent job `stripe-booking-event` (validates data, non-retriable on invalid data; step `charge` reads the latest charge id; step `apply` calls `apply_booking_payment_event`; one run at a time per booking; `unknown_booking` and `payment_after_expiry` logged as warnings with ids only).
  - An outcomes table with the five outcomes and what each writes (`duplicate`: nothing; `confirmed`: booking confirmed, payment paid, `booking_event` `paid`, two outbox rows; `already_confirmed`: nothing new; `payment_after_expiry`: payment paid, status unchanged, logged once; `unknown_booking`: only the `stripe_event` row, `payment_failed {reason: mismatch}` on an amount, currency or booking mismatch).
  - New section `## Booking lists`: `/dashboard/bookings` (members of the tenant, read only, "Waiting for payment" for holds, guest names via `booking_guest_names`, latest 100 by check-in) and `/trips` (the guest's own bookings via `guest_trips`, links to `/trips/<id>`), the "My trips" account menu item for guests and the dashboard "Bookings" link, all 404 / hidden while `BOOKINGS_ENABLED` is off. Add one line to `## /trips/[bookingId]` that a paid booking shows "Confirmed" without "Pay now".
  - `## Manual test steps`: append `stripe listen --forward-to localhost:3011/api/stripe/webhook`, pay with card `4242 4242 4242 4242`, check the two emails in Mailpit (`http://localhost:54534`), the trip page and `/dashboard/bookings`, then `stripe events resend <evt_id>` gives `duplicate` and no second email. Test mode only.
  - `## Tests`: add the new unit test files (`stripe-webhook.unit.test.ts` booking cases, `route.unit.test.ts`, `booking-lists.unit.test.ts`, the two list pages, `routes.unit.test.ts`).
- `apps/web/app_docs/host-billing.md`: under `## Why the webhook hands off to the agent`, add a short paragraph: the route now has two branches; subscription events still go through `normalizeStripeEvent` to `stripe-billing-event` unchanged; a payment-mode booking Checkout goes to `normalizeBookingPaymentEvent` and `stripe-booking-event` (link `guest-booking.md`). Billing behaviour, its normalizer and its tests are unchanged.

### Step 3: Agent and database docs

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`:
  - `## Kinds`: rows for `guest_booking_confirmed` (to the guest, "Your stay at <unit> is confirmed", dedupe `booking-confirmed-<booking_id>`) and `host_new_booking` (to every tenant member, "New booking: <unit>, <dates>", dedupe `booking-host-new-<booking_id>`), both read through `outbox_booking_email`, totals formatted from integer cents, no Stripe ids.
  - `## Skipped reasons`: `booking_gone` (booking deleted), `booking_not_confirmed` (status no longer `confirmed`), `no_recipients` (no members / guest without email).
  - `## Service role scope (D4)`: add `outbox_booking_email` to the service-role-only readers. Update the title/overview sentence that says the outbox is for questions and answers to include booking confirmations.
- `supabase/app_docs/booking-schema.md`, under `## Functions`, new subsections:
  - `public.apply_booking_payment_event(...)` (security invoker, service role only): steps (insert `stripe_event`, on conflict `duplicate`; lock booking by session and id; check amount and currency; call `private.confirm_booking_payment`; write `stripe_event.outcome` and `processed_at`) and its outcomes.
  - `private.confirm_booking_payment(...)`: the shared confirm (payment `paid` with pi, charge, `paid_at`; booking `hold` to `confirmed` only where still `hold`; `booking_event` `paid`; the two outbox rows), reused by the M4.5 sweeper.
  - `public.booking_guest_names(...)`, `public.guest_trips()`, `public.outbox_booking_email(...)`: who may call each and the isolation they guarantee.
  - `## RLS and privileges`: `grant usage on schema private to service_role` (needed because `apply_booking_payment_event` is security invoker; execute stays per function).
  - `## Lock order`: add the payment path order `stripe_event` insert, then booking row, then payment row, and why (concurrent redelivery waits on the `stripe_event` primary key).
  - `## Tests`: `booking_payment.test.sql` and `booking_payment_concurrent.test.sql`.

### Step 4: Design doc D5 and the index

- `docs/design/multi-tenant.md` D5: replace the `Stripe webhook checkout.session.completed ──► one transaction:` block so it reads: the route verifies the signature and sends `booking/stripe-event.received` (id `stripe-booking-<evt_id>`) to Inngest (M2.4 decision); `stripe-booking-event` reads the charge and calls `apply_booking_payment_event` in one transaction: `INSERT stripe_event` (redelivery = `duplicate`), amount and currency must match the payment row (else `unknown_booking`, never confirms), payment = paid, booking hold to confirmed only if still hold, outbox rows `booking-confirmed-<booking_id>` and `booking-host-new-<booking_id>`; an expired or cancelled booking returns `payment_after_expiry` (refund and compensation are M4.5). Keep the existing box-drawing style of the diagram; add no em-dash.
- `docs/conditional-docs.md`: append conditions (no new entries):
  - `supabase/app_docs/booking-schema.md`: "When changing `apply_booking_payment_event`, `private.confirm_booking_payment`, `booking_guest_names`, `guest_trips` or `outbox_booking_email`".
  - `apps/web/app_docs/host-billing.md`: "When changing how `/api/stripe/webhook` dispatches between billing and booking events".
  - `apps/web/app_docs/guest-booking.md`: "When changing the payment branch of `/api/stripe/webhook` or the agent's `stripe-booking-event` job" and "When changing `/dashboard/bookings`, `/trips` or the My trips menu item".
  - `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: "When changing the booking confirmation emails (`guest_booking_confirmed`, `host_new_booking`)".

### Step 5: Format and check

- `yarn prettier --write` on the six files, then the validation below.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `git diff --stat origin/develop -- docs apps/web/app_docs apps/guest-communication-agent/app_docs supabase/app_docs` lists all six files
- `git grep -l -e apply_booking_payment_event -e stripe-booking-event -e guest_booking_confirmed -e /dashboard/bookings -- docs apps/web/app_docs apps/guest-communication-agent/app_docs supabase/app_docs` returns every one of the six files that should name them
- `yarn check:em-dash` (last)

## Patch Scope

**Lines of code to change:** about 180 to 250 lines of Markdown across six files, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code changes, so the spec's typecheck, lint, unit, pgTAP and build runs are unaffected
