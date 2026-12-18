# Bug: service role can delete bookings, export token in request logs, Connect webhook applies payload with whole-second as_of

## Metadata

issue_number: `194`
adw_id: `26e8f35c`
issue_json: `{"number":194,"title":"M4.1 follow-ups: bookings cannot be deleted by service role, keep the export token out of request logs"}`

## Bug Description

Three small follow-ups from the reviews of PR #192 (M4.1) and PR #193 (M4.2):

1. **A booking can be deleted by the service role, and its audit log goes with it.**
   `supabase/migrations/20261218003505_booking_ical_export.sql` revokes `update, delete, truncate`
   on `public.booking_event` from `service_role`, but not `delete` on `public.booking`. A delete of a
   booking cascades to its `booking_event` rows (`booking_event_booking_fkey ... on delete cascade`),
   and the append-only guard `private.booking_event_refuse_change` lets cascade-fired deletes through
   (`pg_trigger_depth() > 1`). Expected: the service role cannot delete (or truncate) a booking;
   only a tenant delete (offboarding) removes bookings and their events, through the FK cascade.
   Actual: `delete from public.booking where id = ...` as `service_role` succeeds and silently erases
   the booking's append-only event log.

2. **The full iCal export token can appear in request logs.** `apps/web/next.config.ts` has no
   `logging.incomingRequests` filter, so the Next.js request log prints
   `GET /ical/<full token>.ics 200 in ...`. The token is a bearer secret (anyone with it reads the
   unit's busy calendar). Expected: requests under `/ical/` are not logged by Next.js, and the doc
   warns that hosting access logs must not be shipped with full paths. Actual: every fetch by
   Airbnb/Booking.com/VRBO prints the full token.

3. **Connect webhook applies the payload with a whole-second `as_of`.**
   `applyConnectEvent` (`apps/guest-communication-agent/src/connect/stripe-connect-account.ts`)
   applies the `account.updated` payload's readiness flags with `as_of` = Stripe's `created`, which
   `apps/web/src/lib/stripe-connect-webhook.ts` builds from whole seconds
   (`new Date(event.created * 1000)`), while an API read (link/refresh) uses
   `new Date().toISOString()` with milliseconds. `apply_stripe_account_state` treats
   `as_of < stripe_account_synced_at` as `stale` (an equal `as_of` applies). Actual: (a) a newer
   event created in the same second as an earlier API read (e.g. read at `10:00:00.500`, event at
   `10:00:00`) is dropped as `stale`; (b) two events created in the same second carry an equal
   `as_of`, so whichever is processed last wins even when it is the older one. Either leaves the
   payouts page on "Stripe needs more information" until the host presses Refresh status.
   Expected: the event is treated as a signal; the job re-reads the account from Stripe and applies
   that current state with a millisecond `as_of` taken at fetch time.

## Problem Statement

- The service role keeps `DELETE` (and `TRUNCATE`) on `public.booking`, which bypasses the
  append-only guarantee of `public.booking_event` through the cascade.
- The Next.js incoming request log of `apps/web` is not filtered for the `/ical/` export route.
- The `stripe-connect-event` job trusts the webhook payload's flags and its second-resolution
  timestamp for ordering.

## Solution Statement

1. New migration that revokes `delete, truncate` on `public.booking` from `service_role` (the
   service role keeps `select, insert, update`). A tenant delete still cascades (FK cascade actions
   run with the table owner's rights). pgTAP proves the delete fails with `42501` and that a tenant
   delete by the service role still cascades.
2. `logging: { incomingRequests: { ignore: [/^\/ical\//] } }` in `apps/web/next.config.ts` (option
   verified in the installed Next.js 16.2.10: `LoggingConfig.incomingRequests?: boolean |
{ ignore?: RegExp[] }`, matched against `request.url`, the path). A unit test imports the config
   and checks the pattern. The ical export doc gains a note about hosting access logs.
3. `applyConnectEvent` gains an injected `retrieve` (the same `RetrievedAccount` reader the link and
   refresh jobs use). It parses the event, reads the account from Stripe, keeps the metadata tenant
   check (a payload `tenant_hint` that differs from the fetched `metadata.tenant_id` is refused as
   non-retriable, like `syncConnectAccount`), and calls `apply_stripe_account_state` with the
   Stripe `event_id` (dedupe unchanged), `as_of` = the fetch time in milliseconds and the fetched
   readiness. The payload's flags and `created` are never applied. The Inngest function wires
   `retrieve` through `step.run("retrieve", ...)` so a replay keeps the same `as_of`.

## Steps to Reproduce

1. Bookings: `yarn supabase start && yarn supabase db reset`, then in `psql` against the local
   database (port 54532): `set role service_role; delete from public.booking where id = '<any>';`
   succeeds and the booking's `booking_event` rows disappear. Equivalently
   `select has_table_privilege('service_role', 'public.booking', 'DELETE');` returns `true`.
2. Token in logs: read `apps/web/next.config.ts`: there is no `logging` key, so Next.js logs every
   incoming request path, including `/ical/<token>.ics` (`ignoreLoggingIncomingRequests` in
   `node_modules/next/dist/server/dev/log-requests.js` ignores nothing when `ignore` is unset). No dev
   server is started to show it (Protected).
3. Connect: in `tests/connect/stripe-connect-account.unit.test.ts`, with an in-memory `apply` that
   implements the `as_of < synced_at` stale rule, run `syncConnectAccount` with
   `retrievedAt = 2026-12-18T10:00:00.500Z`, then `applyConnectEvent` for an event with
   `created = 2026-12-18T10:00:00.000Z`: the event is `stale` and its newer state is lost.

## Root Cause Analysis

1. The M4.1 migration's privilege block only revokes writes on `booking_event`; the comment there
   ("The service role keeps insert and select on both tables and update on booking") states the
   intent, but `delete` and `truncate` on `booking` were never revoked from `service_role`, which
   gets all table privileges by Supabase's default grants. The `pg_trigger_depth() > 1` exception
   exists for tenant offboarding and cannot tell a tenant cascade from a booking delete cascade.
2. Next.js logs all incoming requests unless `logging.incomingRequests` is `false` or an `ignore`
   pattern matches; the export route puts its secret in the path.
3. Stripe's `event.created` has one-second resolution, the API read timestamp has millisecond
   resolution, and both feed the same `as_of` ordering in `apply_stripe_account_state`. Mixing them
   (and comparing equal seconds between events) gives wrong ordering. Re-reading the account at
   processing time makes every applied state carry a fetch-time `as_of` on one clock with
   millisecond resolution, and the state applied is always Stripe's current state, so the order in
   which events arrive no longer matters.

## Relevant Files

Use these files to fix the bug:

- `supabase/migrations/20261218003505_booking_ical_export.sql` - where the `booking_event`
  privileges are revoked and the append-only guard lives (read only; never edited).
- `supabase/migrations/20261218011712_stripe_connect_account.sql` - `apply_stripe_account_state`
  (dedupe on `event_id`, stale rule `as_of < synced_at`); read only, unchanged.
- `supabase/tests/booking.test.sql` - pgTAP for `booking`/`booking_event`; gets the new privilege
  and delete assertions.
- `supabase/app_docs/booking-schema.md` - documents the privileges of `booking`; update the RLS and
  privileges section.
- `apps/web/next.config.ts` - gets the `logging.incomingRequests.ignore` filter.
- `apps/web/vitest.config.ts` - `tests/**/*.unit.test.ts` is in the node project, where the new
  config test goes.
- `apps/web/app_docs/unit-calendars.md` - the iCal export doc (route `/ical/<token>.ics`, redacted
  logging); gets the request log and hosting access log note.
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts` - `applyConnectEvent` and
  `stripeConnectEventFunction`, the fix for item 3.
- `apps/guest-communication-agent/src/connect/events.ts` - `connectAccountUpdatedDataSchema`
  (payload shape stays; the agent just stops applying its flags).
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.unit.test.ts` - unit tests
  for `applyConnectEvent`.
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.integration.test.ts` - its
  `deliver()` helper calls `applyConnectEvent` and must pass `retrieve`.
- `apps/web/src/lib/stripe-connect-webhook.ts` - builds the payload (`created` in whole seconds);
  unchanged, read for context.
- `apps/web/app_docs/host-payouts-connect.md` - documents the `stripe-connect-event` job; update the
  "Signed events" paragraph.
- `apps/guest-communication-agent/AGENTS.md` - comment and test conventions of the agent.
- `docs/conditional-docs.md` - the entries above point at `booking-schema.md`,
  `unit-calendars.md` and `host-payouts-connect.md`; no new doc, so no new entry.

### New Files

- `supabase/migrations/<timestamp>_booking_no_service_role_delete.sql` - created with
  `yarn supabase migration new booking_no_service_role_delete`.
- `apps/web/tests/next-config.unit.test.ts` - config test for the request log filter.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration: no delete or truncate of a booking by the service role

- Run `yarn supabase migration new booking_no_service_role_delete` (its timestamp must sort after
  `20261218020029_booking_hold_checkout.sql`).
- Content:
  - A header comment: issue #194; a booking delete cascades to `booking_event` and the append-only
    guard lets cascades through, so only a tenant delete (offboarding, FK cascade) may remove
    bookings. If offboarding ever needs more than the tenant delete, it gets a dedicated, documented
    security definer function, never a table grant.
  - `revoke delete, truncate on table public.booking from service_role;`
  - Re-state `comment on table public.booking` only if its current comment claims otherwise (check
    with `\d+` or the M4.1 migration); otherwise leave comments alone.
- Do not edit any applied migration.

### 2. pgTAP: the service role cannot delete a booking; offboarding still cascades

- In `supabase/tests/booking.test.sql`:
  - Next to the existing `is_empty` privilege check for `booking_event`, add an `is_empty` that no
    role among `service_role`, `authenticated`, `anon` has `DELETE` or `TRUNCATE` on
    `public.booking` (`has_table_privilege`).
  - Add, as `set local role service_role` (then `reset role`), a `throws_ok` of
    `delete from public.booking where id = '00000000-0000-0000-000b-0000000000a1'` with `'42501'`,
    described "the service role cannot delete a booking", and an `is` that the booking's
    `booking_event` rows are still there (count unchanged) after it.
  - In the Offboarding section, add a `lives_ok` that deleting tenant B
    (`00000000-0000-0000-0000-00000000000b`, which owns booking `...000b-0000000000b1`) as
    `service_role` works, so the revoke does not break the fixtures' tenant cleanup
    (`fixture-tenant.ts` deletes tenants with the service key), and that tenant B's bookings and
    events are gone.
  - Bump `select plan(76);` by the number of assertions added.
  - Keep the file header in step (mention that the service role cannot delete or truncate a booking).

### 3. Next.js request log: never log `/ical/` paths

- In `apps/web/next.config.ts` add
  `logging: { incomingRequests: { ignore: [/^\/ical\//] } }` with a one-line landmine comment: the
  export token is in the path and must never reach a log.
- Do not change `/dev/ical/` (fixtures, no secret); the pattern is anchored at `^/ical/`.

### 4. Config unit test

- Create `apps/web/tests/next-config.unit.test.ts` that imports the default export of
  `../next.config` and asserts:
  - `logging` is an object whose `incomingRequests` is an object with an `ignore` array;
  - some pattern matches `/ical/abcdef0123456789.ics` and `/ical/abc.ics?x=1`;
  - no pattern matches `/dashboard`, `/book/123` or `/dev/ical/airbnb.ics`.
- This fails before step 3 (no `logging` key) and passes after.

### 5. Doc: request and access logs

- In `apps/web/app_docs/unit-calendars.md`, in the export section near `redactedExportPath`, add:
  `next.config.ts` drops `/ical/` from the Next.js incoming request log
  (`logging.incomingRequests.ignore`), and hosting or proxy access logs must not be shipped or
  retained with full request paths for `/ical/` (strip or redact the token), since the path is the
  secret.

### 6. Connect: re-read the account on account.updated

- In `apps/guest-communication-agent/src/connect/stripe-connect-account.ts`, change
  `applyConnectEvent` to take `retrieve: (accountId: string) => Promise<RetrievedAccount>` next to
  `data`, `apply`, `log`:
  - parse `data` with `connectAccountUpdatedDataSchema` as today (invalid data: `NonRetriableError`,
    Stripe never called);
  - `const account = await retrieve(event.account_id)`;
  - metadata tenant check: when `event.tenant_hint` is not null and
    `account.metadataTenantId !== event.tenant_hint`, log `[connect] account metadata mismatch`
    with `{ event_id, account_id }` and throw `NonRetriableError("[connect] account metadata
mismatch")` (apply never called);
  - `apply({ event_id: event.event_id, as_of: account.retrievedAt, account_id: event.account_id,
tenant_hint: event.tenant_hint, ...account.readiness })`;
  - `logOutcome` as today.
  - Replace the function's comment with one line: the event is a signal only; the account is read
    from Stripe and applied with the fetch time as `as_of`, because `event.created` has whole-second
    resolution and must never order states (LANDMINE). Never apply the payload's flags.
- In `stripeConnectEventFunction`, pass
  `retrieve: (accountId) => step.run("retrieve", () => retrieveAccount(accountId))` before the
  existing `apply` step, so the fetch time is captured once and a replay applies the same `as_of`.
- Leave `connectAccountUpdatedDataSchema` and `apps/web` unchanged (the payload keeps its fields;
  the agent ignores the flags and `created`). Do not add a separate "record event" step: the event id
  is recorded and deduped by `apply_stripe_account_state` in the same transaction as the write, so a
  redelivery still returns `duplicate` and writes nothing.

### 7. Unit tests for both scenarios

- In `tests/connect/stripe-connect-account.unit.test.ts`, `describe("applyConnectEvent")`:
  - Replace "applies the event with its id, created time and hint" with "applies the account as read
    from Stripe, not the payload": payload flags all false with a `disabled_reason`, `retrieve`
    returns `READINESS` with `retrievedAt` in milliseconds; expect `retrieve` called with the account
    id and `apply` called with `event_id`, `as_of` = `retrievedAt` (not `created`), the hint and
    `READINESS`.
  - Add a small in-memory `apply` (a local helper in the test) that implements the database rule:
    `duplicate` on a seen `event_id`, `stale` when `as_of < synced_at`, else store the readiness and
    `synced_at = as_of` and return `applied`.
  - Scenario "a newer event in the same second as an API read applies": `syncConnectAccount` (link)
    with `retrievedAt = 2026-12-18T10:00:00.500Z` and a not-ready readiness, then `applyConnectEvent`
    with `created = 2026-12-18T10:00:00.000Z` whose `retrieve` returns the ready state at
    `2026-12-18T10:00:00.900Z`: outcome `applied`, stored state ready. Fails on the old code
    (`stale`).
  - Scenario "two same-second events in the wrong order end on Stripe's current state": two events
    with the same `created`, delivered newer first then older, payload flags contradicting each
    other; `retrieve` returns Stripe's current (ready) state with increasing millisecond
    `retrievedAt`; final stored state is the current state. Fails on the old code (the older
    payload, processed last with an equal `as_of`, wins).
  - "refuses an account whose metadata names another tenant": `retrieve` returns another tenant's id
    while `tenant_hint` is set; rejects with `NonRetriableError`, `apply` not called, log called with
    ids only.
  - In "refuses invalid data as non-retriable", pass `retrieve` and assert it was not called.
  - A redelivered event id returns `duplicate` (dedupe unchanged).
- In `tests/connect/stripe-connect-account.integration.test.ts`, make `deliver(name, created,
payoutsEnabled)` pass a `retrieve` returning `{ metadataTenantId: fixture.tenantId, readiness:
{transfers_active: false, payouts_enabled, details_submitted: true, disabled_reason:
"requirements.past_due"}, retrievedAt: created }` so the existing assertions (stale, applied,
  duplicate, never relink) keep their meaning; the payload flags it sends no longer matter.

### 8. Docs for the Connect change and the booking privilege

- `apps/web/app_docs/host-payouts-connect.md`: in "Signed events" and the `stripe-connect-event`
  lines, state that the job treats `account.updated` as a signal, reads the account
  (`accounts.retrieve`, step `retrieve`), keeps the metadata tenant check, and applies the fetched
  state with `as_of` = fetch time (milliseconds) and the Stripe event id (dedupe unchanged); the
  payload's flags and `created` are not applied. Mention the agent unit tests for both same-second
  scenarios in the tests list.
- `supabase/app_docs/booking-schema.md`: in "RLS and privileges", state that the service role keeps
  `select, insert, update` on `booking` and has no `delete` or `truncate` (issue #194); only a tenant
  delete removes bookings and their events.

### 9. Browser coverage

- None. Items 1 and 3 have no browser surface (database privilege, webhook job in a webhook
  service). Item 2 is a server config change with no visible UI; the config unit test covers it.

### 10. Run the validation commands

- Run every command in `Validation Commands` below and fix anything that fails.

## Test Coverage

- `supabase/tests/booking.test.sql` (pgTAP): the service role has no `DELETE`/`TRUNCATE` on
  `public.booking` and a service-role delete raises `42501` (fails today, the delete succeeds);
  a tenant delete by the service role still cascades (guards the fixtures' cleanup).
- `apps/web/tests/next-config.unit.test.ts` (Vitest unit): the Next.js config ignores `/ical/`
  request paths and nothing else (fails today, no `logging` key).
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.unit.test.ts` (Vitest unit):
  a newer event in the same second as an API read applies, and two same-second events in the wrong
  order end on Stripe's current state; the payload flags are never applied (both fail today).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - the new
  `retrieve` parameter and the config type check.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint.
- `yarn prettier --check .` - format.
- `yarn knip` - dead code (the payload flags stay in the schema; nothing new unused).
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit tests,
  including the new config test and both Connect scenarios (and the integration tests when the
  local stack runs).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - the build
  accepts the `logging` config.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration to the local database.
- `yarn supabase test db` - pgTAP, including the new `booking.test.sql` assertions.
- Before/after reproduction: on the unfixed tree the new `booking.test.sql` assertions, the config
  test and the two Connect scenario tests fail; after the fix all pass.

## Notes

- No new dependency.
- `supabase/` changed, so the database steps of the Tests section run; they act only on the local
  Docker database (`project_id = "host-issebya"`). Never `--linked`, `db push` or `link`.
- Cascade delete actions run with the table owner's privileges, so revoking `delete` on `booking`
  from `service_role` does not block `delete from public.tenant` by the service role (the
  integration fixtures rely on that); step 2 proves it.
- Why one RPC call instead of "record the event id, then fetch, then apply": recording in a separate
  transaction before the fetch would lose the event for good if the job died between the record and
  the apply (a retry would see `duplicate`). Recording and applying stay in one transaction inside
  `apply_stripe_account_state`; the Stripe read precedes it, so a redelivered event costs one read
  and writes nothing. The Inngest event id `stripe-<evt_id>` already drops most redeliveries.
- The `stripe-connect-event` (key `account_id`) and `stripe-connect-account` (key `tenant_id`)
  jobs may still run at the same time; with both using fetch-time millisecond `as_of`, a read taken
  later always wins and an earlier read applied late is `stale`, which is correct.
- Commits: `db` scope for the migration and pgTAP, `web` for the config, test and its doc,
  `guest-communication-agent` for the Connect fix, or no scope for one multi-workspace commit.
- No em-dash anywhere; to search, `grep -nP "\x{2014}" <file>` on single files only, or
  `yarn check:em-dash`.
