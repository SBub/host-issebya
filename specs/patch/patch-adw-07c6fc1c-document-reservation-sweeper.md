# Patch: Write the spec step 16 documentation for the reservation sweeper, rerun and frozen overage

## Metadata

adw_id: `07c6fc1c`
review_change_request: `Issue #1: Spec step 16 (Documentation) is not in the diff at all. None of the four files it names was changed: supabase/app_docs/plan-limits-cost-tracking.md, apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md, apps/guest-communication-agent/app_docs/outbox-email-notifications.md and docs/conditional-docs.md. Make the step 16 edits, remove the stuck-reservations 'Known limits' bullet, list the new tests, keep the files free of em-dashes. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-76-adw-07c6fc1c-sdlc_planner-fix-m2-reservation-sweeper-and-rerun.md`
**Issue:** The code, migration and tests of issue 76 are on the branch, but step 16 was skipped:
the feature doc still says `tenant_quota.included` alone is frozen, that a reservation at the
limit stays released, that an `error` row has no tokens or cost, and it lists stuck reservations
as an unrepaired "Known limit". The agent docs do not mention the `reservation-sweeper` function
or the quota email's `overage_percent`, and `docs/conditional-docs.md` has no condition pointing
at `sweep_stale_reservations`, `quota_drift` or `reservation-sweeper`.
**Solution:** Documentation only. Edit the four files exactly as step 16 lists, describing what
the branch already implements (facts taken from
`supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql`,
`apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts`, `llm-calls.ts`,
`reply-model.ts`, `embeddings.ts`, `src/outbox/emails.ts` and `apps/web/src/lib/usage.ts`). No
code, migration or test changes.

## Files to Modify

- `supabase/app_docs/plan-limits-cost-tracking.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `supabase/app_docs/plan-limits-cost-tracking.md`

- `## Tables`, `tenant_quota` bullet: replace "`included` is copied from the plan when the row is
  created, so a mid-month plan change applies from the next month" with: `included` and
  `overage_percent` (integer 0 to 100, added by issue 76 and backfilled from each tenant's plan)
  are both copied from the plan when the row is created, so the month's limit never mixes one
  plan's `included` with another's overage; when M2.4 changes a plan mid-month it must update
  both on the current month together. Change "Written only by `reserve_reply` and
  `release_reply`" to also name `sweep_stale_reservations`.
- `## Functions and idempotency`, `reserve_reply` bullet: keep idempotency, add that a `released`
  event (given back by a failed run) is reserved again when the month has room (back to
  `reserved`, `used + 1`), so an Inngest rerun of a failed `guest-reply` gets a real reply; only a
  real limit answers `limit_reached`. The limit reads the month's frozen `included` and
  `overage_percent`. Lock order is event then quota (as in `release_reply` and the sweeper).
- Same section, `outbox_host_quota_email` bullet: the context now also returns
  `overage_percent` (the month's frozen value).
- `## Why the reservation is race free`: say the WHERE uses the quota row's own
  `overage_percent`; add `supabase/tests/reserve_reply_rerun.test.sql` next to the concurrent test
  for the rerun and frozen-overage cases.
- Add a new section `## Stale reservations: sweep_stale_reservations and quota_drift` after
  `## The 80 percent notice`:
  - `sweep_stale_reservations(older_than interval default '2 hours', max_rows integer default 500,
only_tenant uuid default null)` returns `(released, charged)`. It settles `usage_event` rows
    still `reserved` and untouched for `older_than` (cancelled run, run lost without `onFailure`,
    failed `release_reply`): `charged` when the guest message has an assistant reply, else
    `released` and `used - 1` on the event's own month. At most 500 rows per call, `for update
skip locked` (a row in use is left for the next sweep), `older_than` must be positive
    (22023 otherwise). A run still in flight that saves later finds its event `released`, so it is
    charged nothing and its `release_reply` returns false: never a double give-back.
  - `quota_drift(only_tenant uuid default null)` lists every tenant month whose `used` differs from
    its `reserved` plus `charged` events; empty means the invariant `used = reserved + charged`
    holds.
  - Both are security invoker, service role only (D4 cross-tenant system job, D8). `only_tenant`
    is for tests; the hourly `reservation-sweeper` Inngest function (cron `15 * * * *`, see
    `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`) passes none.
- `## Agent flow`: add a bullet: a rerun after `onFailure` released the event reserves again (see
  above); stale reservations are settled hourly by `reservation-sweeper`.
- `## llm_call recording rules`: change the `status` bullet so `error` and `timeout` rows have no
  tokens or cost except an empty reply: a model answer with no text and no tool calls throws
  `PaidCallError` (`reply-model.ts`), and its `error` row keeps the tokens and cost that were
  paid, then the step retries. Add a bullet: every paid call (`generateText` in `reply-model.ts`,
  `embed` in `embeddings.ts`) uses `maxRetries: 0`, so each HTTP attempt is its own Inngest
  attempt and its own `llm_call` row (no hidden SDK retries going unrecorded).
- `## Usage card`: the limit uses the month's frozen `tenant_quota.overage_percent`
  (`usageInput` in `apps/web/src/lib/usage.ts`); the plan's current value is used only when there
  is no quota row yet.
- `## Tests`: add `supabase/tests/reserve_reply_rerun.test.sql` and
  `supabase/tests/reservation_sweeper.test.sql` to pgTAP; add `reply-model` and
  `reservation-sweeper` to the agent unit list, and
  `reservation-sweeper.integration.test.ts` (local stack only, its own tenant via `only_tenant`)
  next to `plan-limits.integration.test.ts`; mention `usageInput` in
  `apps/web/src/lib/usage.unit.test.ts`; add `tests/outbox/emails.unit.test.ts` for the overage
  text.
- `## Known limits`: delete the bullet "A reservation whose run vanishes without `onFailure` stays
  `reserved` (counted, never charged)." (now repaired hourly). Keep the Stripe bullet.

### Step 2: Update `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`

- After the `## Sweeper` section add `## Reservation sweeper`: `reservation-sweeper.ts`, function
  `reservation-sweeper`, cron `15 * * * *`, registered in `src/app/api/inngest/route.ts`. One step
  `sweep-reservations` calls `sweep_stale_reservations` with the service role (counts only, no
  guest data): every reservation untouched for 2 hours is charged when the message was answered,
  else released and given back to its month. Link
  `supabase/app_docs/plan-limits-cost-tracking.md` for the function and `quota_drift`.
- In the `## Sweeper` section's list of service role uses in `src/tenant-agent/`, add
  `sweep_stale_reservations` (`reservation-sweeper`).
- `## Tests`: add `reservation-sweeper` and `reply-model` to the unit list and
  `reservation-sweeper.integration.test.ts` (local stack) next to the agent-token integration
  test.

### Step 3: Update `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`

- In the `host_quota_warning` paragraph after the Kinds table: `outbox_host_quota_email` returns
  `recipients`, `tenant_name`, `used`, `included` and `overage_percent` (the month's value frozen on
  `tenant_quota`), read into the context as `overagePercent` (`src/outbox/outbox-db.ts`); the email
  states "A <overagePercent> percent overage keeps conversations going" and omits the overage
  sentence when it is 0.
- In the Kinds table row for `host_quota_warning`, leave the payload unchanged (only the context
  changed).

### Step 4: Extend `docs/conditional-docs.md`

- `supabase/app_docs/plan-limits-cost-tracking.md` entry: append the condition
  `When a reservation stays \`reserved\`, or when changing \`sweep_stale_reservations\`, \`quota_drift\` or the \`reservation-sweeper\``.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` entry: change the first
  condition's function list to (`guest-reply`, `guest-reply-sweeper`, `reservation-sweeper`).

### Step 5: Check em-dashes and formatting

- `grep -n $'\xe2\x80\x94' <the four files>` must print nothing; then `yarn prettier --write` on
  the four files.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the edited markdown.
- `grep -c "sweep_stale_reservations\|quota_drift\|maxRetries" supabase/app_docs/plan-limits-cost-tracking.md && grep -c "reservation-sweeper" apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md docs/conditional-docs.md && grep -c "overage_percent" apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - every count non-zero.
- `grep -n "stays \`reserved\` (counted, never charged)" supabase/app_docs/plan-limits-cost-tracking.md` - must print nothing.
- `yarn knip` - unchanged (docs only).
- `git diff origin/develop | grep -n $'\xe2\x80\x94'` - must print nothing (no em-dashes).

## Patch Scope

**Lines of code to change:** about 60 lines of markdown across 4 files, no code
**Risk level:** low
**Testing required:** prettier check and the grep checks above; no code changed, so typecheck,
lint, unit, build and pgTAP results from the implementation stay valid.
