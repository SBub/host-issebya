# Feature: Outbox and email notifications for questions and answers (M2.2)

## Metadata

issue_number: `52`
adw_id: `6c73e8bf`
issue_json: `{"number":52,"title":"M2.2 Outbox and email notifications for questions and answers","body":"Blocked by #51 (merged). Outbox table written by triggers in the same transaction as its cause (host_new_question on unanswered_question insert, guest_host_answer on host message insert with send_after +5 minutes), read receipts via mark_messages_read, an Inngest cron worker in apps/guest-communication-agent that claims rows with FOR UPDATE SKIP LOCKED and sends through a provider adapter (Resend in production with Idempotency-Key = outbox.id, SMTP to the local Mailpit), backoff 1/5/15/60 minutes, failed after 5 attempts, skipped when read. See docs/design/multi-tenant.md D6 and D9."}`

## Feature Description

Side effects that leave our system (emails) must never be lost and never be sent twice. This
feature adds the outbox pattern from `docs/design/multi-tenant.md` D6 and uses it for the two
notifications of the unanswered question loop (D9):

- **Host email** (`host_new_question`): when the agent escalates a guest question
  (`unanswered_question` insert), every member of the tenant (owner and staff) gets an email with
  the agent's question summary and a link to `/dashboard/inbox`.
- **Guest email** (`guest_host_answer`): when a host answer lands in the conversation (`message`
  insert with `role = 'host'`), the guest gets an email 5 minutes later with a link back to the
  chat, unless they already read the answer in the chat (`message.read_at`).

Outbox rows are inserted by database triggers in the same transaction as their cause (no dual
write), deduplicated by a UNIQUE `dedupe_key`. A new Inngest cron worker in
`apps/guest-communication-agent/src/outbox/` claims due rows with `FOR UPDATE SKIP LOCKED`, sends
each through a provider adapter with `outbox.id` as the idempotency key, and records the outcome
with retries and backoff. The guest's chat page marks host and assistant messages read through a
new `mark_messages_read(conversation_id)` function. The outbox is the pattern M4 booking emails
reuse.

## User Story

As a host (tenant owner or staff)
I want to receive an email as soon as the agent hands me a guest question it could not answer,
and my guest to receive an email when I answer and they have not seen it yet
So that no guest question sits unnoticed and no answer goes unread, without anyone getting the
same email twice.

## Problem Statement

Since #51 the agent escalates questions into `unanswered_question` and hosts answer them from the
inbox, but the only signal is a dashboard badge (Realtime) and the guest's open chat. A host who is
not looking at the dashboard never learns about the question; a guest who closed the tab never
learns about the answer. Sending email directly from the code paths that create questions and
answers would be a dual write: a crash between the commit and the send loses the email, a retry
sends it twice, and a new code path that creates questions could forget to send at all.

## Solution Statement

1. **Migration** (`supabase/migrations/<ts>_outbox_notifications.sql`):
   - Table `public.outbox` with the columns of the issue, `UNIQUE (dedupe_key)`, index
     `(status, send_after)`, `tenant_id` foreign key to `tenant` with `on delete cascade`, the
     standard `prevent_tenant_id_change` trigger, RLS enabled with **no policies**, all privileges
     revoked from `anon` and `authenticated` (only `service_role` and `postgres`).
   - Two `security definer` trigger functions (the caller, an agent token or a member, has no
     privilege on `outbox`): AFTER INSERT on `unanswered_question` writes
     `host_new_question` / `uq-notify-<question id>`; AFTER INSERT on `message` `WHEN (new.role =
'host')` writes `guest_host_answer` / `guest-notify-<message id>` with `send_after = now() +
interval '5 minutes'`. Both `ON CONFLICT (dedupe_key) DO NOTHING`. Payload holds ids only.
   - Read receipts: `grant update (read_at) on public.message to authenticated`, a policy
     `message_update_guest_read` (guest's own conversations, non-guest rows only), a BEFORE UPDATE
     guard trigger that, for `authenticated`, only lets `read_at` go from null to `now()`, and the
     `security invoker` function `public.mark_messages_read(conversation_id uuid) returns integer`.
   - Worker functions, executable by `service_role` only: `public.claim_outbox(batch_size)`
     (`FOR UPDATE SKIP LOCKED`, sets `sending`, `locked_until = now() + 5 minutes`,
     `attempts + 1`), and two `security definer` context readers returning only what each email
     needs: `public.outbox_host_question_email(question_id)` and
     `public.outbox_guest_answer_email(message_id)`.
   - `supabase/config.toml`: enable `smtp_port = 54535` under `[inbucket]` (inside the 5453x range
     this project owns).
2. **Worker** (`apps/guest-communication-agent/src/outbox/`): pure backoff and email builders, a
   provider adapter (Resend over `fetch` with the `Idempotency-Key` header; SMTP through
   `nodemailer` that refuses any non-local host), a service role data layer, an orchestration
   function that is unit tested with fakes, and the Inngest cron function `outbox-worker`
   (`* * * * *`) registered in `src/app/api/inngest/route.ts`. Each claimed row is handled in its
   own `step.run`, provider errors are recorded on the row (not thrown), and the outcome update is
   guarded by `status = 'sending' and attempts = <claimed attempts>` so a slow worker whose row was
   reclaimed cannot overwrite the newer attempt.
3. **Web** (`apps/web`): a server action `markMessagesRead(conversationId)` calling the RPC as the
   logged-in guest, and a small `src/lib/read-receipts.ts` marker that `ChatThread` uses on load,
   when the tab becomes visible, and when a non-guest message arrives while the tab is visible
   (coalescing bursts into at most one in-flight call plus one follow-up).
4. **Docs**: a feature doc for the outbox flow, the remaining gap and the manual test steps, index
   entries in `docs/conditional-docs.md`, the new env vars in `.env.example`, the SMTP port in
   `.adw/project.md`, and D6/D9 brought in line with what was built.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repo conventions (yarn only, conventional commits, lefthook, four-file
  doc convention, env file rules).
- `.adw/project.md` - profile: commands, ports (5453x), protected actions (never edit an applied
  migration, local Supabase only, no service role in `apps/web/src`, no em-dashes). Its Ports
  section gets the new local SMTP port.
- `docs/design/multi-tenant.md` - D4 (service role only for cross-tenant system jobs), D6 (outbox),
  D9 (unanswered question loop, `uq-notify-<id>`, `guest-notify-<message_id>`, 5 minute wait,
  `read_at`), the testing plan (every new table gets isolation tests).
- `docs/conditional-docs.md` - documentation index; gets entries for the new doc.
- `supabase/config.toml` - `[inbucket]` block (enable `smtp_port`), `[auth] site_url`.
- `supabase/migrations/20261215154834_unanswered_question_inbox.sql` - `unanswered_question`, its
  guard trigger, `answer_unanswered_question` (the host message insert the guest trigger fires on),
  the style every new migration follows (numbered header, comments, grants, `set search_path = ''`).
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - `message` (with `read_at`),
  `conversation` (`property_unit_id` null when the unit is gone), `guest.user_id`.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - message policies, the
  `revoke update, delete on table public.message` the read receipt grant narrows, column grant
  pattern, `private.current_guest_ids()`.
- `supabase/migrations/20261210140106_tenant_core_schema.sql` and
  `20261210140108_tenant_core_rls.sql` - `tenant_member (tenant_id, user_id, role)`,
  `private.member_tenant_ids()`, `private.prevent_tenant_id_change()`.
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql` - agent token helpers
  (`private.agent_tenant_id()`, `private.agent_conversation_id()`) and `unanswered_guest_messages`
  (a service-role-only function, the grant pattern to copy).
- `supabase/tests/00000-test-helpers.sql` - fixture `tests.seed_two_tenants` (fixed UUIDs for
  tenants, members, guests, conversations, messages, questions), `tests.authenticate_as`,
  `tests.authenticate_as_agent`, the conversation token helper.
- `supabase/tests/unanswered_question.test.sql`, `record_unanswered_question.test.sql`,
  `answer_unanswered_question.test.sql`, `unanswered_guest_messages.test.sql` (acting as
  `service_role`), `message.test.sql` (append-only assertions that must keep passing) - models for
  the new pgTAP files.
- `supabase/tests/rls_enabled.test.sql` - catalog checks; add `has_table('public', 'outbox')`.
- `supabase/app_docs/unanswered-question-inbox.md`,
  `supabase/app_docs/guest-conversation-agent-rls.md` - read before changing `message` privileges
  and `unanswered_question` triggers.
- `apps/guest-communication-agent/AGENTS.md`, `ENGINEERING.md` - Inngest and comment conventions.
- `apps/guest-communication-agent/src/tenant-agent/sweeper.ts`, `kb-sweeper.ts` - cron function
  pattern: pure function with injected deps, service role reads in a named function,
  `step.run` wrappers, unit test without Inngest.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - function registration.
- `apps/guest-communication-agent/src/lib/supabase.ts` - `createAdminClient()` (service role).
- `apps/guest-communication-agent/src/lib/inngest.ts` - the Inngest client.
- `apps/guest-communication-agent/.env.example` - document the new env vars.
- `apps/guest-communication-agent/vitest.config.ts` - test env placeholders.
- `apps/guest-communication-agent/tests/tenant-agent/sweeper.unit.test.ts`,
  `local-stack.ts`, `escalate.integration.test.ts` - unit and integration test models (skip when
  the local stack is not running, local URL only).
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`,
  `tenant-agent-guest-reply.md` - the escalation path that now produces host emails; the sweeper
  and service role conventions.
- `apps/web/AGENTS.md` - writes only through server actions, `isUuid`, `failOnDbError`, `@/`
  imports, no service role in `src/`.
- `apps/web/src/app/stay/[unitId]/chat-thread.tsx` - the guest chat (also used by
  `/chats/[conversationId]`); calls the read marker.
- `apps/web/src/app/stay/[unitId]/actions.ts` and `actions.unit.test.ts` - server action pattern
  and its tests; gets `markMessagesRead`.
- `apps/web/src/lib/thread-subscription.ts` and its unit test - the Realtime pattern (reload on
  SUBSCRIBED delivers every row through `onRow`).
- `apps/web/src/lib/chat-thread.ts` - `MessageRow`, `MESSAGE_COLUMNS`.
- `apps/web/src/testing/fake-supabase.ts` - fake client for unit tests (`rpc:<name>` calls).
- `apps/web/app_docs/guest-messages.md`, `apps/web/app_docs/host-inbox.md` - stay page and inbox
  docs; `guest-messages.md` gets a short read receipts section.
- `knip.json` - the agent's `src/**/*.ts` and `tests/**/*.test.ts` are already covered; new exports
  must all be used.

### New Files

- `supabase/migrations/<timestamp>_outbox_notifications.sql` - created with
  `yarn supabase migration new outbox_notifications`.
- `supabase/tests/outbox.test.sql` - table, RLS isolation, triggers, dedupe, rollback, claim,
  reclaim, context functions, privileges.
- `supabase/tests/mark_messages_read.test.sql` - read receipts.
- `apps/guest-communication-agent/src/outbox/backoff.ts` - retry schedule (pure).
- `apps/guest-communication-agent/src/outbox/emails.ts` - subject, text and HTML builders (pure).
- `apps/guest-communication-agent/src/outbox/providers.ts` - `EmailProvider` interface, Resend and
  SMTP adapters, `emailProviderFromEnv`.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` - service role data layer.
- `apps/guest-communication-agent/src/outbox/process-outbox.ts` - per-row orchestration (pure, deps
  injected).
- `apps/guest-communication-agent/src/outbox/outbox-worker.ts` - the Inngest cron function.
- `apps/guest-communication-agent/tests/outbox/backoff.unit.test.ts`
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`
- `apps/guest-communication-agent/tests/outbox/providers.unit.test.ts`
- `apps/guest-communication-agent/tests/outbox/process-outbox.unit.test.ts`
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` - concurrent claims and
  the trigger-to-claim path against the local stack.
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - local-only service role
  stack reader for that integration test.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - feature doc.
- `apps/web/src/lib/read-receipts.ts` and `apps/web/src/lib/read-receipts.unit.test.ts`.

## Implementation Plan

### Phase 1: Foundation

Database first: the `outbox` table, its triggers, the read receipt privileges and function, the
worker's claim and context functions, the SMTP port, and the pgTAP tests that pin all of it. Nothing
in the apps can be built or tested before these exist.

### Phase 2: Core Implementation

The worker in `apps/guest-communication-agent/src/outbox/`: backoff, email builders, provider
adapters, the data layer, the orchestration, and the Inngest cron function, each with unit tests;
then the integration test for concurrent claims.

### Phase 3: Integration

Register the worker in the Inngest route, wire read receipts into the guest chat in `apps/web`,
document env vars, write the feature doc and the manual test steps, update the index, the profile
and the design doc, and run the full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before writing

- Read `docs/design/multi-tenant.md` D4, D6, D9 and the testing plan; `supabase/app_docs/unanswered-question-inbox.md`;
  `supabase/app_docs/guest-conversation-agent-rls.md`; `apps/guest-communication-agent/AGENTS.md`
  and `ENGINEERING.md` (Inngest sections); `apps/web/AGENTS.md`; `apps/web/app_docs/guest-messages.md`.
- Confirm the local stack: `yarn supabase start` (idempotent).

### 2. Create the migration

- `yarn supabase migration new outbox_notifications`. Never edit an existing migration.
- Header comment in the style of `20261215154834_unanswered_question_inbox.sql` (issue #52, D4, D6,
  D9), numbered sections matching the items below. No em-dashes.
- **2.1 Table**:
  ```sql
  create table public.outbox (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references public.tenant (id) on delete cascade,
    kind text not null check (kind in ('host_new_question', 'guest_host_answer')),
    payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
    dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
    status text not null default 'pending'
      check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
    attempts integer not null default 0 check (attempts >= 0),
    last_error text null,
    send_after timestamptz not null default now(),
    locked_until timestamptz null,
    sent_at timestamptz null,
    provider_message_id text null,
    created_at timestamptz not null default now(),
    constraint outbox_dedupe_key_key unique (dedupe_key),
    constraint outbox_sent_fields check ((status = 'sent') = (sent_at is not null))
  );
  create index outbox_status_send_after_idx on public.outbox (status, send_after);
  create index outbox_tenant_id_idx on public.outbox (tenant_id);
  create trigger outbox_tenant_id_immutable before update of tenant_id on public.outbox
    for each row execute function private.prevent_tenant_id_change();
  ```
  Table comment. `last_error` is truncated by the worker (for example to 1000 characters); no
  message text is ever stored in the row.
- **2.2 RLS and privileges**: `alter table public.outbox enable row level security;` with no
  policies at all; `revoke all on table public.outbox from anon, authenticated;` (service_role
  keeps its default grants and bypasses RLS). Do not add it to `supabase_realtime`.
- **2.3 Host trigger**: `private.outbox_on_unanswered_question_insert()`, `security definer`,
  `set search_path = ''`, `revoke all ... from public`:
  ```sql
  insert into public.outbox (tenant_id, kind, payload, dedupe_key)
  values (new.tenant_id, 'host_new_question',
          jsonb_build_object('unanswered_question_id', new.id, 'conversation_id', new.conversation_id),
          'uq-notify-' || new.id)
  on conflict on constraint outbox_dedupe_key_key do nothing;
  return null;
  ```
  `create trigger unanswered_question_outbox after insert on public.unanswered_question for each
row execute function ...`. Comment the landmine: definer because the inserting role (agent
  token) has no privilege on `outbox`; AFTER and in the same transaction, so a rolled back
  question leaves no row.
- **2.4 Guest trigger**: `private.outbox_on_host_message_insert()`, same shape, payload
  `{message_id, conversation_id}`, `dedupe_key 'guest-notify-' || new.id`,
  `send_after now() + interval '5 minutes'`; `create trigger message_host_outbox after insert on
public.message for each row when (new.role = 'host') execute function ...`.
- **2.5 Read receipts**:
  - `grant update (read_at) on public.message to authenticated;` (every other column stays
    unwritable, so the existing "guests cannot edit content" tests keep passing).
  - Policy:
    ```sql
    create policy message_update_guest_read on public.message
      for update to authenticated
      using (role <> 'guest' and conversation_id in (
        select id from public.conversation where guest_id in (select private.current_guest_ids())))
      with check (role <> 'guest' and conversation_id in (
        select id from public.conversation where guest_id in (select private.current_guest_ids())));
    ```
    No member or agent update policy: their updates match no row.
  - Guard trigger `private.message_read_at_guard()` (`security invoker`, BEFORE UPDATE OF read_at
    on message): when `current_user = 'authenticated'`, raise `42501` if `old.read_at is not null`
    or `new.read_at is null`; otherwise set `new.read_at := now()` (no backdating or future
    timestamps). `service_role` and `postgres` are not restricted.
  - Function:
    ```sql
    create function public.mark_messages_read(conversation_id uuid) returns integer
    language plpgsql security invoker set search_path = '' as $$
    declare v_count integer;
    begin
      if (select auth.uid()) is null then
        raise exception 'mark_messages_read requires a logged-in user' using errcode = '42501';
      end if;
      update public.message m set read_at = now()
        where m.conversation_id = mark_messages_read.conversation_id
          and m.role <> 'guest' and m.read_at is null;
      get diagnostics v_count = row_count;
      return v_count;
    end; $$;
    ```
    RLS decides: another guest's or a member's call updates 0 rows. `revoke all ... from public,
anon; grant execute ... to authenticated;` with a comment.
  - Update the comment of `message` (`comment on table`) to "Append-only, except read_at set once by
    the guest".
- **2.6 `claim_outbox`**:
  ```sql
  create function public.claim_outbox(batch_size integer default 20)
  returns setof public.outbox language sql volatile security invoker set search_path = '' as $$
    with due as (
      select o.id from public.outbox o
      where (o.status = 'pending' and o.send_after <= now())
         or (o.status = 'sending' and o.locked_until < now())
      order by o.send_after, o.created_at
      limit least(greatest(claim_outbox.batch_size, 1), 100)
      for update skip locked
    )
    update public.outbox o
      set status = 'sending', locked_until = now() + interval '5 minutes', attempts = o.attempts + 1
      from due where o.id = due.id
      returning o.*;
  $$;
  ```
  `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`.
  Comment: two concurrent callers never get the same row (SKIP LOCKED plus the status change).
- **2.7 Context readers** (`security definer`, `stable`, `set search_path = ''`, executable by
  `service_role` only), returning only what an email needs:
  - `public.outbox_host_question_email(question_id uuid)` returns table
    `(recipients text[], tenant_name text, question text, unit_name text, question_status text)`:
    the question, its tenant name, the conversation's unit name (left join, null when gone), and
    `array_agg(distinct u.email)` of `auth.users` joined through `tenant_member` of the tenant
    (owner and staff), emails not null. No row when the question no longer exists.
  - `public.outbox_guest_answer_email(message_id uuid)` returns table
    `(recipient text, host_name text, conversation_id uuid, unit_id uuid, unit_name text,
read_at timestamptz)`: the host message (role `host` only), its conversation, the guest's
    `auth.users.email` via `guest.user_id`, the tenant name, `conversation.property_unit_id` (null
    when the unit is gone) and the unit name, and the message's `read_at`.
- No em-dashes; `yarn prettier --check .` does not format SQL, but keep the file tidy.

### 3. Enable the local mail catcher SMTP port

- `supabase/config.toml` `[inbucket]`: replace the commented `# smtp_port = 54325` with
  `smtp_port = 54535` and a one-line comment (the outbox worker's local SMTP, Mailpit UI on 54534).
  Leave `pop3_port` commented. Do not touch any other port.
- The running stack picks the port up only after a restart; do not stop or restart the stack in
  this run (it is shared; the profile says to leave it running). The manual steps in the doc say
  to restart it (`yarn supabase stop && yarn supabase start`) before testing email by hand.

### 4. pgTAP: `supabase/tests/outbox.test.sql`

Begin/rollback, `select tests.seed_two_tenants();` (and whatever the existing tests set up, for
example `update public.tenant set plan = 'pro'` and `chat_enabled`), `plan(n)`. Cover:

- Schema: `has_table`, `col_not_null` on the required columns, `has_index` on
  `(status, send_after)`, UNIQUE on `dedupe_key`, RLS enabled, zero policies on `outbox`
  (`select count(*) from pg_policies where tablename = 'outbox'` is 0).
- The seed's two questions already produced `uq-notify-<A>` and `uq-notify-<B>` rows (the fixture
  inserts them): exactly one row each, `kind = 'host_new_question'`, `tenant_id` matches, payload
  holds only ids (`payload ?& array['unanswered_question_id','conversation_id']` and no other keys),
  `status = 'pending'`, `attempts = 0`.
- Insert a new guest message plus `record_unanswered_question` as the conversation agent token:
  exactly one new outbox row; calling `record_unanswered_question` again: still one.
- Conflict on the dedupe key: as postgres, insert an outbox row with
  `dedupe_key = 'uq-notify-<new id>'` first, then insert the question with that id; the question
  insert succeeds (`lives_ok`) and there is exactly one outbox row for the key.
- Rollback: `savepoint`, insert a question, `rollback to savepoint`; no outbox row for that id.
- Host message: `answer_unanswered_question` as owner A (or a direct `message_insert_host` insert)
  produces exactly one `guest_host_answer` row with `dedupe_key 'guest-notify-<message id>'` and
  `send_after` between `now() + interval '4 minutes 59 seconds'` and `now() + interval '5 minutes
1 second'` (inside a test transaction `now()` is fixed, so assert equality with
  `now() + interval '5 minutes'`). A guest or assistant message inserts no outbox row.
- Isolation: as guest X, member owner A, staff A, owner B, the stranger, the agent tenant token
  and the agent conversation token: `select count(*) from public.outbox` is 0 (or `throws_ok`
  42501 for the revoked privilege; assert whichever applies, the table privilege is revoked so it
  is `42501`), inserts, updates and deletes throw `42501`. `anon` likewise.
- Functions: `claim_outbox`, `outbox_host_question_email`, `outbox_guest_answer_email` throw
  `42501` for `authenticated` (member and agent) and `anon`; work for `service_role`.
- Claim (as `service_role`, `set local role service_role`): make some rows due (update
  `send_after` to the past as postgres), call `claim_outbox(10)`: returns them, each now
  `sending`, `attempts = 1`, `locked_until = now() + 5 minutes`. A second `claim_outbox(10)` in the
  same transaction returns none of those ids. A `pending` row with `send_after` in the future is
  not claimed. `sent`, `skipped` and `failed` rows are never claimed.
- Reclaim: a row `sending` with `locked_until` in the past is returned by the next claim with
  `attempts` incremented; one with `locked_until` in the future is not.
- `batch_size` is honoured (3 due rows, `claim_outbox(2)` returns 2).
- SKIP LOCKED is in the function body:
  `ok(pg_get_functiondef('public.claim_outbox(integer)'::regprocedure) ilike '%for update skip locked%')`.
  True parallelism is covered by the integration test in step 11 (a single pgTAP transaction
  cannot hold two sessions).
- Context readers: `outbox_host_question_email(<question A>)` returns the emails of owner A and
  staff A (and not owner B), the question text, tenant A's name, unit A's name;
  `outbox_guest_answer_email(<host message id>)` returns `guest-x@test.local`, tenant A's name,
  unit A's id and `read_at` null; after `mark_messages_read` as guest X, `read_at` is not null; for
  a conversation whose unit is gone (`property_unit_id` null, conversation B) `unit_id` is null.
  A non-host message id returns no row.

### 5. pgTAP: `supabase/tests/mark_messages_read.test.sql`

- Setup as postgres: a host message in conversation A (tenant A, guest X).
- As guest X: `mark_messages_read(conv A)` returns the number of unread non-guest messages (the
  seed's assistant reply plus the host message); they now have `read_at`; the guest's own message
  still has `read_at` null; a second call returns 0 and leaves `read_at` unchanged.
- As guest X on conversation B (guest Y's): returns 0 and guest Y's messages stay unread.
- As owner A (member) and as the agent conversation token on conv A: returns 0 / updates nothing.
- Anon: `throws_ok` 42501.
- Direct updates as guest X: `update message set content = ...` throws 42501 (column privilege);
  `update message set read_at = null` on a read row throws 42501; `update message set read_at =
'2000-01-01'` on an unread row stores `now()` (guard), not the given value; updating a guest
  (own) message's `read_at` changes 0 rows (policy).
- Realtime and append-only invariants untouched: `message` still has no delete privilege for
  `authenticated`.

### 6. Update the catalog test

- `supabase/tests/rls_enabled.test.sql`: add `select has_table('public', 'outbox', 'table outbox
exists');` and bump `plan()`. The existing catalog checks (RLS on, tenant_id trigger present, no
  anon or public policy) then cover the new table.
- Check `supabase/tests/message.test.sql` header comment ("nobody but the service role updates"):
  update the wording to mention the guest `read_at` exception; its assertions should still pass
  unchanged.

### 7. Run the database tests

- `yarn supabase db reset`, then `yarn supabase test db`. Fix until green before moving on.

### 8. Worker dependencies

- `yarn workspace guest-communication-agent add nodemailer`
- `yarn workspace guest-communication-agent add -D @types/nodemailer`
- No Resend SDK: Resend is a single `POST https://api.resend.com/emails` with
  `Authorization: Bearer`, `Idempotency-Key` and a JSON body; plain `fetch` keeps it testable.

### 9. Worker modules in `apps/guest-communication-agent/src/outbox/`

- `backoff.ts`:
  - `export const MAX_ATTEMPTS = 5;`
  - `export const RETRY_DELAYS_MINUTES = [1, 5, 15, 60] as const;`
  - `export function failureOutcome(attempts: number): { status: "pending"; retryInMinutes: number } | { status: "failed" }`:
    attempts is the claimed (already incremented) count; `>= MAX_ATTEMPTS` gives `failed`,
    otherwise `RETRY_DELAYS_MINUTES[attempts - 1]` (clamped to the last entry).
- `emails.ts` (pure, no env reads):
  - Types `HostQuestionContext`, `GuestAnswerContext` matching the SQL readers (camelCase).
  - `export interface Email { to: string[]; subject: string; text: string; html: string }`.
  - `hostNewQuestionEmail(ctx, webAppUrl)`: to all recipients; subject like
    `New guest question for <tenant name>`; text and HTML with the agent's `question`, the unit name
    when present, and a link `${webAppUrl}/dashboard/inbox`. No guest message text.
  - `guestHostAnswerEmail(ctx, webAppUrl)`: to the guest; subject like
    `<host name> answered your question`; link `${webAppUrl}/stay/<unit id>` or
    `${webAppUrl}/chats/<conversation id>` when `unitId` is null. No message text.
  - HTML-escape every interpolated value (`&`, `<`, `>`, `"`, `'`); trim a trailing slash from
    `webAppUrl`.
- `providers.ts`:
  - `export interface SendInput extends Email { idempotencyKey: string }` and
    `export interface EmailProvider { send(input: SendInput): Promise<{ providerMessageId: string }> }`.
  - `resendProvider({ apiKey, from, fetchImpl = fetch })`: POST with headers
    `Authorization: Bearer <key>`, `Content-Type: application/json`,
    `Idempotency-Key: <idempotencyKey>`; body `{ from, to, subject, text, html }`; non-2xx throws
    `Error("resend <status>: <short body>")` without echoing the key; returns `{ providerMessageId:
json.id }`.
  - `smtpProvider({ host, port, from, transport? })`: refuses (throws at construction) any host
    other than `127.0.0.1` or `localhost` (never real email locally); `nodemailer.createTransport({
host, port, secure: false })`; sends with `messageId: <${idempotencyKey}@outbox.local>` and a
    header `X-Outbox-Id`; returns `info.messageId`.
  - `emailProviderFromEnv(env = process.env)`: `EMAIL_PROVIDER` `resend` requires `RESEND_API_KEY`
    and `EMAIL_FROM` (throws a clear "Missing environment variable" error otherwise); `smtp` or unset
    uses `SMTP_HOST` (default `127.0.0.1`), `SMTP_PORT` (default `54535`), `EMAIL_FROM` (default a
    local sender such as `Host Issebya <no-reply@localhost>`). Any other value throws.
  - `webAppUrlFromEnv(env)`: `WEB_APP_URL`, required when the provider is `resend`, default
    `http://localhost:3011` for `smtp`.
  - Read env at call time, never at module top level (so `next build` passes without env).
- `outbox-db.ts` (service role via `createAdminClient()`, ids and email context only; comment
  referencing D4 like `sweeper.ts`):
  - `type OutboxRow` (id, tenant_id, kind, payload, attempts, status).
  - `claimOutbox(batchSize)`, `hostQuestionEmailContext(questionId)`,
    `guestAnswerEmailContext(messageId)` via `.rpc(...)`, throwing `[outbox] <fn> failed: <message>`.
  - `markSent(row, providerMessageId)`, `markSkipped(row, reason)`,
    `markRetry(row, retryInMinutes, error)`, `markFailed(row, error)`: `.from("outbox").update(...)
.eq("id", row.id).eq("status", "sending").eq("attempts", row.attempts)` so an outcome from a
    worker whose lease expired and whose row was reclaimed changes nothing. `markRetry` sets
    `status 'pending'`, `send_after` = now + delay (computed in SQL-independent TS from an injected
    clock, ISO string), `locked_until null`, `last_error` truncated to 1000 characters. `markSent`
    sets `sent_at`, `provider_message_id`, `locked_until null`, `last_error null`.
- `process-outbox.ts` (pure orchestration, every dependency injected, unit tested):
  - `export interface OutboxDeps { hostContext; guestContext; provider: EmailProvider; webAppUrl;
markSent; markSkipped; markRetry; markFailed }`.
  - `processOutboxRow(row, deps)` returns `"sent" | "skipped" | "retry" | "failed"`:
    - `host_new_question`: load context; skip (`question_gone`, `question_closed` when status is not
      `open`, `no_recipients`) when appropriate; else build and send.
    - `guest_host_answer`: load context; skip `message_gone` when null, `read` when `readAt` is set
      (no email); else build and send.
    - Unknown kind: `markFailed` (a programming error, never retried).
    - Send with `idempotencyKey: row.id`. Success: `markSent`. A thrown provider or context error:
      `failureOutcome(row.attempts)`, then `markRetry` or `markFailed` with the error message.
      Errors from the `mark*` calls themselves propagate (Inngest retries the step; the provider
      idempotency key covers a resend).
  - `processOutboxBatch(rows, runRow)` maps rows through `runRow` (the worker passes a
    `step.run` per row) and returns counts per outcome.
- `outbox-worker.ts`:
  ```ts
  export const outboxWorkerFunction = inngest.createFunction(
    { id: "outbox-worker", triggers: [{ cron: "* * * * *" }] },
    async ({ step }) => {
      const rows = await step.run("claim", () => claimOutbox(OUTBOX_BATCH_SIZE));
      return processOutboxBatch(rows, (row) =>
        step.run(`send-${row.id}`, () => processOutboxRow(row, liveOutboxDeps())),
      );
    },
  );
  ```
  `liveOutboxDeps()` builds the provider and URL from env at call time. Batch size a named
  constant (for example 20). Note in a short comment: rows claimed by a run that dies are
  reclaimed after `locked_until` by a later run. Follow the AGENTS.md comment rules (landmines
  only, no narrative).

### 10. Worker unit tests in `apps/guest-communication-agent/tests/outbox/`

Mock `@/lib/supabase.js` like `sweeper.unit.test.ts` where a module imports it.

- `backoff.unit.test.ts`: attempts 1..4 give 1, 5, 15, 60 minutes; 5 and above give `failed`.
- `emails.unit.test.ts`: host email goes to every recipient and links to `/dashboard/inbox`;
  guest email links to `/stay/<unit id>`, and to `/chats/<conversation id>` when the unit is gone;
  values are HTML-escaped in `html` and present in `text`; a trailing slash on the base URL does not
  double.
- `providers.unit.test.ts`: Resend sends `Idempotency-Key` equal to the given key and returns
  `id`; a 4xx/5xx throws without the API key in the message; SMTP refuses a non-local host and
  passes the key as `messageId`; `emailProviderFromEnv` picks SMTP by default and Resend when asked,
  throwing on missing `RESEND_API_KEY` or an unknown provider.
- `process-outbox.unit.test.ts` (fakes for every dep):
  - sent: provider called once with `idempotencyKey === row.id`, `markSent` with the provider id.
  - retried with backoff: a throwing provider on attempts 1, 2, 3, 4 calls `markRetry` with 1, 5,
    15, 60 minutes and the error message.
  - failed after 5 attempts: attempts 5 calls `markFailed`, never `markRetry`.
  - skipped when read: `guest_host_answer` with `readAt` set calls `markSkipped("read")` and never
    the provider.
  - skipped when the question is closed or gone, or there are no recipients.
  - reclaimed after `locked_until`: a row handed back by the claim with `status: "sending"` and
    `attempts: 2` is processed (sent) like any other, and a failure uses the attempt-2 delay.
  - a context read error is treated like a send failure (retry with backoff).
  - unknown kind is marked failed.
  - `processOutboxBatch` returns counts per outcome and runs each row through `runRow`.

### 11. Worker integration test (local stack only)

- `tests/outbox/local-service-stack.ts`: like `tenant-agent/local-stack.ts`, reads `API_URL` and
  `SERVICE_ROLE_KEY` from `yarn supabase status -o env`, refuses a non-local URL, never logs a value,
  returns `{ ready: false, reason }` when the stack is not running. Header comment: test-only,
  local-only service role, mirrors `apps/web/scripts/admin-set-plan.ts`.
- `tests/outbox/outbox.integration.test.ts` (`describe.skipIf(!stack.ready)`):
  - Insert (service role) several outbox rows for the demo tenant (`5eed0000-...0001`) with unique
    `dedupe_key` values (`test-<uuid>`), `send_after` in the past; run two `claim_outbox` calls
    concurrently with `Promise.all`; the returned id sets are disjoint and together cover every
    inserted row. Clean up the inserted rows at the end (delete by id).
  - A row `sending` with `locked_until` in the past is reclaimed with `attempts + 1`.
  - Never calls a provider; never sends email.
- Note: claiming may also pick up stray pending rows left by other local tests (for example
  escalations from `escalate.integration.test.ts`); assertions only look at the test's own ids.

### 12. Register the worker

- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: import `outboxWorkerFunction` and
  add it to `functions`.

### 13. Env documentation

- `apps/guest-communication-agent/.env.example`: add a commented block for `EMAIL_PROVIDER`
  (`smtp` locally, `resend` in production), `EMAIL_FROM`, `RESEND_API_KEY` (server secret in Inngest
  and Vercel, never committed), `SMTP_HOST`, `SMTP_PORT` (local Mailpit SMTP 54535, local hosts only),
  `WEB_APP_URL` (base URL of `apps/web` for email links; `http://localhost:3011` locally). Values
  empty. Never write a value into any `.env.development`.

### 14. Read receipts in `apps/web`

- `src/app/stay/[unitId]/actions.ts`: `export async function markMessagesRead(conversationId:
string): Promise<void>`: return early when `!isUuid(conversationId)`; `createClient()` (server,
  user session); `supabase.rpc("mark_messages_read", { conversation_id: conversationId })`; on error
  `failOnDbError(result, "Could not mark messages read")`. No `revalidatePath` (nothing on the page
  changes).
- `src/lib/read-receipts.ts`:
  ```ts
  export function createReadMarker(
    markRead: () => Promise<void>,
    isVisible: () => boolean,
  ): { request(): void };
  ```
  `request()` does nothing when hidden; otherwise runs `markRead`, and while one call is in flight
  further requests collapse into a single follow-up call. Plus
  `export function watchVisibility(doc: Document, onVisible: () => void): () => void` that listens
  to `visibilitychange` and returns the cleanup.
- `src/app/stay/[unitId]/chat-thread.tsx`: create the marker once per `conversationId`
  (`useMemo`), with `isVisible = () => document.visibilityState === "visible"`. In the existing
  subscription effect's `onRow`, after `dispatch`, call `marker.request()` when
  `row.role !== "guest"` (the reload on SUBSCRIBED delivers every row, which covers page load;
  coalescing keeps that to one or two calls). Add one effect that calls `marker.request()` on mount
  and subscribes to `watchVisibility(document, marker.request)` (an external system, so an effect is
  right). No new state.
- `src/lib/read-receipts.unit.test.ts`: marks when visible, never when hidden, a burst of five
  requests yields at most two calls, a request during a call triggers exactly one follow-up,
  `watchVisibility` calls back only on becoming visible and the cleanup removes the listener.
- `src/app/stay/[unitId]/actions.unit.test.ts`: `markMessagesRead` ignores a non-uuid and calls
  `rpc:mark_messages_read` with `{ conversation_id }` for a valid id (fake Supabase, mock pattern
  already used in that file).

### 15. Documentation

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` (one doc for the
  feature):
  - Flow: cause, trigger, outbox row, cron worker, claim, context reader, provider, outcome; the
    two kinds with dedupe keys and payloads; statuses and the retry schedule (1, 5, 15, 60 minutes,
    `failed` after 5 attempts); `skipped` reasons; the attempts guard on outcome updates; the
    service role scope (D4); recipients; links; env vars and providers.
  - Read receipts: `mark_messages_read`, what a guest may update, when the web app calls it.
  - Remaining gap: a crash after the provider accepted the email but before the row is marked
    `sent` resends it on the next claim; Resend's `Idempotency-Key` (the outbox id) prevents a
    duplicate within its 24 hour key window; with SMTP a rare duplicate is accepted.
  - Manual test steps (local): restart the stack once so `smtp_port` takes effect
    (`yarn supabase stop && yarn supabase start`); set the env vars in
    `apps/guest-communication-agent/.env.development`; start the agent stack yourself (never from an
    ADW run); then:
    1. Escalate a question (ask the demo unit's chat something not in the KB); within a minute the
       host email appears in Mailpit at http://127.0.0.1:54534 with a link to `/dashboard/inbox`.
    2. Answer it from the inbox and do not open the chat; after about 5 minutes the guest email
       arrives with the chat link.
    3. Answer another and open the chat within 5 minutes; no guest email, and the row is `skipped`
       (`select status, last_error from outbox where dedupe_key = 'guest-notify-<message id>'` in
       Studio at http://127.0.0.1:54533).
    4. Stop the worker (the agent dev stack), create a question, start it again; the email arrives
       once.
- `supabase/app_docs/unanswered-question-inbox.md`: a short paragraph that inserting a question
  now also writes a `host_new_question` outbox row (trigger), pointing at the new doc.
- `apps/web/app_docs/guest-messages.md`: a short "Read receipts" section (`markMessagesRead`,
  when it is called, the guest's `read_at` privilege).
- `docs/conditional-docs.md`: append to the `apps/guest-communication-agent` section an entry for
  `app_docs/outbox-email-notifications.md` with conditions: when changing the `outbox` table,
  its triggers, `claim_outbox` or the email context functions; when adding a new email kind (M4
  booking emails reuse this); when changing `mark_messages_read`, `message.read_at` privileges or the
  email providers and their env vars. Append to the `supabase` section a pointer to the same doc for
  `outbox` and `mark_messages_read` changes.
- `.adw/project.md` Ports: add that 54535 is the local mail catcher's SMTP port used by the outbox
  worker (inside the reserved range); keep the nine headings untouched.
- `docs/design/multi-tenant.md` D6 and D9: note that the outbox is built (status values, triggers,
  `send_after` instead of `step.sleep` for the 5 minute wait). Facts only, no em-dashes.
- `grep -rn "$(printf '\342\200\224')" <every changed file>` returns nothing.

### 16. Browser coverage

- No E2E suite exists and `apps/web` is not started by ADW (profile: E2E none, review from the diff).
  The only browser-visible change is invisible (a background RPC), so no screenshots are needed;
  the reviewer checks `chat-thread.tsx`, `read-receipts.ts` and their unit tests in the diff. The
  worker lives in `apps/guest-communication-agent`, a webhook service with no browser surface.
  Email rendering is checked by the manual Mailpit steps in the doc.

### 17. Run the Validation Commands

- Run every command in `Validation Commands` below, in order, and fix every failure without
  weakening a rule, type, policy or test.

## Testing Strategy

### Unit Tests

- Worker: `backoff`, `emails`, `providers`, `process-outbox` (Vitest, `*.unit.test.ts` under
  `apps/guest-communication-agent/tests/outbox/`), all with fakes, no network, no database.
- Web: `read-receipts.unit.test.ts` and the extended `actions.unit.test.ts` with
  `fakeSupabase`.

### Test Coverage

- `supabase/tests/outbox.test.sql` (pgTAP): catches a missing or non-transactional outbox write
  (one row per question, none on conflict, none after rollback, one guest row with `send_after` +5
  minutes), any read or write of `outbox` by guests, members, staff, other tenants, the agent or
  anon, a claim that returns the same row twice or skips expired leases, and context readers
  leaking another tenant's members.
- `supabase/tests/mark_messages_read.test.sql` (pgTAP): catches a guest marking another guest's
  conversation, members or agents writing `read_at`, any column other than `read_at` becoming
  writable, and un-reading or backdating.
- `supabase/tests/rls_enabled.test.sql` (pgTAP, extended): fails if `outbox` is missing.
- `apps/guest-communication-agent/tests/outbox/process-outbox.unit.test.ts` (Vitest unit): catches
  wrong outcomes (sent, retry delays 1/5/15/60, failed after 5, skipped when read or closed,
  reclaimed rows) and an idempotency key that is not the outbox id.
- `backoff.unit.test.ts`, `emails.unit.test.ts`, `providers.unit.test.ts` (Vitest unit): catch a
  wrong schedule, wrong links (`/dashboard/inbox`, `/stay/<unit>`, `/chats/<conversation>`), missing
  HTML escaping, a missing `Idempotency-Key` header, and SMTP to a non-local host.
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts` (Vitest integration,
  local Supabase): catches two truly concurrent claims returning the same row (what a single pgTAP
  transaction cannot show).
- `apps/web/src/lib/read-receipts.unit.test.ts` and `actions.unit.test.ts` (Vitest unit): catch the
  chat never marking messages read, marking while hidden, or flooding the RPC on reload.

### Edge Cases

- `record_unanswered_question` called twice for the same message: one question, one outbox row.
- An outbox row with the dedupe key already present: the cause still commits, no second row.
- A question insert rolled back (savepoint or failing transaction): no outbox row.
- Host message inserted by `answer_unanswered_question` replayed with the same `client_message_id`:
  the message is not inserted again, so no second guest row.
- Guest reads the answer before 5 minutes: `skipped` with reason `read`.
- Guest reads it after the email was sent: nothing changes.
- Question answered or dismissed before the host email went out: `skipped` (`question_closed`).
- Question, message, conversation or tenant deleted before the send: context is null, `skipped`;
  tenant deletion cascades the outbox rows away.
- Tenant whose only member left: `skipped` (`no_recipients`).
- Unit deleted: the guest link falls back to `/chats/<conversation id>`.
- Worker crashes after claim: the row stays `sending` until `locked_until` passes, then is
  reclaimed with `attempts + 1`.
- A slow worker finishing after its row was reclaimed: its outcome update matches no row
  (`attempts` guard).
- Provider accepts but the `sent` update fails: the step retries; Resend dedupes by the outbox id.
- Fifth failed attempt: `failed`, never claimed again.
- Batch size 0 or negative: clamped to at least 1; above 100 clamped to 100.
- Hidden tab receives a host message: not marked read until the tab becomes visible.
- Unknown `EMAIL_PROVIDER` or a non-local `SMTP_HOST`: the worker step fails loudly, nothing is sent.

## Acceptance Criteria

- A migration adds `public.outbox` with every column of the issue, UNIQUE `dedupe_key`, index on
  `(status, send_after)`, RLS on with no policies, no privileges for `anon` or `authenticated`.
- Inserting an `unanswered_question` writes exactly one `host_new_question` row
  (`uq-notify-<id>`); a conflict writes none; a rollback leaves none.
- Inserting a `role = 'host'` message writes exactly one `guest_host_answer` row
  (`guest-notify-<message id>`) with `send_after = now() + 5 minutes`; guest and assistant
  messages write none.
- `mark_messages_read(conversation_id)` is security invoker, marks only unread non-guest messages
  of the caller's own conversation, and guests can set only `read_at`, only from null.
- `claim_outbox` uses `FOR UPDATE SKIP LOCKED`, claims due `pending` rows and expired `sending`
  rows, sets `sending`, `locked_until = now() + 5 minutes`, `attempts + 1`; two concurrent claims
  never return the same row; executable by `service_role` only.
- The `outbox-worker` Inngest function runs every minute, skips read guest answers, sends through
  the provider with `outbox.id` as the idempotency key (Resend `Idempotency-Key`; local SMTP to
  Mailpit only), marks `sent` with `sent_at` and `provider_message_id`, retries with 1, 5, 15, 60
  minute backoff and `last_error`, and marks `failed` after 5 attempts.
- Host emails go to every tenant member and link to `/dashboard/inbox`; guest emails go to the
  guest's login email and link to `/stay/<unit id>` or `/chats/<conversation id>`; plain text plus
  simple HTML; no guest message text.
- The guest chat marks messages read on load, on becoming visible, and on new non-guest messages
  while visible.
- `smtp_port = 54535` is enabled under `[inbucket]`; no other port changes.
- The feature doc covers the flow, the remaining gap and the manual steps; the index, the env
  example, the profile and the design doc are updated.
- pgTAP, Vitest (unit and integration), typecheck, lint, prettier, knip and build all pass. No
  em-dashes in any changed file.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn install --immutable` - the lockfile includes the new `nodemailer` dependencies.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types
  of the worker, the server action and the chat thread.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules
  (including the web `@/` import rule and security plugins).
- `yarn prettier --check .` - formatting of every changed file.
- `yarn knip` - no unused exports, files or dependencies (`nodemailer` must be used,
  `@types/nodemailer` resolved).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests
  and, with the local stack running, the integration tests (outbox concurrency, existing escalation
  and web integration tests).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps
  build without email env vars (env read at call time).
- `yarn turbo run build` - unfiltered build, because `supabase/` and repo docs changed too.
- `yarn supabase start` - local stack (idempotent, reuses a running instance).
- `yarn supabase db reset` - applies every migration, including the new one, and the seed.
- `yarn supabase test db` - every pgTAP file, including `outbox.test.sql`,
  `mark_messages_read.test.sql` and the extended `rls_enabled.test.sql`, plus all existing message
  and question tests (regressions from the new grant, policy and triggers).
- `grep -rn "$(printf '\342\200\224')" supabase/migrations supabase/tests supabase/config.toml apps/guest-communication-agent/src/outbox apps/guest-communication-agent/tests/outbox apps/guest-communication-agent/app_docs/outbox-email-notifications.md apps/web/src docs/conditional-docs.md docs/design/multi-tenant.md .adw` - (scoped to the files this feature touches; an older app doc already holds em-dashes) -
  must print nothing (no em-dashes).

## Notes

- New dependencies: `nodemailer` (runtime) and `@types/nodemailer` (dev) in
  `apps/guest-communication-agent`, added with `yarn workspace guest-communication-agent add`. Resend
  is called over `fetch`, no SDK.
- New env vars for `apps/guest-communication-agent` (documented in `.env.example`, values never
  written by the run): `EMAIL_PROVIDER`, `EMAIL_FROM`, `RESEND_API_KEY`, `SMTP_HOST`, `SMTP_PORT`,
  `WEB_APP_URL`. Locally the defaults (SMTP to 127.0.0.1:54535, links to http://localhost:3011) work
  without setting anything; production must set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`,
  `EMAIL_FROM` (a verified Resend domain) and `WEB_APP_URL`.
- The `smtp_port` change only takes effect after the developer restarts the local stack; the run
  leaves the shared stack running and does not restart it. Automated tests never send email.
- The 5 minute guest wait is `send_after` on the row, not D9's `step.sleep`: the cron worker
  picks it up, which survives deploys and needs no long-lived run. The design doc is updated to say
  so.
- The integration test uses the local service role key read from `yarn supabase status -o env`
  (local URL only, never logged), the same exception `apps/web/scripts/admin-set-plan.ts` has; the
  `apps/web` rule against the service role in `src/` is untouched (the web change uses the user's
  session only).
- `message` stays in `supabase_realtime`; read receipt UPDATEs are not delivered to the chat
  because `subscribeToThread` listens to INSERT only.
- Future: M4 booking emails add a `kind`, a trigger and a context reader; digests, preferences,
  unsubscribe, SMS and WhatsApp are out of scope. A post-insert Inngest event to cut the up to one
  minute latency is optional and not in this slice.
- Commits: Conventional Commits; this change spans `supabase/`, two apps and docs, so no scope
  (for example `feat: add outbox email notifications for questions and answers`).
