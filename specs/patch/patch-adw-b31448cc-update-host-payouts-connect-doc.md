# Patch: Update host-payouts-connect doc for the bucketed key and Stripe error logs

## Metadata

adw_id: `b31448cc`
review_change_request: `Issue #1: Spec step 5 (Documentation) is not implemented. apps/web/app_docs/host-payouts-connect.md still gives the key as connect-account-<tenant_id>, still describes Stripe's 24 hour window in Known limits, and does not say that [connect] logs carry Stripe's message, code and request_id (issue #240). Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-241-adw-b31448cc-sdlc_planner-fix-connect-account-idempotency-replay.md`
**Issue:** The code now builds the account-create idempotency key from the tenant and a 10-minute UTC bucket (`connect-account-<tenant_id>-<YYYYMMDDHHmm>`, issue #241). It also logs Stripe's `code`, `message` and `request_id` through `connectErrorLog` (`apps/web/src/lib/connect.ts`, issue #240). The feature doc `apps/web/app_docs/host-payouts-connect.md` was never updated. It still says `connect-account-<tenant_id>` in Flows (line 94) and Idempotency keys (line 153). Its Known limits (lines 274-278) still describe Stripe's 24 hour window, and it never mentions the new log fields.
**Solution:** Edit only that doc, in four places, as spec step 5 says. Make no code change.

## Files to Modify

- `apps/web/app_docs/host-payouts-connect.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Flows (onboarding bullet, line ~94)

- Replace "the idempotency key `connect-account-<tenant_id>`." with "the idempotency key `connect-account-<tenant_id>-<10-minute UTC bucket>` (see Idempotency keys)."
- Add a sentence to the end of the same onboarding bullet, after "redirects to Stripe.": "A failed Stripe call is logged as `[connect] <what>` with `tenant_id`, the error type and, for a Stripe error, Stripe's `message`, `code` and `request_id` (issue #240); never the headers, the raw response or the request params."
- Rewrap the bullet to the file's existing width of about 100 columns, with two-space continuation indent.

### Step 2: Idempotency keys (line ~153)

- Replace the bullet "Account create: `connect-account-<tenant_id>` (Stripe keeps a key for 24 hours), so a double "Set up payouts" is one account." with:
  "Account create: `connect-account-<tenant_id>-<bucket>`, where the bucket is the UTC `YYYYMMDDHHmm` of the press rounded down to 10 minutes (for example `connect-account-<tenant_id>-202612180900`). Two presses in the same window share the key, so a double "Set up payouts" is one account. Stripe caches a failed create under its key for 24 hours and replays the failure, so a single per-tenant key blocked every retry for a day. The bucket limits that to 10 minutes (issue #241)."

### Step 3: Known limits (lines ~274-278)

- Replace the two 24 hour bullets ("A retry after Stripe's 24 hour idempotency window ..." and "Changing the country within 24 hours of a failed attempt ...") with:
  - "A retry in a later 10-minute window while the tenant is still unlinked (the link job has not run yet or failed) creates a second account. The first account to report is linked; the other is refused by the never relink rule and stays unlinked."
  - "Changing the country in the same 10-minute window after a failed attempt reuses the key with other parameters. That is a Stripe idempotency error ("Could not finish, try again") until the next window."
- Leave every other Known limits bullet as it is.

### Step 4: Format and em-dash

- Use plain hyphens and commas only. Never write the em-dash character.
- Run `yarn prettier --write apps/web/app_docs/host-payouts-connect.md` if the check below reports the file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -n "connect-account-<tenant_id>\`\|24 hour" apps/web/app_docs/host-payouts-connect.md` prints no line for the old key or the old window. A "24 hours" match inside the new Idempotency keys explanation is expected.
- `grep -n "request_id" apps/web/app_docs/host-payouts-connect.md` prints the new log sentence.
- `yarn check:em-dash`
- `yarn prettier --check .`
- `yarn turbo run lint --filter=./apps/web` and `yarn turbo run test --filter=./apps/web` (no change expected; confirms the tree still passes the commit and push hooks).

## Patch Scope

**Lines of code to change:** about 15 lines of Markdown in one doc
**Risk level:** low
**Testing required:** documentation only: the em-dash check, the prettier check, and the existing web lint and unit tests to confirm nothing regressed
