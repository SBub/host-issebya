# Feature: One digest email reminding the host about unanswered guest questions

## Metadata

issue_number: `264`
adw_id: `d7600ada`
issue_json: ``{"number":264,"title":"Host reminders: one digest email for unanswered guest questions, with backoff","body":"## Goal\n\nWhen the assistant hands a guest question to the host, the host gets one email (`host_new_question`) and nothing more. A host who misses it leaves the guest waiting, and a waiting guest is a booking at risk. Owner decision: remind the host about unanswered questions, with **one digest per host** (never one email per question), backing off over time and restarting from the host's last answer.\n\n## Do\n\n1. **New outbox kind** `host_questions_waiting`: a new migration (never edit applied ones) replaces `outbox_kind_check` with the current list plus this kind.\n2. **Reminder job** in `apps/guest-communication-agent` (an Inngest cron every 15 minutes, next to the other sweepers). Per tenant with open `unanswered_question` rows:\n   - The schedule is counted from the **anchor**: the host's last answer (`max(answered_at)` for the tenant) if it is newer than the oldest open question, otherwise the oldest open question's `created_at`.\n   - Steps: step 1 when an open question has waited **2 hours**; step 2 at **12 hours**; then step 3, 4, ... at most **one a day**; no reminders more than **7 days** after the anchor.\n   - For each due step, insert one outbox row with `dedupe_key = 'host-waiting-' || tenant_id || '-' || <anchor as epoch seconds> || '-' || step` and `on conflict on constraint outbox_dedupe_key_key do nothing`. The key is deterministic, so two copies of the job or a rerun after a crash write one row; a new host answer moves the anchor and so restarts the schedule.\n   - Payload: only `{ \"tenant_id\" }` (no question text, no email addresses).\n   - Put the decision in SQL (a `private` function called by the job with the service role), so the rule is in one place and testable with pgTAP.\n3. **Send time** (outbox worker, `outbox/emails.ts`): build the email from the **current** open questions. If none are open any more, mark the row `skipped` (existing skip outcome). Subject: \"3 guests are waiting for your answer\" (1 guest: \"A guest is waiting for your answer\"). Body: up to 10 questions, oldest first, each with the unit name and how long it has waited (\"waiting 5 hours\"), then \"Answer in your Inbox: <link>\". Same sender and footer as the other host emails.\n4. **Inbox**: each open question shows how long it has waited (\"waiting 3 hours\"), using the existing date formatting.\n5. **Docs**: describe the schedule and the key in `apps/web/app_docs/host-inbox.md` (or the agent app's outbox doc).\n\n## Rules\n\n- Tests: pgTAP or integration tests for the decision function: no row before 2 hours; one row at 2 hours however often it runs; step 2 at 12 hours; at most one a day after that; nothing after 7 days; a host answer restarts at step 1 for the questions still open; another tenant's questions never count. Unit tests for the email text (singular and plural, the 10 question cap) and the skip when nothing is open.\n- The decision never runs for a tenant whose questions are all answered or dismissed.\n- No em-dashes. Never touch a hosted Supabase project.\n"}``

## Feature Description

When the agent hands a guest question to the host, the host gets one `host_new_question` email and nothing more. This feature reminds the host while questions stay open: one digest email per tenant, never one per question, 2 hours after the anchor, again at 12 hours, then once a day, and never later than 7 days. A host answer moves the anchor and restarts the schedule for the questions still open. The inbox also shows how long each open question has waited.

## User Story

As a host
I want one reminder email that lists the guests still waiting for my answer
So that I do not lose a booking because I missed a single notification

## Problem Statement

A missed `host_new_question` email leaves a guest waiting with no further signal to the host. The inbox shows when a question was asked but not how long the guest has waited.

## Solution Statement

- **Decision in SQL.** `private.queue_waiting_question_reminders(as_of)` finds each tenant with open questions, computes its anchor and current step, and inserts at most one outbox row per tenant with a deterministic `dedupe_key`. A thin `public` wrapper exposes it to the service role, because PostgREST exposes only `public` (`supabase/config.toml`, `schemas`).
- **Job.** A new Inngest cron, every 15 minutes, calls the wrapper.
- **Send time.** The outbox worker reads the current open questions through a context reader, skips the row when none is open, and otherwise builds the digest.
- **Inbox.** Each open card shows "waiting 3 hours" next to its time.

### Schedule

`anchor = greatest(oldest open created_at, max(answered_at) of the tenant)` (`greatest` ignores null), `waited = as_of - anchor`.

| step   | due from             | hours after the anchor        |
| ------ | -------------------- | ----------------------------- |
| 1      | 2 hours              | 2                             |
| 2      | 12 hours             | 12                            |
| 3 to 8 | 12 hours + n x 1 day | 36, 60, 84, 108, 132, 156     |
| none   | after 7 days         | step 9 (180) is never reached |

In SQL: no step when `waited < 2 hours` or `waited > 7 days`; 1 when `waited < 12 hours`; else `2 + floor((waited - 12 hours) / 1 day)`.

### Decisions the implementer must keep

1. **Only the current step is inserted, never the missed ones.** If the job was down, or on the first deploy with days-old open questions, inserting every past step would send several digests at once. That breaks "one digest per host" and "at most one a day".
2. **A dismissal also restarts the schedule.** The issue defines the anchor as `max(answered_at)`, and `private.unanswered_question_before_write` sets `answered_at` on dismiss too. Do not filter on `status = 'answered'`: dismissing the oldest question would then move the anchor back to the next question's `created_at` and could send a step 2 email minutes after the host was in the inbox.
3. **The subject counts guests, not questions.** One guest can have several open questions, so the reader returns `count(distinct conversation.guest_id)`.
4. **Recipients are every member of the tenant**, as for `host_new_question`.

## Relevant Files

Use these files to implement the feature:

- `AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md`: repository rules and the documentation index.
- `apps/guest-communication-agent/AGENTS.md`, `apps/web/AGENTS.md`: workspace rules (comments, `@/` imports, Radix only, DOM test naming).
- `docs/design/multi-tenant.md`: D4 (service role system jobs), D6 (outbox), D9 (question loop, line 767 on).
- `supabase/migrations/20261218124645_booking_refund_disputed.sql`: the model to copy. It holds the current `outbox_kind_check` list, a dedupe insert and a context reader with its grants.
- `supabase/migrations/20261215164115_outbox_notifications.sql`: the outbox table and `outbox_host_question_email` (recipients and the unit join).
- `supabase/migrations/20261215154834_unanswered_question_inbox.sql`: the table and its index `(tenant_id, status, created_at)`.
- `supabase/migrations/20261215193307_unanswered_question_answer_follow_ups.sql`: the current status trigger, which sets `answered_at`.
- `supabase/migrations/20261218025442_booking_payment_confirm.sql`: already grants `usage on schema private to service_role`.
- `supabase/tests/00000-test-helpers.sql`, `supabase/tests/outbox.test.sql`: `tests.seed_two_tenants()` and the pgTAP style. The seed gives tenants A and B one open question each, created at `now()`.
- `apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts` and its unit test: the model for a cron calling one RPC.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: where Inngest functions are registered.
- `apps/guest-communication-agent/src/outbox/{emails,outbox-db,process-outbox,outbox-worker}.ts`: the email text, the context reader, the plan and the wiring.
- `apps/guest-communication-agent/tests/outbox/{emails,process-outbox,outbox-db}.unit.test.ts`: extended. `fakeDeps` needs the new dependency.
- `apps/web/src/app/dashboard/inbox/{page,inbox-live-refresh}.tsx`: the inbox cards.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.{unit,dom}.test.tsx`: every render needs the new prop.
- `apps/web/app_docs/host-inbox.md`, `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `supabase/app_docs/unanswered-question-inbox.md`: docs to update.

### New Files

- `supabase/migrations/<timestamp>_host_questions_waiting_reminder.sql`
- `supabase/tests/host_questions_waiting.test.sql`
- `apps/guest-communication-agent/src/outbox/waiting-questions-reminder.ts`
- `apps/guest-communication-agent/tests/outbox/waiting-questions-reminder.unit.test.ts`
- `apps/web/src/lib/waiting-text.ts`
- `apps/web/src/lib/waiting-text.unit.test.ts`

## Implementation Plan

### Phase 1: Foundation

One migration (outbox kind, decision function, public wrapper, email context reader) and its pgTAP tests.

### Phase 2: Core Implementation

The reminder cron, then the context reader, digest email and skip rules in the outbox worker, with unit tests.

### Phase 3: Integration

Register the cron, show the waiting time in the inbox, update the docs.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration

- Run `yarn supabase migration new host_questions_waiting_reminder`. Check that its timestamp sorts after `20261221130000_list_public_units.sql`.
- Open with a header comment in the style of the model migration (issue #264, D4, D6, D9).
- Replace `outbox_kind_check` with the 12 kinds of `20261218124645` plus `'host_questions_waiting'`.
- Add the decision function:

```sql
create function private.queue_waiting_question_reminders(as_of timestamptz default now())
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with open_question as (
    select q.tenant_id, min(q.created_at) as oldest
    from public.unanswered_question q
    where q.status = 'open'
    group by q.tenant_id
  ),
  anchored as (
    select
      o.tenant_id,
      greatest(
        o.oldest,
        (select max(a.answered_at) from public.unanswered_question a where a.tenant_id = o.tenant_id)
      ) as anchor
    from open_question o
  ),
  due as (
    select
      n.tenant_id,
      floor(extract(epoch from n.anchor))::bigint as anchor_seconds,
      case
        when as_of - n.anchor < interval '12 hours' then 1
        else 2 + floor(
          extract(epoch from as_of - n.anchor - interval '12 hours') / 86400
        )::integer
      end as step
    from anchored n
    where as_of - n.anchor between interval '2 hours' and interval '7 days'
  ),
  queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select
      d.tenant_id,
      'host_questions_waiting',
      pg_catalog.jsonb_build_object('tenant_id', d.tenant_id),
      'host-waiting-' || d.tenant_id || '-' || d.anchor_seconds || '-' || d.step
    from due d
    on conflict on constraint outbox_dedupe_key_key do nothing
    returning 1
  )
  select count(*)::integer from queued;
$$;
```

- Add `public.queue_waiting_question_reminders()`: `returns integer`, `language sql`, volatile, security invoker, empty `search_path`, body `select private.queue_waiting_question_reminders();`. It takes no `as_of`, so the job cannot pass a wrong time.
- Add `public.outbox_questions_waiting_email(tenant_id uuid)`: `language sql`, stable, security definer (it reads `auth.users`), empty `search_path`. It returns one row per existing tenant:
  - `recipients text[]`: distinct member emails, the same subquery as `outbox_host_question_email`.
  - `guest_count integer`: distinct `conversation.guest_id` over the open questions.
  - `questions jsonb`: every open question as `{question, unit_name, created_at}`, ordered by `created_at, id`, `'[]'` when none. Left join `property_unit` as in `outbox_host_question_email`, so a deleted unit gives null.
  - Qualify the parameter as `outbox_questions_waiting_email.tenant_id`.
- For all three functions: a `comment on function`, `revoke all ... from public, anon, authenticated`, and `grant execute ... to service_role`.

### 2. Add the pgTAP tests

Create `supabase/tests/host_questions_waiting.test.sql` in one rolled back transaction with `tests.seed_two_tenants()`. `now()` is constant there, so pass `as_of`. Filter every assertion on the outbox by tenant A or B, because `supabase/seed.sql` data may also be present. `created_at` can be set on insert; as postgres, `answered_at` can be set by a second update after the status change.

- No row for tenant A at 1 hour 59 minutes; one at 2 hours; still one after repeated calls and at 11 hours 59 minutes.
- The row has kind `host_questions_waiting`, payload exactly `{tenant_id}` and the documented dedupe key.
- Step 2 at 12 hours; no new row at 35 hours 59 minutes; step 3 at 36 hours.
- A run every 15 minutes from 0 to 10 days gives exactly steps 1 to 8, once each.
- A first run at 3 days inserts one row (step 4), not four.
- First run after 7 days: no row.
- Two open questions of one tenant: one row, anchored on the older one.
- An answer at 13 hours with an older question still open: nothing until 15 hours, then step 1 under the new anchor, and step 2 at 25 hours.
- A question created after the last answer: the anchor is its `created_at`.
- A dismissal restarts the schedule like an answer.
- All questions answered or dismissed: no row at any time.
- Tenant isolation: tenant B's answer does not move tenant A's anchor, B's older open question does not give A a step, and a tenant B with nothing open gets no row.
- `outbox_questions_waiting_email`: owner and staff emails, order oldest first, two questions of one guest give `guest_count` 1, a deleted unit gives a null `unit_name`, closed questions and tenant B's questions are absent, no open question gives `[]` and 0, and an unknown tenant gives no row.
- Grants: `authenticated` and `anon` cannot execute the three functions; `service_role` can call the public wrapper.

Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`.

### 3. Add the reminder job

- Create `src/outbox/waiting-questions-reminder.ts` on the model of `reservation-sweeper.ts`: a small function with an injected `queue` dependency returning `{ queued }`, an RPC caller that throws `[outbox] queue_waiting_question_reminders failed: <message>`, and `waitingQuestionsReminderFunction` with id `waiting-questions-reminder`, cron `*/15 * * * *` and one `step.run`.
- Register it in `src/app/api/inngest/route.ts` after `outboxWorkerFunction`.
- Unit test: returns the queued count; a failed call rejects, so the step retries.

### 4. Build the digest email

In `src/outbox/emails.ts`:

- Add `HostQuestionsWaitingContext`: `recipients: string[]`, `guestCount: number`, `questions: { question: string; unitName: string | null; createdAt: string }[]`.
- Add `waitingText(since, now)`: "waiting less than a minute", then whole minutes below 1 hour, whole hours below 24 hours, else whole days, rounded down. Format with `Intl.NumberFormat("en-GB", { style: "unit", unit, unitDisplay: "long" })`, which handles singular and plural. Clamp a negative wait to 0.
- Add `hostQuestionsWaitingEmail(ctx, webAppUrl, now = new Date())`:
  - Subject: `A guest is waiting for your answer` for 1 guest, else `<n> guests are waiting for your answer`.
  - One line for each of the first 10 questions: `<unit>, waiting 5 hours: <question>`, with `Deleted unit` when the unit is null (the inbox wording).
  - Then `Answer in your Inbox: <WEB_APP_URL>/dashboard/inbox`.
  - HTML through `htmlPage`, which escapes every value, with the link label `Answer in your Inbox`. The sender comes from the provider and the closing link is the same footer as the other host emails.

### 5. Wire the kind into the worker

- `outbox-db.ts`: add the kind to `OutboxKind` and `questionsWaitingEmailContext(tenantId)`, which maps the RPC row and returns null when there is none.
- `process-outbox.ts`: add `questionsWaitingContext` to `OutboxDeps`, and `planHostQuestionsWaiting` with its case in `planFor`. A payload without `tenant_id` fails; then skip as `tenant_gone`, `no_open_questions` or `no_recipients`, in that order.
- `outbox-worker.ts`: pass the reader in `liveOutboxDeps`.
- Unit tests:
  - `emails.unit.test.ts`: singular and plural subject, two questions of one guest keep the singular subject, 12 questions list only the oldest 10 in order, waiting text at each unit boundary, deleted unit, HTML escaping, inbox link.
  - `process-outbox.unit.test.ts`: sent with the row id as idempotency key, the three skips, the failed payload. Add the dependency to `fakeDeps`.
  - `outbox-db.unit.test.ts`: mapping, null for no row, a database error throws.

### 6. Show the waiting time in the inbox

- Create `apps/web/src/lib/waiting-text.ts` with the same rules as step 4, and a unit test with the same boundary cases.
- `page.tsx`: pass `loadedAt={new Date().toISOString()}` to `InboxLiveRefresh`. The server sets the first value, so server and browser render the same text and hydration does not mismatch. Never read the clock during the client render.
- `inbox-live-refresh.tsx`: keep `now` in state, initialised from `loadedAt`, and update it every minute from an interval in an effect that clears itself. The page stays open for hours, so a fixed text would go stale. Show the text beside the existing `<time>`, only on open cards, and leave the existing time text unchanged.
- Update every render in both existing test files with `loadedAt`. Add tests: a question asked 3 hours before `loadedAt` shows "waiting 3 hours"; with fake timers the text moves on when time passes; a closed card kept for its draft shows no waiting text.

### 7. Update the docs

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: a row in the Kinds table, a paragraph with the schedule, anchor, key and reader, the `no_open_questions` skip reason, the tests, and remove "Digests" from Future.
- `apps/web/app_docs/host-inbox.md`: the waiting text and a short section on the reminder schedule that links to the outbox doc.
- `supabase/app_docs/unanswered-question-inbox.md`: extend "Host email (outbox)" with the new functions and state that a dismissal restarts the schedule.
- `docs/design/multi-tenant.md`: one line in D9 on the reminder digest.
- `docs/conditional-docs.md`: add conditions for `host_questions_waiting`, `queue_waiting_question_reminders` and `outbox_questions_waiting_email` to the existing outbox and inbox entries.

### 8. Browser evidence

- No E2E suite exists and ADW never starts the web dev server, so no spec and no screenshots. The review uses the diff and the component tests. For a later manual check: `/dashboard/inbox` as a host with an open question, at 1280 px and 390 px wide, shows the waiting text beside the time and it wraps without overflow.

### 9. Run the validation commands

- Run every command under Validation Commands and fix any failure.

## Testing Strategy

### Unit Tests

Vitest covers the digest text, the worker's send, skip and fail outcomes, the RPC mapping, the job and the web waiting text. Everything about when a reminder is due is tested in pgTAP, where the rule lives.

### Test Coverage

Each test fails without this feature.

- `supabase/tests/host_questions_waiting.test.sql` (pgTAP): catches a wrong step, a duplicate or burst of reminders, a schedule that does not restart, and any leak between tenants.
- `tests/outbox/emails.unit.test.ts` (unit): catches a wrong count, a missing cap, a wrong order and unescaped HTML.
- `tests/outbox/process-outbox.unit.test.ts` (unit): catches an email sent when nothing is open.
- `tests/outbox/outbox-db.unit.test.ts` (unit): catches a mismatch between the SQL columns and the context.
- `tests/outbox/waiting-questions-reminder.unit.test.ts` (unit): catches a swallowed database error.
- `apps/web/src/lib/waiting-text.unit.test.ts` (unit): catches wrong rounding and plurals.
- `inbox-live-refresh.unit.test.tsx` and `inbox-live-refresh.dom.test.tsx` (unit and DOM): catch a missing or stale waiting text.

### Edge Cases

- Two copies of the job at the same time, or a rerun after a crash: one row.
- First deploy with old open questions: one email per tenant at most.
- The host answers everything between the insert and the send: `skipped`.
- The host answers some questions before the send: the email lists only those still open.
- A new question arrives while an older one is open: the anchor does not move.
- A guest with several open questions counts once.
- A deleted unit, and a browser clock behind the server.

## Acceptance Criteria

- A tenant with an open question gets no reminder before 2 hours, one at 2 hours, one at 12 hours, then at most one a day, and none after 7 days.
- However often the job runs, each anchor and step has one outbox row, and its payload is only `{tenant_id}`.
- A host answer restarts the schedule at step 1 for the questions still open.
- A tenant with nothing open, or another tenant's activity, never causes a row.
- The digest reads the current open questions, lists at most 10, oldest first, and has the specified subjects and inbox link.
- A row with nothing open at send time is `skipped`.
- Each open inbox card shows how long the question has waited.
- Only the service role can execute the new functions.
- The docs describe the schedule and the key.
- Every validation command passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web`: the new dependency and prop are passed everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`: lint, including the `@/` import and React rules.
- `yarn prettier --check .`: formatting, docs and this plan included.
- `yarn knip`: no unused export or file.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`: unit, DOM and integration tests.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web`: both apps build.
- `yarn supabase start`: the local database is running.
- `yarn supabase db reset`: every migration applies from scratch, locally only.
- `yarn supabase test db`: the reminder rule, grants and tenant isolation.
- `yarn check:em-dash`: no em-dash in tracked files (run it after `git add`).

## Notes

- No new library.
- **Old unanswered questions silence newer ones.** The anchor is the oldest open question, so a host who ignores one for more than 7 days gets no reminder for a newer question until they answer or dismiss something. The new question still sends its own `host_new_question` email. This follows the issue as written; state it in the docs.
- **Late runs.** If the job is down and comes back just before a step boundary, two digests can be close together (step 1 late, step 2 on time). Accepted: a guard would add state for a rare case.
- **Retries through Resend.** The idempotency key is the outbox row id, and this email's text changes with time. If a send was accepted but not recorded, the retry has a different body under the same key. We expect Resend to reject that rather than send twice, so the row could end `failed` although the email went out. The implementer should confirm this in Resend's documentation and record it under "Remaining gap" in the outbox doc.
- `waitingText` exists in both apps on purpose: it is a few lines, and stay date formatting is already duplicated the same way.
