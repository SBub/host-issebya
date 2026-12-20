# Bug: Connect onboarding replays a failed first account create for 24 hours

## Metadata

issue_number: `241`
adw_id: `b31448cc`
issue_json: `{"number":241,"title":"Connect onboarding: a failed first account create is replayed by Stripe for 24 hours (fixed idempotency key)"}`

## Bug Description

On `/dashboard/payouts`, "Set up payouts" (`startOnboarding` in
`apps/web/src/app/dashboard/payouts/actions.ts`) creates a Stripe Express account through
`createExpressAccount` (`apps/web/src/lib/connect-onboarding.ts`) with the fixed idempotency key
`connect-account-<tenant_id>`. Stripe stores the result of a request under its idempotency key for
24 hours, a 400 error included. In manual testing the first press failed because Connect was not
yet enabled on the platform ("You can only create new accounts if you've signed up for
Connect..."). After the owner enabled Connect, every retry for 24 hours received the same cached
error (`idempotent-replayed: true`), so the tenant was locked out of payouts for a day, seeing only
"Could not finish, try again".

Expected: a retry after a failed attempt reaches Stripe again (after a short window at most),
while a double press still creates one account.
Actual: every retry within 24 hours replays the first failure.

Folded in (issue #240): the `[connect]` error logs show only the error type
(`StripeInvalidRequestError`), so the real reason was visible only by repeating the call with the
Stripe CLI. They must also log Stripe's `message`, `code` and `requestId`.

## Problem Statement

1. The account-create idempotency key never changes for a tenant, so a failed create is cached by
   Stripe and replayed for 24 hours.
2. `[connect]` error logs drop Stripe's `message`, `code` and `requestId`, hiding the cause.

## Solution Statement

1. Derive the key from the tenant and a 10-minute UTC bucket:
   `connect-account-<tenant_id>-<YYYYMMDDHHm0>` (for example `2026-12-18T09:07:30Z` gives
   `connect-account-<tenant_id>-202612180900`). Two presses inside the same bucket share the key
   (one account, the double-press protection stays); a press after a failed attempt in a later
   bucket uses a new key, so the failure blocks retries for at most 10 minutes. Same shape as the
   existing per-minute `connectRefreshEventId` in `src/lib/connect-events.ts`. The time comes in as
   a `now: Date` argument (the action passes `new Date()`), so tests pin it without fake timers.
   The database UNIQUE on `tenant.stripe_account_id` and the never-relink rule still stop a second
   account from being linked; once the first account is linked (seconds later, by the agent's
   link job) the action reuses it and never calls `accounts.create` again.
2. Add one pure helper `connectErrorLog(err)` in `apps/web/src/lib/connect.ts` returning
   `{ error, code?, message?, request_id? }`: `error` exactly as today (Stripe `type`, else
   `Error.name`, else `"unknown"`), plus `code`, `message` and `requestId` (as `request_id`) only
   for a Stripe error (an object with a string `type` starting with `Stripe`) and only when each is
   a string. Use it in `logConnectError` (`actions.ts`) and in the `[connect]` log of
   `dashboard/payouts/return/page.tsx`. Nothing else is logged (no headers, no `raw`, never the
   key); the user-facing text stays `CONNECT_FAILED_TEXT`.

The alternative from the issue (catch a replayed error and retry once with a new key) was rejected:
it needs a random key on retry, which loses the double-press protection for that retry, and adds a
second Stripe call path to test. The time bucket is one pure function.

## Steps to Reproduce

1. Use a Stripe test platform with Connect not enabled; log in as an owner of an unlinked tenant.
2. `/dashboard/payouts`, pick a country, press "Set up payouts": "Could not finish, try again";
   the web log shows only `error: 'StripeInvalidRequestError'`.
3. Enable Connect in the Stripe dashboard and press "Set up payouts" again: same error; the
   Stripe request log shows `idempotent-replayed: true` for every retry for 24 hours.
4. In code: `connectAccountIdempotencyKey(tenant)` returns the same string at any time
   (`connect-onboarding.unit.test.ts` asserts `connect-account-<tenant>`), which is the bug.

## Root Cause Analysis

`connectAccountIdempotencyKey(tenantId)` is `connect-account-${tenantId}` with no time component.
Stripe idempotency caches the first response, including a 4xx, for 24 hours per key, so any failure
of the first create (Connect not enabled, a bad country, a transient validation error) is pinned
for a day. The original intent (doc section "Idempotency keys": "a double Set up payouts is one
account") only needs the key stable across a few seconds, not 24 hours. Separately,
`logConnectError` reduces every error to its `type`, discarding the message, code and request id
Stripe returns.

## Relevant Files

Use these files to fix the bug:

- `apps/web/src/lib/connect-onboarding.ts` - `connectAccountIdempotencyKey` (the fixed key) and
  `createExpressAccount`, which gains a `now: Date` argument.
- `apps/web/src/lib/connect-onboarding.unit.test.ts` - asserts the old fixed key; gets the window
  tests.
- `apps/web/src/app/dashboard/payouts/actions.ts` - `startOnboarding` passes `now: new Date()`;
  `logConnectError` uses the new log helper.
- `apps/web/src/app/dashboard/payouts/actions.unit.test.ts` - test "reports a Stripe error with its
  type only" changes to assert the message, code and request id and never the key; assert `now` is
  passed.
- `apps/web/src/app/dashboard/payouts/return/page.tsx` - the other `[connect]` error log.
- `apps/web/src/lib/connect.ts` - shared Connect constants and helpers; home of `connectErrorLog`.
- `apps/web/src/lib/connect.unit.test.ts` - unit tests for `connectErrorLog`.
- `apps/web/src/lib/connect-events.ts` - `connectRefreshEventId`, the existing UTC-bucket pattern
  to mirror (read only).
- `apps/web/app_docs/host-payouts-connect.md` - documents the key, the idempotency section and the
  known limits; must be updated.
- `apps/web/AGENTS.md` - web rules (`@/` imports, tests on node).
- `docs/conditional-docs.md` - index; the existing entry for `host-payouts-connect.md` already covers
  "Connect onboarding", so no new entry is needed.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Time-bucketed idempotency key

- In `apps/web/src/lib/connect-onboarding.ts` change `connectAccountIdempotencyKey` to
  `(tenantId: string, now: Date): string`, returning
  `connect-account-${tenantId}-${bucket}` where `bucket` is the UTC `YYYYMMDDHHmm` of `now` with
  the minute floored to a multiple of 10 (for example take `now.toISOString().slice(0, 15)`,
  strip `-`, `T`, `:` and append `"0"`). Export a constant `CONNECT_ACCOUNT_KEY_WINDOW_MINUTES = 10`
  only if it is used; otherwise keep the 10 in the comment (knip must stay clean).
- Replace its comment: one key per tenant per 10-minute UTC window, so a double press is one
  account while a failed attempt (cached by Stripe for 24 hours under its key) blocks retries for
  at most 10 minutes.
- Add `now: Date` to `createExpressAccount`'s arguments and pass it to the key function.

### 2. Pass the time from the action

- In `startOnboarding` (`actions.ts`) call `createExpressAccount({ stripe, tenantId, country,
email, now: new Date() })`.

### 3. Stripe details in `[connect]` logs (issue #240)

- In `apps/web/src/lib/connect.ts` add `connectErrorLog(err: unknown)` returning
  `{ error: string; code?: string; message?: string; request_id?: string }` as described in the
  Solution Statement (only string fields, only for a Stripe error, never headers or `raw`).
- `logConnectError` in `actions.ts` logs `{ tenant_id: tenantId, ...connectErrorLog(err) }`.
- `return/page.tsx` logs `{ tenant_id: tenant.id, ...connectErrorLog(err) }` instead of its inline
  `err.name` expression.

### 4. Unit tests

- `connect-onboarding.unit.test.ts`:
  - Update "creates a transfers-only Express account keyed by the tenant" to pass
    `now: new Date("2026-12-18T09:07:30.000Z")` and expect
    `{ idempotencyKey: \`connect-account-${TENANT}-202612180900\` }`.
  - New test "two presses in the same 10-minute window use the same key":
    `connectAccountIdempotencyKey(TENANT, 09:00:00Z)` equals the key at `09:09:59Z`.
  - New test "a press after a failed attempt in a later window uses a new key": a fake
    `accounts.create` that rejects on the first call and resolves on the second; call
    `createExpressAccount` at `09:07:30Z` (rejects), then at `09:12:00Z` (resolves to
    `acct_new`); assert the two `idempotencyKey` options differ (`...-202612180900` vs
    `...-202612180910`).
  - Update "leaves out a missing email" to pass `now`.
- `connect.unit.test.ts`: tests for `connectErrorLog`: a Stripe-shaped error
  (`type: "StripeInvalidRequestError"`, `code`, `message`, `requestId`, plus a `headers` object)
  gives exactly `{ error, code, message, request_id }`; a plain `Error` gives `{ error: "Error" }`
  with no message; a non-object gives `{ error: "unknown" }`.
- `actions.unit.test.ts`:
  - Rename "reports a Stripe error with its type only" to "reports a Stripe error with its message,
    code and request id"; reject with
    `Object.assign(new Error("You can only create new accounts if you've signed up for Connect"),
{ type: "StripeInvalidRequestError", code: "platform_not_connect", requestId: "req_123" })` and
    expect the log `{ tenant_id: OWNED, error: "StripeInvalidRequestError", code, message,
request_id: "req_123" }`; assert `JSON.stringify(errors.mock.calls)` does not contain
    `sk_test_abc` (the mocked secret key). Result text stays `CONNECT_FAILED_TEXT`.
  - In the existing happy-path onboarding test, assert `createExpressAccount` was called with
    `expect.objectContaining({ now: expect.any(Date) })`.

### 5. Documentation

- `apps/web/app_docs/host-payouts-connect.md`:
  - Flows: the key is `connect-account-<tenant_id>-<10-minute UTC bucket>`.
  - Idempotency keys: same, and why (a failed create is cached by Stripe for 24 hours under its
    key; the bucket limits that to 10 minutes; issue #241).
  - Known limits: replace the 24 hour lines with: a retry in a later 10-minute window while the
    tenant is still unlinked (link job not yet run or failed) creates a second account, refused by
    never relink; changing the country within the same window after a failed attempt is a Stripe
    idempotency error until the next window.
  - Mention that `[connect]` logs carry Stripe's `message`, `code` and `request_id` (issue #240).
- No em-dash in any file; check with `yarn check:em-dash`.

### 6. Browser coverage

- None. The profile says E2E is `none` and `web` is reviewed from the diff; the fix is in a server
  action's Stripe call options and server logs, with no visible change on the page (the error text
  stays the same). The unit tests above prove the behaviour.

### 7. Validation

- Run every command in `Validation Commands`.

## Test Coverage

Unit (`*.unit.test.ts`, Vitest) in `apps/web/src/lib/connect-onboarding.unit.test.ts`: "a press after
a failed attempt in a later window uses a new key" and "two presses in the same 10-minute window use
the same key"; against the unfixed code the key has no time component, so the first test fails
(identical keys) and the updated key assertion fails. Plus `connectErrorLog` tests in
`connect.unit.test.ts` and the updated log test in `actions.unit.test.ts`, which fail on the unfixed
code because the message, code and request id are not logged.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/web` before the fix (after writing the tests first) to see
  the new window and log tests fail, then after the fix to see them pass.
- `yarn turbo run typecheck --filter=./apps/web` - the new `now` argument and helper types.
- `yarn turbo run lint --filter=./apps/web` - lint, `@/` import rule.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused export left behind.
- `yarn check:em-dash` - no em-dash in tracked files, spec included.
- `yarn turbo run test --filter=./apps/web` - unit tests (integration tests skip without the stack).
- `yarn turbo run build --filter=./apps/web` - the app still builds.

## Notes

- No new dependency. No database change, so no Supabase commands are needed.
- Close #240 in the PR body (`Closes #240`) along with #241.
- Stripe error messages never contain the full secret key (Stripe masks keys); the test still
  asserts the mocked key never reaches the log. Never log `err.headers`, `err.raw` or the request
  params.
- Commit scope: `web`.
