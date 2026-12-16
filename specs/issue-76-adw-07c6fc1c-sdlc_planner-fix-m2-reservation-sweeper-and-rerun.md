# Bug: M2.3 follow-ups: empty reply cost, stuck reservations sweeper, rerun after release, plan change mid-month

## Metadata

issue_number: `76`
adw_id: `07c6fc1c`
issue_json: `{"number":76,"title":"M2.3 follow-ups: empty reply cost, stuck reservations sweeper, rerun after release, plan change mid-month","body":"Follow-ups from the review of #59 (M2.3, PR #75). None blocks M2. 1. Cost of an empty model reply is lost. 2. Reservations stuck in reserved. 3. A rerun after a release gets the limit reply. 4. Mid-month plan change mixes values. 5. emails.ts: use plan.overage_percent instead of the hardcoded 10 percent. 6. Note that one llm_call row can cover up to 3 HTTP attempts, or set maxRetries: 0 and let Inngest retries handle it (preferred). Done when: all tests, typecheck, lint, build pass, no applied migration edited, no em-dashes."}`

## Bug Description

Six follow-ups from the review of M2.3 (issue #59, PR #75, migration
`supabase/migrations/20261216080914_plan_limits_cost_tracking.sql`). Each one makes either the
"what we pay" ledger (`llm_call`) or the "what the tenant is charged" ledger (`usage_event`,
`tenant_quota`) wrong:

1. **Empty reply cost lost.** `generateReply` (`apps/guest-communication-agent/src/tenant-agent/reply-model.ts`
   lines 61-63) throws on an empty completion after OpenRouter already billed the call.
   `withLlmCallRecord` (`src/tenant-agent/llm-calls.ts` lines 88-100) then writes an `error` row
   with `input_tokens`, `output_tokens` and `cost_usd` all null. Expected: the row carries the
   tokens and cost of the paid response, status `error`, error `empty reply`.
2. **Stuck reservations.** A `guest-reply` run cancelled, vanished without `onFailure`, or whose
   `release_reply` failed leaves `usage_event.status = 'reserved'` forever and `tenant_quota.used`
   one too high for the rest of the month (documented under "Known limits" in
   `supabase/app_docs/plan-limits-cost-tracking.md`). Expected: an hourly cross-tenant sweeper
   settles any reservation older than 2 hours (released when the message has no assistant reply,
   charged when it has one), and a check function reports any tenant whose `used` drifts from the
   count of its `reserved` plus `charged` events.
3. **Rerun after release gets the limit reply.** `reserve_reply` (migration above, around line 259) maps an existing `released` event to `limit_reached`. When `onFailure` released the
   reservation and the run is rerun later (Inngest rerun, or the sweeper re-sending), the guest is
   told "The host will reply to you personally." although the tenant is under the limit.
   Expected: a `released` event is reserved again (`released` to `reserved`, `used + 1` under the
   same lock and conditional UPDATE); only a real limit answers `limit_reached`.
4. **Mid-month plan change mixes values.** `tenant_quota.included` is frozen when the month's row
   is created, but `reserve_reply` reads `overage_percent` from the tenant's current plan on every
   reservation, and the Usage card does the same. Expected: `overage_percent` is frozen on
   `tenant_quota` together with `included`, and both `reserve_reply` and the Usage card read it
   from there.
5. **Hardcoded overage text.** `hostQuotaWarningEmail` (`src/outbox/emails.ts` line 89) always
   says "A 10 percent overage". Expected: it states the month's actual overage percent.
6. **One `llm_call` row can hide 3 paid HTTP attempts.** The AI SDK retries inside one
   `generateText` / `embed` call (default `maxRetries: 2`), so one row can cover up to 3 billed
   attempts with the cost of only the last. Expected (the issue's preferred option):
   `maxRetries: 0` on every paid call, so a failed attempt fails the Inngest step, whose retry
   writes its own row; documented in the app docs.

## Problem Statement

The cost ledger undercounts what we pay (items 1 and 6), the charge ledger can stay too high
(item 2) or refuse a reply wrongly (item 3), and the limit and the host-facing texts can use a
different overage than the month's frozen allowance (items 4 and 5). Each must be fixed without
editing an applied migration.

## Solution Statement

One new migration plus small, targeted agent and web changes:

- **Database (new migration):**
  - `tenant_quota.overage_percent integer not null` (check 0 to 100), backfilled for existing
    rows from the tenant's current plan, no default after the backfill.
  - `reserve_reply` replaced (`create or replace`, same signature): the month's row is created
    with both `included` and `overage_percent` from the plan; the conditional UPDATE uses
    `q.overage_percent`; an existing `released` event is re-reserved through the same locked,
    conditional counting path instead of answering `limit_reached`.
  - `public.sweep_stale_reservations(older_than interval default '2 hours', max_rows integer default 500, only_tenant uuid default null)`:
    service role only, settles `reserved` events not updated for `older_than`, returns the counts.
  - `public.quota_drift(only_tenant uuid default null)`: service role only, returns
    `(tenant_id, period_start, used, counted)` for every quota row whose `used` differs from the
    count of its `reserved` plus `charged` events.
  - `public.outbox_host_quota_email` dropped and recreated with one more output column,
    `overage_percent` (from `tenant_quota`), same grants.
- **Agent:** `generateReply` throws a `PaidCallError` that carries the response usage;
  `withLlmCallRecord` records that usage on the error row. `maxRetries: 0` on `generateText` and
  `embed`. A new hourly `reservation-sweeper` Inngest function calls
  `sweep_stale_reservations` with the service role. The quota email uses
  `ctx.overagePercent`.
- **Web:** the Usage card reads `overage_percent` from `tenant_quota` (falling back to the plan
  only when the month has no row yet), through a small pure helper in `src/lib/usage.ts`.
- **Docs:** update the two existing feature docs and the conditional docs index.

## Steps to Reproduce

Against the local stack (`yarn supabase start`, `yarn supabase db reset`), in `psql` or a pgTAP
scratch transaction using `tests.seed_two_tenants()` and `tests.authenticate_as_agent(...)`:

1. Item 3: as the agent, `select public.reserve_reply('<guest msg>')` gives `reserved`, then
   `select public.release_reply('<guest msg>')` gives true, then `reserve_reply` again gives
   `{"status": "limit_reached", ...}` although `used` is far below `included`.
2. Item 2: reserve a message, then (service role)
   `update public.usage_event set updated_at = now() - interval '3 hours'`. Nothing ever moves it
   out of `reserved`; `used` stays one higher than the charged count for the month.
3. Item 4: with a quota row for this month (`included = 2`, `used = 2`, plan `pro`),
   `update public.plan set overage_percent = 0 where name = 'pro'`; the next `reserve_reply`
   refuses at 2 instead of the 3 the month started with.
4. Item 1: in a unit test, make `generateText` return `text: ""`, no tool calls and a non-zero
   usage; the recorded `llm_call` row has null tokens and cost.
5. Item 5: `hostQuotaWarningEmail` with any context always contains "A 10 percent overage".
6. Item 6: `generateText` and `embed` are called without `maxRetries`, so the SDK default of 2
   retries applies.

## Root Cause Analysis

1. `withLlmCallRecord` only knows the usage of a call that returned. `generateReply` turns a paid,
   valid HTTP response into an exception after the fact, so the usage is gone by the time the catch
   block builds the row.
2. The only exits from `reserved` are `charge_reply` (inside `save_assistant_reply`) and
   `release_reply` (in `onFailure`). Both depend on the run reaching them; nothing repairs a run
   that never did. There is also no way to detect the drift.
3. The idempotent "retried step" branch of `reserve_reply` treats every pre-existing event as the
   final answer. A `released` event has two causes (refused at the limit, or given back by
   `onFailure`), and the function assumed only the first.
4. The quota row froze `included` but not `overage_percent`, so the limit is
   `frozen included + ceil(frozen included * current overage / 100)`.
5. The email copy was written as a literal, and `outbox_host_quota_email` does not return the
   overage at all.
6. The AI SDK's built-in retry loop sits inside the single call `withLlmCallRecord` wraps.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`: repo conventions (yarn only, conventional commits, four-file docs).
- `.adw/project.md`: commands, Protected rules (no applied migration edits, local Supabase only,
  no em-dashes).
- `docs/design/multi-tenant.md`: D3 (idempotency), D4 (service role for cross-tenant system jobs),
  D8 (plan limits, cost vs billing), testing plan.
- `docs/conditional-docs.md`: index to update.
- `supabase/app_docs/plan-limits-cost-tracking.md`: the feature doc for everything here (Known
  limits, llm_call rules, Usage card); update it.
- `apps/guest-communication-agent/AGENTS.md`: tracing and comment rules, integration test rules.
- `apps/guest-communication-agent/ENGINEERING.md`: read before touching an Inngest function.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: guest-reply and sweeper doc;
  add the reservation sweeper.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: quota email context.
- `apps/web/AGENTS.md`: web conventions (anon key and session only in `src/`).
- `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql`: current `reserve_reply`,
  `release_reply`, `tenant_quota`, `outbox_host_quota_email`. Read only; never edit.
- `supabase/migrations/20261216070433_outbox_claim_test_scope.sql`: the `only_tenant` test-scope
  pattern to copy for the sweeper.
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql`:
  `unanswered_guest_messages`, the service-role-only function style to copy.
- `supabase/tests/plan_limits.test.sql`, `supabase/tests/reserve_reply_concurrent.test.sql`,
  `supabase/tests/00000-test-helpers.sql`: existing pgTAP and helpers; must keep passing.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts`: empty reply throw, `maxRetries`.
- `apps/guest-communication-agent/src/tenant-agent/llm-calls.ts`: `withLlmCallRecord`.
- `apps/guest-communication-agent/src/tenant-agent/embeddings.ts`: `embed`, `maxRetries`.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: calls `withLlmCallRecord` (no
  change expected, read to confirm).
- `apps/guest-communication-agent/src/tenant-agent/sweeper.ts`, `kb-sweeper.ts`: sweeper pattern.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: function registration.
- `apps/guest-communication-agent/src/outbox/emails.ts`, `outbox-db.ts`: quota email and context.
- `apps/guest-communication-agent/tests/tenant-agent/llm-calls.unit.test.ts`,
  `sweeper.unit.test.ts`, `plan-limits.integration.test.ts`, `fixture-tenant.ts`,
  `local-stack.ts`, `tests/outbox/local-service-stack.ts`: test patterns to extend.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`,
  `tests/outbox/process-outbox.unit.test.ts`: `HostQuotaContext` fixtures to extend.
- `apps/web/src/app/dashboard/usage-card.tsx`, `apps/web/src/lib/usage.ts`,
  `apps/web/src/lib/usage.unit.test.ts`: Usage card.

### New Files

- `supabase/migrations/<timestamp>_reservation_sweeper_rerun_overage.sql` (created with
  `yarn supabase migration new reservation_sweeper_rerun_overage`).
- `supabase/tests/reserve_reply_rerun.test.sql`: rerun after release, and frozen overage.
- `supabase/tests/reservation_sweeper.test.sql`: sweeper and drift check.
- `apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts`: hourly Inngest sweeper.
- `apps/guest-communication-agent/tests/tenant-agent/reservation-sweeper.unit.test.ts`.
- `apps/guest-communication-agent/tests/tenant-agent/reservation-sweeper.integration.test.ts`.
- `apps/guest-communication-agent/tests/tenant-agent/reply-model.unit.test.ts`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing

- Read `docs/design/multi-tenant.md` D3, D4, D8, `supabase/app_docs/plan-limits-cost-tracking.md`,
  both workspace `AGENTS.md` files, `apps/guest-communication-agent/ENGINEERING.md` (Inngest
  section) and `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.

### 2. Create the migration

- `yarn supabase migration new reservation_sweeper_rerun_overage` (its timestamp must sort after
  `20261216080914`). Do not touch any existing file in `supabase/migrations/`.
- Header comment: issue #76, D3, D4, D8, and a numbered list of what it does (same style as the
  #59 migration). No em-dashes.

### 3. Migration part 1: `tenant_quota.overage_percent` (item 4)

- `alter table public.tenant_quota add column overage_percent integer not null default 10 check (overage_percent between 0 and 100);`
- Backfill: `update public.tenant_quota q set overage_percent = p.overage_percent from public.tenant t join public.plan p on p.name = t.plan where t.id = q.tenant_id;`
- `alter table public.tenant_quota alter column overage_percent drop default;`
- Update `comment on table public.tenant_quota`: `included` and `overage_percent` are both fixed
  when the month's row is created; a plan change (M2.4) updates both together. Members already
  have select on the table, so the new column needs no grant.

### 4. Migration part 2: replace `reserve_reply` (items 3 and 4)

- `create or replace function public.reserve_reply(message_id uuid)`, same signature, return
  shape, security definer, `search_path = ''` and grants (re-issue `revoke`/`grant` and the
  comment). Body, in order:
  1. `v_message := private.agent_guest_message(...)` as before.
  2. Insert the `usage_event` with `on conflict ... do nothing returning id into v_event_id` as
     before.
  3. If `v_event_id is null` (event exists): `select e.id, e.status, e.period_start ... for update`
     on the existing event (the row lock serialises a concurrent re-reserve of the same message).
     If its status is `reserved` or `charged`: return as today (`status` `reserved`, its month's
     `used` and `included`). If it is `released`: keep `v_event_id := e.id` and fall through to
     the counting path below (it is counted in the current month, `v_period`).
  4. Ensure the month's quota row:
     `insert into public.tenant_quota (tenant_id, period_start, included, overage_percent) select t.id, v_period, p.included_replies, p.overage_percent from public.tenant t join public.plan p on p.name = t.plan where t.id = ... on conflict ... do nothing;`
  5. Lock it (`select q.warned_at ... for update`) as before. Drop the separate `v_overage` plan
     read.
  6. Conditional UPDATE as before but with
     `and q.used < q.included + ceil(q.included * q.overage_percent / 100.0)`.
  7. Not found (limit): `update public.usage_event e set status = 'released', updated_at = now() where e.id = v_event_id and e.status <> 'released';`
     (a no-op for an already released event) and return `limit_reached` with the month's `used`
     and `included`, as before.
  8. Found: `update public.usage_event e set status = 'reserved', period_start = v_period, updated_at = now() where e.id = v_event_id;`
     (a no-op in value for a brand new event; for a re-reserved one it moves it back to
     `reserved` in the current month so `release_reply` gives it back to the right month).
  9. 80 percent notice and return exactly as before.
- Update the function comment: a released event is reserved again when the month has room; only
  a real limit returns `limit_reached`.

### 5. Migration part 3: `sweep_stale_reservations` and `quota_drift` (item 2)

- `create function public.sweep_stale_reservations(older_than interval default '2 hours', max_rows integer default 500, only_tenant uuid default null) returns table (released integer, charged integer)`,
  `language plpgsql`, `security invoker`, `set search_path = ''`. Executed only by
  `service_role` (D4 cross-tenant system job, like `unanswered_guest_messages` and
  `claim_outbox`). Body, one transaction:
  - Pick up to `least(greatest(max_rows, 0), 500)` events
    `where e.status = 'reserved' and e.updated_at <= now() - older_than and (only_tenant is null or e.tenant_id = only_tenant)`,
    ordered by `e.updated_at`, `for update of e skip locked` (a running `reserve_reply`,
    `charge_reply` or `release_reply` on the same row is left for the next sweep).
  - Charged: those with an assistant reply
    (`exists (select 1 from public.message r where r.reply_to_message_id = e.message_id and r.role = 'assistant')`):
    `status = 'charged'`, `updated_at = now()`. `used` unchanged.
  - Released: the rest: `status = 'released'`, `updated_at = now()`, and per event's own
    `(tenant_id, period_start)` `used = used - (number released in that month)` with the
    `used >= n` style guard so `tenant_quota_used_check` never fires; same semantics as
    `release_reply` (reserved to released and `used - 1`, in the same transaction). Implement as
    CTEs or a loop; a loop over the locked rows calling the same two updates as `release_reply` is
    the simplest to read.
  - Return the two counts.
  - `older_than` must be positive: raise `22023` for `older_than <= interval '0'`, so a caller can
    never release a reservation of a run still in progress by passing zero.
  - Comment the landmine once: a run still in flight after 2 hours that later saves its reply
    finds its event `released`, so `save_assistant_reply` charges nothing and its `onFailure`
    `release_reply` returns false; never a double give-back.
  - `revoke all ... from public, anon, authenticated; grant execute ... to service_role;` and a
    function comment.
- `create function public.quota_drift(only_tenant uuid default null) returns table (tenant_id uuid, period_start date, used integer, counted integer)`,
  `language sql stable security invoker set search_path = ''`: every `tenant_quota` row left joined
  to `count(*) filter (where status in ('reserved', 'charged'))` of its `usage_event` rows with
  the same `(tenant_id, period_start)`, where `used <> coalesce(counted, 0)`, optionally scoped by
  `only_tenant`. Same revoke/grant (service role only) and a comment ("an empty result is the
  invariant used = reserved + charged").

### 6. Migration part 4: `outbox_host_quota_email` returns the overage (item 5)

- `drop function public.outbox_host_quota_email(uuid, date);` then recreate it with the same body
  plus a fifth output column `overage_percent integer` (`q.overage_percent`), the same security
  definer setting, comment and grants (`revoke all ... from public, anon, authenticated; grant execute ... to service_role`).
  A drop is needed because the return table changes; nothing in SQL depends on it.

### 7. pgTAP: rerun after release and frozen overage

- New `supabase/tests/reserve_reply_rerun.test.sql`, modelled on `plan_limits.test.sql`
  (`begin; select plan(n); select tests.seed_two_tenants(); ... rollback;`), tenant A on `pro`,
  fresh guest messages:
  - Released by `release_reply` and reserved again: `reserve_reply` returns `reserved`, `used`
    goes back up by one, the event is `reserved` again; `release_reply` then returns true once
    more (it gives the reply back again).
  - Released and the month at the limit (`update tenant_quota set used = <limit>`): `reserve_reply`
    returns `limit_reached`, the event stays `released`, `used` unchanged.
  - A refused (limit) event whose month later gets room is reserved again (same path).
  - A re-reserve after a month change: set the event's `period_start` to the previous month and
    released; `reserve_reply` moves it to the current `period_start` and counts it there.
  - Frozen overage: the quota row created by the first reservation has `overage_percent = 10`;
    after `update public.plan set overage_percent = 0 where name = 'pro'` (as the test's
    superuser), with `included = 2, used = 2` the next reservation is still `reserved` (limit 3)
    and the following one `limit_reached`.
  - `outbox_host_quota_email` returns `overage_percent` 10 for the tenant and month, and is still
    refused to `authenticated` (42501).
  - `quota_drift(tenant A)` is empty at the end.

### 8. pgTAP: sweeper and drift check

- New `supabase/tests/reservation_sweeper.test.sql`:
  - Seed two tenants on `pro`; reserve four messages of tenant A as its agent and one of tenant B.
  - Save an assistant reply for one of A's messages with `save_assistant_reply`, then (service
    role context) set it back to `reserved` to model a lost charge; backdate three of A's events
    and B's event to `now() - interval '3 hours'`.
  - `set local role service_role`; `select * from public.sweep_stale_reservations(only_tenant => A)`
    returns `(1 charged, n released)` as expected; the message with a reply is `charged`, the
    old ones without a reply are `released`, the young one stays `reserved`, B's event is
    untouched (scope), A's `used` dropped by exactly the released count.
  - A second sweep changes nothing (idempotent).
  - `older_than => interval '0'` raises 22023.
  - `quota_drift()` is empty after the sweep; after a manual `update tenant_quota set used = used + 1`
    for A it returns exactly A's row with `used` and `counted`.
  - `authenticated` (agent token and a signed-in member) and `anon` get 42501 on both
    functions.
- Run the full pgTAP suite to confirm `plan_limits.test.sql` (its "a retried refused reservation
  stays refused" case still holds: the month is at the limit) and
  `reserve_reply_concurrent.test.sql` still pass.

### 9. Agent: empty reply keeps its cost (item 1)

- In `src/tenant-agent/llm-calls.ts`, export `class PaidCallError extends Error` with a
  `readonly usage: LlmCallUsage` (export the `LlmCallUsage` type if needed). In
  `withLlmCallRecord`'s catch, use `error.usage` (model, tokens, cost) when
  `error instanceof PaidCallError`, else nulls as today; status and error text as today
  (`llmCallStatus`, `llmCallError`). Update the doc comment.
- In `src/tenant-agent/reply-model.ts`, build the usage once (`model`, `inputTokens`,
  `outputTokens`, `costUsd`) and on an empty reply `throw new PaidCallError("empty reply", usage)`
  (log the `finishReason` with `console.warn` so it is not lost). The step still throws and
  Inngest retries it.
- Add `maxRetries: 0` to `generateText` here (item 6), with a one-line landmine comment: each
  attempt must be its own Inngest step attempt so it gets its own `llm_call` row.

### 10. Agent: `maxRetries: 0` for embeddings (item 6)

- `src/tenant-agent/embeddings.ts`: `embed({ ..., maxRetries: 0 })`. The callers already run it
  inside an Inngest step through `withLlmCallRecord`; reference the comment in `reply-model.ts`
  tersely.

### 11. Agent: hourly reservation sweeper (item 2)

- New `src/tenant-agent/reservation-sweeper.ts` modelled on `sweeper.ts`:
  - `export async function sweepStaleReservations({ sweep }: { sweep: () => Promise<SweepResult> })`
    returning `{ released, charged }`, plus the service role call
    `createAdminClient().rpc("sweep_stale_reservations")` that throws on error and reads the one
    result row (default `older_than` 2 hours, no `only_tenant`).
  - `export const reservationSweeperFunction = inngest.createFunction({ id: "reservation-sweeper", triggers: [{ cron: "15 * * * *" }] }, ...)`
    with one `step.run("sweep-reservations", ...)`. Header comment: what it repairs, why 2 hours,
    service role for ids and counts only (see `sweeper.ts`).
- Register `reservationSweeperFunction` in `src/app/api/inngest/route.ts`.

### 12. Agent: quota email uses the month's overage (item 5)

- `src/outbox/emails.ts`: add `overagePercent: number` to `HostQuotaContext`; the overage sentence
  becomes `A ${ctx.overagePercent} percent overage keeps conversations going after that. At the limit ...`;
  when `overagePercent` is 0, drop the overage clause and say only that at the limit the
  assistant asks guests to wait for the host's personal reply.
- `src/outbox/outbox-db.ts` `hostQuotaEmailContext`: read `overage_percent` from the row and map
  it to `overagePercent`.
- Update the `HostQuotaContext` fixtures in `tests/outbox/emails.unit.test.ts` and
  `tests/outbox/process-outbox.unit.test.ts`.

### 13. Web: Usage card reads the frozen overage (item 4)

- `apps/web/src/lib/usage.ts`: add and export a pure
  `usageInput(plan: { included_replies: number; overage_percent: number } | null, quota: { used: number; included: number; overage_percent: number } | null)`
  returning `{ used, included, overagePercent }`: the quota row's values when it exists, else
  `used 0` and the plan's values, else zeros.
- `apps/web/src/app/dashboard/usage-card.tsx`: select `used, included, overage_percent` from
  `tenant_quota` and call `usageState(usageInput(planRow, quota))`.

### 14. Tests: agent and web units

- `tests/tenant-agent/llm-calls.unit.test.ts`: new case "records the usage of a paid call that
  threw a PaidCallError": the row has the error's tokens and cost, status `error`, error
  `empty reply`, and the error is rethrown.
- New `tests/tenant-agent/reply-model.unit.test.ts`: `vi.mock("ai")` so `generateText` returns
  an empty text, no tool calls, usage `{ inputTokens: 120, outputTokens: 3 }` and a response body;
  mock `@/lib/openrouter` (`openrouter.chat` stub, `openRouterCostUsd` returning a fixed number)
  and, if its import needs env, `@/agent/run-model`. Assert `generateReply` rejects with a
  `PaidCallError` whose `message` is `empty reply` and whose `usage` carries the tokens and cost,
  and that `generateText` was called with `maxRetries: 0`. Add one happy-path case (text returned,
  usage mapped).
- New `tests/tenant-agent/reservation-sweeper.unit.test.ts`: `sweepStaleReservations` returns the
  counts from `sweep`, and rethrows its error.
- `tests/outbox/emails.unit.test.ts`: the quota email says "25 percent" for `overagePercent: 25`
  and never "10 percent"; the 0 case has no overage sentence.
- `apps/web/src/lib/usage.unit.test.ts`: `usageInput` prefers the quota row's `overage_percent`
  over the plan's (plan 0, quota 10 gives the limit of the month's start), falls back to the plan
  with no quota row, and to zeros with neither.

### 15. Tests: agent integration (owns its data)

- New `tests/tenant-agent/reservation-sweeper.integration.test.ts`, modelled on
  `plan-limits.integration.test.ts` (same `localAgentStack()` / `localServiceStack()` skip rule,
  own tenant from `fixture-tenant.ts`, deleted in `afterAll`):
  - Reserve two guest messages with the real conversation token; save a reply for one.
  - With the service role, set both events back to `reserved` where needed and backdate
    `updated_at` by 3 hours (setup only).
  - Call `sweep_stale_reservations` with `only_tenant` = the fixture tenant: one charged, one
    released, `used` matches; `quota_drift` with `only_tenant` returns no rows.
  - Release then reserve again through `createAgentStore`: the second reserve is `reserved`
    (item 3 end to end).

### 16. Documentation

- `supabase/app_docs/plan-limits-cost-tracking.md`: `tenant_quota.overage_percent` (frozen with
  `included`; M2.4 updates both); `reserve_reply` re-reserves a released event; new section for
  `sweep_stale_reservations` and `quota_drift`; llm_call rules: an empty reply is an `error` row
  with its tokens and cost, and every paid call uses `maxRetries: 0` so each HTTP attempt is its
  own Inngest attempt and its own row; Usage card reads the frozen overage; remove the "Known
  limits" bullet about stuck reservations (now repaired hourly); list the new tests.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: add the
  `reservation-sweeper` function (cron, what it settles, service role).
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: the quota email context
  now has `overage_percent`.
- `docs/conditional-docs.md`: extend the `supabase/app_docs/plan-limits-cost-tracking.md` entry
  with "When a reservation stays `reserved`, or when changing `sweep_stale_reservations`,
  `quota_drift` or the `reservation-sweeper`" and the `tenant-agent-guest-reply.md` entry with
  `reservation-sweeper`.
- Check every changed file for em-dashes (`grep -rn $'\xe2\x80\x94'` over the diff).

### 17. Browser coverage

- None needed beyond review from the diff: the only browser-facing change is the Usage card's
  source for `overage_percent`, proven by the `usageInput` unit test. The profile says E2E is
  none and `apps/web` is reviewed from the diff and test output.

### 18. Run the validation commands

- Run every command in `Validation Commands` and fix anything that fails without weakening a
  test, type, rule or RLS policy.

## Test Coverage

- pgTAP `supabase/tests/reserve_reply_rerun.test.sql`: fails today because `reserve_reply`
  returns `limit_reached` for a released event under the limit, and because a mid-month change of
  `plan.overage_percent` moves the limit; also covers the real-limit path staying `limit_reached`.
- pgTAP `supabase/tests/reservation_sweeper.test.sql`: fails today (functions do not exist);
  proves stale reservations are released or charged, scoped, idempotent, service role only, and
  that `quota_drift` reports a drifted tenant and is empty otherwise.
- Vitest unit `llm-calls.unit.test.ts` and new `reply-model.unit.test.ts`: fail today because an
  empty reply's row has null tokens and cost and `maxRetries` is not 0.
- Vitest unit `emails.unit.test.ts`: fails today because the text is always "10 percent".
- Vitest unit `apps/web/src/lib/usage.unit.test.ts` (`usageInput`): fails today (no helper; the
  card used the plan's current overage).
- Vitest unit `reservation-sweeper.unit.test.ts` and integration
  `reservation-sweeper.integration.test.ts`: the sweeper wiring and the end-to-end sweep and rerun
  against the local stack, on the test's own tenant.
- No test for the `maxRetries: 0` on `embed`: a config value on a direct SDK call, documented
  and covered in spirit by the `generateText` assertion; mocking `embed` adds no protection.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the changed workspaces.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused exports from the new sweeper, `PaidCallError` or `usageInput`.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests (and integration tests when the local stack is up).
- `yarn turbo run build` - unfiltered build, since `supabase/` changed too.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including the two new ones and the existing `plan_limits` and `reserve_reply_concurrent`.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - re-run with the stack up so `plan-limits` and `reservation-sweeper` integration tests run (not skipped).
- `git diff --name-only origin/develop -- supabase/migrations` - must list only the new migration (no applied migration edited).
- `git diff origin/develop | grep -n $'\xe2\x80\x94'` - must print nothing (no em-dashes).

## Notes

- No new dependency.
- Migration name: create it with `yarn supabase migration new reservation_sweeper_rerun_overage`;
  never edit `20261216080914_plan_limits_cost_tracking.sql`.
- Item 5 says "use `plan.overage_percent`": with item 4 the correct value for the month is the one
  frozen on `tenant_quota` (equal to the plan's at month start), so the email reads that; this is
  the same value unless the plan changed mid-month, in which case the frozen one is the one the
  limit actually uses.
- Item 6: the issue prefers `maxRetries: 0`; the guest-reply and embedding steps already rely on
  Inngest retries (each attempt writes its own `llm_call` row through `withLlmCallRecord`).
- The sweeper's 2 hour threshold is longer than any healthy `guest-reply` run including its
  Inngest retries; a run that still finishes later is safe (no charge, no double give-back), see
  task 5.
- When M2.4 changes a tenant's plan mid-month it must update `tenant_quota.included` and
  `overage_percent` of the current month together (note it in the doc, no code now).
- Integration tests must use `only_tenant` so a sweep never touches another test's or the demo
  seed's reservations.
