# Patch: Write the M4.6 transfer docs (spec tasks 13 and 14, except the new feature doc)

## Metadata

adw_id: `c209992a`
review_change_request: `Issue #1: Spec tasks 13 and 14 (documentation) cannot be found in the diff. Missing: (a) the docs/design/multi-tenant.md D5 update with the Stripe fund holding limit confirmed from Stripe's docs, (b) supabase/app_docs/booking-schema.md transfer columns, constraints, index, move trigger, six functions and the unit_local_today grant, (c) apps/web/app_docs/host-payouts-connect.md Payout column texts and recent payouts list, (d) apps/guest-communication-agent/app_docs/outbox-email-notifications.md host_payout_blocked kind, (e) the deviations from the issue. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-165-adw-c209992a-sdlc_planner-host-transfers-after-checkout.md`
**Issue:** The branch has the migration, pgTAP, agent job, outbox kind and web UI for host transfers,
but no doc changed. `docs/design/multi-tenant.md` D5 (lines 499 to 502) still describes a "Daily
payout job" with "idempotency key = booking_id"; the Stripe fund holding limit for separate charges
and transfers was never confirmed nor recorded; `booking-schema.md`, `host-payouts-connect.md` and
`outbox-email-notifications.md` say nothing about transfers; the deviations from the issue text are
recorded nowhere. The later document phase writes only `booking-transfers.md` and one index line, so
these would never be done.
**Solution:** Docs-only patch. Confirm the holding limit through the `stripe:stripe-docs` skill,
then update the four existing docs and the three `docs/conditional-docs.md` entries with facts taken
from `supabase/migrations/20261218045805_booking_transfers.sql`,
`apps/guest-communication-agent/src/bookings/booking-transfers.ts`,
`apps/guest-communication-agent/src/outbox/process-outbox.ts`, `apps/web/src/lib/booking-lists.ts`
and `apps/web/src/lib/payout-transfers.ts`. No code, migration or test changes. The new
`apps/guest-communication-agent/app_docs/booking-transfers.md` stays with the document phase (out of
scope here).

## Files to Modify

- `docs/design/multi-tenant.md` (D5 flow block and the Connect rule)
- `supabase/app_docs/booking-schema.md`
- `apps/web/app_docs/host-payouts-connect.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `docs/conditional-docs.md` (conditions of the three existing entries only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Confirm the Stripe facts (no number from memory)

- Invoke the `stripe:stripe-docs` skill and look up, for separate charges and transfers: (1) how
  long the platform may hold a charge's funds before transferring them to a connected account (the
  limit and the region it depends on), (2) how `source_transaction` behaves when the charge's funds
  are still pending (the transfer is created at once and its funds become available with the
  charge's), (3) that `transfer_group` can be used to list transfers (`transfers.list` with
  `transfer_group`).
- Note each fact with the Stripe doc page it came from (title or URL). If the skill cannot confirm a
  fact, write in D5 that it is not confirmed and what to check; never invent a number.
- Context for the fit check: `create_booking_hold` refuses a check-out more than 90 days ahead, and
  the job transfers on the check-out day (local time) or within the next hourly runs, so the
  transfer happens at most about 90 days after the charge. State whether that fits the confirmed
  limit and what happens to a booking past it (it would fail and stay `pending` with
  `transfer_last_error`).

### Step 2: Update `docs/design/multi-tenant.md` D5

- In the flow block, replace the four "Daily payout job" lines (around line 499) with the hourly
  job: Inngest `booking-transfers`, cron `17 * * * *`, concurrency 1;
  `claim_due_transfers` (confirmed, payment `paid`, `end_date` on or before the unit's local today,
  `transfer_status` `none` or `pending` with `transfer_claimed_at` older than 1 hour; `for update
skip locked`; amount `total_cents - platform_fee_cents` written by the claim); per booking:
  list transfers by `transfer_group = <booking_id>` before create (an existing one to the same
  destination is recorded), else `transfers.create` with `destination` = `tenant.stripe_account_id`,
  `transfer_group` = booking id, `source_transaction` = the charge (latest charge of the payment
  intent when `stripe_charge_id` is null), idempotency key `booking-transfer-<booking_id>`;
  `record_transfer` ◄── UNIQUE `booking_stripe_transfer_id_key`; account not ready:
  `release_transfer_claim` (back to `none` with an error, `host_payout_blocked` email); zero amount:
  `skip_transfer`; Stripe error after retries: `note_transfer_error` (stays `pending`, re-claimed
  after 1 hour). Keep the "Stripe pays out to the tenant's bank on its own schedule." line. Use only
  ASCII arrows and box characters already used in that block.
- Replace the rule "Check Stripe's limits on how long funds may be held before the transfer." with
  the facts confirmed in Step 1, their source, and the 90 day fit statement.
- Add a short "As built in M4.6 (issue #165)" bullet after the M4.2 one listing the deviations from
  the issue text: `transfer_claimed_at` instead of `updated_at` for the re-claim (moddatetime rewrites
  `updated_at` on every update and pgTAP cannot backdate it); `skip_transfer` acts on `none` or
  `pending`, only for a zero amount; `claim_due_transfers` also returns `stripe_payment_intent_id`;
  the test-only `only_tenant` argument; the fifth function `note_transfer_error`; `pending -> none`
  only with a non-null `transfer_last_error`. Also the follow-up: a refund of a confirmed booking
  after a transfer needs `transfers.createReversal`.

### Step 3: Update `supabase/app_docs/booking-schema.md`

- `## booking`: add the six columns (`transfer_status` default `none`, `stripe_transfer_id`,
  `transfer_amount_cents`, `transfer_claimed_at`, `transferred_at`, `transfer_last_error`) with one
  line each, copied in meaning from the column comments in the migration.
- `### Constraints`: `booking_transfer_status_check`, `booking_transfer_amount_check` (null, or
  `>= 0` and `= total_cents - platform_fee_cents`), `booking_transfer_id_check`,
  `booking_transferred_check`, `booking_transfer_pending_check`, `booking_stripe_transfer_id_key`
  (UNIQUE, nulls distinct).
- `### Indexes`: `booking_transfer_due_idx` on `(end_date)` where `status = 'confirmed' and
transfer_status in ('none', 'pending')`.
- `### Triggers`: `booking_transfer_move` (`before update of transfer_status, stripe_transfer_id,
transfer_amount_cents`) calling `private.booking_check_transfer_move()`: allowed moves
  `none -> pending`, `pending -> transferred`, `none -> skipped`, `pending -> skipped`,
  `pending -> none` only with `transfer_last_error`; same status allowed (re-claim); a recorded
  transfer id or amount never changes; else `23514`.
- `## RLS and privileges`: `grant execute on private.unit_local_today(uuid) to service_role`.
- `## Functions`: one `###` each for `public.claim_due_transfers(batch_size, only_tenant)`,
  `public.record_transfer(booking_id, transfer_id)`, `public.release_transfer_claim(booking_id,
error)` (also enqueues `host_payout_blocked`, dedupe `payout-blocked-<tenant_id>-<UTC day>`),
  `public.skip_transfer(booking_id, reason)`, `public.note_transfer_error(booking_id, error)`,
  `public.outbox_payout_blocked_email(tenant_id)`; all service role only. Read each function body
  in the migration for return values and error codes before writing.
- `## Tests`: add `booking_transfer.test.sql` and `booking_transfer_concurrent.test.sql`.
- Update the title or overview line so it mentions transfers.

### Step 4: Update the web and agent docs

- `apps/web/app_docs/host-payouts-connect.md` `## Payouts page`: the "Recent payouts" list
  (`loadRecentTransfers`, 20 latest `transferred` bookings of the owner's tenant, the deliberate
  `tenant_id` filter, the note "Stripe sends the money to your bank on its own schedule.", the
  "No payouts yet." state). Add a short subsection for the Payout column on `/dashboard/bookings`
  with every `payoutText` text exactly as in `apps/web/src/lib/booking-lists.ts` ("Sent <date>,
  <amount>", "Not paid out (refunded)", "Not paid out", "Nothing to pay out", "Waiting for your
  Stripe setup", "After check-out", empty for hold or expired). `## Tests`: add
  `payout-transfers.unit.test.ts`, `recent-transfers.dom.test.tsx`, the `booking-lists` and
  `page.unit.test.ts` cases.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: in `## Kinds`, add
  `host_payout_blocked` (enqueued by `release_transfer_claim`, payload `tenant_id`, dedupe per tenant
  per UTC day, context `outbox_payout_blocked_email`, subject "Finish your Stripe setup to receive
  payouts", link `/dashboard/payouts`); in `## Skipped reasons`, add `account_ready` and
  `tenant_gone` for this kind (and `no_recipients` if not already listed); update the title to
  include payouts; add the tests (`emails.unit.test.ts`, `process-outbox.unit.test.ts`,
  `outbox-db.unit.test.ts`) in `## Tests`.

### Step 5: Update `docs/conditional-docs.md` and format

- `booking-schema.md` entry: add "When changing the booking transfer columns, `booking_transfer_move`
  or the transfer functions (`claim_due_transfers`, `record_transfer`, `release_transfer_claim`,
  `skip_transfer`, `note_transfer_error`)".
- `host-payouts-connect.md` entry: add "When changing the Payout column on `/dashboard/bookings` or
  the Recent payouts list".
- `outbox-email-notifications.md` entry: add "When changing the `host_payout_blocked` email or
  `outbox_payout_blocked_email`".
- Run `yarn prettier --write docs/design/multi-tenant.md docs/conditional-docs.md
supabase/app_docs/booking-schema.md apps/web/app_docs/host-payouts-connect.md
apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, then `yarn check:em-dash`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - every edited doc formatted.
- `yarn knip` - unchanged (docs only).
- `yarn turbo run build` - unfiltered, as the profile prescribes for a `docs/` or `supabase/`-only change; confirms nothing else broke.
- `git diff --stat origin/develop...HEAD -- docs supabase/app_docs apps/web/app_docs apps/guest-communication-agent/app_docs` - all five docs listed as changed; `grep -n "Daily payout job" docs/design/multi-tenant.md` returns nothing; `grep -n "booking-transfer-" docs/design/multi-tenant.md` finds the new key.
- `yarn check:em-dash` - run last; no em-dash in any tracked file.

## Patch Scope

**Lines of code to change:** about 150 to 200 lines of Markdown across five docs, no code.
**Risk level:** low
**Testing required:** formatting, em-dash and build checks only; the facts in D5 must come from the `stripe:stripe-docs` lookup in Step 1 with their source named.
