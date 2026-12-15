# Feature: M2.1 Escalation: unanswered questions, host inbox, answers saved as FAQ

## Metadata

issue_number: `51`
adw_id: `2e8527d0`
issue_json: `{"number":51,"title":"M2.1 Escalation: unanswered questions, host inbox, answers saved as FAQ"}` (full body in GitHub issue #51)

## Feature Description

When the tenant agent cannot answer a guest from the unit facts and the knowledge base, "I'll ask
the host" becomes real (docs/design/multi-tenant.md D9):

1. The agent calls a new tool `escalate_to_host(question)`. It records one `unanswered_question`
   row per guest message (UNIQUE `message_id`) and the agent tells the guest, in the same turn,
   that the host will reply here. Nothing waits.
2. The host sees the open questions in a new dashboard inbox (`/dashboard/inbox`), with a live
   open-count badge in a new dashboard navigation bar (Realtime on `unanswered_question`).
3. The host answers inside the same conversation through one Postgres transaction
   (`answer_unanswered_question`): the question is marked answered (only once, even with two
   teammates racing), a `host` message is inserted (once per `client_message_id`), and, when
   "save to knowledge base" is ticked (default), an FAQ `kb_document` is created (once per
   question) and embedded through the existing `kb/changed` event.
4. The guest sees the answer live in their chat, labelled with the tenant name plus "(host)" and
   visually different from the assistant. The agent's load step already includes host messages,
   so if the guest continues, the agent knows the answer. A host message never triggers a run.

No emails in this slice (M2.2).

## User Story

As a host (tenant owner or staff)
I want the agent to hand me the questions it cannot answer, answer them in the guest's own
conversation, and save my answer as an FAQ in one click
So that guests never get invented answers or silence, and the agent learns the answer for the
next guest.

## Problem Statement

Today the agent's prompt says "say you will ask the host", but nothing is recorded: the host
never learns about the question, cannot answer it from the dashboard, and the agent will fail
the same question again for the next guest. `kb_document.source_unanswered_question_id` exists
since M0.2 without its foreign key, waiting for this table.

## Solution Statement

- Database (one new migration): table `unanswered_question` with composite tenant foreign keys,
  UNIQUE `message_id`, RLS for members, agent conversation token and nobody else, an update
  guard trigger, column privileges, the inbox index, the Realtime publication, the deferred
  `kb_document` foreign key, and four functions:
  - `public.record_unanswered_question(message_id, question)`: the agent's only write path,
    security invoker, idempotent (`on conflict (message_id) do nothing`, then re-select), modelled
    on `save_assistant_reply`.
  - `public.answer_unanswered_question(...)`: the host's one-transaction answer, security
    invoker, idempotent per `client_message_id`, returns `already_answered` when a teammate won.
  - `public.inbox_questions(max_rows)`: security invoker read of open questions with unit name,
    guest message and the last messages of the conversation; RLS decides the tenant.
  - `public.conversation_host_name(conversation_id)`: security definer, returns the tenant name
    of a conversation the caller is the guest of (or a member of its tenant), for the guest label.
- Agent (`apps/guest-communication-agent/src/tenant-agent/`): `escalate-tool.ts` with
  `escalateToHostTool` and `runEscalateToHost` (one `steppedSpan`, the step memo plus the UNIQUE
  make it retry-safe), `AgentStore.escalate`, the tool registered in `reply-model.ts`, dispatched
  in `guest-reply.ts` with a per-turn "already escalated" guard, and the prompt rule changed.
- Web (`apps/web`): dashboard layout with navigation and a Realtime open-count badge, the inbox
  page, answer and dismiss server actions, FAQ fields prefilled and editable, the `kb/changed`
  event after a saved FAQ, and the guest chat labelling host messages with "<tenant name> (host)".

## Relevant Files

Use these files to implement the feature:

- `.adw/project.md` - profile: commands, Protected rules (never edit an applied migration, local
  Supabase only, no service role in `apps/web/src`).
- `AGENTS.md`, `docs/conditional-docs.md` - conventions; the index gets three new entries.
- `docs/design/multi-tenant.md` - D2 (table, UNIQUE list), D3 (idempotency), D4 (agent token),
  D9 (unanswered question loop), section 7 (testing plan: isolation tests per table).
- `supabase/app_docs/tenant-core-schema.md` - member/owner policy shapes, immutability trigger,
  test helpers.
- `supabase/app_docs/guest-conversation-agent-rls.md` - agent conversation policy shape,
  `save_assistant_reply` (model for `record_unanswered_question`), column privileges,
  `kb_document_write_guard`, test seeds and helpers.
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - `message`, `conversation`,
  `kb_document` definitions (composite keys, `source_unanswered_question_id` UNIQUE).
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - `message_insert_host`,
  member policies, helpers `private.agent_tenant_id()`.
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql` - agent conversation
  policies, `private.agent_conversation_id()`, `save_assistant_reply` pattern.
- `supabase/migrations/20261214195818_guest_send_message_realtime.sql` - `send_guest_message`
  idempotency pattern and `alter publication supabase_realtime add table`.
- `supabase/migrations/20261215094411_kb_embeddings_match_kb.sql` - `kb_document` column grants
  and the write guard (FAQ insert must pass it as a member).
- `supabase/tests/00000-test-helpers.sql` - `seed_two_tenants`, `authenticate_as`,
  `authenticate_as_agent(tenant, conversation)`, `tables_with_rows_of_tenant`.
- `supabase/tests/save_assistant_reply.test.sql`, `supabase/tests/message.test.sql`,
  `supabase/tests/kb_document.test.sql`, `supabase/tests/agent_token.test.sql`,
  `supabase/tests/agent_conversation_token.test.sql`, `supabase/tests/host_b_isolation.test.sql`,
  `supabase/tests/rls_enabled.test.sql` - models for the new pgTAP files; catalog-driven ones may
  need their expected table lists adapted once the seed has questions.
- `apps/guest-communication-agent/AGENTS.md` - tool tiers, `steppedSpan`, comment rules.
- `apps/guest-communication-agent/ENGINEERING.md` - agent loop and tools.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`,
  `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` - tenant agent, token,
  search tool, `kb/changed`.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - tool loop to extend.
- `apps/guest-communication-agent/src/tenant-agent/search-tool.ts` - model for the new tool.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - tool registration.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - prompt rule; `toModelMessages`
  already maps `host` rows to `Host: ...`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `AgentStore`; `load` already
  reads host messages.
- `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts`,
  `guest-reply.unit.test.ts`, `search-tool.unit.test.ts`, `prompt.unit.test.ts`,
  `agent-db.unit.test.ts`, `kb-search.integration.test.ts`, `local-stack.ts`,
  `memoizing-step.ts` - test harnesses to extend.
- `apps/web/AGENTS.md` - web rules (server actions only, `failOnDbError`, `isUuid`, `@/` imports,
  routes in `src/lib/routes.ts`, no tenant filters).
- `apps/web/app_docs/host-content-edits.md`, `apps/web/app_docs/guest-messages.md`,
  `apps/web/app_docs/login.md` - dashboard forms, Realtime thread, auth error handling.
- `apps/web/src/app/dashboard/page.tsx` - current dashboard (no layout yet).
- `apps/web/src/app/dashboard/kb/actions.ts`, `apps/web/src/app/dashboard/kb-form.tsx`,
  `apps/web/src/app/dashboard/form-message.tsx`, `apps/web/src/lib/form-state.ts` - form and
  action patterns (`useActionState`, `nextFormState`).
- `apps/web/src/lib/kb-events.ts` - `notifyKbChanged` for the new FAQ.
- `apps/web/src/lib/routes.ts` - add `inboxPath`.
- `apps/web/src/lib/thread-subscription.ts` (+ unit test) - Realtime subscribe/reload pattern for
  the badge.
- `apps/web/src/lib/chat-thread.ts`, `apps/web/src/app/stay/[unitId]/chat-thread.tsx`,
  `apps/web/src/app/stay/[unitId]/page.tsx`, `apps/web/src/app/chats/[conversationId]/page.tsx` -
  guest chat rendering, to add the host label.
- `apps/web/src/testing/fake-supabase.ts` - needs `rpc` and `in`/`count` support for new tests.
- `apps/web/src/lib/supabase/db-failure.ts`, `apps/web/src/lib/db-errors.ts`,
  `apps/web/src/lib/uuid.ts`, `apps/web/src/lib/profiles.ts` (`loadMemberTenants`).

### New Files

- `supabase/migrations/<timestamp>_unanswered_question_inbox.sql` (created with
  `yarn supabase migration new unanswered_question_inbox`).
- `supabase/tests/unanswered_question.test.sql` - table, RLS, isolation, UNIQUE, FK, guard.
- `supabase/tests/record_unanswered_question.test.sql` - agent write path.
- `supabase/tests/answer_unanswered_question.test.sql` - host answer transaction.
- `supabase/tests/inbox_questions.test.sql` - inbox read and `conversation_host_name`.
- `supabase/app_docs/unanswered-question-inbox.md` - database doc.
- `apps/guest-communication-agent/src/tenant-agent/escalate-tool.ts`
- `apps/guest-communication-agent/tests/tenant-agent/escalate-tool.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/escalate.integration.test.ts`
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`
- `apps/web/src/lib/inbox.ts` - data functions (load, answer, dismiss, open count).
- `apps/web/src/lib/inbox.unit.test.ts`
- `apps/web/src/lib/inbox-form.ts` - pure form parsing and prefill helpers.
- `apps/web/src/lib/inbox-form.unit.test.ts`
- `apps/web/src/lib/open-questions-subscription.ts` - Realtime badge subscription.
- `apps/web/src/lib/open-questions-subscription.unit.test.ts`
- `apps/web/src/app/dashboard/layout.tsx` - dashboard navigation with the badge.
- `apps/web/src/app/dashboard/inbox-badge.tsx` - client component.
- `apps/web/src/app/dashboard/inbox/page.tsx`
- `apps/web/src/app/dashboard/inbox/actions.ts`
- `apps/web/src/app/dashboard/inbox/actions.unit.test.ts`
- `apps/web/src/app/dashboard/inbox/answer-form.tsx` - client component.
- `apps/web/app_docs/host-inbox.md` - feature doc with manual steps.

## Implementation Plan

### Phase 1: Foundation

The migration and its pgTAP tests: table, keys, RLS, guard, privileges, index, Realtime, the
`kb_document` foreign key and the four functions. Everything else builds on these contracts.

### Phase 2: Core Implementation

The agent tool (store method, tool, dispatch, prompt) with unit and integration tests; the web
inbox data layer, actions, pages, badge and answer form with unit tests.

### Phase 3: Integration

Guest chat host label, `kb/changed` after a saved FAQ, docs, conditional-docs index, full
validation including `supabase db reset` and `supabase test db`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration file

- `yarn supabase migration new unanswered_question_inbox`. Never edit an existing migration.
- Header comment: what it adds and why (issue #51, D2, D3, D4, D9). No em-dashes.

### 2. Table `public.unanswered_question`

- Columns: `id uuid primary key default gen_random_uuid()`, `tenant_id uuid not null`,
  `conversation_id uuid not null`, `message_id uuid not null`, `question text not null check
(char_length(btrim(question)) between 1 and 1000)`, `status text not null default 'open' check
(status in ('open', 'answered', 'dismissed'))`, `answered_by uuid null references auth.users (id)
on delete set null`, `answered_at timestamptz null`, `created_at timestamptz not null default now()`.
- Check `unanswered_question_closed_fields`: `(status = 'open') = (answered_at is null)` (an open
  row has no close time; a closed one has it). `answered_by` may be null on a closed row only
  after its user was deleted.
- Constraints: `unanswered_question_conversation_fkey foreign key (tenant_id, conversation_id)
references public.conversation (tenant_id, id) on delete cascade`;
  `unanswered_question_message_fkey foreign key (tenant_id, conversation_id, message_id)
references public.message (tenant_id, conversation_id, id) on delete cascade` (the message is
  in the same conversation and tenant); `unanswered_question_message_id_key unique (message_id)`;
  `unanswered_question_tenant_id_id_key unique (tenant_id, id)` (target of the kb foreign key).
- Index `unanswered_question_tenant_id_status_created_at_idx on (tenant_id, status, created_at)`;
  index `(tenant_id, conversation_id)` for the conversation foreign key; index `(answered_by)`
  where not null for the `auth.users` key.
- Trigger `unanswered_question_tenant_id_immutable` (`private.prevent_tenant_id_change()`), so
  `rls_enabled.test.sql`'s catalog check passes.
- Trigger `unanswered_question_before_write` (`private.unanswered_question_before_write()`, plpgsql,
  security invoker, `search_path = ''`):
  - on insert: refuse (23514 "an escalation must point at a guest message") when `message_id` is
    not a `guest` message (read under RLS, so another tenant's id fails as well); force
    `status = 'open'`, `answered_by = null`, `answered_at = null`.
  - on update: `tenant_id`, `conversation_id`, `message_id`, `question`, `created_at` unchanged
    (raise 42501 otherwise, belt and braces with the column grants); `status` only moves from
    `open` to `answered` or `dismissed` (raise 23514 "the question is already closed" for any
    other transition); on that move set `answered_by = auth.uid()` and `answered_at = now()`
    (the caller cannot choose either; a dismiss records who closed it and when).
- Comment on the table.

### 3. RLS, privileges, Realtime

- `alter table ... enable row level security`.
- Policies, all `to authenticated`, shapes from `guest-conversation-agent-rls.md`:
  - `unanswered_question_select_member` (member shape).
  - `unanswered_question_update_member`: `using` and `with check` member shape.
  - `unanswered_question_select_agent` and `unanswered_question_insert_agent`: agent conversation
    shape (`tenant_id = (select private.agent_tenant_id()) and conversation_id = (select
private.agent_conversation_id())`). The insert also requires `status = 'open'`.
  - No guest policy, no anon policy, no delete policy (rows go with their conversation).
- Privileges: `revoke insert, update, delete on public.unanswered_question from anon,
authenticated`; `grant insert (tenant_id, conversation_id, message_id, question)` and
  `grant update (status)` to `authenticated`. `answered_by` and `answered_at` are set only by the
  trigger.
- `alter publication supabase_realtime add table public.unanswered_question;` (Realtime evaluates
  the select policies per subscriber, so a member only gets their tenant's rows and a guest gets
  none).

### 4. The deferred `kb_document` foreign key

- Before adding it, null any `source_unanswered_question_id` that references nothing (there is no
  table yet, so every non-null value is dangling; the migration does it with
  `kb_document_set_updated_at` disabled, like the hash backfill in `20261215094411`).
- `alter table public.kb_document add constraint kb_document_source_unanswered_question_fkey
foreign key (tenant_id, source_unanswered_question_id) references public.unanswered_question
(tenant_id, id) on delete set null (source_unanswered_question_id);` The column list keeps
  `tenant_id` (a plain SET NULL would null it). The composite key guarantees an FAQ never points
  at another tenant's question. Index `kb_document_source_unanswered_question_id_key` (the UNIQUE)
  already covers the referencing column.

### 5. `public.record_unanswered_question(message_id uuid, question text) returns public.unanswered_question`

- plpgsql, security invoker, `search_path = ''`. Mirror `save_assistant_reply`:
  - raise 42501 when `private.agent_tenant_id()` or `private.agent_conversation_id()` is null;
  - read the guest message under RLS (`role = 'guest'`, the token's conversation); not visible:
    42501 "message not found";
  - insert (`tenant_id`, `conversation_id` from the message row, `message_id`, `btrim(question)`)
    `on conflict on constraint unanswered_question_message_id_key do nothing`;
  - re-select by `message_id` and return it (a repeat returns the first row, question unchanged).
- `revoke all ... from public, anon; grant execute ... to authenticated`.

### 6. `public.answer_unanswered_question(...) returns jsonb`

- Signature: `(question_id uuid, answer text, client_message_id uuid, save_to_kb boolean,
faq_title text default null, faq_body text default null, faq_unit_id uuid default null)`.
- plpgsql, security invoker, `search_path = ''`, one transaction (the function call):
  1. raise 42501 when `auth.uid()` is null or the caller is an agent token.
  2. `select` the question under RLS (members only see their tenant's); not found: 42501
     "question not found" (tenant B's member and guests land here).
  3. Idempotent replay: if a `host` message with (`conversation_id`, `client_message_id`) exists,
     return `{"status": "answered", "message_id", "kb_document_id", "kb_content_hash",
"kb_updated_at"}` for it and the FAQ whose `source_unanswered_question_id` is this question
     (nulls when none). A double submit therefore returns the first result and inserts nothing.
  4. `update public.unanswered_question set status = 'answered' where id = question_id and status
= 'open' returning id`. Zero rows: return `{"status": "already_answered"}` and change
     nothing. Concurrency: the second transaction waits on the row lock and then re-evaluates
     `status = 'open'`, so exactly one wins (read committed).
  5. Insert the `host` message: tenant and conversation from the question,
     `reply_to_message_id = message_id`, `content = btrim(answer)`, `client_message_id`; `on
conflict on constraint message_conversation_id_client_message_id_key do nothing`; re-select.
     The existing `message_insert_host` policy and `message_reply_to_guest_message` trigger apply.
  6. When `save_to_kb`: validate `faq_unit_id` is null or equals the conversation's
     `property_unit_id` (else 22023 "the FAQ unit must be the conversation's unit"); insert
     `kb_document (tenant_id, property_id from the conversation, property_unit_id = faq_unit_id,
kind = 'faq', title = btrim(coalesce(faq_title, question)), body = btrim(coalesce(faq_body,
answer)), source_unanswered_question_id = question_id)` `on conflict on constraint
kb_document_source_unanswered_question_id_key do nothing`; re-select `id, content_hash,
updated_at` by source id. The member insert policy and the write guard apply (members may
     set these columns). Length CHECKs (title 1 to 200, message 1 to 20000) raise 23514, which
     rolls back the whole call.
  7. Return `{"status": "answered", ...}` as in step 3.
- `revoke all ... from public, anon; grant execute ... to authenticated`.

### 7. `public.inbox_questions(max_rows int default 50)`

- `returns table (id uuid, tenant_id uuid, tenant_name text, conversation_id uuid, property_id
uuid, property_unit_id uuid, unit_name text, guest_message text, question text, created_at
timestamptz, context jsonb)`; sql, stable, security invoker, `search_path = ''`.
- Open questions newest first (`order by created_at desc, id`), at most `least(max_rows, 200)`.
  `unit_name` via left join on `property_unit` (null for a deleted unit); `guest_message` from the
  message row; `context` the last 6 messages of the conversation up to and including the guest
  message, oldest first, as `[{role, content, created_at}]` (lateral subquery). RLS decides every
  row: a guest or another tenant's member gets nothing.
- `revoke all ... from public, anon; grant execute ... to authenticated`.

### 8. `public.conversation_host_name(conversation_id uuid) returns text`

- sql, stable, **security definer**, `search_path = ''`: `tenant.name` of the conversation when
  its `guest_id` is in `private.current_guest_ids()` or its tenant is in
  `private.member_tenant_ids()`; null otherwise. Lists nothing, reveals only one name to the one
  guest of the thread (guests cannot read `tenant`).
- `revoke all ... from public, anon; grant execute ... to authenticated`.

### 9. Test seed

- Extend `tests.seed_two_tenants()` in `supabase/tests/00000-test-helpers.sql` (a test helper,
  not a migration) with one open question per tenant: A `00000000-0000-0000-0008-00000000000a`
  on guest message A, B `00000000-0000-0000-0008-00000000000b` on guest message B. Update its
  header comment.
- Run `yarn supabase db reset && yarn supabase test db`; adapt expected table lists in the
  catalog-driven tests (`agent_token.test.sql`, `agent_conversation_token.test.sql`,
  `host_b_isolation.test.sql` and any other that lists tables) so they include
  `unanswered_question` where the role may read it and keep it out where it may not (a
  tenant-only agent token sees none). Never weaken an assertion; only extend lists.

### 10. pgTAP: `supabase/tests/unanswered_question.test.sql`

- Table, columns, RLS enabled, policies exist; `has_fk` / catalog check that
  `kb_document_source_unanswered_question_fkey` exists and deleting a question sets the FAQ's
  source to null but keeps the FAQ and its `tenant_id`.
- The inbox index exists; the table is in `supabase_realtime`.
- Guest X and guest Y, and anon, read 0 rows; owner A and staff A read A's row only; owner B reads
  B's only; owner B updating A's row changes 0 rows.
- Members cannot insert (42501); the agent token of conversation A inserts for guest message A
  only; for conversation B or with tenant B's id: 42501; for an assistant message: 23514; a
  second insert for the same `message_id` raises 23505 (the direct UNIQUE).
- A member's update of `question`, `message_id`, `conversation_id`, `tenant_id`: 42501;
  `answered_by` set to someone else: 42501 (no column privilege); `status` back to `open` from
  `answered`: 23514; `open` to `dismissed` sets `answered_by = auth.uid()` and `answered_at`.
- Question length 0 and 1001: 23514.

### 11. pgTAP: `supabase/tests/record_unanswered_question.test.sql`

- Two calls for the same guest message return the same id and leave one row; the second call's
  different text does not change `question`.
- Another conversation's message (42501), a tenant-only token (42501), a guest or member user
  (42501), an assistant message (42501 not found, it filters `role = 'guest'`).

### 12. pgTAP: `supabase/tests/answer_unanswered_question.test.sql`

- Owner A answers with `save_to_kb = true`: result `answered`; question `answered`,
  `answered_by` = owner A; one `host` message with `reply_to_message_id` = guest message A and the
  client id; one `kb_document` `kind = 'faq'`, whole property, source = the question, title and
  body as given, `content_hash` set.
- Same call again (double submit, same `client_message_id`): `answered`, same message and kb ids,
  still one host message and one FAQ.
- Staff A with a different `client_message_id` after that ("concurrent" loser, sequential in one
  transaction): `already_answered`, no new message, no new FAQ.
- `save_to_kb = false` on a fresh question: answered, a message, no `kb_document`.
- `faq_unit_id` = unit A works; another unit: 22023 and nothing changes (status still open, no
  message).
- A dismissed question: `already_answered`, no message.
- Owner B on A's question: 42501, nothing changes; a guest: 42501; anon: no execute.
- A title over 200 chars: 23514 and the question stays `open` (whole call rolled back).

### 13. pgTAP: `supabase/tests/inbox_questions.test.sql`

- Owner A sees A's open question with `unit_name = 'Unit A'`, the guest message, `tenant_name`,
  and `context` ending with the guest message; owner B sees only B's; guest X and the stranger see
  none; an answered or dismissed question disappears; newest first; `max_rows` is honoured.
- `conversation_host_name`: guest X gets 'Tenant A' for conversation A and null for B; owner A
  gets 'Tenant A'; the stranger gets null; it is security definer with empty `search_path`.

### 14. Agent store: `AgentStore.escalate`

- In `agent-db.ts` add `escalate(messageId: string, question: string): Promise<string>`: calls
  `record_unanswered_question` with a freshly minted conversation token, `failOn` the error,
  returns the row id (throw when no row, so the step retries).
- Extend `tests/tenant-agent/fake-agent-db.ts` (`resolverFor`) to answer
  `rpc:record_unanswered_question` and record calls; add an `agent-db.unit.test.ts` case.

### 15. Tool `escalate_to_host`

- `src/tenant-agent/escalate-tool.ts`, modelled on `search-tool.ts`:
  - `ESCALATE_TO_HOST = "escalate_to_host"`; input schema `z.object({ question:
z.string().trim().min(1).max(1000) })`; `escalateToHostTool = tool({ description, inputSchema
})` without `execute`. Description: call it when neither the facts nor the knowledge base
    answer the guest; pass the guest's question as a short self-contained sentence.
  - `runEscalateToHost({ input, messageId, step, stepId, traceAnchor, attributes, deps: { store }
})`: one `steppedSpan` named `gen_ai.tool.escalate_to_host` (tier one: the step memo plus the
    UNIQUE make a retry harmless, see `AGENTS.md`). The guest message id comes from the run's
    event, never from the model. Returns `ESCALATED_TEXT` ("The host has been asked and will
    reply in this chat. Tell the guest that, briefly.") or `INVALID_QUESTION_TEXT`.
- `reply-model.ts`: register both tools.
- `guest-reply.ts`: dispatch `ESCALATE_TO_HOST` to `runEscalateToHost` with `data.message_id`;
  keep a per-turn `escalated` flag: a second escalate call in the same turn returns
  `ALREADY_ESCALATED_TEXT` without a step or database call. Extend `GuestReplyDeps` only through
  the existing `store`.
- `prompt.ts`: replace the rule "say you will ask the host..." with "If neither the facts nor the
  search results answer the question, call escalate_to_host once with the guest's question, then
  tell the guest the host will reply here. Never invent an answer." Keep every other rule.

### 16. Agent tests

- `escalate-tool.unit.test.ts`: valid input calls `store.escalate(messageId, question)` once and
  returns the escalated text; invalid input returns the invalid text without a store call; the
  span name and the step id are used (via `memoizingStep`).
- `guest-reply.unit.test.ts` (mocked model):
  - round 0 `search_knowledge_base`, empty matches; round 1 `escalate_to_host`; round 2 the
    holding text: `store.escalate` called once with the run's message id, the saved reply is the
    holding text, and the turn messages hold both tool results.
  - the model calls `escalate_to_host` twice in one turn: one store call, the second result is
    the already-escalated text.
  - replay with `memoizingStep` (a retry after the save step failed once): `store.escalate` still
    called once.
- `prompt.unit.test.ts`: the system prompt names `escalate_to_host`; `toModelMessages` maps a
  `host` row to an assistant message `Host: ...` (keep or add).
- `escalate.integration.test.ts` (skipped like `kb-search.integration.test.ts` when the stack is
  down or the `kid` is not published): seed a guest message through the local stack helpers,
  call `createAgentStore(...).escalate` twice, the second returns the same id; a store of another
  conversation of the same tenant gets an error for that message id.

### 17. Web data layer `src/lib/inbox.ts`

- Types `InboxQuestion` (fields of `inbox_questions`, `context` typed) and functions, all as the
  logged-in user, no tenant filter:
  - `loadInboxQuestions(supabase)`: `rpc("inbox_questions")`, `failOnDbError` on error.
  - `countOpenQuestions(supabase)`: `from("unanswered_question").select("id", { count: "exact",
head: true }).eq("status", "open")`.
  - `answerQuestion(supabase, questionId, value)`: `rpc("answer_unanswered_question", ...)`;
    returns `{status: "answered", kb: {id, contentHash, updatedAt} | null}`,
    `{status: "already_answered"}`, `{status: "not_found"}` (42501), `{status: "error", error}`
    (23514, 22023, other); auth errors through `failOnDbError`.
  - `dismissQuestion(supabase, questionId)`: `update({ status: "dismissed" }).eq("id",
questionId).eq("status", "open").select("id")`; 0 rows is `already_answered` (or not found).
- Extend `src/testing/fake-supabase.ts` with `rpc(name, args)` (recorded as table `rpc:<name>`,
  op `select`) and the chain methods the new code uses (`in`, `select` options with `count`,
  `head`), without changing existing behaviour.

### 18. Web form helpers `src/lib/inbox-form.ts`

- `parseAnswerForm(formData)`: `answer` 1 to 4000 after trim; `client_message_id` a uuid;
  `save_to_kb` checkbox (`"on"`); when saving, `faq_title` 1 to 200, `faq_body` 1 to 4000,
  `faq_scope` `"property"` or a uuid (the conversation's unit) mapped to `faqUnitId`. Returns
  `{ ok, value | error, values }` like `parseKbForm`.
- `faqTitlePrefill(question)`: trimmed, cut to 200 characters.
- Texts: `ALREADY_ANSWERED_TEXT = "A teammate already answered or dismissed this question."`,
  `ANSWERED_TEXT = "Answer sent."`, `ANSWERED_SAVED_TEXT = "Answer sent and saved to the
knowledge base."`, `DISMISSED_TEXT`.

### 19. Routes and dashboard navigation

- `routes.ts`: `export const inboxPath = "/dashboard/inbox";` (already protected by the
  `/dashboard` prefix). Add to `routes.unit.test.ts` if paths are tested there.
- `src/app/dashboard/layout.tsx` (server): when there is a user and a membership, render a
  `<nav>` with links "Dashboard" and "Inbox" plus `<InboxBadge initialCount={...} />` (initial
  count from `countOpenQuestions`), then `children`. Pages keep their own auth redirects.
- `src/lib/open-questions-subscription.ts`: `subscribeToOpenQuestions(supabase, onCount)` like
  `subscribeToThread`: `realtime.setAuth`, channel `unanswered_question:open` listening to
  `postgres_changes` `event: "*"` on `public.unanswered_question`; on `SUBSCRIBED` and on every
  change re-run the head count and call `onCount`; returns the cleanup. A failed recount is left
  alone.
- `src/app/dashboard/inbox-badge.tsx` (client): `useState(initialCount)`, one `useEffect`
  subscribing (Realtime is an external system), renders `Inbox` count only when above 0, with an
  `aria-label` "N open questions".

### 20. Inbox page and actions

- `src/app/dashboard/inbox/page.tsx`: redirect to login without a user (`next=/dashboard/inbox`),
  to `hostHomePath(0)` without memberships; load questions; empty state "No open questions.";
  per question: tenant name (when the user has several tenants), unit name (or "Deleted unit"),
  time (`created_at` formatted), the guest's message, the agent's `question`, the context
  messages (role labels: Guest, Assistant, Host), the answer form and a Dismiss form.
- `src/app/dashboard/inbox/answer-form.tsx` (client, `useActionState`): `answer` textarea; hidden
  `client_message_id` created once per form instance (`useState(() => crypto.randomUUID())`, kept
  across error retries so a double submit reuses it); "Save to knowledge base" checkbox checked by
  default; FAQ question (prefilled `faqTitlePrefill(question)`), FAQ answer mirroring the answer
  until the host edits it (derived from state, no effect), scope select "Whole property"
  (default) or the conversation's unit (only when it has one); `FormMessage` for the result.
- `src/app/dashboard/inbox/actions.ts` (`"use server"`):
  - `answerQuestionAction(questionId, prev, formData)`: `isUuid` else `notFound()`; parse; call
    `answerQuestion`; on `answered` with a kb row, `await notifyKbChanged({ id, contentHash,
updatedAt })` (a lost event is covered by the hourly kb sweeper); `revalidatePath(inboxPath)`;
    return `nextFormState` with `ANSWERED_TEXT` / `ANSWERED_SAVED_TEXT`; `already_answered` returns
    `ALREADY_ANSWERED_TEXT`; `not_found` the not-found text; errors via `dbErrorText`. Never sends
    the guest message event: a host message never triggers an agent run.
  - `dismissQuestionAction(questionId)`: `isUuid`; `dismissQuestion`; error through
    `failOnDbError`; `revalidatePath(inboxPath)`.

### 21. Web tests

- `inbox.unit.test.ts` (fake client): `loadInboxQuestions` calls the RPC with no tenant argument
  and returns rows as given (RLS filters; isolation itself is proven in pgTAP);
  `countOpenQuestions` filters `status = open`; `answerQuestion` maps `answered` with and without
  kb, `already_answered`, 42501, 23514; `dismissQuestion` maps 1 row and 0 rows.
- `inbox-form.unit.test.ts`: valid with and without save to kb, blank answer, too long title,
  bad client id, scope mapping, prefill cut to 200.
- `open-questions-subscription.unit.test.ts` (fake channel as in
  `thread-subscription.unit.test.ts`): counts on SUBSCRIBED, recounts on each change, passes the
  new count to `onCount` (badge count updates), nothing after cleanup.
- `actions.unit.test.ts` for the inbox (mock `@/lib/supabase/server`, `@/lib/kb-events`,
  `next/cache`, `next/navigation` with `@/` specifiers like `kb/actions.unit.test.ts`): answer
  with save sends one `kb/changed` with the returned id, hash and updated_at; answer without save
  sends none; `already_answered` returns the teammate text and sends nothing; a bad id is
  `notFound`; dismiss updates with `status = open` filter and revalidates.
- `chat-thread.unit.test.ts`: `senderLabel` (below).

### 22. Guest chat host label

- `src/lib/chat-thread.ts`: `senderLabel(role, hostName)`: `guest` "You", `assistant`
  "Assistant", `host` `${hostName ?? "Host"} (host)`.
- `chat-thread.tsx`: new prop `hostName: string | null`; each `<li>` gets `data-role={role}` and
  the label in `<strong>`; host messages get a distinct inline style (for example a left border
  and a different background) so they are visually different from the assistant.
- `stay/[unitId]/page.tsx` and `chats/[conversationId]/page.tsx`: when there is a conversation,
  `rpc("conversation_host_name", { conversation_id })` (error through `failOnDbError`) and pass it
  down. Update their page unit tests for the new RPC call.
- Live delivery needs no change: the host row is a `message` insert, already published and
  filtered by the guest select policy.

### 23. Browser review (no E2E suite: profile says E2E none)

- The reviewer checks from the diff, the plan and the test output (profile Review section); the
  web dev server stays off. If a reviewer runs the app manually per the app doc, the paths are:
  `/dashboard` (navigation shows "Inbox" with a badge "1" after an escalation),
  `/dashboard/inbox` (one card: unit name, time, guest message, agent question, context,
  answer form with the FAQ fields prefilled and "Save to knowledge base" ticked, Dismiss),
  `/stay/<unitId>` as the guest (the answer appears without reload, labelled
  "<tenant name> (host)", styled differently from the assistant). Desktop viewport 1280x800 is
  enough; no responsive behaviour changes. No `e2e/*.md` journey is added: every behaviour is
  covered by pgTAP, Vitest unit and integration tests.

### 24. Documentation

- `supabase/app_docs/unanswered-question-inbox.md`: table, keys, RLS table, guard, privileges,
  the four functions, Realtime, the kb foreign key, tests.
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`: tool, tier,
  per-turn guard, prompt rule, idempotency, tests.
- `apps/web/app_docs/host-inbox.md`: navigation and badge, inbox, answer and dismiss, FAQ
  prefill, `kb/changed`, guest label, and **manual steps**: `yarn supabase start`, log in as the
  demo guest and ask an unknown question on a chat-enabled unit (with the agent stack running per
  its own README, outside ADW), log in as the host, see the badge, answer with save ticked, see
  the guest's chat update and the FAQ on the property page, ask again as the guest and get the
  answer from the FAQ; dismiss a second question.
- Update `supabase/app_docs/guest-conversation-agent-rls.md` "Deliberately left out" (the kb
  foreign key now exists) with a pointer to the new doc.
- `docs/conditional-docs.md`: append one entry at the end of the `supabase`, `apps/web` and
  `apps/guest-communication-agent` sections, each with two or three conditions.

### 25. Validation

- Run every command in `Validation Commands`; fix failures without weakening tests, rules or
  policies. Check the new and changed files for em-dashes (U+2014) with
  `grep -rnP "\x{2014}"` over them; there must be none.

## Testing Strategy

### Unit Tests

- Agent: `escalate-tool.unit.test.ts`; additions to `guest-reply.unit.test.ts`,
  `prompt.unit.test.ts`, `agent-db.unit.test.ts`.
- Web: `inbox.unit.test.ts`, `inbox-form.unit.test.ts`,
  `open-questions-subscription.unit.test.ts`, `dashboard/inbox/actions.unit.test.ts`,
  `chat-thread.unit.test.ts` (label), stay and chats page tests (host name RPC).

### Test Coverage

- pgTAP `unanswered_question.test.sql`: catches a missing table, RLS hole (guest or tenant B
  reads, agent inserts into another conversation), missing UNIQUE `message_id`, mutable
  question columns, forged `answered_by`, missing kb foreign key, missing Realtime publication.
- pgTAP `record_unanswered_question.test.sql`: catches a retried agent escalation creating a
  second row or writing outside its conversation.
- pgTAP `answer_unanswered_question.test.sql`: catches a second answer after a teammate won, a
  double submit creating two host messages or two FAQs, a partial commit on error, cross-tenant
  answering.
- pgTAP `inbox_questions.test.sql`: catches the inbox listing another tenant's or closed
  questions, and the host name leaking to non-participants.
- Vitest `guest-reply.unit.test.ts` (mocked model): catches the tool not wired, called twice in a
  turn, or re-run on retry; the holding reply not saved.
- Vitest `escalate.integration.test.ts`: catches the store and RPC disagreeing about idempotency
  through the real API and token.
- Vitest web `actions.unit.test.ts`, `inbox.unit.test.ts`, `open-questions-subscription.unit.test.ts`:
  catch a missing `kb/changed` after a saved FAQ, a sent event without one, the "already
  answered" message missing, dismiss without the open filter, a badge that never recounts.
- Vitest `chat-thread.unit.test.ts`: catches the host answer shown without "<tenant> (host)".

### Edge Cases

- Two teammates answer at once (row lock, one `already_answered`).
- Double click on Answer (same `client_message_id`): one message, one FAQ, same result.
- Answer to a question whose unit was deleted: FAQ scope only "Whole property"; `unit_name` null.
- Dismiss then answer (and answer then dismiss): the later action reports already answered.
- The agent calls `escalate_to_host` twice in one turn, or a retry replays the step.
- The question is over 200 characters: FAQ title prefill cut to 200, still editable.
- FAQ title or body invalid: nothing committed, question stays open.
- Guest with no access to `tenant` still sees the host name; a stranger gets null.
- A member of several tenants sees each tenant's questions, labelled per tenant.
- `kb/changed` send fails: logged and swallowed; the hourly sweeper embeds the FAQ.
- A host message never triggers a guest-reply run (no event is sent; `check` only looks at guest
  messages).

## Acceptance Criteria

- Migration adds `unanswered_question` with the listed columns, composite tenant foreign keys,
  UNIQUE `message_id`, the `(tenant_id, status, created_at)` index, RLS (members select/update,
  agent conversation token insert/select, guests and anon nothing), immutable columns, the
  Realtime publication and `kb_document_source_unanswered_question_fkey` with `on delete set null`.
- `escalate_to_host` exists in the tenant agent, runs as its own Inngest step, inserts at most one
  row per guest message, and the guest gets the holding reply in the same turn.
- `/dashboard/inbox` lists only the caller's tenants' open questions, newest first, with unit
  name, guest message, agent question, time and recent context; Answer and Dismiss work.
- The dashboard navigation shows a live open-count badge.
- Answering is one transaction: already-answered result with no message when a teammate won;
  one host message per `client_message_id`; one FAQ per question when saved; `kb/changed` sent
  after a saved FAQ.
- The guest sees the answer live, labelled "<tenant name> (host)", visually distinct.
- All pgTAP, agent and web tests listed above pass; typecheck, lint, format, knip and build pass;
  manual steps are in `apps/web/app_docs/host-inbox.md`; no em-dashes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of both apps.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of every changed file, SQL and Markdown included.
- `yarn knip` - no unused export or file left by the new modules.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - Vitest unit and integration tests (integration ones run when the local stack is up).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - production builds.
- `yarn supabase start` - local database (idempotent, this project's own Docker stack).
- `yarn supabase db reset` - rebuilds the local database from migrations including the new one.
- `yarn supabase test db` - every pgTAP file, new and adapted.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - again with the stack running, so the integration tests (including `escalate.integration.test.ts`) actually execute.

## Notes

- No new dependency is needed (`ai`, `zod`, `inngest`, `@supabase/supabase-js` already present).
- `docs/design/multi-tenant.md` lists `property_unit_id` and `answer` on `unanswered_question`;
  this slice follows the issue instead: the unit comes from the conversation and the answer is
  the host message (single source of truth). Status adds `dismissed`. Mention it in the doc.
- The composite `kb_document` key `(tenant_id, source_unanswered_question_id)` is stricter than
  the issue's plain key to `unanswered_question (id)`; it needs PostgreSQL 15+ for the column
  list on SET NULL (local Supabase is 15+).
- Out of scope: emails and the outbox (M2.2), quota escalation (M2.3), `conversation.status`
  changes or human takeover, urgent detection, grouping questions, `booked_guests` (#50).
- The web dev server and the agent dev server are never started by ADW; the manual steps in the
  app doc are for humans.
