# Unanswered questions: table, RLS and the answer transaction

**ADW ID:** 2e8527d0
**Date:** 2026-12-15
**Specifications:**

- `specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md`
- `specs/patch/patch-adw-2e8527d0-complete-step-24-docs.md`
- `specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md`
- `specs/patch/patch-adw-527cccb0-document-m2-1-follow-ups.md`
- `specs/issue-66-adw-7a9798cc-sdlc_planner-fix-answer-follow-up-nits.md`
- `specs/patch/patch-adw-7a9798cc-complete-step-9-docs.md`
- `specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md`
- `specs/patch/patch-adw-0869f9c7-complete-step-9-docs.md`
- `specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md`
- `specs/issue-314-adw-8b085ce2-sdlc_planner-host-email-guest-message-preview.md`

## Overview

Migration `supabase/migrations/20261215154834_unanswered_question_inbox.sql` (issue #51,
`docs/design/multi-tenant.md` D2, D3, D4, D9). A row is a guest message the agent could not
answer, or a direct item: opened by a guest message sent while the tenant was on Free (issue #267, see
"Direct items"). The agent or the database records it, a member of the tenant answers it from the host inbox (the answer is
a `host` message in the guest's conversation, optionally saved as an FAQ) or dismisses it.

## Table public.unanswered_question

| column                   | type          | notes                                                           |
| ------------------------ | ------------- | --------------------------------------------------------------- |
| `id`                     | `uuid`        | primary key                                                     |
| `tenant_id`              | `uuid`        | not null, immutable (`unanswered_question_tenant_id_immutable`) |
| `conversation_id`        | `uuid`        | not null                                                        |
| `message_id`             | `uuid`        | not null, the guest message                                     |
| `question`               | `text`        | 1 to 1000 characters after trim                                 |
| `status`                 | `text`        | `open` (default), `answered` or `dismissed`                     |
| `answered_by`            | `uuid`        | references `auth.users`, on delete set null                     |
| `answered_at`            | `timestamptz` | null while open                                                 |
| `created_at`             | `timestamptz` | default `now()`                                                 |
| `direct`                 | `boolean`     | not null, default false; opened by a guest message sent on Free |
| `last_direct_message_at` | `timestamptz` | null; when the newest `to_host` message was attached            |

- Check `unanswered_question_closed_fields`: `answered_at` is null exactly when the status is
  `open`. `answered_by` is null on a closed row only after its user was deleted.
- Composite foreign keys: `(tenant_id, conversation_id)` to `conversation (tenant_id, id)` and
  `(tenant_id, conversation_id, message_id)` to `message (tenant_id, conversation_id, id)`, both
  on delete cascade. The guest message is in the same conversation and tenant.
- UNIQUE `message_id` (`unanswered_question_message_id_key`): one escalation per guest message,
  the idempotency key of a retried agent run (D3).
- UNIQUE `(tenant_id, id)` (`unanswered_question_tenant_id_id_key`): the target of the
  `kb_document` foreign key below.
- Indexes: `unanswered_question_tenant_id_status_created_at_idx` (the inbox),
  `unanswered_question_tenant_id_conversation_id_idx`, `unanswered_question_answered_by_idx`
  (partial, `answered_by is not null`).
- Partial UNIQUE index `unanswered_question_open_direct_key` on `(conversation_id)` where
  `status = 'open' and direct`: one open direct item per conversation. It covers direct items only,
  because on a paid plan one conversation may hold several open agent questions.

## Deviation from the design doc

`docs/design/multi-tenant.md` lists `property_unit_id` and `answer` on this table. This slice has
neither: the unit comes from the conversation, and the answer is the `host` message in the
conversation (one source of truth). It adds the status `dismissed` for a question the host closes
without an answer.

## RLS

| role                     | select                                                | insert                                                                   | update                              |
| ------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------- |
| member of the tenant     | `unanswered_question_select_member`                   | no                                                                       | `unanswered_question_update_member` |
| agent conversation token | `unanswered_question_select_agent` (its conversation) | `unanswered_question_insert_agent` (`status = 'open'`, its conversation) | no                                  |
| agent tenant-only token  | no                                                    | no                                                                       | no                                  |
| guest                    | no                                                    | no                                                                       | no                                  |
| anon                     | no                                                    | no                                                                       | no                                  |

No delete policy: rows go with their conversation (on delete cascade).

## Update guard and column privileges

Trigger `unanswered_question_before_write` runs `private.unanswered_question_before_write()`
(security invoker, empty `search_path`) before insert or update:

- Insert: the row must point at a `guest` message (the message read runs under the caller's RLS;
  otherwise 23514). It forces `status = 'open'` and null `answered_by` and `answered_at`.
- Update: `tenant_id`, `conversation_id`, `message_id`, `question` and `created_at` never change
  (42501 "only the status of a question changes"). The status only goes from `open` to
  `answered` or `dismissed` (23514 "the question is already closed"), and the trigger then sets
  `answered_by = auth.uid()` and `answered_at = now()`. An update without a status change keeps
  both for `authenticated`.
- Answered needs a reply (migration `20261215193307_unanswered_question_answer_follow_ups.sql`,
  issue #58): for `authenticated`, an update to `answered` is refused with 23514 unless a `host`
  message in the conversation replies to the question's guest message. So only
  `answer_unanswered_question` closes a question as answered. Dismiss stays a direct
  `update ... set status = 'dismissed'`, allowed by the status column grant.

Also `unanswered_question_tenant_id_immutable` (`private.prevent_tenant_id_change()`).

Privileges: insert, update and delete are revoked from `anon` and `authenticated`; then
`grant insert (tenant_id, conversation_id, message_id, question)` and `grant update (status)` to
`authenticated`. `direct` and `last_direct_message_at` have no grant, so neither a member nor the agent
can write them.

## Direct items (migration 20261223115704)

`supabase/migrations/20261223115704_free_plan_guest_messaging.sql` (issue #267, D9). The trigger
`message_guest_to_inbox` (`private.guest_message_to_inbox()`, security definer) runs after the insert
of a guest message with `to_host` true, in the same transaction, so a message is never stored without
reaching the host.

- Attach: when the conversation has an open item, it sets `last_direct_message_at` on the newest one
  (direct items first). After a downgrade that can be an agent question.
- Open: otherwise it inserts a direct item with the fixed question `New message from the guest`. The
  stored question never holds the guest's words. The host emails show a preview of the latest guest
  message instead (issue #314), because the host needs to see what is asked; it is short and goes only
  to the tenant's own members. Both readers return that message (see "Host email (outbox)").
- Lock order: conversation (`message_guest_before_insert`), then question. Why, and the lock strength:
  `guest-conversation-agent-rls.md`.
- Answering a direct item makes no `eval_candidate` (trigger `unanswered_question_eval_candidate`): it
  says nothing about the assistant.

## Functions

Security invoker unless stated; execute is revoked from `public, anon` and granted to
`authenticated`.

- `record_unanswered_question(message_id, question)`: the agent's only write path. Needs an agent
  conversation token (42501 otherwise, also when the guest message is not visible). Idempotent on
  `message_id`: a repeat, or a racing second call, returns the first row with its question
  unchanged.
- `answer_unanswered_question(question_id, answer, client_message_id, save_to_kb, faq_title,
faq_body, faq_unit_id, faq_secret boolean default false)`: the host's answer in one transaction.
  Replaced by migration `20261215193307_unanswered_question_answer_follow_ups.sql` (issue #58),
  again by `supabase/migrations/20261216061402_answer_question_client_id_scope.sql` (issue #66),
  and again by `supabase/migrations/20261217202053_answer_question_faq_secret.sql` (issue #167),
  which drops the seven-argument overload. In order:
  1. Check the answer: 1 to 4000 characters after `btrim`, else 22023 (the form's limit, now
     enforced by the database too).
  2. Read the question. One the caller cannot see is 42501.
  3. Look up the host message of this question: a repeat counts only when a message matches the
     conversation, the `client_message_id`, `role = 'host'` and `reply_to_message_id` equal to
     the question's guest message (`message_id`). A replay returns the first result and changes
     nothing. A guest or assistant message, or a host reply to another question, holding the same
     client id is never returned as a replay.
  4. Lock the row (`select ... for update`), then repeat the same scoped lookup: a double submit
     that waited on the lock returns the first result.
  5. Check the status: a teammate who lost gets `{"status": "already_answered"}`.
  6. Insert one `host` message replying to the guest message with
     `on conflict on constraint message_conversation_id_client_message_id_key do nothing`. When it
     inserted nothing and the scoped lookup finds no host reply to this question, the client id is already used by another
     message and the call is refused with 23505 ("the client_message_id is already used by another
     message") before the status update and the FAQ insert, so the question stays `open`.
     Otherwise update the status to `answered` (the trigger finds that message).
  7. When `save_to_kb`, insert one FAQ `kb_document` per question
     (`source_unanswered_question_id`). An FAQ unit other than the conversation's unit is 22023.
     When `faq_title` is null the title falls back to `left(btrim(question), 200)`, so a long
     question never breaks the 200-character title check. The FAQ `kb_document.secret` is
     `faq_secret` (`coalesce(..., false)`), so old seven-argument calls still work through the
     default.

  Any error, including a CHECK failure, rolls the whole call back. Returns jsonb with `status`,
  `message_id`, `kb_document_id`, `kb_content_hash` and `kb_updated_at`.

- `inbox_questions(max_rows default 50)`: the open questions of the caller's tenants, newest
  first, capped at 200, with `tenant_name`, `unit_name` (null for a deleted unit),
  `guest_message`, `question` and `context` (the last 6 messages of the conversation up to and
  including the guest message, plus every `to_host` message since, each once, oldest first). RLS
  decides every row. The web app no longer calls it (issue #298): the host inbox reads the
  tables directly under RLS (`apps/web/app_docs/host-inbox.md`).
- `conversation_host_name(conversation_id)`: security definer with an empty `search_path`
  (guests cannot read `tenant`). Returns the tenant name only to the conversation's guest or a
  member of its tenant, null otherwise.

## Host email (outbox)

Inserting a question also writes one `host_new_question` outbox row (dedupe key `uq-notify-<id>`)
through the AFTER INSERT trigger `unanswered_question_outbox` (security definer, same transaction:
a rolled back question leaves no row). A direct item gets one row like any other question; a message
attached to an open item writes none. Migration `20261215164115_outbox_notifications.sql`; see
`apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

While questions stay open, `private.queue_waiting_question_reminders(as_of)` (issue #264, migration
`20261223095217_host_questions_waiting_reminder.sql`) queues at most one `host_questions_waiting` row
per tenant and step (dedupe key `host-waiting-<tenant_id>-<anchor epoch seconds>-<step>`). The anchor
is the oldest open question's `created_at` or the tenant's `max(answered_at)`, whichever is newer.
The status trigger sets `answered_at` on dismiss too, so a dismissal restarts the schedule like an
answer. `public.queue_waiting_question_reminders()` is the wrapper the agent's job calls, and
`public.outbox_questions_waiting_email(tenant_id)` reads the questions open at send time; all three
are executable by `service_role` only. Tests: `supabase/tests/host_questions_waiting.test.sql`.

Since migration `20261225102233_host_email_message_preview.sql` (issue #314) both email readers also
read the latest guest message of a direct item's conversation, uncut (the worker cuts it):
`outbox_host_question_email` returns it as `question`, and `outbox_questions_waiting_email` as
`guest_message` next to `conversation_id`, with `question` still the stored text. It is null when there
is no guest message; an agent question never returns one. Tests:
`supabase/tests/host_email_message_preview.test.sql`.

## Realtime

`unanswered_question` is in the `supabase_realtime` publication. Realtime applies the select
policies per subscriber, so the dashboard inbox badge and pages only hears about the caller's tenants. Each
attached message updates `last_direct_message_at`, so an open inbox refreshes for it too.

## The kb_document foreign key

The foreign key `kb_document` waited for since M0.2. First every dangling
`source_unanswered_question_id` is set to null, with `kb_document_set_updated_at` disabled so
`updated_at` does not move. Then `kb_document_source_unanswered_question_fkey (tenant_id,
source_unanswered_question_id)` references `unanswered_question (tenant_id, id)`
`on delete set null (source_unanswered_question_id)` (PostgreSQL 15+). The column list keeps
`tenant_id`; the composite key means an FAQ never points at another tenant's question, and
deleting a question keeps the FAQ.

## Tests

- `supabase/tests/unanswered_question.test.sql`: isolation per role, the insert and update guard,
  column privileges, the `kb_document` foreign key and the Realtime publication.
- `supabase/tests/record_unanswered_question.test.sql`: one question per guest message of the
  token's own conversation; a repeat returns the stored row unchanged.
- `supabase/tests/answer_unanswered_question.test.sql`: one answer per question in one
  transaction, replay by `client_message_id`, `already_answered` for the teammate who lost,
  rollback on any error, FAQ unit check.
- `supabase/tests/answer_unanswered_question_follow_ups.test.sql` (issue #58): a repeated
  `client_message_id` returns the first result, an empty or over-long answer is refused (22023),
  the fallback FAQ title stays within 200 characters, a direct update to `answered` without a
  host message is refused (23514), and dismiss still works.
- `supabase/tests/answer_unanswered_question_client_id_scope.test.sql` (issue #66): reusing the
  client id of Q1's answer for Q2, or the client id of a guest message, is refused with 23505 and
  Q2 stays open; a true double submit on the same question still returns the first result.
- `supabase/tests/inbox_questions.test.sql`: only the caller's tenants' open questions, newest
  first, with context; `conversation_host_name` reaches only the thread's guest and the tenant's
  members.
- `supabase/tests/free_plan_guest_messages.test.sql` (issue #267): several messages make one item and
  one email, who sees the item and who cannot write the new columns, a new item after an answer or a
  dismissal, no `eval_candidate`, and a message attached to an open agent question.
- `supabase/tests/guest_messages_concurrent.test.sql` (issue #267): two first messages at once make one
  item, and a guest message during a host answer does not deadlock and opens a new item.
- `tests.seed_two_tenants()` in `supabase/tests/00000-test-helpers.sql` seeds one open question
  per tenant. The table lists in `agent_token.test.sql`, `agent_conversation_token.test.sql` and
  `rls_enabled.test.sql` include `unanswered_question`.
