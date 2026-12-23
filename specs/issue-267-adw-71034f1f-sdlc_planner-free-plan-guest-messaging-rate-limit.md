# Feature: Guest messaging on the Free plan, straight to the host's Inbox, with a rate limit

## Metadata

issue_number: `267`
adw_id: `71034f1f`
issue_json: ``{"number": 267, "title": "Guest messaging on the Free plan: messages go straight to the host's Inbox, with a rate limit", "body": "## Goal\n\nOn the Free plan the guest chat is switched off completely (`unit_chat_available` requires `plan <> 'free'`), so a guest of a Free host cannot ask anything, and the host can only be reached by sharing contact details, which the platform never allows. Owner decision: **every plan has guest messaging through the platform. Free: the guest's message goes straight to the host's Inbox, no AI. Pro: the AI assistant answers first, as today.** The assistant stays the paid add-on.\n\n## Do\n\n1. **Chat on Free.** A new migration (never edit applied ones) changes `public.unit_chat_available` (and every check that copies its rule, for example the stay view in `20261217134549_seasonal_price_follow_ups.sql`) so chat is available on every plan when the unit has `chat_enabled`. The dashboard switch is enabled on Free; its label says what happens: on Free \"Guest messages (you answer in your Inbox)\", on Pro \"AI assistant\".\n2. **No AI on Free.** When the conversation's tenant is on Free at the time of the message, the agent is not run: no model call, no quota reservation, no `usage_event`. The plan is read per message, so an upgrade or downgrade applies from the next message.\n3. **One open Inbox item per conversation.** On Free, a guest message with no open Inbox item for its conversation creates one (an `unanswered_question` row, status `open`); later guest messages attach to it (no new row). The host's answer closes it; the next guest message after that opens a new item. Enforce it with a **partial unique index** `UNIQUE (conversation_id) WHERE status = 'open'` (insert `on conflict do nothing`, then attach), so two messages at the same moment cannot create two items. Do it in the database (a trigger or a `security definer` function), not only in app code. The Inbox shows all guest messages of the item's conversation since it opened.\n4. **One email per item.** Only creating an item writes the `host_new_question` outbox row (key with the item id, as today). Attached messages send no email.\n5. **Rate limit, every plan, in the database.** A `BEFORE INSERT` trigger on guest messages refuses a message when the guest already sent **20 messages in this conversation in the last hour**, and the conversation insert refuses a guest who opened **3 conversations in the last 24 hours**. The trigger locks the conversation row (`select ... for update`) before counting, so two concurrent messages cannot both pass at 19. Refusals use a dedicated SQLSTATE and a message the web app maps to a calm line in the chat: \"You have sent many messages in a short time. The host will see all of them. You can write again in 40 minutes.\" (computed from the oldest counted message). The typed text stays in the input.\n6. **What the guest is told** (gap G4). On Free, after the first message of an item, the chat shows: \"Your message was sent to the host. We'll email you when they answer.\" On Pro, `HOLDING_REPLY_TEXT` becomes \"The host has been asked. We'll email you when they answer.\" The existing guest email when the host answers stays.\n7. **Docs:** `apps/web/app_docs/guest-messages.md` and `host-inbox.md`.\n\n## Rules\n\n- RLS and pgTAP tests: a Free tenant's guest can post; no agent event or `usage_event` on Free; five quick messages make one open item and one outbox row; two concurrent inserts make one item; the 21st message in an hour is refused, also when sent straight through the Supabase API; another guest's messages never count; Pro behaviour unchanged.\n- DOM test: the limit line shows and the draft text is kept.\n- If the holding text change touches the agent's eval cases, update only those cases.\n- Radix Themes; no Tailwind. No em-dashes. Never touch a hosted Supabase project.\n"}``

## Feature Description

Every plan gets guest messaging through the platform. On Free a guest's message goes straight to the host's Inbox and no AI runs. On Pro the AI assistant answers first, as today. All plans get a rate limit enforced in the database: 20 guest messages per conversation per hour and 3 new conversations per guest per 24 hours.

## User Story

As a guest of a host on the Free plan
I want to write to the host in the app and know my message arrived
So that I get an answer without needing the host's contact details

## Problem Statement

`public.unit_chat_available` requires `plan <> 'free'`, so guests of a Free host cannot write at all. Once chat opens on Free, nothing routes a message to the Inbox without the agent, nothing stops the agent from running, and nothing limits how much a guest may send on any plan.

## Solution Statement

- **The routing decision is stored on the message.** A new column `message.to_host` is set by a `BEFORE INSERT` trigger from the tenant's plan. Everything reads that column: the web event sender, the agent's check, the sweeper, the Inbox and the guest's chat. An upgrade or downgrade therefore applies from the next message, and a Free message is never answered by the AI after an upgrade (the sweeper looks back one hour).
- **The Inbox item is made in the database.** An `AFTER INSERT` trigger attaches a `to_host` message to the open item of its conversation, or creates one. The existing `unanswered_question_outbox` trigger then writes exactly one email per item.
- **The rate limit is in the same `BEFORE INSERT` trigger**, under a lock on the conversation row, so a direct Supabase API call is limited too. Refusals use SQLSTATE `PT429` (PostgREST answers HTTP 429) with the seconds to wait in `DETAIL`.
- **The web app** maps `PT429` to a calm line, puts the text back in the input, and shows the "sent to the host" note from `to_host`.

### Decisions the implementer must keep

1. **The partial unique index covers direct items only:** `UNIQUE (conversation_id) WHERE status = 'open' AND direct`. The issue writes `WHERE status = 'open'`, but on Pro one conversation may hold several open questions (one per escalated message; `supabase/tests/inbox_questions.test.sql` asserts two). The literal index would make the second Pro escalation fail with 23505, against "Pro behaviour unchanged", and could fail to build on existing data. `direct` marks an item opened by a Free message.
2. **Lock with `FOR NO KEY UPDATE`, not `FOR UPDATE`.** Both serialise two concurrent guest messages, so the count is equally safe. `answer_unanswered_question` locks the question and then inserts a host message, whose foreign key takes `FOR KEY SHARE` on the conversation. `FOR UPDATE` conflicts with that, and the new trigger locks in the opposite order (conversation, then question), so an answer and a guest message at the same moment could deadlock. `FOR NO KEY UPDATE` does not conflict with `KEY SHARE`. State this in a LANDMINE comment.
3. **The limit applies only when the caller is the conversation's guest** (`private.current_guest_ids()`). `BEFORE` triggers run before the RLS `WITH CHECK`, so another user must fall through to the 42501 instead of learning the thread's rate state. The service role and postgres have no `auth.uid()` and are not limited.
4. **An existing thread is never refused by the conversation limit.** `ensure_conversation` inserts with `ON CONFLICT DO NOTHING`, and `BEFORE INSERT` fires before the conflict check. The trigger returns early when the `(guest_id, property_unit_id)` row exists.
5. **`conversation_insert_guest` also requires `created_at = now()`**, as `message_insert_guest` already does. Otherwise a direct insert could backdate conversations past the 24 hour count.
6. **A direct item's `question` is a fixed text, never the guest's words.** `emails.ts` promises that emails never carry the guest's message, and `LIMIT_QUESTION_TEXT` sets the same precedent. The Inbox shows the messages themselves.

### Behaviour at the edges

| Situation                                                 | Result                                                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Free, an agent question is still open (after a downgrade) | the message attaches to it (newest open item); no new row, no email                                                                 |
| Free to Pro with a direct item open                       | the item stays open; the next message goes to the AI; an escalation makes its own item                                              |
| Sent on Pro, downgraded before the agent ran              | `to_host` is false, so the agent runs; `reserve_reply` returns `limit_reached` and the existing limit reply is saved. No model call |
| The host answers while a guest message arrives            | the trigger waits on the item, sees it closed, and opens a new one                                                                  |

## Relevant Files

Use these files to implement the feature:

**Read first**

- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: conventions.
- `docs/design/multi-tenant.md` (D2, D3, D8, D9, section 9 "Hosts and guests"): the rule that chat needs a paid plan changes.
- `supabase/app_docs/guest-conversation-agent-rls.md`, `supabase/app_docs/unanswered-question-inbox.md`, `supabase/app_docs/plan-limits-cost-tracking.md`: the schema being changed.
- `apps/web/app_docs/guest-messages.md`, `apps/web/app_docs/host-inbox.md`, `apps/web/app_docs/login.md`, `apps/web/app_docs/integration-test-fixture.md`, `apps/web/app_docs/ui-shell.md`.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`, `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

**Database (read only: applied migrations are never edited)**

- `supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql`: `unit_chat_available`.
- `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql`: the current `get_public_unit`, which copies the plan rule.
- `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql`: the current `conversation_insert_guest`.
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql`: `unanswered_guest_messages`.
- `supabase/migrations/20261215154834_unanswered_question_inbox.sql`: the table, its write guard, column grants and `inbox_questions`.
- `supabase/migrations/20261215164115_outbox_notifications.sql`: the item email trigger and `outbox_host_question_email`.
- `supabase/migrations/20261216161407_online_evals.sql`: the `unanswered_question_eval_candidate` trigger.
- `supabase/tests/00000-test-helpers.sql` and the tests named in the tasks.

**Agent**

- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts`: `check` and `SkipReason`.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts`: `HOLDING_REPLY_TEXT`.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts`, `src/outbox/emails.ts`: the new question email.
- `apps/guest-communication-agent/evals/tenant-agent/cases/host-answer.ts`: quotes the holding text.
- `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts`, `tests/tenant-agent/kb-isolation.unit.test.ts`: fake databases that answer the check.

**Web**

- `apps/web/src/lib/guest-messages.ts`, `src/lib/chat-thread.ts`, `src/app/chats/actions.ts`, `src/app/chats/[conversationId]/chat-thread.tsx`: send path and thread.
- `apps/web/src/app/stay/[unitId]/actions.ts`, `stay-chat-panel.tsx`: opening a conversation.
- `apps/web/src/app/dashboard/chat-switch.tsx`, `page.tsx`, `unit-form.tsx`, `units/[unitId]/page.tsx`, `properties/[propertyId]/page.tsx`, `properties/[propertyId]/units/new/page.tsx`, `plan/page.tsx`: labels.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx`: already renders every message in `context`; no change expected.
- `apps/web/tests/integration/guest-messages.integration.test.ts`, `fixture-tenant.ts`.

### New Files

- `supabase/migrations/<timestamp>_free_plan_guest_messaging.sql` (made with `yarn supabase migration new free_plan_guest_messaging`)
- `supabase/tests/free_plan_guest_messages.test.sql`
- `supabase/tests/guest_rate_limit.test.sql`
- `supabase/tests/guest_messages_concurrent.test.sql`
- `apps/web/src/lib/rate-limit.ts` and `apps/web/src/lib/rate-limit.unit.test.ts`
- `apps/web/src/app/chats/[conversationId]/chat-thread.dom.test.tsx`
- `apps/web/src/app/dashboard/chat-switch.dom.test.tsx`

## Implementation Plan

### Phase 1: Foundation

One migration: chat available on every plan, `message.to_host`, the direct item columns and index, both triggers, and the changed functions. Then the pgTAP fixture and tests.

### Phase 2: Core Implementation

The agent skips `to_host` messages and the email says the right thing. The web app sends no event for them, maps the limit, keeps the draft and shows the note.

### Phase 3: Integration

Dashboard labels, the stay panel's conversation limit, an integration test through the Supabase API, and the docs.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration: chat availability

- Create the file with `yarn supabase migration new free_plan_guest_messaging`. Open it with a numbered header comment like the neighbouring migrations.
- `create or replace` `public.unit_chat_available(uuid)`: return `pu.chat_enabled`, false for an unknown unit; drop the `tenant` join. Keep `security definer`, the empty `search_path` and the grants.
- `create or replace` `public.get_public_unit(uuid)`: copy the body from `20261217134549` and change only `pu.chat_enabled and t.plan <> 'free'` to `pu.chat_enabled`; drop the unused `tenant` join. The return type does not change.
- Update the comments on `property_unit.chat_enabled` and both functions.
- Check for other copies: `grep -n "plan <> 'free'" supabase/migrations/*.sql`. Only superseded definitions may remain.

### 2. Migration: columns and constraints

- `message.to_host boolean not null default false`, with `constraint message_to_host_is_guest check (role = 'guest' or not to_host)`. Comment: sent while the tenant was on Free, so the host answers and the agent never does.
- A partial index `message (conversation_id, created_at) where role = 'guest'` for the rate count.
- `unanswered_question.direct boolean not null default false` and `unanswered_question.last_direct_message_at timestamptz null`. The second one changes on every attached message, so the existing Realtime subscription refreshes the open Inbox.
- `create unique index unanswered_question_open_direct_key on public.unanswered_question (conversation_id) where status = 'open' and direct`.
- Add no grants: `authenticated` has column grants on `unanswered_question`, so members and the agent cannot write the new columns.

### 3. Migration: the message triggers

- `private.guest_message_before_insert()`, `security definer`, empty `search_path`, `before insert on public.message for each row when (new.role = 'guest')`:
  1. Read the conversation's `tenant_id` and `guest_id` without a lock. If it does not exist, or `auth.uid()` is not null and `guest_id` is not in `private.current_guest_ids()`, return `new`: the foreign key or RLS refuses it, and a stranger never locks another thread.
  2. Lock the row: `perform 1 from public.conversation where id = new.conversation_id for no key update`. The count below is a separate statement, so after a lock wait it sees the other transaction's committed message.
  3. If the caller is the guest, count guest messages of this conversation with `created_at > now() - interval '1 hour'`. At 20 or more, raise with `errcode = 'PT429'`, message `too many messages in this conversation`, and `detail` = whole seconds until the 20th newest message is one hour old (rounded up, at least 1).
  4. Set `new.to_host := (tenant.plan = 'free')`, always overwriting what the caller sent.
- `private.guest_message_to_inbox()`, `security definer`, `after insert on public.message for each row when (new.role = 'guest' and new.to_host)`. In a loop of at most 3 rounds:
  1. `update` the newest open item of the conversation (direct items first) with `last_direct_message_at = new.created_at`, repeating `status = 'open'` in the outer `where` so a concurrent answer is re-checked after the lock wait. Found: return.
  2. `insert` an item with `direct = true`, `last_direct_message_at = new.created_at` and the fixed question `New message from the guest`, `on conflict (conversation_id) where status = 'open' and direct do nothing`. Inserted: return.
  - After the last round, raise an exception, so a message is never stored without reaching the host.
- `private.guest_conversation_before_insert()`, `security definer`, `before insert on public.conversation for each row`:
  1. Return `new` unless `new.guest_id` is in `private.current_guest_ids()`.
  2. Lock the guest row `for no key update`, so two concurrent opens cannot both pass at 2.
  3. Return `new` if the `(guest_id, property_unit_id)` thread exists.
  4. At 3 or more conversations with `created_at > now() - interval '24 hours'`, raise `PT429` with the seconds until the third newest is 24 hours old.
- Recreate `conversation_insert_guest` with the same conditions plus `created_at = now()`.
- `revoke all ... from public` on each trigger function, as the neighbours do.
- `send_guest_message` needs no change: a retry returns the stored row before any insert, so it is never rate limited, and the returned row now carries `to_host`.

### 4. Migration: readers

- `public.unanswered_guest_messages`: same signature; carry `to_host` in the inner select and require `not n.to_host` outside it. The filter must be on the newest message, not inside `distinct on`, or an older Pro message would surface.
- `public.inbox_questions`: same return type. `context` becomes the item's message, up to 5 messages before it, and every guest message with `to_host` and `created_at >=` the item message's `created_at`, each once, oldest first. A Pro item without direct messages returns exactly what it does today.
- `public.outbox_host_question_email`: drop and recreate with an extra `direct boolean` column; re-apply the comment, revokes and the service role grant.
- Recreate the `unanswered_question_eval_candidate` trigger with `and not new.direct` in its `when`: a direct item is no evidence about the assistant.

### 5. pgTAP fixture and existing tests

- `tests.seed_two_tenants` inserts guest messages on Free tenants and then its own questions on the same messages, so the new trigger would collide on `message_id`. Insert the two tenants with `plan = 'pro'` and set them back to `'free'` as the function's last statement. Every test keeps its starting state. Say why in a comment.
- Tests that insert guest messages after seeding and then record questions must first run `update public.tenant set plan = 'pro'`. Check these: `agent_conversation_token`, `answer_unanswered_question` and its three variants, `eval_candidate`, `eval_consent_concurrent`, `eval_reply_candidates`, `host_questions_waiting`, `inbox_questions`, `message_turn`, `record_unanswered_question`, `save_assistant_reply`, `unanswered_question`. Change the setup only, never an assertion.
- Assertions whose rule really changes, updated with their comments:
  - `chat_availability.test.sql`: free plan with chat on is available, `get_public_unit` agrees, `ensure_conversation` succeeds. The stranger's later direct insert needs its conversation removed first.
  - `guest_message_chat_rules.test.sql` and `send_guest_message.test.sql`: a free plan accepts the message with `to_host` true; adjust the following counts.
  - `unanswered_guest_messages.test.sql`: after a downgrade, messages sent on Pro are still returned; a message sent on Free is not.
  - `outbox.test.sql` or the test covering `outbox_host_question_email`: the new column.

### 6. New pgTAP tests

- `free_plan_guest_messages.test.sql`:
  - A Free tenant's guest posts through `send_guest_message` and by direct insert; `to_host` is true even when the caller sends false.
  - Five messages make one open item and one `uq-notify-` outbox row; `inbox_questions` shows all five to the owner and nothing to owner B, the guest or the stranger.
  - After the host answers, and after a dismiss, the next message opens a second item with its own email.
  - The item's `question` and the outbox payload do not contain the guest's text.
  - `unanswered_guest_messages` never returns a `to_host` message, also after an upgrade; no `usage_event` exists.
  - Upgrade: the next message has `to_host` false and makes no item. Downgrade with an open agent question: the message attaches to it.
  - Pro: two agent questions in one conversation can still both be open.
  - A member or agent cannot write `direct` or `last_direct_message_at`; answering a direct item stores no `eval_candidate`.
- `guest_rate_limit.test.sql`:
  - Message 20 passes and message 21 raises `PT429`, on Free and on Pro, through the function and by direct insert as `authenticated`.
  - The detail is the seconds until the oldest counted message is one hour old (backdate rows as postgres).
  - Messages older than one hour, host and assistant messages, and another guest's messages do not count.
  - A retry of a stored message at the limit returns the row.
  - Guest Y inserting into guest X's full thread gets 42501, not `PT429`.
  - The fourth new conversation in 24 hours raises `PT429`; `ensure_conversation` on an existing thread still returns it; a backdated `created_at` is refused with 42501.
- `guest_messages_concurrent.test.sql`, using the dblink setup of `reserve_reply_concurrent.test.sql` (own fixed ids, committed fixture deleted at the start and the end):
  - Two overlapping first messages on Free make one item and one outbox row.
  - At 19 messages, two overlapping inserts: one passes, one gets `PT429`.
  - A guest message overlapping a host answer finishes without a deadlock and opens a new item.

### 7. Agent: never run for a `to_host` message

- `agent-db.ts`: add `"sent_to_host"` to `SkipReason`; `check` selects `id, to_host` and returns that skip right after `not_found`, before every other check. `runGuestReply` then stops before `reserve`, and `handleGuestReplyFailure` already skips every reason except `chat_off`.
- Extend the fakes with `to_host` (default false).
- `agent-db.unit.test.ts`: a `to_host` message is skipped with `sent_to_host`. `guest-reply.unit.test.ts`: such a run calls no `reserveReply`, `generateReply`, `escalate` or `saveReply`, and the failure handler saves no fallback.

### 8. Agent: texts and email

- `prompt.ts`: `HOLDING_REPLY_TEXT = "The host has been asked. We'll email you when they answer."`. Leave the system prompt and the `escalate-tool.ts` texts alone: they steer the model and are covered by the paid evals.
- `evals/tenant-agent/cases/host-answer.ts`: update the `ASKED` constant only. Do not run the eval suite.
- `outbox-db.ts`: read `direct` into `HostQuestionContext`. `emails.ts`: for a direct item the intro is "A guest sent you a message about <unit>." with no "Question:" line; the agent wording stays for the rest. Extend the email unit tests, including that the guest's text never appears.

### 9. Web: send path

- `src/lib/rate-limit.ts` (pure, no server imports):
  - `RATE_LIMIT_CODE = "PT429"` and `retryAfterSeconds(error)`, which parses `details` and falls back to 3600 when it is missing or not a positive integer.
  - `messageLimitText(seconds)`: "You have sent many messages in a short time. The host will see all of them. You can write again in 40 minutes." Minutes rounded up, at least 1, with "1 minute" in the singular.
  - `conversationLimitText(seconds)`: "You have opened many chats in a short time. You can open a new one in 5 hours." Hours rounded up, minutes below one hour.
- `guest-messages.ts`: the `sent` results gain `toHost`; both result types gain `{ status: "limited"; retryAfterSeconds: number }` for `PT429`. The other branches stay.
- `src/app/chats/actions.ts`: call `notifyGuestMessage` only when `toHost` is false; return `toHost` to the browser.
- `chat-thread.ts`:
  - `to_host` joins `MessageRow` and `MESSAGE_COLUMNS`; `toHost` joins `ThreadMessage` and the `sent` action. The `sent` and `received` branches that settle a pending message must set it.
  - A `limited` action removes the pending message. `deliver` returns it with the seconds.
  - `SENT_TO_HOST_TEXT = "Your message was sent to the host. We'll email you when they answer."` and `sentToHostNoteKey(messages)`: the key of the first sent `toHost` guest message after the last host message, else null. It works after a reload too.
  - `replyIndicator` returns null when the last guest message is `toHost`. While that message is still pending the plan is unknown, so follow the previous guest message; with no previous one show nothing until it is stored. Free never flashes "Typing...".
- Unit tests for each of these. Add `to_host: false` to existing `MessageRow` fixtures.

### 10. Web: the chat

- `chat-thread.tsx`:
  - When `deliver` returns `limited`, show `messageLimitText` as a gray Radix `Text` with `role="status"` above the input and put the text back in the draft. If the guest typed something meanwhile, keep both, the refused text first.
  - Clear the line on the next Send or Retry.
  - Render `SENT_TO_HOST_TEXT` with `role="status"` under the message whose key is `sentToHostNoteKey`.
- `chat-thread.dom.test.tsx`, mocking the actions, the Supabase client and `subscribeToThread`:
  - A limited result shows the exact line, keeps the text in the input and leaves no bubble.
  - Text typed while the send was in flight is not lost.
  - A `toHost` result shows the note once, also after a second message, and no "Typing...".
  - A Pro result shows no note and does show "Typing...".
- `stay/[unitId]/actions.ts`: `openStayChat` returns `{ kind: "limited"; retryAfterSeconds }` for `PT429`; `startChat` redirects to the stay path. `stay-chat-panel.tsx` shows `conversationLimitText` and tries again on the next open. Extend `actions.unit.test.ts`.

### 11. Web: dashboard labels

- `chat-switch.tsx`: take `plan` instead of `disabled`. The visible label and the accessible name are "Guest messages (you answer in your Inbox)" on Free and "AI assistant" on every other plan; the accessible name adds "for <unit>". Put the label in one helper shared with the pages below. The switch is disabled only while saving.
- `dashboard/page.tsx`: pass `tenant.plan`; the "Units with AI chat on" stat becomes "Units with guest messages on". Keep the Free "AI assistant: Off, Upgrade to Pro" stat.
- `unit-form.tsx`: a `plan` prop picks the checkbox label; both unit pages load the tenant's plan under RLS and pass it. Update the two DOM tests that render `UnitForm`.
- `properties/[propertyId]/page.tsx`: replace "AI chat" in the intro and the unit line with the plan's label.
- `plan/page.tsx`: add "Guest messages in your Inbox" to `FREE_FEATURES`.
- `chat-switch.dom.test.tsx`: on Free the switch is enabled when off and has the Free label; on Pro it is "AI assistant".

### 12. Web integration test

- `fixture-tenant.ts`: an optional `plan` (default `"pro"`).
- `guest-messages.integration.test.ts`: on a Free fixture tenant, `sendGuestMessage` returns `toHost: true` and the owner's `loadInboxQuestions` has one item with both messages. After 20 messages, both `sendGuestMessage` (`limited`) and a direct `from("message").insert` (`PT429`, HTTP 429) are refused. Clean up through the fixture helpers.
- The existing Realtime warm-up sends about one message a second for up to 20 seconds and could now hit the limit. Wait 2 seconds per attempt instead of 1, which keeps the test below 20 messages.

### 13. Documentation

- `apps/web/app_docs/guest-messages.md`: routing by `to_host`, the note, the limit line, the draft, no event on Free.
- `apps/web/app_docs/host-inbox.md`: direct items, attached messages, one email per item, live refresh.
- `supabase/app_docs/guest-conversation-agent-rls.md`, `supabase/app_docs/unanswered-question-inbox.md`: columns, triggers, index, lock order, `PT429`.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`, `tenant-agent-other-unit-secrets.md`, `outbox-email-notifications.md`: the skip reason, the holding text, the direct email.
- `apps/web/app_docs/login.md`, `apps/web/README.md`: remove "AI chat needs a paid plan".
- `docs/design/multi-tenant.md`: section 9 "Hosts and guests" (chat on every plan, AI on paid plans) and the UNIQUE table (new index).
- `docs/conditional-docs.md`: add conditions to the existing entries for `to_host`, direct items and the rate limit. No new entry: no new doc is created.

### 14. Browser evidence for the review

- The profile has no E2E suite and `apps/web` may not be started by ADW, so there is no spec and no screenshot. The DOM tests of steps 10 and 11 are the UI proof; the reviewer works from the diff, this plan and the test output.

### 15. Validate

- Run every command in `Validation Commands`.

## Testing Strategy

### Unit Tests

- Web: `rate-limit`, `guest-messages`, `chat-thread`, the chat and stay `actions`.
- Agent: `agent-db` check, `guest-reply` skip and failure path, email texts.

### Test Coverage

| Test                                                | Layer              | What it catches                                                                                                 |
| --------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------- |
| `free_plan_guest_messages.test.sql`                 | pgTAP              | Free guests refused, duplicate items or emails, the sweeper sending Free messages to the AI, cross-tenant reads |
| `guest_rate_limit.test.sql`                         | pgTAP              | a limit that direct API calls bypass, that counts other guests, or that blocks an existing thread               |
| `guest_messages_concurrent.test.sql`                | pgTAP (dblink)     | two items or a 21st message from a race; a deadlock with the host's answer                                      |
| `agent-db.unit.test.ts`, `guest-reply.unit.test.ts` | Vitest unit        | a model call or reservation for a Free message                                                                  |
| `actions.unit.test.ts` (chats)                      | Vitest unit        | an agent event sent for a Free message                                                                          |
| `chat-thread.dom.test.tsx`                          | Vitest jsdom       | a lost draft, a missing limit line, a wrong note or "Typing..." on Free                                         |
| `chat-switch.dom.test.tsx`                          | Vitest jsdom       | the switch still disabled or mislabelled on Free                                                                |
| `guest-messages.integration.test.ts`                | Vitest integration | `PT429` or its detail not surviving PostgREST                                                                   |

### Edge Cases

- An upgrade or downgrade between two messages, and with an item open.
- A retry of a stored message while at the limit; a double send with one client id.
- A guest message made only of spaces, sent through the API (the fixed question text keeps the insert valid).
- A deleted unit or chat off on Free: still refused with 42501.
- A reload with an open item: the note is still there; after the host's answer it is gone.
- One minute left: "1 minute".

## Acceptance Criteria

- A guest of a Free host can open a chat and post when the unit has `chat_enabled`; the message appears in the host's Inbox.
- A message sent on Free causes no agent event, model call, quota reservation or `usage_event`, also after an upgrade.
- Five quick messages make one open item and one email; the next message after the answer makes a new item and a new email.
- The Inbox shows every guest message since the item opened and refreshes when one is attached.
- The 21st message in an hour and the 4th new conversation in 24 hours are refused on every plan, also through the Supabase API.
- The limit line shows with the right minutes and the text stays in the input.
- The Free note, the new `HOLDING_REPLY_TEXT` and the switch labels match the issue word for word.
- No email contains the guest's message text.
- Pro routing, escalation and Inbox behaviour are unchanged, including several open questions in one conversation.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types, including the new result variants
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint and the `@/` import rule
- `yarn prettier --check .` - formatting
- `yarn knip` - no unused exports or files
- `yarn check:em-dash` - no em-dash in tracked files (stage new files first)
- `yarn supabase start` - the local stack, for pgTAP and the integration tests
- `yarn supabase db reset` - applies the new migration to the local database from scratch
- `yarn supabase test db` - every pgTAP file, old and new
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, DOM and integration tests, after the reset so they see the new schema
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build

## Notes

- No new dependency.
- Two points differ from the issue's wording on purpose: the index predicate (`and direct`) and the lock strength (`for no key update`). Both keep what the issue asks for; the reasons are under "Decisions the implementer must keep".
- The guest cannot read `unanswered_question`, so the chat note follows the thread. If the host dismisses an item without answering, the next message opens a new item and emails the host, but the note stays under the earlier message instead of moving.
- "The host will see all of them" is the issue's text for every plan. On Pro the host sees only what the assistant escalates; the owner may want a Pro wording later.
- Deployment order: apply the migration before the web and agent releases, because both read `message.to_host`. Between the migration and the web release, the old web app still sends an event for a Free message, and the old agent would answer it through the quota limit reply (no model call). Release the agent first after the migration.
- The migration adds columns to `message` and `unanswered_question`, both in the Realtime publication, so subscribers get them without a publication change.
