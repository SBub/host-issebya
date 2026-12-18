# Bug: Refund job ignores charges refunded or disputed in Stripe; reconcile counts any error as nothing found

## Metadata

issue_number: `225`
adw_id: `111dcee8`
issue_json: `{"number":225,"title":"Refund job handles charges refunded or disputed in Stripe; reconcile counts only group mismatches","body":"Follow-ups from the owner's review of PR #223 (issue #217). 1. The refund job must handle a charge already refunded or disputed in Stripe (main item). 2. Only a group mismatch counts as nothing found in the reconcile step. Rules: new migrations only, if any. No em-dashes in any file. Stripe test mode only."}`

## Bug Description

Two independent defects in `apps/guest-communication-agent/src/bookings/`.

### 1. Refund job and a charge already refunded or disputed in Stripe (main item)

A host can cancel a future stay (`cancel_booking_by_host`) whose payment the owner already
refunded in the Stripe dashboard, or which the guest disputed. The #217 guard
(`isRefundedOutsideApp` in `apps/web/src/lib/booking-detail.ts`, `refunded_outside_app` in
`cancel_booking_by_host`) only works once the transfer job marked the booking `skipped`, which
happens on or after check-out, so for a future stay the cancel goes through and sends
`booking/refund.requested`.

`createOrReuseRefund` (`booking-refund.ts:51-67`) only reuses a refund whose metadata carries our
`booking_id`. A dashboard refund has none, so it asks Stripe for a new full refund. Stripe refuses
(charge already refunded, or disputed), the step retries 4 times, `onFailure` writes
`payment_failed {reason: refund_failed}`, and the payment stays `refund_pending` forever. The host
page (`apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx:96-98`) keeps saying
"Cancelled. The refund is being processed." forever and the guest never gets the refund email.

Expected:

- Fully refunded in Stripe (`amount_refunded == amount`): no Stripe write; record the refund as done
  through `record_booking_refund` with the existing dashboard refund id, so the payment becomes
  `refunded` and the guest refund (or cancel) email goes out once.
- Disputed: no refund attempt. The refund is marked failed with reason `disputed` and one host
  email is queued: "This booking's payment is disputed in Stripe. Handle it in the Stripe
  dashboard." (dedupe key `refund-disputed-<booking_id>`).
- Partly refunded: refund only the remaining amount (same idempotency key
  `booking-refund-<payment_id>`), then record it.

### 2. Reconcile step errors count as failures

`runBookingTransfers` (`booking-transfers.ts:247-251`) wraps `reconcile(row)` in
`try { ... } catch { found = null; }`, so any error (a Stripe outage, a database error) is treated
as "the group holds no transfer" and `noteError` counts one more failure. Three hourly runs during
a Stripe outage move a booking to `failed` although its transfer may have been sent. Expected:
only a `NonRetriableError` (the group mismatch thrown by `findLiveTransfer`) means "nothing found"
and counts; any other reconcile error leaves the booking `pending` and calls no `noteError`.

## Problem Statement

1. The refund job never reads the charge's state before creating a refund, so a charge refunded
   (fully or partly) or disputed outside the app makes the refund fail for good and the payment
   stays `refund_pending` with no host-facing explanation.
2. The transfer job's reconcile catch block cannot tell a group mismatch from a transient error, so
   transient errors count toward the 3-failure `failed` state.

## Solution Statement

### Item 1

- `createOrReuseRefund` keeps its first step (reuse a live refund of this booking: the LANDMINE on
  the 24-hour idempotency key). When none exists it reads the payment intent's latest charge
  (`amount`, `amount_refunded`, `disputed`) and returns a discriminated result:
  - `amount_refunded >= amount`: `{ kind: "refund", refund }` with the newest live refund of the
    payment intent (any metadata, from the same `list` call) and `amountCents = amount_refunded`;
    no create.
  - else `disputed`: `{ kind: "disputed" }`; no create.
  - else: create with `amount = amount - amount_refunded` (only passed when `amount_refunded > 0`,
    so a normal refund still sends no `amount` and stays a full refund), idempotency key unchanged;
    recorded with `amountCents = amount` (the total the guest got back) when partial, the created
    refund's amount otherwise.
- `refundBooking` gains a `recordDisputed(bookingId)` dependency; a `disputed` result calls it and
  returns `{ status: "disputed" }` without calling `record`.
- New migration with `public.record_booking_refund_disputed(booking_id uuid) returns boolean`
  (service role only): when the booking's payment is `refund_pending`, insert one
  `payment_failed {reason: 'refund_failed', cause: 'disputed'}` event (skipped if a
  `payment_failed` `refund_failed` event already exists) and one `host_refund_disputed` outbox row
  (dedupe `refund-disputed-<booking_id>`, payload `{tenant_id, booking_id}`), return true; else
  false. Keeping `reason = 'refund_failed'` is deliberate: `claim_stale_refunds` already excludes
  that reason (so the sweeper stops re-sending a disputed refund) and the web history already
  renders it; `cause` carries "disputed". `outbox_kind_check` gains `host_refund_disputed`; a new
  `public.outbox_refund_disputed_email(booking_id)` returns the owners' emails, tenant name, unit
  name and stay dates, like `outbox_payment_check_stuck_email`.
- Outbox worker: new kind `host_refund_disputed`, context wrapper, email
  `hostRefundDisputedEmail` with the exact sentence from the issue and a link to the booking page.
- Web host page: when the payment is `refund_pending` and a `payment_failed` `refund_failed` event
  exists, the status line no longer says "being processed": "Cancelled. This booking's payment is
  disputed in Stripe. Handle it in the Stripe dashboard." for `cause = 'disputed'`, else
  "Cancelled. The refund failed. A manual refund is needed." `eventText` shows the disputed text for
  the disputed event.

### Item 2

- In `runBookingTransfers`, the reconcile catch distinguishes a group mismatch by
  `error.name === "NonRetriableError"` (true for a direct `NonRetriableError` and for the Inngest
  v4 `StepError` thrown by a failed `step.run`, which copies the original error's `name`; it is not
  an `instanceof NonRetriableError`). Mismatch: `found = null`, note the error as today. Any other
  error: log `[transfers] reconcile failed, left pending` with the booking id, no `noteError`; the
  booking stays `pending` and is claimed again after 1 hour. Its run count stays `failed`.

## Steps to Reproduce

1. Stripe test mode, local stack: book a future stay and pay with `4242 4242 4242 4242`.
2. In the Stripe test dashboard, refund the payment in full (no metadata).
3. As the host, open `/dashboard/bookings/<id>` and "Cancel with full refund".
4. The `booking-refund` run fails 5 times with Stripe `charge_already_refunded`; the payment stays
   `refund_pending`; the page says "Cancelled. The refund is being processed." forever; no guest
   email. Same with a disputed charge (test card `4000 0000 0000 0259`) and Stripe's
   `charge_disputed` error.
5. Item 2: in `booking-transfers.unit.test.ts`, a `runOne` that throws and a `reconcile` that throws
   `new Error("Stripe error (api_error)")` calls `noteError` once today.

Without live Stripe, the unit tests below reproduce both: they fail on the unfixed code.

## Root Cause Analysis

1. `createOrReuseRefund` assumes the only refunds on a payment intent are its own. It never looks
   at the charge, so Stripe's own record of a dashboard refund or a dispute is invisible, and a
   full `refunds.create` is the only path. The failure handler then marks the refund failed with no
   way to tell the host why, and the page only looks at `payment_status`.
2. The bare `catch { found = null; }` around `reconcile` was written for the mismatch
   `NonRetriableError` only (see the comment on `reconcileTransfer`) but swallows every error type.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repo conventions, commands, protected actions.
- `docs/design/multi-tenant.md`: D5 (payments, refunds, transfers) and D6 (outbox emails).
- `apps/guest-communication-agent/AGENTS.md`: comment rules (landmines only), step plumbing.
- `apps/guest-communication-agent/src/bookings/booking-refund.ts`: `createOrReuseRefund`,
  `RefundStripe`, `liveRefundStripe`, `refundBooking`, the `booking-refund` function. Item 1 core.
- `apps/guest-communication-agent/src/bookings/booking-db.ts`: `RecordedRefund`, `PendingRefund`,
  `recordBookingRefundRpc`, `recordBookingRefundFailureRpc`; add `recordBookingRefundDisputedRpc`.
- `apps/guest-communication-agent/src/bookings/booking-transfers.ts`: `runBookingTransfers`
  reconcile catch (item 2), `reconcileTransfer` comment, the `stripeCall` pattern.
- `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts`: `retrieveLatestChargeId`
  (the `expand: ["latest_charge"]` pattern to mirror).
- `apps/guest-communication-agent/src/outbox/outbox-db.ts`, `emails.ts`, `process-outbox.ts`,
  `outbox-worker.ts`: the `host_payment_check_stuck` kind is the model for the new kind.
- `apps/guest-communication-agent/tests/bookings/booking-refund.unit.test.ts`,
  `booking-transfers.unit.test.ts`: tests to extend.
- `apps/guest-communication-agent/tests/outbox/process-outbox.unit.test.ts`,
  `emails.unit.test.ts`: tests for the new kind.
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql`
  (`record_booking_refund_failure`), `20261218064328_booking_money_fixes.sql`
  (`record_booking_refund`), `20261218071851_booking_conflict_follow_ups.sql`
  (`claim_stale_refunds`), `20261218091552_m4_follow_up_hardening.sql` (`outbox_kind_check`,
  `outbox_payment_check_stuck_email`): read only, the models; never edit.
- `supabase/tests/booking_sweeper_stuck_alert.test.sql`: model for the new pgTAP test.
- `apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx` and `page.unit.test.ts`: the status
  line; `apps/web/src/lib/booking-detail.ts` and `booking-detail.unit.test.ts`: `eventText`.
- Docs matched in `docs/conditional-docs.md`: `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`
  (changing `booking-refund`), `apps/guest-communication-agent/app_docs/booking-transfers.md`
  (the `failed` state after 3 attempts), `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
  (new outbox kind), `supabase/app_docs/booking-schema.md` (`record_booking_refund`, outbox kinds),
  `apps/web/app_docs/guest-booking.md` (host booking page cancel/refund text).

### New Files

- `supabase/migrations/<timestamp>_booking_refund_disputed.sql` (created with
  `yarn supabase migration new booking_refund_disputed`).
- `supabase/tests/booking_refund_disputed.test.sql`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration: disputed refund record, outbox kind and email context

- `yarn supabase migration new booking_refund_disputed`; a header comment listing what it adds and
  its lock order (one payment row read, then `booking_event` and `outbox` inserts; no unit or
  booking row lock, so it fits the issue #164 order).
- `alter table public.outbox drop constraint outbox_kind_check, add constraint outbox_kind_check`
  with every kind from `20261218091552_m4_follow_up_hardening.sql` plus `'host_refund_disputed'`
  (check that no later migration changed the list: `grep -n "outbox_kind_check" supabase/migrations/*.sql`).
- `create function public.record_booking_refund_disputed(booking_id uuid) returns boolean`,
  plpgsql, `security invoker`, `set search_path = ''`, `#variable_conflict use_column`: 22004 on
  null; `select ... for update` the payment of the booking with `status = 'refund_pending'`; not
  found: return false. Unless a `payment_failed` event with `data ->> 'reason' = 'refund_failed'`
  exists, insert `payment_failed {reason: 'refund_failed', cause: 'disputed'}`. Insert
  `host_refund_disputed` outbox row `{tenant_id, booking_id}` with dedupe key
  `'refund-disputed-' || booking_id`, `on conflict on constraint outbox_dedupe_key_key do nothing`.
  Return true. `comment on function`, `revoke all ... from public, anon, authenticated`,
  `grant execute ... to service_role`.
- `create function public.outbox_refund_disputed_email(booking_id uuid)` returning
  `(recipients text[], tenant_name text, unit_name text, start_date date, end_date date)`,
  `security definer`, same body shape as `outbox_payment_check_stuck_email` minus `still_stuck`.
  Comment, revoke, grant to service_role only. Never a Stripe id.

### 2. pgTAP test

- `supabase/tests/booking_refund_disputed.test.sql`, modelled on
  `booking_sweeper_stuck_alert.test.sql`: on a refund_pending payment it returns true, writes one
  `payment_failed {reason: refund_failed, cause: disputed}` event and one `host_refund_disputed`
  row with dedupe key `refund-disputed-<booking_id>`; a second call adds no event and no outbox
  row; `claim_stale_refunds` no longer claims that payment; a `paid` or `refunded` payment returns
  false with no rows; null raises 22004; `anon` and `authenticated` cannot execute either function;
  `outbox_refund_disputed_email` returns the owners' emails and no row for an unknown booking.

### 3. Agent database wrappers

- `booking-db.ts`: `recordBookingRefundDisputedRpc(client, bookingId): Promise<boolean>` using the
  existing `rpc` helper, throwing on a non-boolean like `recordBookingRefundFailureRpc`.
- `outbox-db.ts`: add `"host_refund_disputed"` to `OutboxKind`; `refundDisputedEmailContext(bookingId)`
  calling `outbox_refund_disputed_email`, returning `HostRefundDisputedContext | null`.

### 4. Refund job reads the charge (item 1)

- `booking-refund.ts`:
  - `RefundStripe` gains `charge(paymentIntentId): Promise<{ amount: number; amountRefunded: number; disputed: boolean } | null>`;
    `create` args gain optional `amount?: number`.
  - `liveRefundStripe().charge`: `paymentIntents.retrieve(id, { expand: ["latest_charge"] })`,
    null when there is no charge object; `create` passes `amount` only when given.
  - `createOrReuseRefund` returns `RefundAttempt = { kind: "refund"; refund: RecordedRefund } | { kind: "disputed" }`:
    reuse own live refund first (unchanged); then read the charge (null charge: throw so the step
    retries); fully refunded: newest live refund of the list (status not failed/canceled), throw if
    none; disputed: `{ kind: "disputed" }`; partial: create with the remainder, record
    `amountCents = charge.amount`; else create as today. Keep the LANDMINE comment; add one line
    that a dashboard refund or a dispute is only visible on the charge.
  - `refundBooking`: `refund` returns `RefundAttempt`; new dep
    `recordDisputed: (bookingId: string) => Promise<boolean>`; `RefundBookingResult` gains
    `{ status: "disputed" }`; log `[bookings] refund disputed` with booking and payment id only.
  - The Inngest function wires `recordDisputed` as `step.run("record-refund-disputed", ...)`.

### 5. Disputed host email

- `emails.ts`: `HostRefundDisputedContext { bookingId, recipients, tenantName, unitName, startDate, endDate }`
  and `hostRefundDisputedEmail(ctx, webAppUrl)`: subject "A booking's payment is disputed", body
  `"<unit>, <start> to <end>: This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard."`
  (the issue's sentence verbatim), link to `/dashboard/bookings/<id>`.
- `process-outbox.ts`: `OutboxDeps.refundDisputedContext`, `planHostRefundDisputed` (no
  booking_id: fail; no context: skip `booking_gone`; no recipients: skip `no_recipients`), the
  `case "host_refund_disputed"`. `outbox-worker.ts`: wire `refundDisputedEmailContext`.

### 6. Reconcile catch counts only a group mismatch (item 2)

- `booking-transfers.ts` `runBookingTransfers`: replace the bare catch with
  `catch (reconcileError)`: if `isGroupMismatch(reconcileError)` (an `Error` whose `name` is
  `"NonRetriableError"`), `found = null`; else set a local flag, `logError("[transfers] reconcile failed, left pending", { booking_id, error: errorText(reconcileError) })`
  and skip `noteError`. Update the `reconcileTransfer` comment and the function's LANDMINE comment
  (state once that `StepError` keeps the original `name`, not its class).

### 7. Web host page status

- `apps/web/src/lib/booking-detail.ts`: export `refundProblemText(events): string | null` returning
  `"Cancelled. This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard."`
  for a `payment_failed` event with `reason = refund_failed` and `cause = disputed`,
  `"Cancelled. The refund failed. A manual refund is needed."` for one without `cause`, else null.
  `eventText` for the disputed event: "The payment is disputed in Stripe. No refund was made."
- `page.tsx`: for `cancelled` + `refund_pending`, show `refundProblemText(events) ?? "Cancelled. The refund is being processed."`.

### 8. Unit tests (fail before the fix)

- `booking-refund.unit.test.ts` (`fakeStripe` gains `charge`, default `{ amount: 19000, amountRefunded: 0, disputed: false }`):
  - fully refunded in Stripe: no `create`; result is the dashboard refund (`re_dash`, no booking id
    metadata) with `amountCents 19000`; `refundBooking` then calls `record` once with it.
  - disputed: no `create`, no `record`; `recordDisputed` called once with the booking id; status `disputed`.
  - partly refunded (`amountRefunded 5000`): `create` called once with `amount 14000` and
    idempotency key `booking-refund-<payment_id>`; recorded `amountCents 19000`.
  - an untouched charge still creates with no `amount` (existing test stays green).
  - own live refund is reused before the charge is read (`charge` not called).
- `booking-transfers.unit.test.ts` `runBookingTransfers`:
  - `runOne` throws, `reconcile` throws `new Error("Stripe error (api_error)")`: `noteError` never
    called, "reconcile failed, left pending" logged, count `failed: 1`.
  - `reconcile` throws a `NonRetriableError`, and an `Error` with `name = "NonRetriableError"` (the
    `StepError` shape): `noteError` called once each.
- `process-outbox.unit.test.ts` / `emails.unit.test.ts`: `host_refund_disputed` sends the email with
  the exact sentence and booking link; skips without recipients or context.
- `apps/web/src/lib/booking-detail.unit.test.ts` and
  `apps/web/src/app/dashboard/bookings/[bookingId]/page.unit.test.ts`: the disputed and failed
  status lines; refund_pending without such an event still says "being processed".

### 9. Documentation

- Update `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md` (charge check
  before a refund: fully refunded, partial, disputed), `booking-transfers.md` (only a group
  mismatch counts after a failed reconcile), `outbox-email-notifications.md` (new kind),
  `supabase/app_docs/booking-schema.md` (`record_booking_refund_disputed`,
  `outbox_refund_disputed_email`, outbox kind) and `apps/web/app_docs/guest-booking.md` (status
  lines). Add the matching "when to read" conditions in `docs/conditional-docs.md` under the existing entries.

### 10. Browser coverage

- No E2E suite (profile: E2E none) and `web` is reviewed from the diff. The reviewer checks the
  status line on `/dashboard/bookings/<id>` from `page.unit.test.ts` output; no screenshot
  needed, a text change at any viewport.

### 11. Run the Validation Commands

## Test Coverage

- Vitest unit, `apps/guest-communication-agent/tests/bookings/booking-refund.unit.test.ts`: fully
  refunded, disputed and partly refunded charges; each fails on the unfixed code (today `create` is
  always called with a full refund).
- Vitest unit, `booking-transfers.unit.test.ts`: a transient reconcile error never calls
  `noteError`; fails today (the bare catch notes it).
- pgTAP, `supabase/tests/booking_refund_disputed.test.sql`: the disputed record, outbox dedupe,
  `claim_stale_refunds` exclusion and grants; fails today (function absent).
- Vitest unit, outbox and web tests above for the email and the status line.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` before the code change (after
  writing the tests): the new refund and reconcile tests fail, reproducing both bugs.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web`: types.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`: lint.
- `yarn prettier --check .`: format.
- `yarn knip`: no unused export (the new wrappers are wired).
- `yarn check:em-dash`: no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`: unit tests
  pass after the fix.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web`: build.
- `yarn supabase start`: local stack (idempotent).
- `yarn supabase db reset`: applies the new migration on the local database only.
- `yarn supabase test db`: every pgTAP test, the new one included.

## Notes

- No new dependency.
- Interpretation: "mark the payment refund_failed with reason disputed" is the existing
  `payment_failed {reason: refund_failed}` event (there is no `refund_failed` payment status) with
  `cause: 'disputed'`. Keeping the `reason` value keeps `claim_stale_refunds` from re-sending the
  refund every 10 minutes; the payment stays `refund_pending` (no status change, no new payment
  state, so `payment_status_check` stays as is).
- Partial refund: Stripe rejects an idempotency key reused with different parameters within 24
  hours. The amount only differs if a dashboard refund happened between two attempts of the same
  step; the reuse-own-refund check runs first, so the step then reuses or fails and retries.
- A dashboard refund may also be several refunds; the newest live one is recorded (its id must be
  unique on `payment.stripe_refund_id`).
- Never log a charge, intent or refund id; only booking and payment ids. Stripe test mode only.
- Commits: `fix(guest-communication-agent): ...`, `feat(db): ...`, `fix(web): ...` or one
  unscoped multi-workspace commit; no `Co-Authored-By` line.
