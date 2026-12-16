# Patch: Update the host billing feature doc for issue 83

## Metadata

adw_id: `62425327`
review_change_request: `Issue #1: Spec step 4 (update the feature doc apps/web/app_docs/host-billing.md) is not implemented. host-billing.md still says 'Issues #60 (M2.4) and #85.', its Specifications list has only the #60 and #85 plans, the Data model section does not name migration 20261216144726, the apply_stripe_event section has no checkout keep-period rule, and the Tests section does not mention the checkout-after-subscription case. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-83-adw-62425327-sdlc_planner-preserve-subscription-period-end.md`
**Issue:** Step 4 of the spec requires four edits to `apps/web/app_docs/host-billing.md`, but
`git diff origin/develop --stat` lists only the spec, the new migration
`supabase/migrations/20261216144726_apply_stripe_event_keep_period_on_checkout.sql` and
`supabase/tests/stripe_billing.test.sql`. The doc still describes the behaviour before issue #83.
**Solution:** Docs-only edits to `host-billing.md` as spec step 4 describes. No code, migration,
test or `docs/conditional-docs.md` change (its existing entry already covers `apply_stripe_event`).
No em-dashes (use colons, commas, semicolons or parentheses).

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/host-billing.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Specifications list and header line (lines 3 to 8)

- Append a bullet after the #85 spec:
  `- specs/issue-83-adw-62425327-sdlc_planner-preserve-subscription-period-end.md`
- Change `Issues #60 (M2.4) and #85.` to `Issues #60 (M2.4), #85 and #83.` (keep the rest of the
  line: `Design: \`docs/design/multi-tenant.md\` D2, D4 and D8.`).

### Step 2: "Data model" paragraph (after the issue #85 paragraph, lines 40 to 41)

- Add a new paragraph, separated by blank lines, before the bullet list:
  `Migration \`supabase/migrations/20261216144726_apply_stripe_event_keep_period_on_checkout.sql\`
  (issue #83) replaces \`apply_stripe_event\` with the same signature and body except the checkout
  rule (see below).`

### Step 3: Ordering-rule bullet in "apply_stripe_event" (after line 74)

- Append a fourth bullet under "Ordering rules (from the function comment):":
  `- A \`checkout.session.completed\` for the stored subscription keeps \`current_period_end\` and
  \`cancel_at_period_end\`, because the checkout carries no period and Stripe usually sends it after
  \`customer.subscription.created\`; every other applied event writes every column.`

### Step 4: "Tests" section (lines 137 to 138)

- Extend the `stripe_billing.test.sql` parenthetical so it reads: `(UNIQUEs, isolation, service
role only writes, idempotency, ordering, status mapping, unknown customer, quota follow, and a
checkout after the subscription event for the same subscription keeping the stored period end)`.

### Step 5: Format

- Run `yarn prettier --write apps/web/app_docs/host-billing.md`, then confirm no em-dash with
  `grep -nP "\x{2014}" apps/web/app_docs/host-billing.md` (must print nothing).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the edited doc is formatted (lefthook runs it).
- `grep -c "20261216144726\|issue-83-adw-62425327\|#85 and #83\|checkout after the subscription" apps/web/app_docs/host-billing.md` - all four edits are present (count of at least 4).
- `yarn turbo run lint --filter=./apps/web` - lint stays clean.
- `yarn knip` - no dead code introduced.
- `git diff origin/develop --stat` - now also lists `apps/web/app_docs/host-billing.md`.

## Patch Scope

**Lines of code to change:** about 10 lines of Markdown
**Risk level:** low
**Testing required:** formatting check only; the doc change does not affect code, migrations or tests
