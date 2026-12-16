# Plan limits and cost tracking: plan, tenant_quota, usage_event, llm_call

**ADW ID:** aec11964
**Date:** 2026-12-16
**Specifications:**

- `specs/issue-59-adw-aec11964-sdlc_planner-cost-tracking-plan-limits.md`
- `specs/patch/patch-adw-aec11964-complete-step-18-docs.md`
- `specs/issue-84-adw-ce1809ae-sdlc_planner-bundle-review-followup-fixes.md`

## Overview

Migration `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` (issue #59,
`docs/design/multi-tenant.md` D8 "Plan limits" and "Cost vs billing", with D3, D4 and D6). Two
separate ledgers:

- Charged: `usage_event` is what the tenant is charged. One billable reply per guest message
  (UNIQUE `message_id`), with status `reserved`, `charged` or `released`.
- Paid: `llm_call` is what we pay. One row per model or embedding call, failed calls and retries
  included, with tokens and the OpenRouter `cost_usd`.

## Tables

All four have RLS enabled and a member select policy (`tenant_id in private.member_tenant_ids()`
where the table has a tenant); `tenant_quota`, `usage_event` and `llm_call` have an immutable
`tenant_id` trigger (`private.prevent_tenant_id_change`).

- `plan`: `name` primary key, `included_replies`, `overage_percent` (default 10). Rows `free` (0
  replies) and `pro` (500 replies), both 10 percent overage. `tenant.plan` is a foreign key to it
  (`tenant_plan_fkey`). Any authenticated user may select it.
- `tenant_quota`: one row per tenant per UTC month (`period_start`, the first of the month from
  `private.current_period_start()`), UNIQUE `(tenant_id, period_start)`, created on demand by the
  first reservation of the month. `included` and `overage_percent` (integer 0 to 100, no default,
  added by issue 76 and backfilled from each tenant's plan) are both copied from the plan when the
  row is created, so the month's limit never mixes one plan's `included` with another's overage;
  when the plan changes mid-month the trigger `tenant_plan_follow_quota` moves both on the current
  month's row together and keeps `used` (Stripe webhook and `admin:set-plan` alike). `used`,
  `warned_at`, `updated_at`. Written only by `reserve_reply`, `release_reply`,
  `sweep_stale_reservations` and the `tenant_plan_follow_quota` trigger.
- `usage_event`: `tenant_id`, `conversation_id`, `message_id` (composite foreign keys keep the
  message in the same conversation and tenant), `period_start`, `status`. UNIQUE `message_id`
  (`usage_event_message_id_key`). No direct writes by `authenticated`.
- `llm_call`: `tenant_id`, `conversation_id` (nullable, set null when the conversation is deleted;
  the cost stays with the tenant), `run_id`, `purpose`, `model`, `input_tokens`, `output_tokens`,
  `cost_usd`, `status`, `error`, `started_at`, `finished_at`. No UNIQUE: every paid call is a row.
  Insert policy `llm_call_insert_agent`: the tenant token (no conversation claim) may insert only
  rows with `conversation_id` null; a conversation token its own conversation or null. No update
  or delete except the service role.

## Functions and idempotency

The agent conversation token's only write path into `tenant_quota` and `usage_event`. All three
are security definer and check the token and the guest message first
(`private.agent_guest_message`): no agent token, or a message that is missing, not a guest
message, or in another conversation, raises 42501 `message not found`, the same error in every
case so nothing about existence leaks.

- `reserve_reply(message_id)`: inserts the `usage_event` with
  `on conflict on constraint usage_event_message_id_key do nothing`. A retried step finds the
  earlier event and returns its outcome without touching the counter. Returns
  `{status, used, included}`, status `reserved` or `limit_reached`. At the limit the new event is
  set `released` at once. A `released` event (given back by a failed run) is reserved again when
  the month has room (back to `reserved`, `used + 1`), so an Inngest rerun of a failed
  `guest-reply` gets a real reply; only a real limit answers `limit_reached`. The limit reads the
  month's frozen `included` and `overage_percent`. Lock order is event then quota (as in
  `release_reply` and the sweeper).
- `charge_reply(message_id)`: `reserved` to `charged`; true when this call charged it.
- `release_reply(message_id)`: `reserved` to `released` and `used - 1` on the event's own
  `period_start` month (a run that reserved on the last day of a month and fails on the 1st gives
  the reply back to the right month); false on a repeat or when nothing was reserved.
- `save_assistant_reply` now calls `charge_reply` in the same transaction as the reply insert. A
  limit or fallback reply finds its event `released` (or none) and charges nothing.
- `outbox_host_quota_email(tenant_id, period_start)`: the email context of the 80 percent notice
  (member emails, tenant name, `used`, `included` and `overage_percent`, the month's frozen
  value). Security definer, service role only.

## Why the reservation is race free

`reserve_reply` takes the quota row with `select ... for update`, then runs a conditional
`update ... where used < included + ceil(included * overage_percent / 100.0)`, where
`overage_percent` is the quota row's own value. Under read committed a waiting transaction
re-evaluates the WHERE on the latest committed row after the lock is released, so two runs can
never both take the last reply. Covered by `supabase/tests/reserve_reply_concurrent.test.sql`;
the rerun and frozen-overage cases by `supabase/tests/reserve_reply_rerun.test.sql`.

## The 80 percent notice

Under the same lock, `warned_at` is set once, when `included > 0` and
`(used + 1) * 100 >= included * 80`. On that transition `reserve_reply` inserts an outbox row of
kind `host_quota_warning`, dedupe key `quota-80-<tenant>-<period>`, payload
`{tenant_id, period_start}`; the outbox UNIQUE `dedupe_key` is the second guard. Sending is
described in `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

## Stale reservations: sweep_stale_reservations and quota_drift

Migrations `supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql` (issue #76)
and `supabase/migrations/20261216122917_sweeper_charges_ai_reply_only.sql` (issue #84).
The header comment of `20261216122917_sweeper_charges_ai_reply_only.sql` says a rerun can
re-reserve; that is wrong (see below). The comment sits outside the function body, so the applied
migration is left as is and this doc is the correction.

- `sweep_stale_reservations(older_than interval default '2 hours', max_rows integer default 500,
only_tenant uuid default null)` returns `(released, charged)`. It settles `usage_event` rows still
  `reserved` and untouched for `older_than` (cancelled run, run lost without `onFailure`, failed
  `release_reply`): `charged` only when the guest message has an assistant reply that is not marked
  `fallback` in `message_turn.turn_messages` (an AI reply). A limit, fallback or holding reply does
  not count, so such an event is `released` and `used - 1` on the event's own month. A rerun never
  gets there: `check()` skips a guest message that already has a reply (`already_answered`) before
  it reserves. Only a race, two runs of the same message both passing `check()` before either saves,
  can leave a reserved event whose message holds just a limit or fallback reply; the next sweep
  gives it back, never charges it. At most 500 rows per call, `for update skip locked` (a row in use
  is left for the next sweep), `older_than` must be positive (22023 otherwise). A run still in
  flight that saves later finds its event `released`, so it is charged nothing and its
  `release_reply` returns false: never a double give-back.
- `quota_drift(only_tenant uuid default null)` lists every tenant month whose `used` differs from
  its `reserved` plus `charged` events; empty means the invariant `used = reserved + charged`
  holds.
- Both are security invoker, service role only (D4 cross-tenant system job, D8). `only_tenant` is
  for tests; the hourly `reservation-sweeper` Inngest function (cron `15 * * * *`, see
  `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`) passes none.

## Agent flow

Steps of `guest-reply` (`apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`):

- `check`, then `reserve` (`reserve_reply`), before any model call.
- At the limit: `limit-reply` escalates with `LIMIT_QUESTION_TEXT`, saves `LIMIT_REPLY_TEXT`
  ("The host will reply to you personally.") and ends with `limit_reached`. No model or embedding
  call; nothing is charged because the event is already `released`.
- Otherwise: `load`, `model-call-<n>`, `tool-<n>-<i>`, `save-reply` (charged inside
  `save_assistant_reply`).
- `onFailure`: `save-fallback-reply` calls `release_reply` first, always, so a fallback is never
  charged.
- A rerun after `onFailure` released the event reserves again (see `reserve_reply` above); stale
  reservations are settled hourly by `reservation-sweeper`.
- Concurrency: 1 per `conversation_id`, 5 per `tenant_id` (`GUEST_REPLY_CONCURRENCY`).

Details: `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.

## llm_call recording rules

`apps/guest-communication-agent/src/tenant-agent/llm-calls.ts`:

- One row per paid call, written inside the step that made the call (`withLlmCallRecord`).
- `purpose` is `guest_reply` (model call), `embedding`, or `eval_judge` (online eval judge call, a
  platform cost that is never charged to the tenant: no `usage_event`, and `admin:usage` leaves it
  out of a tenant's calls, cost and margin through `PLATFORM_PURPOSES` in
  `apps/web/scripts/admin-usage-report.ts`).
- `status` is `ok` (with tokens and cost), `error` or `timeout` (`TimeoutError` or `AbortError`),
  with the error truncated to 1000 characters and no tokens or cost, except an empty reply: a
  model answer with no text and no tool calls throws `PaidCallError` (`reply-model.ts`), and its
  `error` row keeps the tokens and cost that were paid, then the step retries.
- Every paid call (`generateText` in `reply-model.ts`, `embed` in `embeddings.ts`) uses
  `maxRetries: 0`, so each HTTP attempt is its own Inngest attempt and its own `llm_call` row (no
  hidden SDK retries going unrecorded).
- A thrown step records its failed call and records again on retry (intended: each attempt is
  paid). A memoized step never runs again, so a replay writes no extra row.
- A failed insert is logged and swallowed (`recordLlmCallSafely`) and never fails the reply;
  otherwise the retry would pay for the model again.
- Search embeddings carry the run's conversation id. The kb embedding job (`embed-kb-entry.ts`,
  tenant token) records `conversation_id` null, and only when it actually embedded (not for
  `not_found` or `up_to_date`).

## Usage card

`/dashboard` shows one Usage card per tenant (`apps/web/src/app/dashboard/usage-card.tsx`). It
reads `plan` and `tenant_quota` as the user under RLS; with no quota row yet it shows 0 of the
plan's included replies. The level (`apps/web/src/lib/usage.ts`) is `none` (no included
replies), `ok`, `warning` (80 percent), `overage` (above included) or `limit` (at
`included + ceil(included * overage_percent / 100)`, the same limit as `reserve_reply`). The limit
uses the month's frozen `tenant_quota.overage_percent` (`usageInput` in
`apps/web/src/lib/usage.ts`); the plan's current value is used only when there is no quota row
yet. It never shows cost.

## admin:usage

`yarn workspace web admin:usage --month YYYY-MM` (`apps/web/scripts/admin-usage.ts`). Local only,
with the same guard as `admin-set-plan.ts`: the service role key comes from
`yarn supabase status -o env`, and a non-local URL is refused. Prints per tenant: plan, charged
replies, `llm_call` count, cost in USD and margin in USD. The plan price is a constant
(`PLAN_PRICE_USD` in `admin-usage-report.ts`); it stays the report's price now that Stripe
billing is built (see `apps/web/app_docs/host-billing.md`).

## Manual steps (local)

1. `yarn supabase start`.
2. Set a tenant to `pro` with `yarn workspace web admin:set-plan`.
3. Chat once as a guest and see the Usage card on `/dashboard`.
4. Reach the limit in the local Studio or `psql`:

   ```sql
   update public.tenant_quota set included = 2, used = 3
   where tenant_id = '<id>'
     and period_start = date_trunc('month', now() at time zone 'utc')::date;
   ```

   Send a guest message: the reply is "The host will reply to you personally." and a new question
   appears in the inbox.

5. Set `used = 7, included = 10, warned_at = null` the same way, chat once and see the warning
   email in the mail catcher at `http://localhost:54534`.
6. `yarn workspace web admin:usage --month <current YYYY-MM>`.

## Tests

- pgTAP: `supabase/tests/plan_limits.test.sql`, `supabase/tests/reserve_reply_concurrent.test.sql`,
  `supabase/tests/reserve_reply_rerun.test.sql`, `supabase/tests/reservation_sweeper.test.sql`,
  `supabase/tests/reservation_sweeper_ai_reply_only.test.sql` and the update to
  `supabase/tests/rls_enabled.test.sql`.
- Agent: the unit tests under `apps/guest-communication-agent/tests/tenant-agent/`
  (`llm-calls`, `guest-reply`, `search-tool`, `embed-kb-entry`, `agent-db`, `reply-model`,
  `reservation-sweeper`), `plan-limits.integration.test.ts` and
  `reservation-sweeper.integration.test.ts` (local stack only, its own tenant via `only_tenant`),
  and `tests/outbox/emails.unit.test.ts` for the overage text.
- Web: `apps/web/src/lib/usage.unit.test.ts` (including `usageInput`) and
  `apps/web/scripts/admin-usage.unit.test.ts`.

## Known limits

- Stripe billing (`pro` subscription) is built, see `apps/web/app_docs/host-billing.md`; top-up
  and plans beyond `pro` are still open.
