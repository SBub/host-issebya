# Patch: document free-plan guest messaging and the rate limit (spec step 13)

## Metadata

adw_id: `71034f1f`
review_change_request: `Issue #1: Spec step 13 (Documentation), which is also item 7 of the issue ('Docs: guest-messages.md and host-inbox.md'), is not implemented. The spec is the only .md file in the diff, and several documents contradict the code (multi-tenant.md section 9, login.md, apps/web/README.md, guest-conversation-agent-rls.md, conditional-docs.md, tenant-agent-other-unit-secrets.md). No document describes message.to_host, direct Inbox items, the partial unique index, the lock order or PT429. Resolution: documentation edits only, every bullet of spec step 13, then yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md`
**Issue:** The code on this branch opens guest messaging on every plan, but no document was updated. Six documents still state the old rule and nothing describes the new routing, Inbox items, locks or limits.
**Solution:** Docs-only change in the 11 existing documents below. Correct each stale passage and add the new facts. No code, test, migration or spec change, and no new document.

Facts to use. The code is the source of truth, so check each one while editing:

- Migration `supabase/migrations/20261223115704_free_plan_guest_messaging.sql` (issue #267).
- **Availability:** `unit_chat_available` and `get_public_unit.chat_available` are the unit's `chat_enabled`, on every plan. False for an unknown unit.
- **Columns:** `message.to_host` (not null, default false; CHECK `message_to_host_is_guest`), `unanswered_question.direct` (not null, default false), `unanswered_question.last_direct_message_at` (nullable). No column grants: members and the agent cannot write the two question columns, and the trigger overwrites whatever a caller sends in `to_host`.
- **Indexes:** partial UNIQUE `unanswered_question_open_direct_key` on `(conversation_id) where status = 'open' and direct`; `message_guest_conversation_id_created_at_idx` for the rate count. The UNIQUE covers direct items only, because on a paid plan one conversation may hold several open agent questions.
- **Trigger `message_guest_before_insert`** (`private.guest_message_before_insert`): locks the conversation, refuses the 21st guest message of a conversation in one hour, sets `to_host` when the plan is `free` at that moment. Only the thread's own guest is counted: another user falls through to the RLS 42501, and the service role is not limited.
- **Trigger `message_guest_to_inbox`** (`private.guest_message_to_inbox`): a `to_host` message attaches to the newest open item (direct items first) by setting `last_direct_message_at`, or opens a direct item with the fixed question `New message from the guest`. Same transaction as the message.
- **Trigger `conversation_guest_before_insert`** (`private.guest_conversation_before_insert`): refuses a guest's 4th new conversation in 24 hours. An existing thread is never refused.
- **`PT429`:** PostgREST answers HTTP 429. `DETAIL` holds the whole seconds to wait.
- **Lock order:** conversation then question; unit (`for key share`) then guest. The conversation and guest locks are `FOR NO KEY UPDATE`, never `FOR UPDATE`: `answer_unanswered_question` locks the question and then takes a key share lock on the conversation, so `FOR UPDATE` could deadlock.
- **Readers:** `unanswered_guest_messages` skips a conversation whose newest guest message is `to_host`; `inbox_questions.context` adds every `to_host` message since the item's message; `outbox_host_question_email` also returns `direct`; answering a direct item makes no `eval_candidate`.
- **Web:** `src/lib/rate-limit.ts`, `src/lib/chat-switch-label.ts`, `src/lib/chat-thread.ts` (`SENT_TO_HOST_TEXT`, `sentToHostNoteKey`, the `limited` action), `src/app/chats/actions.ts`, `src/app/stay/[unitId]/actions.ts`.
- **Agent:** `SkipReason` `sent_to_host`; `HOLDING_REPLY_TEXT` is "The host has been asked. We'll email you when they answer."

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/guest-messages.md`
- `apps/web/app_docs/host-inbox.md`
- `apps/web/app_docs/login.md`
- `apps/web/README.md`
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `supabase/app_docs/unanswered-question-inbox.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

In each `app_docs` file that has a Specifications list, add the spec of issue #267. Keep the files' plain style and never write an em-dash.

### Step 1: Web documents

- `apps/web/app_docs/guest-messages.md`:
  - Add a section "Who answers and the rate limit (issue #267)": the plan is read per message in the database and stored as `to_host`. On Free the message goes to the host's Inbox and `sendMessage` sends no agent event; on a paid plan the agent answers first. An upgrade applies from the next message.
  - The note: `SENT_TO_HOST_TEXT` ("Your message was sent to the host. We'll email you when they answer.") shows once, under the first `toHost` message since the host last wrote, also after a reload. "Typing..." never shows for such a message.
  - The limit: 20 messages per conversation per hour on every plan, also through the Supabase API. `sendGuestMessage` maps `PT429` to `{status: "limited", retryAfterSeconds}`. The chat shows `messageLimitText` (quote it), removes the bubble and puts the text back in the input, before anything typed since. The line clears on the next Send or Retry. A retry of a stored message is never limited.
  - The conversation limit: 3 new conversations per guest per 24 hours. `openStayChat` returns `limited` and the panel shows `conversationLimitText`; `startChat` redirects back to the stay page.
  - Correct the existing bullets: the `sendGuestMessage` results (`toHost`, `limited`), the `threadReducer` actions (`limited`), "It is sent on every `sent` result" and "The browser result stays `{status, id, createdAt}`" in the `agent-events.ts` bullet, the `replyIndicator` rule for a pending message (it follows the previous stored guest message), and step 3 of "How to Use" (the assistant's reply is for a paid plan).
  - Testing: add `rate-limit.unit.test.ts`, `chat-thread.dom.test.tsx` and the Free fixture case of the integration test.
- `apps/web/app_docs/host-inbox.md`:
  - Overview: the inbox also holds messages sent on Free.
  - Add a section "Direct items (issue #267)": the first Free message opens one item, later ones attach to it, and the card shows them all through `context`. An answer or a dismissal closes it and the next message opens a new one. One `host_new_question` email per item, none for an attached message. After a downgrade a message attaches to an open agent question.
  - Live refresh: each attached message changes `last_direct_message_at`, so the existing `unanswered_question` subscription refreshes the list.
  - FAQ prefill: for a direct item the FAQ question starts as the fixed text `New message from the guest`, so the host rewrites it before saving.
  - Manual step 4: quote the new holding reply, and say that steps 3 to 9 need the tenant on Pro.
- `apps/web/app_docs/login.md`:
  - `/dashboard`: remove "AI chat needs a paid plan." and the "Turn chat on" / "Turn chat off" text. Describe the switch: "Guest messages (you answer in your Inbox)" on Free, "AI assistant" on every other plan (`chatSwitchLabel`), usable on every plan.
  - Admin plan script: the plan decides who answers, not whether chat is available.
  - Click-through step 4: "Chat with us" shows on Free too.
  - The `chat_available` bullet of migration `20261214081135`: add that since `20261223115704` it is `chat_enabled` alone. Next to the 42501 redirect of `startChat`, add `PT429`.
- `apps/web/README.md`: the `/dashboard` line (guest messages switch), the `/stay/<unitId>` line (only when the host turned guest messages on) and the admin script line (on `free` the host answers in the Inbox, on `pro` the AI assistant answers first).

### Step 2: Database documents

- `supabase/app_docs/guest-conversation-agent-rls.md`:
  - Add the migration to the ordered list, `to_host` with its CHECK and index to the `message` bullet, and `created_at = now()` to `conversation_insert_guest` in the policy table and its bullet.
  - Add a section "Guest messaging on every plan and the rate limit (migration 20261223115704)": `message_guest_before_insert`, `conversation_guest_before_insert`, `PT429` with seconds in `DETAIL`, who is counted, both lock orders and why `FOR NO KEY UPDATE`. Link to `unanswered-question-inbox.md` for `message_guest_to_inbox`.
  - Correct the free plan statements: the `unit_chat_available` bullet ("whose plan is not `free`"), "the plan drops to `free`" under migration `20261214122144`, and the test descriptions of `guest_message_chat_rules.test.sql` and `chat_availability.test.sql` (read the tests for the new assertions).
  - `unanswered_guest_messages`: add the `to_host` rule. `send_guest_message`: the insert can now raise `PT429`; a retry returns the stored row first.
  - Tests: add `guest_rate_limit.test.sql`, `free_plan_guest_messages.test.sql` and `guest_messages_concurrent.test.sql`.
- `supabase/app_docs/unanswered-question-inbox.md`:
  - Overview: a row is a guest message the agent could not answer, or a direct item opened by a Free message.
  - Table: add `direct` and `last_direct_message_at`. Indexes: add `unanswered_question_open_direct_key` and why it covers direct items only.
  - Add a section "Direct items (migration 20261223115704)": `message_guest_to_inbox`, attach or open, the fixed question (never the guest's words), the lock order conversation then question, and no `eval_candidate`.
  - `inbox_questions`: the new `context`. Host email: one row per item, none for an attached message. Realtime: `last_direct_message_at`. Column privileges: the new columns have no grant.
  - Tests: `free_plan_guest_messages.test.sql` and `guest_messages_concurrent.test.sql`.

### Step 3: Agent documents

- `tenant-agent-guest-reply.md`: add `sent_to_host` to the `check` step (sent on Free, checked right after `not_found`, before `reserve`, so no model call or reservation; `onFailure` saves no fallback for it). Quote the new `HOLDING_REPLY_TEXT`. Sweeper: it never re-sends a `to_host` message. Flow: the web app sends no event for one.
- `tenant-agent-other-unit-secrets.md`: replace the quoted `HOLDING_REPLY_TEXT` with the new text.
- `outbox-email-notifications.md`: describe `host_new_question` for a direct item: intro "A guest sent you a message about <unit>." (check the no-unit form in `emails.ts`), no "Question:" line, same subject and link, never the guest's text. `outbox_host_question_email` returns `direct`. Attached messages write no row. Correct "Guest and assistant messages write no row": a Free guest message that opens an item causes one through the question insert.

### Step 4: Design document and index

- `docs/design/multi-tenant.md`:
  - Section 9 "Hosts and guests": guest messaging is opt-in per unit (`property_unit.chat_enabled`) and works on every plan. On Free the message goes to the host's Inbox and no AI runs; on a paid plan the AI assistant answers first. `ensure_conversation` and the unit page check only `chat_enabled`; the agent never runs for a `to_host` message, so a stranger who lists a property on Free cannot spend model budget. Add the two rate limits in one sentence. Keep the member rule that follows.
  - UNIQUE table: add `unanswered_question (conversation_id) where status = 'open' and direct`, which prevents two open Inbox items for one conversation on Free.
- `docs/conditional-docs.md`, existing entries only, no new entry:
  - `guest-conversation-agent-rls.md`: remove "free plan" from the "cannot post" condition and add the rate limit (`PT429`) there. Add a condition for `message.to_host`, `guest_message_before_insert` and `guest_conversation_before_insert`.
  - `unanswered-question-inbox.md`: direct items (`direct`, `last_direct_message_at`, `unanswered_question_open_direct_key`, `guest_message_to_inbox`).
  - `guest-messages.md`: `to_host` routing, the "sent to the host" note and the rate limit line (`rate-limit.ts`).
  - `host-inbox.md`: direct items and attached messages.
  - `tenant-agent-guest-reply.md`: the skip reasons, including `sent_to_host`.
- Run `yarn prettier --write` on the 11 files only; the wider table rows need realigning.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting
- `yarn check:em-dash` - no em-dash in tracked files (stage this plan first)
- `git diff --name-only origin/develop -- '*.md'` - lists the 11 documents, the spec and this patch plan
- `git grep -nE "needs a paid plan|has no AI chat|plan includes it|plan is not .free|asked and will reply here|drops$|Turn chat o" -- '*.md' ':!specs'` - no hit still states the old rule or quotes the old holding text
- `git diff --name-only -- apps packages supabase ':!*.md'` - empty: no code changed, so typecheck, lint, tests, pgTAP and build are unaffected and are not repeated for this patch

## Patch Scope

**Lines of code to change:** 0 (about 200 lines of documentation in 11 files)
**Risk level:** low
**Testing required:** Formatting and em-dash checks, plus a read-through of each edited passage against the migration and the source files listed above.
