# Plan limits and cost tracking: plan, tenant_quota, usage_event, llm_call

**ADW ID:** aec11964
**Date:** 2026-12-16
**Specifications:**

- `specs/issue-59-adw-aec11964-sdlc_planner-cost-tracking-plan-limits.md`
- `specs/patch/patch-adw-aec11964-complete-step-18-docs.md`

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
  first reservation of the month. `included` is copied from the plan when the row is created, so a
  mid-month plan change applies from the next month. `used`, `warned_at`, `updated_at`. Written
  only by `reserve_reply` and `release_reply`.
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
  set `released` at once.
- `charge_reply(message_id)`: `reserved` to `charged`; true when this call charged it.
- `release_reply(message_id)`: `reserved` to `released` and `used - 1` on the event's own
  `period_start` month (a run that reserved on the last day of a month and fails on the 1st gives
  the reply back to the right month); false on a repeat or when nothing was reserved.
- `save_assistant_reply` now calls `charge_reply` in the same transaction as the reply insert. A
  limit or fallback reply finds its event `released` (or none) and charges nothing.
- `outbox_host_quota_email(tenant_id, period_start)`: the email context of the 80 percent notice
  (member emails, tenant name, `used`, `included`). Security definer, service role only.

## Why the reservation is race free

`reserve_reply` takes the quota row with `select ... for update`, then runs a conditional
`update ... where used < included + ceil(included * overage_percent / 100.0)`. Under read
committed a waiting transaction re-evaluates the WHERE on the latest committed row after the lock
is released, so two runs can never both take the last reply. Covered by
`supabase/tests/reserve_reply_concurrent.test.sql`.

## The 80 percent notice

Under the same lock, `warned_at` is set once, when `included > 0` and
`(used + 1) * 100 >= included * 80`. On that transition `reserve_reply` inserts an outbox row of
kind `host_quota_warning`, dedupe key `quota-80-<tenant>-<period>`, payload
`{tenant_id, period_start}`; the outbox UNIQUE `dedupe_key` is the second guard. Sending is
described in `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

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
- Concurrency: 1 per `conversation_id`, 5 per `tenant_id` (`GUEST_REPLY_CONCURRENCY`).

Details: `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.

## llm_call recording rules

`apps/guest-communication-agent/src/tenant-agent/llm-calls.ts`:

- One row per paid call, written inside the step that made the call (`withLlmCallRecord`).
- `purpose` is `guest_reply` (model call) or `embedding`.
- `status` is `ok` (with tokens and cost), `error` or `timeout` (`TimeoutError` or `AbortError`),
  with the error truncated to 1000 characters and no tokens or cost.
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
`included + ceil(included * overage_percent / 100)`, the same limit as `reserve_reply`). It never
shows cost.

## admin:usage

`yarn workspace web admin:usage --month YYYY-MM` (`apps/web/scripts/admin-usage.ts`). Local only,
with the same guard as `admin-set-plan.ts`: the service role key comes from
`yarn supabase status -o env`, and a non-local URL is refused. Prints per tenant: plan, charged
replies, `llm_call` count, cost in USD and margin in USD. The plan price is a constant
(`PLAN_PRICE_USD` in `admin-usage-report.ts`) until Stripe comes with M2.4.

## Manual steps (local)

1. `yarn supabase start`.
2. Set a tenant to `pro` with `yarn workspace web admin:set-plan`.
3. Chat once as a guest and see the Usage card on `/dashboard`.
4. Reach the limit in the local Studio or `psql`:
   `update public.tenant_quota set included = 2, used = 3 where tenant_id = '<id>' and period_start = date_trunc('month', now() at time zone 'utc')::date;`
   Send a guest message: the reply is "The host will reply to you personally." and a new question
   appears in the inbox.
5. Set `used = 7, included = 10, warned_at = null` the same way, chat once and see the warning
   email in the mail catcher at `http://localhost:54534`.
6. `yarn workspace web admin:usage --month <current YYYY-MM>`.

## Tests

- pgTAP: `supabase/tests/plan_limits.test.sql`, `supabase/tests/reserve_reply_concurrent.test.sql`
  and the update to `supabase/tests/rls_enabled.test.sql`.
- Agent: the unit tests under `apps/guest-communication-agent/tests/tenant-agent/`
  (`llm-calls`, `guest-reply`, `search-tool`, `embed-kb-entry`, `agent-db`) and
  `plan-limits.integration.test.ts` (local stack only).
- Web: `apps/web/src/lib/usage.unit.test.ts` and `apps/web/scripts/admin-usage.unit.test.ts`.

## Known limits

- A reservation whose run vanishes without `onFailure` stays `reserved` (counted, never charged).
- Stripe, plan prices and top-up are M2.4.
