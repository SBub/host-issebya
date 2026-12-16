# Patch: Complete spec step 18 (plan limits and cost tracking docs)

## Metadata

adw_id: `aec11964`
review_change_request: `Issue #1: Spec step 18 (Docs and rules) is only partly done. Create supabase/app_docs/plan-limits-cost-tracking.md, add its docs/conditional-docs.md entry under '## supabase', update tenant-agent-guest-reply.md (reserve, limit-reply, release in onFailure, charge inside save_assistant_reply) and outbox-email-notifications.md (host_quota_warning kind). No em-dashes; rerun yarn prettier --check . Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-59-adw-aec11964-sdlc_planner-cost-tracking-plan-limits.md`
**Issue:** Step 18 is half done. Only `apps/web/AGENTS.md` and `.adw/project.md` were updated. The feature doc `supabase/app_docs/plan-limits-cost-tracking.md` is missing, `docs/conditional-docs.md` has no entry for it, `tenant-agent-guest-reply.md` does not describe the new steps, and the kind table in `outbox-email-notifications.md` contradicts the `outbox_kind_check` constraint (no `host_quota_warning`).
**Solution:** Docs only. Write the feature doc from the migration `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` and the code in the diff, add one index entry, and make small edits to the two agent docs. No code, migration or test changes.

## Files to Modify

- `supabase/app_docs/plan-limits-cost-tracking.md` (new)
- `docs/conditional-docs.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create `supabase/app_docs/plan-limits-cost-tracking.md`

- Follow the header style of `supabase/app_docs/unanswered-question-inbox.md`: title `# Plan limits and cost tracking: plan, tenant_quota, usage_event, llm_call`, `**ADW ID:** aec11964`, `**Date:** 2026-12-16`, `**Specifications:**` listing the spec and this patch file.
- Before writing, read the migration and `apps/guest-communication-agent/src/tenant-agent/{guest-reply.ts,llm-calls.ts,search-tool.ts,embed-kb-entry.ts,prompt.ts}`, `apps/web/src/lib/usage.ts`, `apps/web/src/app/dashboard/usage-card.tsx` and `apps/web/scripts/admin-usage*.ts` so every name and number in the doc matches the code.
- Sections (short, plain prose and lists):
  - **Overview**: issue #59, D8 "Plan limits" and "Cost vs billing". Charged vs paid: `usage_event` is what the tenant is charged (one billable reply per guest message, UNIQUE `message_id`, status `reserved` / `charged` / `released`); `llm_call` is what we pay (one row per model and embedding call, failures and retries included, tokens and OpenRouter `cost_usd`).
  - **Tables**: `plan` (`free` 0 replies, `pro` 500, `overage_percent` 10; `tenant.plan` FK to it; authenticated select); `tenant_quota` (one row per tenant per UTC month, `private.current_period_start()`, created on demand, `included` fixed at creation so a mid-month plan change applies next month, `warned_at`); `usage_event`; `llm_call` (no UNIQUE, `conversation_id` set null on chat delete, insert policy `llm_call_insert_agent`: tenant token only `conversation_id` null, conversation token its own conversation or null; no update or delete except service role). RLS on all four, member select, immutable `tenant_id` triggers.
  - **Functions and idempotency**: `reserve_reply` (agent token and guest message checks, 42501 `message not found` without existence leak; `on conflict do nothing` on `usage_event_message_id_key` so a retried step returns the earlier outcome without touching the counter; returns `{status, used, included}`); `charge_reply` (reserved to charged, true when it charged); `release_reply` (reserved to released, decrements the event's own `period_start` month, false on repeat); `save_assistant_reply` now calls `charge_reply` inside the same transaction; `outbox_host_quota_email` (service role only).
  - **Why the reservation is race free**: `select ... for update` on the quota row, then a conditional `update ... where used < included + ceil(included * overage_percent / 100.0)`; under read committed a waiting transaction re-evaluates the WHERE after the lock, so two runs can never both take the last reply. Covered by `supabase/tests/reserve_reply_concurrent.test.sql`.
  - **The 80 percent notice**: `warned_at` is set once when `(used + 1) * 100 >= included * 80`; on that transition `reserve_reply` inserts outbox kind `host_quota_warning`, dedupe key `quota-80-<tenant>-<period>`, payload `{tenant_id, period_start}`. Link to `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.
  - **Agent flow**: `check`, `reserve`, then either `limit-reply` (escalate with `LIMIT_QUESTION_TEXT`, save `LIMIT_REPLY_TEXT` "The host will reply to you personally.", no model or embedding call, nothing charged because the event is already `released`) or `load`, `model-call-<n>`, `tool-<n>-<i>`, `save-reply` (charged inside `save_assistant_reply`). onFailure: `release_reply` first in `save-fallback-reply`, so a fallback is never charged. Concurrency: 1 per `conversation_id`, 5 per `tenant_id` (`GUEST_REPLY_CONCURRENCY`). Link to `tenant-agent-guest-reply.md`.
  - **`llm_call` recording rules**: one row per paid call; `purpose` `guest_reply` or `embedding`; status `ok` / `error` / `timeout` with truncated error; a thrown step records again on retry (intended), a memoized step never does; a failed insert is swallowed (`recordLlmCallSafely`) and never fails the reply; search embeddings carry the run's conversation id, the kb embedding job records null and only when it actually embedded.
  - **Usage card**: `/dashboard`, per tenant, reads `plan` and `tenant_quota` through RLS as the user, states `none` / `ok` / `warning` / `overage` / `limit` (`apps/web/src/lib/usage.ts`), never shows cost.
  - **`admin:usage`**: `yarn workspace web admin:usage --month YYYY-MM`, local only (same guard as `admin-set-plan.ts`, service role key from `yarn supabase status -o env`), prints charged replies, `llm_call` count, cost and margin per tenant; the plan price is a constant until M2.4.
  - **Manual steps (local)**: `yarn supabase start`; set a tenant to `pro` with `yarn workspace web admin:set-plan`; chat once as a guest and see the Usage card; reach the limit in the local Studio or `psql` with `update public.tenant_quota set included = 2, used = 3 where tenant_id = '<id>' and period_start = date_trunc('month', now() at time zone 'utc')::date;`, send a guest message and see "The host will reply to you personally." plus a new inbox question; set `used = 7, included = 10, warned_at = null` the same way, chat once and see the warning email in the mail catcher at `http://localhost:54534`; run `yarn workspace web admin:usage --month <current YYYY-MM>`.
  - **Tests**: `supabase/tests/plan_limits.test.sql`, `reserve_reply_concurrent.test.sql`, `rls_enabled.test.sql`; agent unit tests and `plan-limits.integration.test.ts`; web `usage.unit.test.ts` and `admin-usage.unit.test.ts`.
  - **Known limits**: a reservation whose run vanishes without onFailure stays `reserved`; Stripe, prices and top-up are M2.4.

### Step 2: Add the index entry in `docs/conditional-docs.md`

- Insert at the end of the `## supabase` section, after the `apps/web/app_docs/login.md` bullet and before `## apps/web`, in the same shape as the other entries:

```md
- `supabase/app_docs/plan-limits-cost-tracking.md`
  - Conditions:
    - When changing `plan`, `tenant_quota`, `usage_event` or `llm_call`, or `reserve_reply`, `charge_reply`, `release_reply` or the charge inside `save_assistant_reply`
    - When changing how a model or embedding call is recorded in `llm_call`
    - When a tenant reaches its plan limit or the 80 percent notice, or when changing the Usage card or `admin:usage`
```

### Step 3: Update `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`

- Add `specs/issue-59-adw-aec11964-sdlc_planner-cost-tracking-plan-limits.md` and this patch file to its spec list.
- In `## Flow`: concurrency line becomes "concurrency 1 per `conversation_id` and 5 per `tenant_id` (`GUEST_REPLY_CONCURRENCY`)".
- After the `check` bullet add `reserve`: `reserve_reply` reserves one reply before any model call (idempotent per guest message); at the limit the step `limit-reply` escalates with `LIMIT_QUESTION_TEXT`, saves `LIMIT_REPLY_TEXT` ("The host will reply to you personally.") and ends with `limit_reached`, no `load`, model or embedding call.
- Extend the `model-call-<n>` bullet with one sentence: each model call and each search embedding writes an `llm_call` row (see `supabase/app_docs/plan-limits-cost-tracking.md`).
- `save-reply` bullet: `save_assistant_reply` also charges the reservation (`charge_reply`) in the same transaction.
- `onFailure` bullet: `save-fallback-reply` first calls `release_reply` (always, even when the fallback is then skipped), so the fallback is never charged.

### Step 4: Update `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`

- Add a row to the `## Kinds` table and re-align the table:
  `| host_quota_warning | reserve_reply crossing 80 percent of included | quota-80-<tenant>-<period> | {tenant_id, period_start} | now |` (backticks as in the other rows).
- Under the table add one line: the context reader is `outbox_host_quota_email` (service role); the email tells the owners and staff `used of included`, mentions the overage allowance, links `<web>/dashboard`; no guest data. A payload without `tenant_id` or `period_start` fails; a missing quota row is skipped as `quota_gone`.
- If `## Skipped reasons` lists reasons, add `quota_gone`. Add the issue #59 spec and this patch to its spec list.

### Step 5: Format and check

- Run `yarn prettier --write` on the four files, then the validation below. No em-dashes in any of them.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `grep -n "plan-limits-cost-tracking" docs/conditional-docs.md` - prints the new entry.
- `grep -n "host_quota_warning" apps/guest-communication-agent/app_docs/outbox-email-notifications.md` and `grep -n "reserve_reply\|release_reply\|limit-reply" apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - both print matches.
- `git diff origin/develop | grep -nP "\x{2014}"` - must print nothing.

## Patch Scope

**Lines of code to change:** about 150 lines of Markdown (one new doc of about 120 lines, about 30 lines across three existing docs); no code.
**Risk level:** low
**Testing required:** formatting (`prettier --check`), knip, grep checks for the new entries and for em-dashes. No unit, build or database tests are affected.
