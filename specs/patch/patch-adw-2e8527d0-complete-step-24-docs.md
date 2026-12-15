# Patch: Write the spec step 24 documentation for the unanswered question inbox

## Metadata

adw_id: `2e8527d0`
review_change_request: `Issue #1: Spec step 24 (Documentation) is not in the diff (git diff origin/develop...HEAD --name-only lists no docs). Missing: supabase/app_docs/unanswered-question-inbox.md, apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md, apps/web/app_docs/host-inbox.md (with the manual steps), the 'Deliberately left out' update in supabase/app_docs/guest-conversation-agent-rls.md (the kb foreign key now exists), and the three entries in docs/conditional-docs.md (supabase, apps/web and apps/guest-communication-agent sections). The acceptance criterion 'manual steps are in apps/web/app_docs/host-inbox.md' therefore fails. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md`
**Issue:** Step 24 was skipped. `git diff origin/develop...HEAD --stat` touches the migration
`20261215154834_unanswered_question_inbox.sql`, pgTAP files, agent and web code, but no file under
`*/app_docs/` and not `docs/conditional-docs.md`. The three feature docs do not exist, the RLS doc
still lists the `kb_document.source_unanswered_question_id` foreign key as left out, and the
acceptance criterion "manual steps are in `apps/web/app_docs/host-inbox.md`" fails.
**Solution:** Docs only, no code or SQL change (same shape as
`specs/patch/patch-adw-55c1327f-complete-step-14-docs.md`). Write the three docs, edit the RLS doc
and append three index entries. Every fact is taken from the code and migration already on this
branch (names checked below). No em-dashes (use a hyphen, comma or colon).

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/unanswered-question-inbox.md` (new)
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` (new)
- `apps/web/app_docs/host-inbox.md` (new)
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

Each new doc uses the header style of `apps/web/app_docs/guest-messages.md`: `# <title>`,
`**ADW ID:** 2e8527d0`, `**Date:** 2026-12-15`, `**Specifications:**` listing
`specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md` and
`specs/patch/patch-adw-2e8527d0-complete-step-24-docs.md`, then `## Overview`. Read the named
source file before writing each section and correct this plan where the code differs.

### Step 1: Write `supabase/app_docs/unanswered-question-inbox.md`

Title "Unanswered questions: table, RLS and the answer transaction". Sections:

- `## Overview`: migration `supabase/migrations/20261215154834_unanswered_question_inbox.sql`
  (issue #51, D2, D3, D4, D9). One row per guest message the agent could not answer.
- `## Table public.unanswered_question`: columns (`id`, `tenant_id`, `conversation_id`,
  `message_id`, `question` 1 to 1000 chars after trim, `status` `open`/`answered`/`dismissed`,
  `answered_by` references `auth.users` on delete set null, `answered_at`, `created_at`); check
  `unanswered_question_closed_fields`; keys: composite `(tenant_id, conversation_id)` to
  `conversation`, `(tenant_id, conversation_id, message_id)` to `message` (both on delete cascade),
  UNIQUE `message_id` (`unanswered_question_message_id_key`, the escalation idempotency key),
  UNIQUE `(tenant_id, id)`; indexes `unanswered_question_tenant_id_status_created_at_idx`,
  `unanswered_question_tenant_id_conversation_id_idx`, `unanswered_question_answered_by_idx`.
- `## Deviation from the design doc`: `docs/design/multi-tenant.md` lists `property_unit_id` and
  `answer`; this slice has neither (the unit comes from the conversation, the answer is the
  `host` message, one source of truth) and adds status `dismissed`.
- `## RLS`: a table with one row per role: member (select, update via
  `unanswered_question_select_member` / `_update_member`), agent conversation token (select,
  insert with `status = 'open'`, `unanswered_question_select_agent` / `_insert_agent`), tenant-only
  agent token, guest and anon (nothing). No delete policy: rows go with their conversation.
- `## Update guard and column privileges`: trigger `unanswered_question_before_write`
  (`private.unanswered_question_before_write()`): insert must point at a `guest` message read
  under RLS (23514 otherwise), forces `open` and null close fields; update keeps `tenant_id`,
  `conversation_id`, `message_id`, `question`, `created_at` (42501), allows only `open` to
  `answered` or `dismissed` (23514 "the question is already closed"), and sets `answered_by =
auth.uid()` and `answered_at = now()`. Plus `unanswered_question_tenant_id_immutable`. Privileges:
  insert, update, delete revoked from `anon` and `authenticated`; `grant insert (tenant_id,
conversation_id, message_id, question)` and `grant update (status)` to `authenticated`.
- `## Functions`: `record_unanswered_question(message_id, question)` (agent conversation token,
  idempotent on `message_id`, a repeat returns the first row unchanged, 42501 otherwise);
  `answer_unanswered_question(question_id, answer, client_message_id, save_to_kb, faq_title,
faq_body, faq_unit_id)` (one transaction: replay by `client_message_id`, `open` to `answered`
  under the row lock so a racing teammate gets `already_answered`, one `host` message, optional
  FAQ `kb_document` once per question, 22023 for a foreign unit, any CHECK failure rolls back the
  whole call; returns jsonb with `message_id`, `kb_document_id`, `kb_content_hash`,
  `kb_updated_at`); `inbox_questions(max_rows default 50)` (open questions newest first, capped at
  200, `unit_name`, `guest_message`, `tenant_name`, `context` = last 6 messages up to the guest
  message); `conversation_host_name(conversation_id)` (security definer, empty `search_path`,
  the tenant name only for that conversation's guest or a member, else null). Security invoker
  unless stated; execute revoked from `public, anon`, granted to `authenticated`.
- `## Realtime`: `unanswered_question` is in `supabase_realtime`; select policies decide per
  subscriber (the dashboard badge).
- `## The kb_document foreign key`: dangling `source_unanswered_question_id` values nulled first
  (with `kb_document_set_updated_at` disabled), then `kb_document_source_unanswered_question_fkey
(tenant_id, source_unanswered_question_id)` to `unanswered_question (tenant_id, id)` `on delete
set null (source_unanswered_question_id)` (PostgreSQL 15+; keeps `tenant_id`, an FAQ never points
  at another tenant's question; deleting a question keeps the FAQ).
- `## Tests`: `unanswered_question.test.sql`, `record_unanswered_question.test.sql`,
  `answer_unanswered_question.test.sql`, `inbox_questions.test.sql`, one line each on what they
  prove; seed of one open question per tenant in `tests.seed_two_tenants()`
  (`00000-test-helpers.sql`); extended table lists in `agent_token.test.sql`,
  `agent_conversation_token.test.sql`, `rls_enabled.test.sql`.

### Step 2: Write `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`

Title "The tenant agent hands unanswered questions to the host". Sections:

- `## Overview`: D9, M2.1. When neither the unit facts nor `search_knowledge_base` answer, the
  agent calls `escalate_to_host` and tells the guest, in the same turn, that the host will reply
  in this chat. Nothing waits; no email (M2.2). Link `tenant-agent-guest-reply.md` and
  `supabase/app_docs/unanswered-question-inbox.md`.
- `## Tool`: `src/tenant-agent/escalate-tool.ts`: `ESCALATE_TO_HOST`, input `{ question }` (trimmed,
  1 to 1000), `escalateToHostTool` without `execute`, registered next to the search tool in
  `reply-model.ts`. The model chooses only the text; the guest message id is the run's
  `data.message_id`. Results: `ESCALATED_TEXT`, `INVALID_QUESTION_TEXT` (no store call),
  `ALREADY_ESCALATED_TEXT`.
- `## Tier and idempotency`: one `steppedSpan` `gen_ai.tool.escalate_to_host`, step id
  `tool-<round>-<index>` (tier one per `AGENTS.md`): the step memo makes a retry reuse the result,
  and the UNIQUE `message_id` behind `AgentStore.escalate` (`agent-db.ts`, RPC
  `record_unanswered_question` with a fresh conversation token, throws on no row) makes a repeat
  return the same row. Span attribute `gca.unanswered_question_id`.
- `## Per-turn guard`: `guest-reply.ts` `runTool` keeps an `escalated` flag; a second call in the
  same turn returns `ALREADY_ESCALATED_TEXT` with no step and no database call.
- `## Prompt rule`: quote the new rule from `prompt.ts` ("If neither the facts nor the search
  results answer the question, call escalate_to_host once ... Never invent an answer."). Host
  answers reach the next turn through `toModelMessages` (`host` row becomes `Host: ...`); a host
  message never triggers a run.
- `## Tests`: `escalate-tool.unit.test.ts`, the `guest-reply.unit.test.ts` cases (search then
  escalate then holding reply, two calls in a turn, retry replay), `prompt.unit.test.ts`,
  `agent-db.unit.test.ts`, `escalate.integration.test.ts` (skips like `kb-search.integration`).

### Step 3: Write `apps/web/app_docs/host-inbox.md`

Title "Host inbox: answer guest questions and save them as FAQ". Sections:

- `## Navigation and badge`: `src/app/dashboard/layout.tsx` renders a nav (Dashboard, Inbox) for a
  user with a membership; `inbox-badge.tsx` starts from `countOpenQuestions` and updates live via
  `subscribeToOpenQuestions` (`src/lib/open-questions-subscription.ts`, channel
  `unanswered_question:open`, recount on SUBSCRIBED and on each change); shows the count only
  above 0, `aria-label` "N open questions".
- `## Inbox`: `inboxPath` `/dashboard/inbox` (`src/app/dashboard/inbox/page.tsx`): login redirect,
  no-membership redirect, `loadInboxQuestions` (`src/lib/inbox.ts`, RPC `inbox_questions`, no
  tenant filter, RLS decides), "No open questions." empty state, per card tenant name (several
  tenants), unit name or "Deleted unit", time, guest message, agent question, context.
- `## Answer and dismiss`: `answer-form.tsx` (`useActionState`, `client_message_id` created once
  per form so a double submit replays), `parseAnswerForm` limits (`src/lib/inbox-form.ts`),
  `answerQuestionAction` / `dismissQuestionAction` (`actions.ts`), outcomes and texts
  (`ANSWERED_TEXT`, `ANSWERED_SAVED_TEXT`, `ALREADY_ANSWERED_TEXT`, `QUESTION_NOT_FOUND_TEXT`);
  `dismissQuestion` filters `status = open` (0 rows is `already_closed`). No guest message event is
  ever sent: a host message never triggers the agent.
- `## FAQ prefill and kb/changed`: "Save to knowledge base" ticked by default; FAQ question from
  `faqTitlePrefill` (cut to 200), FAQ answer mirrors the answer until edited, scope whole property
  or the conversation's unit; after a saved FAQ the action awaits `notifyKbChanged` with the
  returned id, hash and `updated_at` (a lost event is repaired by the hourly kb sweeper).
- `## Guest label`: `senderLabel` in `src/lib/chat-thread.ts` (`You`, `Assistant`,
  `<tenant name> (host)`, fallback `Host (host)`); `chat-thread.tsx` sets `data-role` and styles
  host messages differently; `stay/[unitId]/page.tsx` and `chats/[conversationId]/page.tsx` read
  the name with `conversation_host_name`. Live delivery is the existing `message` Realtime.
- `## Tests`: `inbox.unit.test.ts`, `inbox-form.unit.test.ts`,
  `open-questions-subscription.unit.test.ts`, `dashboard/inbox/actions.unit.test.ts`,
  `chat-thread.unit.test.ts`, the stay and chats page tests; isolation itself is in pgTAP.
- `## Manual steps` (humans only; ADW never starts a dev server), numbered: `yarn supabase start`;
  start the agent stack per `apps/guest-communication-agent/README.md` and the web app, outside
  ADW; as the demo guest open a chat-enabled unit and ask a question the facts and knowledge base
  do not cover; see the holding reply; log in as the host, see the Inbox badge "1"; open
  `/dashboard/inbox`, answer with "Save to knowledge base" ticked; see the guest chat update
  without reload, labelled "<tenant name> (host)"; see the FAQ on the property page; ask again as
  the guest and get the answer from the FAQ; ask a second unknown question and Dismiss it.

### Step 4: Update `supabase/app_docs/guest-conversation-agent-rls.md`

- In `## Deliberately left out`, replace the bullet "The foreign key from
  `kb_document.source_unanswered_question_id` (M2, with `unanswered_question`)." with nothing in
  the list and add after the list one line: "The foreign key from
  `kb_document.source_unanswered_question_id` now exists (migration `20261215154834`, issue #51):
  see `supabase/app_docs/unanswered-question-inbox.md`."
- Add the issue 51 spec to its Specifications list if the doc has one.

### Step 5: Index entries in `docs/conditional-docs.md`, then format

- End of `## supabase` (after the last existing entry of that section):
  ```
  - `supabase/app_docs/unanswered-question-inbox.md`
    - Conditions:
      - When changing `unanswered_question`, its RLS, guard trigger or Realtime publication
      - When changing `record_unanswered_question`, `answer_unanswered_question`, `inbox_questions` or `conversation_host_name`
      - When touching `kb_document.source_unanswered_question_id` or its foreign key
  ```
- End of `## apps/web` (after the `guest-messages.md` entry):
  ```
  - `apps/web/app_docs/host-inbox.md`
    - Conditions:
      - When changing `/dashboard/inbox`, the answer or dismiss actions, or the dashboard navigation and badge
      - When changing how a host answer is saved as FAQ or sends `kb/changed`
      - When changing the host label in the guest chat (`senderLabel`, `conversation_host_name`)
  ```
- End of `## apps/guest-communication-agent` (after the `tenant-agent-kb-search.md` entry, before
  `---`):
  ```
  - `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`
    - Conditions:
      - When changing the `escalate_to_host` tool, `AgentStore.escalate` or the per-turn escalation guard
      - When changing the prompt rule for questions the agent cannot answer
  ```
- `yarn prettier --write supabase/app_docs/unanswered-question-inbox.md apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md apps/web/app_docs/host-inbox.md supabase/app_docs/guest-conversation-agent-rls.md docs/conditional-docs.md specs/patch/patch-adw-2e8527d0-complete-step-24-docs.md`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `ls supabase/app_docs/unanswered-question-inbox.md apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md apps/web/app_docs/host-inbox.md` succeeds; `grep -n "## Manual steps" apps/web/app_docs/host-inbox.md`, `grep -n "unanswered-question-inbox\|host-inbox\|tenant-agent-escalate-to-host" docs/conditional-docs.md` (three matches) and `grep -n "unanswered-question-inbox" supabase/app_docs/guest-conversation-agent-rls.md` print matches.
- `grep -rnP "\x{2014}" supabase/app_docs apps/web/app_docs apps/guest-communication-agent/app_docs docs/conditional-docs.md specs/patch/patch-adw-2e8527d0-complete-step-24-docs.md` prints nothing.
- `yarn prettier --check .` and `yarn knip`.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` and `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` and `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` (no regressions; docs only, no SQL change, so no database run is needed).

## Patch Scope

**Lines of code to change:** about 250 lines of Markdown across 5 files (three new), no code
**Risk level:** low
**Testing required:** file and grep checks, em-dash check, formatting, and the unchanged typecheck, lint, knip, unit and build checks
