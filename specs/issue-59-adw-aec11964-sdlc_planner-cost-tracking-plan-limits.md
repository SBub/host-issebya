# Feature: M2.3 Cost tracking and plan limits (llm_call, usage_event, atomic quota)

## Metadata

issue_number: `59`
adw_id: `aec11964`
issue_json: `{"number":59,"title":"M2.3 Cost tracking and plan limits: llm_call, usage_event, atomic quota", "body": "see GitHub issue #59 (Goal M2.3; Scope 1 Plans, 2 tenant_quota, 3 usage_event, 4 reserve/charge/release, 5 agent flow, 6 llm_call, 7 dashboard; Decisions taken; Acceptance)"}`

## Feature Description

Third slice of M2 (`docs/design/multi-tenant.md` D8, "Plan limits" and "Cost vs billing"). Costs become known per tenant and a tenant's monthly plan limit is enforced without races:

- A small `plan` table holds the allowance per plan in one place (`free` = 0 replies, `pro` = 500 replies, `overage_percent` = 10), seeded by the migration.
- `tenant_quota` keeps one counter per tenant per calendar month (UTC), created on demand.
- `usage_event` records what the tenant is **charged**: one billable reply per guest message (UNIQUE `message_id`), with status `reserved`, `charged` or `released`.
- `llm_call` records what we **pay**: one row per model call and per embedding call, including failed ones and retries, with tokens and the OpenRouter `cost_usd`.
- Before the first model call the guest-reply run reserves one reply atomically (`reserve_reply`). At the limit no model is called: the guest gets "The host will reply to you personally." and the host gets an `unanswered_question`. A successful reply is saved and charged in one transaction; a run that finally fails releases its reservation. At 80 percent of the allowance an email (`host_quota_warning`) is queued once through the M2.2 outbox.
- Per-tenant fairness: an Inngest concurrency limit keyed on `event.data.tenant_id` (5) next to the per-conversation limit.
- Hosts see a "Usage" card on `/dashboard`; the operator gets `yarn workspace web admin:usage --month YYYY-MM` (charged replies, `llm_call` count, cost, margin per tenant).

## User Story

As a host on the pro plan
I want my monthly AI reply allowance to be counted exactly once per guest message and shown on my dashboard, with a warning at 80 percent and a polite hand-off to me at the limit
So that I know what I use, I am never overcharged by retries, and my guests are never left in silence

As the operator
I want every model and embedding call recorded with its cost per tenant
So that I know the margin per tenant before plan prices and Stripe arrive in M2.4

## Problem Statement

Today the tenant agent calls the model for every guest message with no limit, no record of what each call cost and no record of what the tenant should be charged. Two replies finishing at once could both take "the last" reply of an allowance if the count were read and then written (lost update). One busy tenant can also occupy all model capacity, slowing every other tenant. Without a per-call cost table the margin per tenant is unknown.

## Solution Statement

- **Database (one new migration)**: `plan`, `tenant_quota`, `usage_event`, `llm_call`; three SECURITY DEFINER functions `reserve_reply`, `charge_reply`, `release_reply` that verify the per-conversation agent token claims themselves (the tables grant no write privilege to `authenticated`); `save_assistant_reply` replaced (`create or replace`, a new migration, the applied one is untouched) so it calls `charge_reply` in its own transaction right after inserting the reply; the outbox `kind` CHECK widened with `host_quota_warning` plus a service-role email context function `outbox_host_quota_email`.
- **Atomic reservation**: the row lock of the conditional `UPDATE tenant_quota SET used = used + 1 WHERE ... AND used < included + ceil(included * overage_percent / 100.0)` serialises concurrent reservations; under read committed the second one re-evaluates the WHERE and gets zero rows. The 80 percent warning is a compare-and-set on `warned_at` under the same row lock, plus the outbox UNIQUE `dedupe_key` `quota-80-<tenant>-<period>` as the second guard.
- **Agent**: new `reserve` step between `check` and the first model call; a `limit-reply` step for `limit_reached`; `release_reply` at the start of the onFailure step; an `llm_call` row written inside every model-call and embedding step (after the call, and in a catch before rethrowing); OpenRouter usage accounting requested in the existing fetch override so `cost_usd` comes back.
- **Web**: a Usage card from RLS-checked reads of `tenant_quota` and `plan`; a local-only service-role admin script `admin:usage`.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repository rules (yarn only, conventional commits, four-file doc convention, keep `.adw/project.md` in step).
- `.adw/project.md` - Protected section names `scripts/admin-set-plan.ts` as the single service-role exception in `apps/web`; it must name `scripts/admin-usage.ts` too.
- `docs/conditional-docs.md` - index; matched entries listed below; a new entry is appended for the feature doc.
- `docs/design/multi-tenant.md` - D8 (plan limits, cost vs billing, fairness), D3 (idempotency), D4 (agent token), D6 (outbox), D2/UNIQUE table, testing plan.
- `supabase/app_docs/tenant-core-schema.md` - adding a tenant table, RLS, `tenant_id` immutability trigger, pgTAP isolation helpers, `tenant.plan` written only by the service role.
- `supabase/app_docs/guest-conversation-agent-rls.md` - agent token claims (`private.agent_tenant_id()`, `private.agent_conversation_id()`), `save_assistant_reply`, `tests.authenticate_as_agent`, tenant token.
- `supabase/app_docs/unanswered-question-inbox.md` - `record_unanswered_question` (used on `limit_reached`).
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - outbox table, `kind` CHECK, dedupe_key, worker, adding a new email kind, `claim_outbox` test scope (`only_tenant`, `as_of`).
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - guest-reply steps, `save_assistant_reply`, fallback reply.
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` - embedding job, tenant token, search tool.
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` - `AgentStore.escalate`, `fixture-tenant.ts` for agent integration tests.
- `apps/web/app_docs/login.md` - `admin:set-plan` and its service-role exception (pattern for `admin:usage`).
- `apps/web/app_docs/integration-test-fixture.md` - fixture tenants, never seed rows.
- `apps/guest-communication-agent/AGENTS.md`, `apps/guest-communication-agent/ENGINEERING.md` - `steppedSpan` rule, named functions inside spans, comment rules, tool tiers.
- `apps/web/AGENTS.md` - anon key only in `src/`, `failOnDbError`, `@/` imports, no tenant filter where RLS decides, service-role exception list.
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql` - current `save_assistant_reply` (to be replaced in a new migration), agent claim helpers.
- `supabase/migrations/20261215154834_unanswered_question_inbox.sql` - `record_unanswered_question`, member select policy shape.
- `supabase/migrations/20261215164115_outbox_notifications.sql` - outbox table and its `kind` CHECK, security-definer trigger pattern, email context function pattern.
- `supabase/migrations/20261210174336_tenant_core_invariants.sql` - `private.prevent_tenant_id_change()`, `tenant.plan` column privileges.
- `supabase/migrations/20261210140108_tenant_core_rls.sql` - `private.member_tenant_ids()`.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as`, `tests.authenticate_as_agent` (one and two arguments), `tests.clear_authentication`.
- `supabase/tests/outbox_claim_concurrent.test.sql` - dblink two-session pattern (committed fixture through a `setup` session, cleanup at start and end).
- `supabase/tests/rls_enabled.test.sql` - catalog checks; add `has_table` for the four new tables.
- `supabase/tests/save_assistant_reply.test.sql` - existing behaviour that must keep passing after the replacement.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - the run, onFailure, Inngest config.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `AgentStore` (add `reserveReply`, `releaseReply`, `recordLlmCall`).
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - `GeneratedReply` gains `costUsd`.
- `apps/guest-communication-agent/src/tenant-agent/embeddings.ts` - `embedText` returns usage and cost too.
- `apps/guest-communication-agent/src/tenant-agent/search-tool.ts` - query embedding inside the search step; records an `llm_call`.
- `apps/guest-communication-agent/src/tenant-agent/embed-kb-entry.ts`, `kb-db.ts` - kb embedding with the tenant token; records an `llm_call`.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - fixed reply texts (`FALLBACK_REPLY_TEXT`, `HOLDING_REPLY_TEXT`); add `LIMIT_REPLY_TEXT`.
- `apps/guest-communication-agent/src/lib/openrouter.ts` - fetch override that injects request body fields; add OpenRouter usage accounting.
- `apps/guest-communication-agent/src/outbox/emails.ts`, `process-outbox.ts`, `outbox-db.ts`, `outbox-worker.ts` - new email kind.
- `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts`, `guest-reply.unit.test.ts`, `memoizing-step.ts`, `fixture-tenant.ts`, `local-stack.ts`, `escalate.integration.test.ts` - test harness to extend.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`, `process-outbox.unit.test.ts` - extend for the new kind.
- `apps/web/src/app/dashboard/page.tsx` - add the Usage card.
- `apps/web/src/lib/profiles.ts` - `loadMemberTenants` (id, name, plan).
- `apps/web/scripts/admin-set-plan.ts`, `admin-set-plan-args.ts`, `local-supabase-env.ts` - pattern for the new admin script (KNOWN_PLANS, local-only guard).
- `apps/web/package.json` - add the `admin:usage` script.
- `knip.json` - `scripts/**/*.ts` and tests are entries already; new exports must be used.

### New Files

- `supabase/migrations/<timestamp>_plan_limits_cost_tracking.sql` - created with `yarn supabase migration new plan_limits_cost_tracking`.
- `supabase/tests/plan_limits.test.sql` - pgTAP: schema, UNIQUEs, CHECKs, reserve/charge/release semantics, 80 percent notice, isolation and write refusals.
- `supabase/tests/reserve_reply_concurrent.test.sql` - pgTAP with dblink: two concurrent reservations at `limit - 1`, and two concurrent reservations crossing 80 percent.
- `apps/guest-communication-agent/src/tenant-agent/llm-calls.ts` - `LlmCallRecord` type, `llmCallStatus(error)`, `insertLlmCall(client, record)`, `recordSafely(...)`.
- `apps/guest-communication-agent/tests/tenant-agent/llm-calls.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/plan-limits.integration.test.ts` - against local Supabase with a fixture tenant.
- `apps/guest-communication-agent/tests/lib/openrouter.unit.test.ts` (or extend an existing test of `openrouter.ts` if one exists) - cost parsing and body injection.
- `apps/web/src/lib/usage.ts` and `apps/web/src/lib/usage.unit.test.ts` - period start (UTC), usage state and wording.
- `apps/web/src/app/dashboard/usage-card.tsx` - the card (server component).
- `apps/web/scripts/admin-usage-args.ts`, `apps/web/scripts/admin-usage-report.ts`, `apps/web/scripts/admin-usage.ts`, `apps/web/scripts/admin-usage.unit.test.ts`.
- `supabase/app_docs/plan-limits-cost-tracking.md` - feature doc with the manual steps.

## Implementation Plan

### Phase 1: Foundation

One new migration adds the four tables, the functions, the `save_assistant_reply` replacement and the outbox kind, with pgTAP tests (including the dblink concurrency tests) proving every acceptance point at the database layer before any TypeScript changes.

### Phase 2: Core Implementation

The agent: `AgentStore` gains `reserveReply`, `releaseReply`, `recordLlmCall`; `runGuestReply` gains the `reserve` and `limit-reply` steps; onFailure releases; every model and embedding call writes an `llm_call` row; OpenRouter cost is requested and parsed; the outbox worker renders `host_quota_warning`; Inngest gains the per-tenant concurrency limit.

### Phase 3: Integration

Web: Usage card on `/dashboard`, `admin:usage` script. Docs: feature doc with manual steps, updates to the guest-reply and outbox docs, conditional-docs entry, `apps/web/AGENTS.md` and `.adw/project.md` service-role exception list.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing anything

- Read `apps/guest-communication-agent/AGENTS.md`, `apps/guest-communication-agent/ENGINEERING.md`, `apps/web/AGENTS.md` and every doc listed in Relevant Files from `docs/conditional-docs.md`.
- Confirm on the database: the outbox `kind` CHECK constraint name (`\d public.outbox` after `yarn supabase db reset`, expected `outbox_kind_check`), and whether `public.message` has a `(tenant_id, id)` UNIQUE (if not, reference `public.message (id)` and check the tenant inside the functions).

### 2. Create the migration

- `yarn supabase migration new plan_limits_cost_tracking`. Never edit an earlier migration. Header comment in the style of the existing ones (numbered sections, issue #59, D8). No em-dashes.
- **2.1 `public.plan`**: `name text primary key`, `included_replies integer not null check (included_replies >= 0)`, `overage_percent integer not null default 10 check (overage_percent between 0 and 100)`, `price_cents`: NOT added (prices are M2.4). Seed `('free', 0, 10)`, `('pro', 500, 10)`. Enable RLS; policy `plan_select_authenticated for select to authenticated using (true)`; `revoke all on public.plan from anon, authenticated; grant select on public.plan to authenticated`. Add `alter table public.tenant add constraint tenant_plan_fkey foreign key (plan) references public.plan (name)` (seed.sql and fixtures only use `free`/`pro`; `apps/web/scripts/admin-set-plan-args.ts` `KNOWN_PLANS` stays the list). Comment the table.
- **2.2 `private.current_period_start()`**: `select (date_trunc('month', now() at time zone 'utc'))::date`, stable, `set search_path = ''`, revoke from public.
- **2.3 `public.tenant_quota`**: `tenant_id uuid not null references public.tenant (id) on delete cascade`, `period_start date not null check (extract(day from period_start) = 1)`, `included integer not null check (included >= 0)`, `used integer not null default 0`, `warned_at timestamptz null`, `updated_at timestamptz not null default now()`, `constraint tenant_quota_tenant_id_period_start_key unique (tenant_id, period_start)`, `constraint tenant_quota_used_check check (used >= 0)`. Trigger `tenant_quota_tenant_id_immutable` (`private.prevent_tenant_id_change()`, required by `rls_enabled.test.sql`). RLS on; policy `tenant_quota_select_member for select to authenticated using (tenant_id in (select private.member_tenant_ids()))` (or the `tenant_member` subquery shape used by `unanswered_question_select_member`, whichever the tenant-core doc names as the convention). `revoke all ... from anon, authenticated; grant select ... to authenticated`.
- **2.4 `public.usage_event`**: `id uuid pk default gen_random_uuid()`, `tenant_id` (FK tenant, cascade), `conversation_id uuid not null`, FK `(tenant_id, conversation_id) references public.conversation (tenant_id, id) on delete cascade`, `message_id uuid not null references public.message (id) on delete cascade`, `period_start date not null`, `status text not null default 'reserved' check (status in ('reserved','charged','released'))`, `created_at`, `updated_at`, `constraint usage_event_message_id_key unique (message_id)`. Index `(tenant_id, period_start)`. Immutability trigger `usage_event_tenant_id_immutable`. RLS on, member select policy, `revoke all from anon, authenticated; grant select to authenticated`.
- **2.5 `public.llm_call`**: `id uuid pk`, `tenant_id` (FK tenant, cascade), `conversation_id uuid null` with FK `(tenant_id, conversation_id) references public.conversation (tenant_id, id) on delete set null (conversation_id)` (cost rows outlive a deleted chat), `run_id text not null check (char_length(run_id) between 1 and 200)`, `purpose text not null check (purpose in ('guest_reply','embedding'))`, `check (purpose <> 'guest_reply' or conversation_id is not null)` is NOT added (set null on delete would violate it), `model text not null`, `input_tokens integer null check (input_tokens >= 0)`, `output_tokens integer null check (output_tokens >= 0)`, `cost_usd numeric(14,8) null check (cost_usd >= 0)`, `status text not null check (status in ('ok','error','timeout'))`, `error text null check (char_length(error) <= 1000)`, `check ((status = 'ok') = (error is null))`, `started_at timestamptz not null`, `finished_at timestamptz not null`, `check (finished_at >= started_at)`. No UNIQUE (retries are the point). Index `llm_call_tenant_id_started_at_idx (tenant_id, started_at)`. Immutability trigger. RLS on:
  - `llm_call_select_member` for select to authenticated: member tenants.
  - `llm_call_insert_agent` for insert to authenticated with check `tenant_id = (select private.agent_tenant_id()) and (conversation_id is null or conversation_id = (select private.agent_conversation_id()))`. With the tenant token `agent_conversation_id()` is null, so only `conversation_id is null` passes; with the conversation token only its own conversation or null.
  - `revoke all from anon, authenticated; grant select, insert on public.llm_call to authenticated`. No update or delete for anyone but the service role. The agent inserts without `returning` (supabase-js `insert` without `.select()`), so it needs no select policy.
- **2.6 `public.reserve_reply(message_id uuid) returns jsonb`** (`{"status": "reserved"|"limit_reached", "used": int, "included": int}`): `language plpgsql security definer set search_path = ''`, `#variable_conflict use_column`.
  1. Require `private.agent_tenant_id()` and `private.agent_conversation_id()` non-null, else raise 42501 `reserve_reply requires an agent token`.
  2. Read the message as definer and verify explicitly (RLS does not apply): `role = 'guest'`, `tenant_id = agent_tenant_id()`, `conversation_id = agent_conversation_id()`; else raise 42501 `message not found` (same error whether missing or foreign, no existence leak).
  3. `v_period := private.current_period_start()`. `insert into public.usage_event (tenant_id, conversation_id, message_id, period_start) values (...) on conflict on constraint usage_event_message_id_key do nothing returning id into v_event_id`. If `v_event_id is null` (a retried step): read the existing row's status and the quota row; return `{"status": "reserved"}` for `reserved`/`charged`, `{"status": "limit_reached"}` for `released`, with the current `used`/`included` (0/0 when no quota row). The counter is untouched.
  4. Upsert the quota row: `insert into public.tenant_quota (tenant_id, period_start, included) select t.id, v_period, p.included_replies from public.tenant t join public.plan p on p.name = t.plan where t.id = v_tenant on conflict on constraint tenant_quota_tenant_id_period_start_key do nothing`. The `included` of a month is fixed when its row is created (a mid-month plan change applies next month; M2.4 revisits).
  5. Lock and read: `select q.warned_at into v_prev_warned from public.tenant_quota q where ... for update`. Read `v_overage` from the tenant's plan.
  6. `update public.tenant_quota q set used = q.used + 1, warned_at = coalesce(q.warned_at, case when q.included > 0 and (q.used + 1) * 100 >= q.included * 80 then now() end), updated_at = now() where q.tenant_id = v_tenant and q.period_start = v_period and q.used < q.included + ceil(q.included * v_overage / 100.0) returning q.used, q.included, q.warned_at into ...`.
  7. Not found: `update public.usage_event set status = 'released', updated_at = now() where id = v_event_id`; return `limit_reached` with the current `used`/`included`.
  8. If `v_prev_warned is null and v_new_warned is not null`: `insert into public.outbox (tenant_id, kind, payload, dedupe_key) values (v_tenant, 'host_quota_warning', jsonb_build_object('tenant_id', v_tenant, 'period_start', v_period), 'quota-80-' || v_tenant || '-' || v_period) on conflict on constraint outbox_dedupe_key_key do nothing`.
  9. Return `reserved` with `used` and `included`.
  - Comment the function (issue #59, D8): why definer, why the row lock makes the conditional UPDATE race free (read committed re-evaluates the WHERE after the lock wait). `revoke all from public, anon; grant execute to authenticated`.
- **2.7 `public.charge_reply(message_id uuid) returns boolean`** (true when this call charged): definer, same agent token and message checks as 2.6 step 1-2, then `update public.usage_event set status = 'charged', updated_at = now() where message_id = ... and status = 'reserved'`; return `found`. Grants as 2.6.
- **2.8 `public.release_reply(message_id uuid) returns boolean`** (true when this call released): definer, same checks; `update public.usage_event set status = 'released', updated_at = now() where message_id = ... and status = 'reserved' returning tenant_id, period_start`; when a row was updated, `update public.tenant_quota set used = used - 1, updated_at = now() where tenant_id = ... and period_start = ... and used > 0` (the event's own `period_start`, not the current month, so a run crossing midnight on the 1st releases the right month). Safe to call twice: the second finds no `reserved` row. Grants as 2.6.
- **2.9 Replace `public.save_assistant_reply`** with `create or replace` (same signature, same body) adding, inside the `if v_row.id is not null then` branch after the `message_turn` insert, `perform public.charge_reply(v_target.id);`. Effects: a reply saved after a successful reservation is charged in the same transaction; the limit reply (event already `released`) and the fallback reply (released first in onFailure) are not charged; a run with no event (before this feature, or a chat-off fallback) charges nothing. Update the function comment.
- **2.10 Outbox kind**: `alter table public.outbox drop constraint outbox_kind_check, add constraint outbox_kind_check check (kind in ('host_new_question','guest_host_answer','host_quota_warning'))` (use the name confirmed in step 1).
- **2.11 `public.outbox_host_quota_email(tenant_id uuid, period_start date)`** returns `(recipients text[], tenant_name text, used integer, included integer)`: security definer (auth.users), stable, owners' and staff emails exactly like `outbox_host_question_email`, no row when the tenant or quota row is gone. `revoke all from public, anon, authenticated; grant execute to service_role`.

### 3. pgTAP: `supabase/tests/plan_limits.test.sql`

- `begin; select plan(N); select tests.seed_two_tenants();` As postgres: set tenant A and B to `pro`; insert extra guest messages in conversation A (fixed ids in a new range, for example `...0005-0000000001a1` to `...a9`) so each reservation has its own message. Never touch `supabase/seed.sql` or the seed helper (other tests list exact table sets with `tests.tables_with_rows_of_tenant`).
- Schema: `has_table` for the four tables; `col_is_unique`/constraint checks for `tenant_quota (tenant_id, period_start)` and `usage_event (message_id)`; `throws_ok` 23505 on a duplicate quota row and on a duplicate usage_event message; `throws_ok` 23514 on `used = -1`; `plan` rows `free` 0 and `pro` 500 with overage 10.
- Reserve: as `tests.authenticate_as_agent(A, conversation A)`: reserve message 1 returns `reserved`, `used = 1`, `included = 500`; reserve message 1 again returns `reserved` and `used` still 1 (one usage_event row).
- Limit: as postgres set A's quota row `included = 2` (limit 2 + ceil(0.2) = 3) and `used = 3`; reserve message 2 returns `limit_reached`, its usage_event is `released`, `used` stays 3; reserving message 2 again returns `limit_reached`.
- Release: set `used = 1`, reserve message 3 (`used = 2`), `release_reply` message 3 returns true and `used = 1`; a second `release_reply` returns false and `used` stays 1; release of an unknown or foreign message raises 42501.
- Charge: `charge_reply` on a `released` event returns false and the status stays `released`; on a `reserved` event returns true then false on repeat. `save_assistant_reply` for a freshly reserved message leaves its event `charged`; `save_assistant_reply` after `release_reply` leaves it `released`.
- 80 percent, sequential: set `included = 10`, `used = 7`, `warned_at = null`; reserve (used 8) sets `warned_at` and queues exactly one outbox row with dedupe_key `quota-80-<A>-<period>` and kind `host_quota_warning`; the next reservation (used 9) queues no second row and leaves `warned_at` unchanged.
- Callers: a logged-in member (`tests.authenticate_as(owner A)`) calling `reserve_reply` raises 42501; the agent of conversation A reserving tenant B's guest message raises 42501; anon has no execute (`throws_ok` 42501).
- Isolation: owner B sees no row of A in `tenant_quota`, `usage_event`, `llm_call` (insert an A `llm_call` row as postgres first) and owner A / staff A see their own; the stranger sees none.
- Direct writes refused: as owner A and as the agent token, `insert`/`update`/`delete` on `tenant_quota` and `usage_event` raise 42501 (no privilege); `update`/`delete` on `llm_call` raise 42501.
- `llm_call` inserts: agent of conversation A inserts its own row (conversation A, and conversation null) ok; with `tenant_id = B` raises 42501; with conversation B raises 42501; tenant token `tests.authenticate_as_agent(A)` inserts with conversation null ok and with conversation A raises 42501.
- `outbox_host_quota_email` is service role only (authenticated raises 42501), and returns A's member emails, tenant name, used and included as service_role.
- `select * from finish(); rollback;`

### 4. pgTAP: `supabase/tests/reserve_reply_concurrent.test.sql`

- Model on `outbox_claim_concurrent.test.sql`: `create extension if not exists dblink with schema extensions`; connect `setup` with the same local-only connection string; delete then commit a fixture with its own fixed ids (tenant `...0000000000c3` on `pro`, a guest auth user via `tests.create_user`, guest, property, unit, conversation, four guest messages, and a `tenant_quota` row for `private.current_period_start()`), so a second session can see it.
- Case 1 (limit): quota `included = 2`, `used = 2` (limit 3, so `used = limit - 1`). Session `holder`: `begin`, `select tests.authenticate_as_agent(c3, conv)`, `reserve_reply(msg1)` (holds the row lock). Session `claimer`: `begin`, authenticate, `dblink_send_query` of `reserve_reply(msg2)` (blocks on the lock). `holder` commits; `dblink_get_result` on `claimer`, commit. Assert: one result `reserved`, one `limit_reached`; `used = 3`; msg1 event `reserved`, msg2 event `released`.
- Case 2 (80 percent once): reset via `setup` to `included = 10`, `used = 7`, `warned_at = null`; same holder/claimer overlap with msg3 and msg4 (used goes 8 then 9). Assert exactly one outbox row with dedupe_key `quota-80-<c3>-<period>` and `warned_at` set.
- Cleanup at the start and the end: `delete from public.tenant where id = c3` and delete the fixture auth user, through `setup`; disconnect every session. A running local outbox worker may claim the queued warning row; the assertions count rows by dedupe_key, not by status, so they hold either way.

### 5. Update `supabase/tests/rls_enabled.test.sql`

- Add `has_table` for `plan`, `tenant_quota`, `usage_event`, `llm_call` and bump `plan(15)` to `plan(19)`. The catalog checks (RLS on, no anon policy, immutability trigger on every `tenant_id` table) then cover the new tables.

### 6. Run the database tests

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix until green; `save_assistant_reply.test.sql` and every existing test must still pass.

### 7. OpenRouter cost accounting (`apps/guest-communication-agent/src/lib/openrouter.ts`)

- In the existing body-injection fetch override also set `body.usage = { ...(body.usage ?? {}), include: true }` (OpenRouter usage accounting; the response's `usage.cost` is the cost in USD). Keep the StreamLake exclusion untouched.
- Export a pure `openRouterCostUsd(body: unknown): number | null` reading `body.usage.cost` when it is a finite number >= 0, else null.
- Unit test both (body injection keeps `provider.ignore` and adds `usage.include`; cost parsing of present, missing, negative and non-numeric values).

### 8. `src/tenant-agent/llm-calls.ts`

- `export type LlmPurpose = "guest_reply" | "embedding"`; `export interface LlmCallRecord { conversationId: string | null; runId: string; purpose; model; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; status: "ok" | "error" | "timeout"; error: string | null; startedAt: string; finishedAt: string }`.
- `llmCallStatus(error: unknown): "error" | "timeout"`: `timeout` for an error named `TimeoutError` or `AbortError`, else `error`. `llmCallError(error)`: message truncated to 1000 characters.
- `insertLlmCall(client, tenantId, record)`: `client.from("llm_call").insert({...})` with no `.select()`; throws through `failOn`.
- `recordLlmCallSafely(record: () => Promise<void>)`: awaits and catches, logging `[tenant-agent] recording llm_call failed: <message>` with `console.error`; never throws. Landmine comment, once, here: a failed cost insert must not fail the step, or the retry calls (and pays for) the model again.

### 9. Model and embedding results carry usage and cost

- `reply-model.ts`: `GeneratedReply` gains `costUsd: number | null`, read with `openRouterCostUsd(result.response.body)` (check the `ai` v6 `generateText` result type for `response.body`; null when absent). Export the model id used (`REPLY_MODEL = MODEL`) so a failed call can be recorded with it.
- `embeddings.ts`: `embedText` returns `{ embedding: number[]; model: string; inputTokens: number | null; costUsd: number | null }` (`usage.tokens` and `openRouterCostUsd(response?.body)` of `embed`). Export `EMBEDDING_MODEL`. Update `embed-kb-entry.ts`, `search-tool.ts`, `guest-reply.ts` deps types and their unit tests.

### 10. Agent store (`agent-db.ts`) and kb store (`kb-db.ts`)

- `export type ReserveResult = { status: "reserved" | "limit_reached"; used: number; included: number }`.
- `AgentStore.reserveReply(messageId)`: `rpc("reserve_reply", { message_id })`, validated shape, `failOn`.
- `AgentStore.releaseReply(messageId)`: `rpc("release_reply", { message_id })`, returns the boolean.
- `AgentStore.recordLlmCall(record)`: `insertLlmCall(client(), ids.tenantId, record)`.
- `KbStore.recordLlmCall(record)`: same with the tenant token (`conversationId` must be null).
- Unit tests in `agent-db.unit.test.ts` / `kb-db.unit.test.ts` for the rpc names, args and mapping; extend `fake-agent-db.ts`: `insert` on the chain (record the row as `query.patch`), `rpc:reserve_reply` from `state.reserve` (default `reserved`), `rpc:release_reply`, table `llm_call` (push into `state.llmCalls`), and record the order of rpc calls in `state.calls`.

### 11. Guest-reply flow (`guest-reply.ts`, `prompt.ts`)

- `prompt.ts`: `export const LIMIT_REPLY_TEXT = "The host will reply to you personally."` and `LIMIT_QUESTION_TEXT` (for example "The monthly AI reply limit is reached, so the assistant did not answer this message. Please reply to the guest personally."), never the guest's text (the outbox email carries the question text).
- `GuestReplyParams` gains `runId: string` (from the Inngest handler context `runId`, also in onFailure).
- After `check`, a `steppedSpan` step `reserve` (`tenant_agent.reserve`, named function `reserveReply`) calling `deps.store.reserveReply(data.message_id)`; add span attributes `gca.quota_used`/`gca.quota_included`.
- `limit_reached`: a step `limit-reply` (`tenant_agent.limit_reply`): `deps.store.escalate(message_id, LIMIT_QUESTION_TEXT)` then `deps.store.saveReply(message_id, LIMIT_REPLY_TEXT, { messages: [], model: null, tokens null, started_at null, finished_at: now, fallback: true })` (the event is already `released`, so `save_assistant_reply` charges nothing). Both calls are idempotent (UNIQUE message_id, partial UNIQUE reply). Return `{ status: "limit_reached", replyId }`; extend `GuestReplyResult`. No `load`, no model, no embedding.
- Model-call step: inside `callModel`, take `startedAt = deps.now()`, call `deps.generateReply`; on success `await recordLlmCallSafely(() => deps.store.recordLlmCall({ purpose: "guest_reply", conversationId, runId, model: reply.model, tokens, costUsd: reply.costUsd, status: "ok", error: null, startedAt: reply.startedAt, finishedAt: reply.finishedAt }))`; in a `catch` record `status: llmCallStatus(error)`, `error: llmCallError(error)`, `model: REPLY_MODEL`, null tokens and cost, then rethrow. A memoized step never runs again, so a retry of a later step does not duplicate rows; a thrown step does run again and records again (intended: each paid call is a row).
- `search-tool.ts`: same pattern around `deps.embedText` inside the existing search step, `purpose: "embedding"`, the run's conversation id (the conversation token's policy allows it), `runId` passed in `RunSearchParams`.
- `handleGuestReplyFailure`: at the start of the `save-fallback-reply` step, before `check`, `await deps.store.releaseReply(data.message_id)` (always: a run that failed after reserving and then sees `newer_message` must still give the reply back). Fallback save afterwards is then never charged.
- Inngest config: `concurrency: [{ limit: 1, key: "event.data.conversation_id" }, { limit: 5, key: "event.data.tenant_id" }]`, exported as `GUEST_REPLY_CONCURRENCY` so a unit test can assert it. Keep the existing comment, add one line for the tenant key (D8 fairness).
- `buildDeps` unchanged apart from types; pass `runId` from the handler and onFailure contexts.

### 12. Embedding job (`embed-kb-entry.ts`)

- `EmbedKbEntryParams` gains `runId`. In `embedEntry`, wrap `deps.embedText` with the success record and the catch record through `store.recordLlmCall` (tenant token, `conversationId: null`, `purpose: "embedding"`). Only record when an embedding call was actually made (not for `not_found`/`up_to_date`).

### 13. Agent unit tests (`tests/tenant-agent/*.unit.test.ts`)

- `guest-reply.unit.test.ts` (mocked model):
  - reserve runs before the model: `rpc:reserve_reply` is recorded before the first `generateReply` call, and the step ids are `check`, `reserve`, `load`, `model-call-0`, `save-reply` in order.
  - `limit_reached`: `generateReply` and `embedText` are never called; `record_unanswered_question` is called with `LIMIT_QUESTION_TEXT`; `save_assistant_reply` gets `LIMIT_REPLY_TEXT`; result `{ status: "limit_reached" }`; no `llm_call` row.
  - a replayed run (memoizing step) calls `reserve_reply` once.
  - failed run releases: `handleGuestReplyFailure` calls `rpc:release_reply` before `rpc:save_assistant_reply`, also when `check` skips with `newer_message`.
  - one `llm_call` per model call including a failed one: `generateReply` rejects once then resolves; after the retried step two `llm_call` rows exist, one `error` with the message and one `ok` with tokens and cost; a tool round with a search adds an `embedding` row.
  - an `llm_call` insert error does not fail the step (the reply is still saved).
  - `GUEST_REPLY_CONCURRENCY` contains the conversation key with limit 1 and the tenant key with limit 5.
- `embed-kb-entry.unit.test.ts`: one `embedding` row with null conversation on success; one `error` row and a rethrow on failure; none for `up_to_date`.
- `search-tool.unit.test.ts`: records an `embedding` row with the conversation id.
- `llm-calls.unit.test.ts`: status mapping, truncation, `recordLlmCallSafely` swallows.

### 14. Outbox email `host_quota_warning`

- `outbox-db.ts`: `OutboxKind` gains `host_quota_warning`; `hostQuotaEmailContext(tenantId, periodStart)` via `rpc("outbox_host_quota_email", ...)` (service role, like the other two).
- `emails.ts`: `HostQuotaContext { recipients; tenantName; used; included }` and `hostQuotaWarningEmail(ctx, webAppUrl)`: subject `<tenant> has used 80 percent of its AI replies this month`, body with `used of included`, the note that a 10 percent overage keeps conversations going and that at the limit the assistant asks guests to wait for a personal reply, link `<web>/dashboard`. No guest data.
- `process-outbox.ts`: `OutboxDeps.quotaContext`; `planHostQuotaWarning` (fail without `tenant_id`/`period_start` in the payload, skip `quota_gone` when no row, skip `no_recipients`); `planFor` case. Wire the dep in `outbox-worker.ts`.
- Unit tests in `emails.unit.test.ts` and `process-outbox.unit.test.ts`.

### 15. Agent integration test `tests/tenant-agent/plan-limits.integration.test.ts`

- Skips like the others when the local stack is not running or does not publish the signing key `kid` (`local-stack.ts`). Creates its own tenant with `fixture-tenant.ts` (on `pro`), a guest and conversation on the fixture unit, and guest messages; deletes everything in `afterAll` and asserts no leftovers (extend `FixtureLeftovers` with `tenant_quota`, `usage_event`, `llm_call`; tenant deletion cascades them). Never reads or changes seed rows.
- Through the real `createAgentStore` with a minted conversation token: `reserveReply` then `saveReply` leaves the event `charged` and `used = 1`; with the fixture tenant's quota set low through the service role client (`included = 0` gives limit 0), `reserveReply` returns `limit_reached`; `releaseReply` after a reservation gives `used` back and is false on a repeat; `recordLlmCall` writes a row visible to the fixture owner's session and a row naming another tenant is refused.

### 16. Web: Usage card

- `apps/web/src/lib/usage.ts` (pure, unit-tested): `periodStart(now: Date): string` (`YYYY-MM-01` in UTC); `usageState({ used, included, overagePercent })` returning `{ used, included, limit, percent (0..100, capped for the bar), state: "none" | "ok" | "warning" | "overage" | "limit" }` (`none` when `included = 0`, `warning` at >= 80 percent, `overage` above `included`, `limit` at `included + ceil(included * overagePercent / 100)`); `usageMessage(state)` plain words, for example "You have used 80 percent of this month's replies.", "You have used all included replies. A small extra allowance keeps conversations going.", "Monthly reply limit reached. The assistant now tells guests you will reply personally.", "Your plan includes no AI replies."
- `apps/web/src/app/dashboard/usage-card.tsx`: server component taking `{ tenantId, plan }` and the server Supabase client; reads `plan` (`included_replies, overage_percent` where `name = plan`) and `tenant_quota` (`used, included` where `tenant_id` and `period_start = periodStart(new Date())`, `maybeSingle`), both through RLS as the user (the tenant filter here picks one of the user's tenants, it does not replace RLS); no row yet means `used = 0` and `included` from the plan. Errors through `failOnDbError`. Renders `<h3>Usage</h3>`, "Replies this month: {used} of {included}", a `<progress value={used} max={included}>` with an `aria-label`, and the message. Never shows cost.
- `page.tsx`: render `<UsageCard>` inside each tenant section, above Properties. `@/` imports only.
- Unit test `usage.unit.test.ts`: period start at month boundaries in UTC (for example 2026-12-31T23:30:00-02:00 is January), each state threshold, `included = 0`.

### 17. Web: `admin:usage` script

- `scripts/admin-usage-args.ts`: `parseUsageArgs(argv)` accepting only `--month YYYY-MM` (valid month 01-12), usage text `usage: yarn workspace web admin:usage --month YYYY-MM`; returns `{ periodStart: "YYYY-MM-01", from: ISO, to: ISO }` (UTC month bounds).
- `scripts/admin-usage-report.ts` (pure): `PLAN_PRICE_USD: Record<KnownPlan, number> = { free: 0, pro: <constant> }` (a constant until M2.4, noted in a comment), `summarizeUsage(tenants, charged, calls)` -> rows `{ tenant, plan, repliesCharged, llmCalls, costUsd, marginUsd = price - cost }` and `formatUsageTable(rows)`.
- `scripts/admin-usage.ts`: same local-only guard as `admin-set-plan.ts` (`readSupabaseStatusEnv`, `isLocalUrl`, service role key from `yarn supabase status -o env`, never an env file); reads `tenant (id, name, plan)`, `usage_event` (`status = 'charged'`, `period_start`), `llm_call` (`started_at >= from and < to`, `cost_usd`) and prints the table. Never imported from `src/`.
- `package.json`: `"admin:usage": "tsx scripts/admin-usage.ts"`.
- `admin-usage.unit.test.ts`: argument parsing (valid, missing, malformed, month 13), summary and margin with null costs counted as 0.

### 18. Docs and rules

- `supabase/app_docs/plan-limits-cost-tracking.md`: what each table means (charged vs paid), the functions and their idempotency, why the reservation is race free, the 80 percent notice, the agent flow (`reserve`, `limit-reply`, release on failure, charge inside `save_assistant_reply`), `llm_call` recording rules, the Usage card, `admin:usage`, and **manual steps**: start the stack, set a tenant to `pro` (`admin:set-plan`), chat once, see the card; reach the limit by SQL in the local Studio or `psql` (`update public.tenant_quota set included = 2, used = 3 where tenant_id = '<id>' and period_start = date_trunc('month', now() at time zone 'utc')::date;`), send a guest message and see "The host will reply to you personally." plus an inbox question; set `used = 7, included = 10, warned_at = null` and chat once to see the warning email in the mail catcher (54534); run `yarn workspace web admin:usage --month <current>`.
- Update `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` (new steps, limit reply, release, charge) and `outbox-email-notifications.md` (new kind) briefly; add the conditional-docs entry under `## supabase` with two or three "when to read" conditions (changing `tenant_quota`, `usage_event`, `llm_call`, `plan` or the reserve/charge/release functions; changing how a model or embedding call is recorded; reaching the plan limit or changing the Usage card or `admin:usage`).
- `apps/web/AGENTS.md` and `.adw/project.md` Protected: the service-role exceptions become `scripts/admin-set-plan.ts` and `scripts/admin-usage.ts` (same guard). Keep the nine `##` headings unchanged.
- No em-dashes anywhere (`grep -rnP "\x{2014}"` over changed files returns nothing).

### 19. Browser coverage

- No E2E suite exists (profile: E2E none) and ADW does not start `web`, so no spec. The review phase checks from the diff, the plan and the test output. For a human reviewer: `/dashboard` at desktop width (1280px) and mobile (390px) as the owner of a `pro` tenant must show a "Usage" heading inside the tenant section, "Replies this month: N of 500", a progress bar, and after the SQL in the manual steps the limit sentence. The agent change (`guest-communication-agent`) has no browser surface.

### 20. Run the validation commands

- Run every command in `Validation Commands` below and fix anything red. Commit with Conventional Commits (`db` scope for the migration and pgTAP, `guest-communication-agent` and `web` scopes for the apps, no scope for docs/specs/multi-workspace), never `--no-verify`.

## Testing Strategy

### Unit Tests

- Agent (Vitest, mocked model and database through `fake-agent-db.ts`): reserve ordering, limit path without model, replay idempotency, release in onFailure, `llm_call` rows per model and embedding call including failures, insert errors swallowed, concurrency config, kb embedding job rows, outbox quota email rendering and planning, OpenRouter cost parsing and body injection.
- Web (Vitest): `usage.ts` period and states; `admin-usage` args and report.

### Test Coverage

- `supabase/tests/plan_limits.test.sql` (pgTAP): catches a missing UNIQUE/CHECK, double counting on a retried reserve, a release that decrements twice, a charge from a non-reserved event, an uncharged saved reply or a charged fallback/limit reply, a duplicate 80 percent notice, cross-tenant reads of quota/usage/llm_call, and agent writes into another tenant or conversation. All fail today (the tables and functions do not exist).
- `supabase/tests/reserve_reply_concurrent.test.sql` (pgTAP + dblink): catches a lost update where two concurrent reservations at `limit - 1` both succeed, and two concurrent crossings both queueing the warning.
- `supabase/tests/rls_enabled.test.sql` (pgTAP, extended): catches a new table without RLS or its `tenant_id` immutability trigger.
- `tests/tenant-agent/guest-reply.unit.test.ts` (Vitest unit): catches a model call before the reservation, a model call or charge at the limit, a missing release on failure, missing or duplicated `llm_call` rows.
- `tests/tenant-agent/embed-kb-entry.unit.test.ts`, `search-tool.unit.test.ts`, `llm-calls.unit.test.ts` (Vitest unit): embedding calls recorded with the right token scope; a failing cost insert never fails a step.
- `tests/outbox/emails.unit.test.ts`, `process-outbox.unit.test.ts` (Vitest unit): the worker would otherwise fail every `host_quota_warning` row as an unknown kind.
- `tests/lib/openrouter.unit.test.ts` (Vitest unit): cost is requested and parsed; `cost_usd` would otherwise always be null.
- `tests/tenant-agent/plan-limits.integration.test.ts` (Vitest integration, local Supabase): the real agent token can reserve, charge through `save_assistant_reply`, release and insert `llm_call` only for its own tenant.
- `apps/web/src/lib/usage.unit.test.ts`, `apps/web/scripts/admin-usage.unit.test.ts` (Vitest unit): wrong month in UTC, wrong thresholds, wrong margin.

### Edge Cases

- Retried `reserve` step (same message): counter untouched; `released` stays `limit_reached`.
- Two concurrent reservations at `limit - 1`; two concurrent crossings of 80 percent.
- `included = 0` (free, or set by SQL): limit 0, every reservation is `limit_reached`; no 80 percent notice (guarded by `included > 0`).
- First reservation of a month creates the row; a run that reserved on the last day of the month and fails on the 1st releases the old month (event's `period_start`).
- Run fails after reserving and onFailure finds a newer guest message: still released.
- Retried `limit-reply` step: one question (UNIQUE), one reply (partial UNIQUE).
- Fallback reply and limit reply are never charged; `save_assistant_reply` repeat does not charge twice.
- Model call throws (empty reply, provider error, abort/timeout): an `error`/`timeout` row, then rethrow; a memoized step on replay writes no extra row.
- OpenRouter returns no cost: `cost_usd` null; admin report treats null as 0.
- `llm_call` insert fails: logged, step succeeds, no extra model call.
- Conversation deleted: `llm_call.conversation_id` set null, cost kept; usage_event cascades with the messages.
- A member, anon, or another tenant's agent calling the functions: 42501.

## Acceptance Criteria

- Migration adds `plan` (seeded `free` 0, `pro` 500, overage 10), `tenant_quota` with UNIQUE `(tenant_id, period_start)` and CHECK `used >= 0`, `usage_event` with UNIQUE `message_id`, `llm_call` with index `(tenant_id, started_at)`, all with RLS and member-only reads; no write privilege on `tenant_quota`/`usage_event` for `authenticated`.
- `reserve_reply`, `charge_reply`, `release_reply` behave as in Scope 4, each in one transaction; `save_assistant_reply` charges a reserved reply in the same transaction; fallback and limit replies are not charged.
- The 80 percent notice is queued once per tenant per month (`quota-80-<tenant>-<period>`) and the M2.2 worker sends it.
- Guest-reply: `reserve` runs after `check` and before any model call; `limit_reached` gives "The host will reply to you personally." plus an `unanswered_question` and no model call; final failure releases; concurrency keyed on `event.data.tenant_id` with limit 5 next to the conversation limit.
- One `llm_call` row per model call and per embedding call, including failed ones, with `cost_usd` from OpenRouter when returned.
- `/dashboard` shows the Usage card (used of included, bar, 80 percent and limit wording, no cost). `yarn workspace web admin:usage --month YYYY-MM` prints charged replies, `llm_call` count, cost and margin per tenant, local only.
- All pgTAP and Vitest tests listed above pass; integration tests create and delete their own tenant; typecheck, lint, prettier, knip and build pass; no applied migration edited; no em-dashes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of both changed workspaces.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules (including `@/` imports in `apps/web`).
- `yarn prettier --check .` - formatting of every changed file, including SQL-adjacent docs.
- `yarn knip` - no unused exports or files from the new modules.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests, and the integration tests against the local Supabase when it runs.
- `yarn turbo run build` - unfiltered, because `supabase/` changed as well as both apps.
- `yarn supabase start` - local stack for the database tests (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including `plan_limits.test.sql`, `reserve_reply_concurrent.test.sql`, the extended `rls_enabled.test.sql` and the unchanged `save_assistant_reply.test.sql`.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - again after the reset, so the integration tests run against the new schema.
- `git diff --name-only origin/develop -- supabase/migrations | xargs -I{} git log --oneline origin/develop -- {}` - must print nothing: only the new migration file changed.
- `git diff origin/develop | grep -nP "\x{2014}"` - must print nothing: no em-dashes.

## Notes

- Deviation from the issue, stated: query embeddings made inside a guest-reply run (the search tool) record their conversation id, because the conversation token's insert policy allows it and it attributes the cost to a chat; the kb embedding job records `conversation_id` null. The design's `usage_event` column list (model, tokens) is superseded by the issue's (status, period).
- A month's `included` is fixed when its quota row is created; a plan change mid-month applies from the next month. Revisit with Stripe in M2.4. Auto top-up, plan prices and Stripe are M2.4; the admin script's plan price is a constant.
- A reservation whose run disappears without onFailure stays `reserved` and keeps one reply counted. Acceptable for now (Inngest always runs onFailure after the last retry); a sweeper could release stale reservations later.
- Out of scope (per the issue): timeouts, fallback models, `provider_health` circuit breaker, tenant ids in Braintrust/Axiom traces, Stripe.
- No new dependency. `dblink` is already used by the pgTAP suite.
- OpenRouter usage accounting is requested through the existing fetch override because `@ai-sdk/openai`'s `providerOptions.openai` is a closed schema (the landmine already in `openrouter.ts`). It also applies to the legacy agent's calls, harmlessly.
