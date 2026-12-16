# Patch: Complete spec step 6, update the host billing feature doc

## Metadata

adw_id: `04f43181`
review_change_request: `Issue #1: Spec step 6 ('Update the feature doc') is not in the diff: apps/web/app_docs/host-billing.md does not list the issue-85 spec, the new migration and re-lookup, the Inngest concurrency key, the new customer idempotency key, the two new pgTAP files, or the same-second known limit. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-85-adw-04f43181-sdlc_planner-stripe-billing-follow-ups.md`
**Issue:** Step 6 of the spec was never done. `git diff origin/develop -- apps/web/app_docs` is
empty, so `apps/web/app_docs/host-billing.md` still describes the issue-60 behavior: no issue-85 spec
under Specifications, no mention of migration `20261216133707_apply_stripe_event_relookup_customer.sql`
or the re-lookup before `unknown_customer`, a Lock order paragraph without the Inngest concurrency
key, a now wrong `customer-<tenant>` idempotency key (line 89), a Tests section without
`stripe_event_concurrent.test.sql` and `stripe_event_same_second.test.sql`, and a Known limits
section without the same-second ordering limit.
**Solution:** Edit only `apps/web/app_docs/host-billing.md`, following spec step 6 points (a) to (f).
No code, test or index change (`docs/conditional-docs.md` already has a `host-billing.md` entry that
covers these conditions, as the spec says).

## Files to Modify

- `apps/web/app_docs/host-billing.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Specifications and data model / apply_stripe_event

- (a) Under `**Specifications:**` (after line 5) add the bullet
  `- specs/issue-85-adw-04f43181-sdlc_planner-stripe-billing-follow-ups.md`. Change the line
  `Issue #60 (M2.4). Design: ...` to `Issues #60 (M2.4) and #85. Design: ...`.
- (b) In `## Data model`, after the `Migration ...20261216113459_stripe_billing_subscription.sql.`
  line, add: `Migration supabase/migrations/20261216133707_apply_stripe_event_relookup_customer.sql`
  (issue #85) replaces `apply_stripe_event` with the same signature and body plus one re-lookup
  (paths in backticks).
- (b) In `## apply_stripe_event`, extend the `unknown_customer` bullet: before returning
  `unknown_customer`, the function looks the tenant up again by `stripe_customer_id`, so a customer
  linked by a concurrent call while this one waited on the tenant lock is found and the event applies
  instead of being recorded as `unknown_customer` (which a redelivery would then only see as
  `duplicate`).

### Step 2: Lock order paragraph

- (c) Extend the paragraph at line 68 (`Lock order: ... serialises every event of a tenant.`) with:
  the first link of a customer is safe in two ways: the re-lookup by `stripe_customer_id` before
  `unknown_customer` in the database, and the Inngest concurrency key of `stripe-billing-event`
  (`STRIPE_BILLING_CONCURRENCY`: `limit: 1`, `key: "event.data.customer_id"`), which runs at most one
  event per customer at a time. Events without a `customer_id` share one queue; they can only end as
  `unknown_customer`.

### Step 3: Idempotency keys

- (d) Replace the sentence `A new customer uses customer-<tenant>.` (line 88 to 89) with: a new
  Checkout first searches Stripe for a customer with `metadata.tenant_id` equal to the tenant
  (`customers.search`, reuses a customer left by an abandoned Checkout); otherwise it creates one with
  the key `customer-<tenant>-<first 16 hex of sha256 of the params>` (`customerIdempotencyKey`), so a
  changed owner email gives a new key instead of a Stripe `idempotency_error`. Search is eventually
  consistent (a new customer may be missing for about a minute); the keyed create covers that window.

### Step 4: Tests and Known limits

- (e) In `## Tests`, extend the pgTAP bullet with
  `supabase/tests/stripe_event_concurrent.test.sql` (dblink: a second event for a customer being
  linked concurrently applies after the re-lookup) and
  `supabase/tests/stripe_event_same_second.test.sql` (documents the arrival-order result of two
  events in the same `created` second).
- (f) In `## Known limits`, add a bullet: two events of one subscription with the same `created`
  second apply in arrival order (the stale check compares seconds only); correct ordering is tracked
  separately.
- No em-dashes; keep lines wrapped near 100 characters like the rest of the file; then run
  `yarn prettier --write apps/web/app_docs/host-billing.md` if the check below reports it.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting.
- `rg -n "\x{2014}" apps/web/app_docs specs/patch/patch-adw-04f43181-complete-step-6-billing-docs.md`
  - must print nothing (no em-dashes).
- `git diff --stat origin/develop -- apps/web/app_docs` - must list `host-billing.md`.
- `rg -n "customer-<tenant>\`" apps/web/app_docs/host-billing.md` - must print nothing (the old key
  is gone).
- `rg -n "issue-85-adw-04f43181|20261216133707|stripe_event_concurrent|stripe_event_same_second|event.data.customer_id" apps/web/app_docs/host-billing.md`
  - must print one line or more for each term.

## Patch Scope

**Lines of code to change:** about 20 to 25 lines of Markdown in one file
**Risk level:** low
**Testing required:** documentation only: prettier check, em-dash scan and the grep checks above; no
code or test change, so no unit, database or build run is needed beyond what the branch already
passed.
