# Patch: Document the refund charge check, the disputed refund and the reconcile mismatch rule

## Metadata

adw_id: `111dcee8`
review_change_request: `Issue #1: Spec step 9 (Documentation) is not in the branch diff. None of the five feature docs (booking-hold-expiry-refund.md, booking-transfers.md, outbox-email-notifications.md, supabase/app_docs/booking-schema.md, apps/web/app_docs/guest-booking.md) nor docs/conditional-docs.md changed. Update the five docs so they describe the code as it now stands, add the spec path to each doc's Specifications list, add the matching "when to read" conditions to the existing entries in docs/conditional-docs.md, then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md`
**Issue:** Spec step 9 was never done. The code on this branch (refund job reads the charge, `record_booking_refund_disputed`, `outbox_refund_disputed_email`, the `host_refund_disputed` outbox kind, the reconcile catch that counts only a `NonRetriableError`-named error, the two new host page status lines) is described in no feature doc, and `docs/conditional-docs.md` has no condition pointing at it.
**Solution:** Docs-only change. Edit the five feature docs in place (add to existing sections, no new doc), append the spec path and this patch path to each doc's Specifications list, and append one or two conditions to each matching existing entry in `docs/conditional-docs.md`. Read the shipped code first so every sentence matches it: `apps/guest-communication-agent/src/bookings/booking-refund.ts`, `booking-transfers.ts`, `booking-db.ts`, `src/outbox/emails.ts`, `process-outbox.ts`, `outbox-db.ts`, `supabase/migrations/20261218124645_booking_refund_disputed.sql`, `supabase/tests/booking_refund_disputed.test.sql`, `apps/web/src/lib/booking-detail.ts` and `apps/web/src/app/dashboard/bookings/[bookingId]/page.tsx`. No code, test or migration change.

## Files to Modify

- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`
- `apps/guest-communication-agent/app_docs/booking-transfers.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `supabase/app_docs/booking-schema.md`
- `apps/web/app_docs/guest-booking.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Agent refund and transfer docs

- `booking-hold-expiry-refund.md`: append `specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md` and `specs/patch/patch-adw-111dcee8-refund-disputed-docs.md` to the Specifications list (same bullet style as the existing entries). Under "How it works", after the refund re-send paragraph, add an "Issue #225" paragraph: `createOrReuseRefund` first reuses a live refund carrying this booking's `booking_id` (unchanged); otherwise it reads the payment intent's latest charge (`RefundStripe.charge`, `paymentIntents.retrieve` with `expand: ["latest_charge"]`; no charge throws so the step retries). Fully refunded in Stripe (`amount_refunded >= amount`): no Stripe write, the newest live refund of the intent (any metadata, from the same list) is recorded with `record_booking_refund` and `amountCents = amount_refunded`, so the payment becomes `refunded` and the guest email goes out once. Partly refunded: creates a refund of the remainder (`amount - amount_refunded`) under the same idempotency key `booking-refund-<payment_id>` and records `amountCents = amount`; an untouched charge still creates a full refund with no `amount`. Disputed: no refund, `refundBooking` calls `recordDisputed` (step `record-refund-disputed`, `record_booking_refund_disputed`) and returns `{ status: "disputed" }`, logging `[bookings] refund disputed` with booking and payment id only. State that the disputed event keeps `reason = refund_failed` (with `cause = disputed`), so `claim_stale_refunds` never re-sends it, and that one `host_refund_disputed` email goes to the owners. Add a Testing bullet for the new `booking-refund.unit.test.ts` cases (fully refunded, partial, disputed, own refund reused before the charge is read) and `booking_refund_disputed.test.sql`.
- `booking-transfers.md`: append the same two paths to the Specifications list. In "How it works", replace the closing sentence of the `reconcileTransfer` bullet ("An empty group, a mismatch or a failed lookup keeps the note below.") with the issue #225 rule: an empty group or a group mismatch (an error whose `name` is `NonRetriableError`: a direct `NonRetriableError` or the Inngest `StepError` of a failed step, which keeps the original `name` but is not an `instanceof`) keeps the note below; any other reconcile error (a Stripe outage, a database error) logs `[transfers] reconcile failed, left pending` with the booking id, calls no `note_transfer_error`, counts the run outcome as `failed`, and the booking stays `pending`, claimed again after 1 hour, never moving toward the final `failed`. Add a Testing line for the new `booking-transfers.unit.test.ts` cases (transient error never noted; `NonRetriableError` and the `StepError` shape each noted once).

### Step 2: Outbox doc

- `outbox-email-notifications.md`: append the two paths to the Specifications list. Add a `host_refund_disputed` row at the end of the Kinds table: cause `public.record_booking_refund_disputed` (refund job found a disputed charge), dedupe key `refund-disputed-<booking_id>`, payload `{tenant_id, booking_id}`, `send_after` now; keep the table aligned for prettier. Below the table (next to the existing per-kind notes, or the `host_payment_check_stuck` note if present), describe the send: `planHostRefundDisputed` in `src/outbox/process-outbox.ts` with context from `outbox_refund_disputed_email` (`refundDisputedEmailContext` in `outbox-db.ts`), `hostRefundDisputedEmail` in `src/outbox/emails.ts`: subject "A booking's payment is disputed", body "<unit>, <start> to <end>: This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard." and a link to `/dashboard/bookings/<id>`; a payload without `booking_id` is `failed`, an unknown booking is skipped `booking_gone`, no owner email `no_recipients`; never a Stripe id. Add the two skip reasons to "Skipped reasons" if that section lists per-kind reasons, and a line under "Tests" for the new `process-outbox.unit.test.ts` and `emails.unit.test.ts` cases.

### Step 3: Database doc

- `supabase/app_docs/booking-schema.md`: append the two paths to the Specifications list. After the issue #200 / #197 / #217 numbered summaries near the top, add an "Issue #225 (`20261218124645_booking_refund_disputed.sql`), D5 and D6" list: (1) `outbox_kind_check` re-created with every earlier kind plus `host_refund_disputed`; (2) `public.record_booking_refund_disputed(booking_id uuid) returns boolean`, service role only, `security invoker`: 22004 on null; locks the booking's `refund_pending` payment (only that row, then the `booking_event` and `outbox` inserts, so it fits the issue #164 lock order); none: returns false; else inserts one `payment_failed {reason: refund_failed, cause: disputed}` event unless a `payment_failed` `refund_failed` event exists, and one `host_refund_disputed` outbox row (dedupe `refund-disputed-<booking_id>`, conflict ignored), returns true; the payment stays `refund_pending` and `claim_stale_refunds` no longer claims it; (3) `public.outbox_refund_disputed_email(booking_id uuid)` returning recipients, tenant name, unit name and stay dates, `security definer`, service role only, never a Stripe id. If the doc has a functions section with one subsection per refund function, add a short entry there too pointing back to this list. Mention the pgTAP file `supabase/tests/booking_refund_disputed.test.sql` where the doc lists tests.

### Step 4: Web doc

- `apps/web/app_docs/guest-booking.md`: append the spec path and patch path to the Specifications list. In "The host booking page" bullet that lists the status, replace the single `refund_pending` text with the three cases from `refundProblemText` in `src/lib/booking-detail.ts`: a `payment_failed` `refund_failed` event with `cause = disputed` shows "Cancelled. This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard."; one without `cause` shows "Cancelled. The refund failed. A manual refund is needed."; otherwise "Cancelled. The refund is being processed.". Add that `eventText` renders the disputed event as "The payment is disputed in Stripe. No refund was made." Add a Tests line for the new `booking-detail.unit.test.ts` and `page.unit.test.ts` cases. Copy each quoted text from the code, not from this plan, if they differ.

### Step 5: Conditional docs index and checks

- `docs/conditional-docs.md`, append conditions at the end of each existing entry's Conditions list (no new entry):
  - `booking-hold-expiry-refund.md`: "When a refund meets a charge already refunded (fully or partly) or disputed in Stripe, or when changing `createOrReuseRefund`, `RefundStripe.charge` or `recordDisputed`".
  - `booking-transfers.md`: "When changing which reconcile errors count toward `failed` (`NonRetriableError` name check) or a booking stays `pending` after a Stripe outage".
  - `outbox-email-notifications.md`: "When changing the `host_refund_disputed` email or `outbox_refund_disputed_email`".
  - `supabase/app_docs/booking-schema.md`: "When changing `record_booking_refund_disputed`, `outbox_refund_disputed_email` or the `outbox_kind_check` list".
  - `apps/web/app_docs/guest-booking.md`: "When changing the host booking page status for a failed or disputed refund (`refundProblemText`, the disputed `eventText`)".
- Run `yarn prettier --write` on the six files if `--check` fails, then the Validation commands. Write no em-dash (U+2014) anywhere.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff --stat`: only the six docs above changed (plus this patch file).
- `yarn prettier --check .`: format passes.
- `yarn check:em-dash`: no em-dash in any tracked file.
- `yarn knip`: still clean (unchanged code; confirms nothing else moved).

## Patch Scope

**Lines of code to change:** about 60 to 90 lines of Markdown across six docs, no code.
**Risk level:** low
**Testing required:** none beyond format, em-dash and knip checks; docs only, the code and its tests already pass on this branch.
