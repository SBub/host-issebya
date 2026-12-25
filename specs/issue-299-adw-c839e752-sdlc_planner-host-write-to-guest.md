# Feature: Host writes to a guest when no question is waiting

## Metadata

issue_number: `299`
adw_id: `c839e752`
issue_json: ``{"number":299,"title":"Host inbox: let the host write to a guest when no question is waiting (follow-up to #298)","body":"## Why\n\nFollow-up to the two-pane host inbox (#298). The owner chose that the host inbox lists **all** guest conversations, not only those with a waiting question. In a conversation with no open question, the host should still be able to write to the guest, with a normal chat input box, the same as the guest's composer. Today a host message can only be written through `answer_unanswered_question`.\n\n## Scope\n\n- **Database (additive migration):** an RPC such as `public.send_host_message(conversation_id uuid, content text, client_request_id uuid)` for members of the conversation's tenant: checks membership under the caller's session, the same length limit and plain-text rules as guest messages, idempotent on `client_request_id`, inserts a message with role `host`. The existing AFTER INSERT trigger on host messages already queues the guest email (`guest_host_answer`, 5 minutes later, skipped if the guest read it); confirm it fires for this path too. A host message must not trigger an assistant reply. Grant execute to `authenticated` only; RLS and the function both refuse non-members (42501).\n- **UI:** in the two-pane host inbox, a conversation without an open question shows the guest composer component (reused, not copied), with the placeholder \"Write to the guest\". When a question is open, the answer form shows instead, as in #298.\n- Rate limit host messages the same way guest messages are limited.\n- Tests: RPC against the local stack (member can send, non-member refused, idempotent retry, email row queued, no agent event), and the composer switching with the conversation state.\n\n## Out of scope\n\nNo change to the answer form, teaching or dismiss.\n\n## Acceptance\n\n- A host opens a conversation with no waiting question, writes a message, and the guest sees it in their chat as a host bubble and gets the delayed email if they do not read it.\n- A host from another tenant cannot send into the conversation.\n- Typecheck, lint, knip and all tests pass.\n"}``

## Feature Description

In the two-pane host inbox, a conversation with no open question gets the guest's own message box, with
the placeholder "Write to the guest". The host's message is stored once with role `host`, shows in the
guest's chat as a host bubble, and queues the existing delayed email. It never starts an assistant
reply. While a question is open, the answer form shows instead, unchanged.

## User Story

As a host
I want to write to a guest when no question is waiting
So that I can follow up or share news without the guest having to ask first

## Problem Statement

The only write path for a host message is `answer_unanswered_question`, which needs an open question.
Without one, `InboxThread` shows a read-only line and the host cannot write.

## Solution Statement

- **Database:** `public.send_host_message(conversation_id, client_message_id, content)`, security
  invoker, modelled on `send_guest_message`, with an explicit membership check. A `BEFORE INSERT`
  trigger on host messages enforces the rate limit, so a direct API insert is limited too.
- **Web:** extract the message box and the send, retry and limit logic from `ChatThread`, and use them in
  both `ChatThread` and `InboxThread`. One shared function calls either RPC.
- **Email:** the outbox trigger already fires for every host message. Only the email's wording changes,
  since "answered your question" is false for a message nobody asked for.

### Decisions the implementer must keep

1. **Names.** The issue suggests `client_request_id` ("such as"). Use `client_message_id`, in the argument
   order of `send_guest_message`: it is the column's name, and both RPCs can then share one caller.
2. **Membership is checked explicitly.** A guest can read their own conversation, so visibility under RLS
   does not prove membership. The function raises 42501 unless the conversation's tenant is in
   `private.member_tenant_ids()`, before it looks up any stored message. `message_insert_host` stays as
   the second gate.
3. **Idempotency.** A replay counts only for a stored `host` message with `reply_to_message_id is null`. A
   client id already used by another message raises 23505, as in `answer_unanswered_question`.
4. **Rate limit: 20 host messages per conversation per hour, PT429 with the seconds in `DETAIL`.** Every
   host message counts, but an answer to an open question is never refused, so the answer form does not
   change.
5. **LANDMINE, lock order.** `answer_unanswered_question` locks the question, then inserts the host
   message. A guest message locks the conversation, then the question. The new trigger must therefore
   return for an answer **before** it locks the conversation, or the two deadlock. Use
   `for no key update`, never `for update`.
6. **A message while a question is open is allowed in the database** and leaves the question open. This
   covers a question that arrives while the host presses Send. Only the UI switches to the answer form.
7. **The composer draft survives the switch.** It lives in `InboxThread`, not in the composer, so it is
   back once the question is closed. It is never copied into the answer form.
8. **Chat turned off or unit deleted:** the host can still write, as answering allows today. The guest's
   page is read-only then, but shows the message.
9. **`NO_QUESTION_TEXT` is removed.** The composer replaces the read-only line, which was also wrong on
   Free, where no assistant runs.

## Relevant Files

Use these files to implement the feature:

- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: conventions.
- `docs/design/multi-tenant.md` (D3, D4, D6, D9, section 9 "Hosts and guests"): message flow, isolation,
  outbox and the rate limit sentence to extend.
- `supabase/migrations/20261214195818_guest_send_message_realtime.sql`: model for the RPC.
- `supabase/migrations/20261223115704_free_plan_guest_messaging.sql`: model for the limit trigger, and the
  lock-order landmine.
- `supabase/migrations/20261217202053_answer_question_faq_secret.sql`: the current answer function (read
  only).
- `supabase/migrations/20261215164115_outbox_notifications.sql`: `message_host_outbox` (read only).
- `supabase/tests/send_guest_message.test.sql`, `guest_rate_limit.test.sql`,
  `guest_messages_concurrent.test.sql`: models for the new pgTAP files.
- `apps/web/src/app/chats/[conversationId]/chat-thread.tsx`: source of the composer and send logic.
- `apps/web/src/app/chats/message-bubbles.tsx`: shared bubbles; gains the Retry button.
- `apps/web/src/lib/chat-thread.ts`: `threadReducer`, `deliver`, `STATUS_TEXT`.
- `apps/web/src/lib/guest-messages.ts`: `sendGuestMessage`, whose body both RPCs will share.
- `apps/web/src/lib/rate-limit.ts`: the limit texts.
- `apps/web/src/lib/host-inbox.ts`: `NO_QUESTION_TEXT`, to remove.
- `apps/web/src/app/dashboard/inbox/inbox-thread.tsx`, `actions.ts`, `[conversationId]/page.tsx`: the host
  pane, its actions and the page comment.
- Tests to extend: `inbox-thread.dom.test.tsx`, `actions.unit.test.ts` and
  `[conversationId]/page.unit.test.ts` under `apps/web/src/app/dashboard/inbox/`;
  `chat-thread.unit.test.ts`, `guest-messages.unit.test.ts` and `rate-limit.unit.test.ts` under
  `apps/web/src/lib/`; `apps/web/tests/integration/host-inbox.integration.test.ts`.
- `apps/guest-communication-agent/src/outbox/emails.ts`, `tests/outbox/emails.unit.test.ts`: the wording.
- `docs/conditional-docs.md` conditions match these docs; read them, then update them:
  `apps/web/app_docs/host-inbox.md`, `apps/web/app_docs/guest-messages.md`,
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`,
  `supabase/app_docs/guest-conversation-agent-rls.md`. Read only:
  `supabase/app_docs/unanswered-question-inbox.md`, `apps/web/app_docs/guest-chats-inbox.md`,
  `apps/web/app_docs/ui-shell.md`, `apps/web/app_docs/integration-test-fixture.md`.

### New Files

- `supabase/migrations/<timestamp>_host_send_message.sql`
- `supabase/tests/send_host_message.test.sql`
- `supabase/tests/host_messages_concurrent.test.sql`
- `apps/web/src/app/chats/message-composer.tsx`: the presentational message box.
- `apps/web/src/app/chats/use-message-sending.ts`: draft, limit line, send and retry.

## Implementation Plan

### Phase 1: Foundation

The migration (index, limit trigger, RPC) and its pgTAP tests.

### Phase 2: Core Implementation

Extract the composer and the sending hook from `ChatThread` with no change for the guest, then add the
host send function and server action.

### Phase 3: Integration

Use them in `InboxThread`, correct the email wording, extend the integration test and update the docs.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration

- Create it with `yarn supabase migration new host_send_message`. If its timestamp does not sort after
  `20261223141059_kb_document_confirmed_at.sql`, rename it so that it does. Edit no applied migration.
- Add the index `message_host_conversation_id_created_at_idx` on `public.message (conversation_id,
created_at) where role = 'host'`.
- Add `private.host_message_before_insert()`: plpgsql, security definer, `search_path = ''`, revoked from
  public. In this order:
  1. Return `new` when `(select auth.uid())` is null (service role, postgres, the agent token).
  2. Read the conversation's `tenant_id`. Return `new` when there is no such conversation or its tenant is
     not in `private.member_tenant_ids()`: RLS then refuses with 42501 and reveals nothing.
  3. Set `new.created_at := now()`, so a direct insert cannot backdate a message past the count.
  4. Return `new` when `reply_to_message_id` is the `message_id` of an `open` `unanswered_question` of this
     conversation. This is an answer. Put the lock-order landmine comment here.
  5. `perform 1 ... for no key update` on the conversation.
  6. Unless the conversation already stores this `client_message_id`, select the 20th newest `host` message
     of the last hour (`offset 19 limit 1`, a statement of its own after the lock). When found, raise
     `PT429` with `DETAIL` computed exactly as in `private.guest_message_before_insert`.
- Create the trigger `message_host_before_insert`, `before insert on public.message for each row when
(new.role = 'host')`.
- Add `public.send_host_message(conversation_id uuid, client_message_id uuid, content text) returns
public.message`: plpgsql, security invoker, `search_path = ''`. In this order:
  1. No `auth.uid()`: raise 42501.
  2. Read `tenant_id` from the conversation. Null, or not in `private.member_tenant_ids()`: raise 42501
     `conversation not found`, the same text in both cases.
  3. `v_content := btrim(content, E' \t\r\n')`. Null or not 1 to 4000 characters: raise 22023. A null
     `client_message_id`: raise 22023.
  4. Return the stored row for this conversation and client id when it has role `host` and no
     `reply_to_message_id`.
  5. Insert with role `host`, `on conflict on constraint message_conversation_id_client_message_id_key do
nothing`.
  6. Select the row with the same filter as step 4. Not found: raise 23505. Return it.
- Revoke all on the function from `public, anon`; grant execute to `authenticated`.
- Add a `comment on` for both functions (issue #299, D3, D9), and a header comment in the style of the
  other migrations.

### 2. pgTAP tests

- `send_host_message.test.sql`, on `tests.seed_two_tenants()`:
  - The function is security invoker with an empty `search_path`; `anon` has no execute, `authenticated`
    has.
  - Owner A and staff A can each send. The row has tenant A, role `host`, trimmed content, `to_host` false
    and no reply target.
  - A retry returns the same id and leaves one row and one outbox row.
  - Exactly one `guest_host_answer` outbox row, `pending`, due at `now() + interval '5 minutes'`, with ids
    only in the payload.
  - Owner B, a stranger, guest X (the thread's own guest) and an agent token each get 42501, also when
    replaying a stored client id. A direct insert by owner B gets 42501.
  - Blank, newline-only and 4001-character content raise 22023.
  - The client id of a guest message, or of an answer, raises 23505 and stores nothing.
  - No assistant work: with the guest's last message answered, `unanswered_guest_messages('0 seconds')`
    returns no row for the conversation after the host writes, and no `unanswered_question` is created.
  - The seeded open question stays `open` after a host message.
  - With `chat_enabled = false` the host can still send.
  - Rate limit: message 20 passes, 21 raises PT429 with the right seconds, through the function and by
    direct insert; a retry at the limit returns the stored row; messages one hour old and guest messages do
    not count; another conversation is not limited; a backdated direct insert is stored with `now()`; at
    the limit owner B still gets 42501.
  - At the limit `answer_unanswered_question` still answers the open question.
- `host_messages_concurrent.test.sql`, with the dblink setup of `guest_messages_concurrent.test.sql` and
  its own fixed ids, deleted at the start and the end:
  - Two host sends at 19 of 20: the second waits, then gets PT429, and 20 are stored.
  - Two sends with one client id: the second waits, then both return the same message id.
  - A member (`authenticated`, with claims) holds an uncommitted `answer_unanswered_question` while the
    guest sends a message, and the reverse order: no deadlock, both are stored.
- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`.

### 3. Pure web code

- `chat-thread.ts`:
  - The `queued` action takes an optional `role?: Viewer`, default `"guest"` as in `senderLabel`, and the
    reducer stores it.
  - Add `statusText(status, viewer = "guest")`. For a host, `refused` reads "Not sent: you cannot write in
    this conversation."; everything else comes from `STATUS_TEXT`.
  - Add `withOutgoing(rows: MessageRow[], outgoing: ThreadMessage[]): ThreadMessage[]`: the loaded rows,
    then each outgoing message whose `clientMessageId` is not among them. Deriving this on render means no
    effect has to sync server data into state.
- `rate-limit.ts`: add `hostMessageLimitText(seconds)`: "You have sent many messages in a short time. You
  can write again in 12 minutes." The guest's text says the host will see the messages, which is wrong
  here.
- `guest-messages.ts`: move the body of `sendGuestMessage` into an unexported `saveMessage(supabase, rpc,
input)`. Export `sendGuestMessage` and `sendHostMessage` as thin calls with `"send_guest_message"` and
  `"send_host_message"`. Validation, outcomes and errors are the same for both.
- Unit tests: a queued host message and its retry keep role `host`; `withOutgoing` shows a pending message
  and drops it once its row is loaded; the host texts; `sendHostMessage` calls its RPC with exactly the ids
  and the trimmed content, and maps 42501 and PT429. Existing guest cases stay as they are.

### 4. Extract the composer from ChatThread

- `message-composer.tsx`: `MessageComposer({ draft, onDraftChange, onSubmit, placeholder, notice })`. Move
  the form, limit line, textarea, Send button, Enter handling and styles as they are. Keep
  `aria-label="Message"` and `GUEST_MESSAGE_MAX_LENGTH`.
- `use-message-sending.ts`: `useMessageSending({ role, dispatch, send, limitText, onStart, onSettled })`
  returns `{ draft, setDraft, notice, submit, retry }`. It holds what `ChatThread` does today: a new client
  id per message, `queued`, clearing the draft, `deliver`, dispatching the result, and on `limited` setting
  the notice and putting the text back before anything typed since.
- `message-bubbles.tsx`: add `RetryButton({ onRetry })`, moved from `ChatThread`.
- `ChatThread` uses all three. The reply wait and the analytics stay in it, through `onStart` and
  `onSettled`. The placeholder stays "Write a message...".
- `chat-thread.dom.test.tsx` must pass **without edits**: it proves the guest page did not change.

### 5. Server action

- In `dashboard/inbox/actions.ts` add `sendHostMessageAction(conversationId, clientMessageId, content):
Promise<SendMessageResult>`. Without a user return `refused`. Call `sendHostMessage`. When sent,
  `revalidatePath(inboxPath, "layout")` and return only `status`, `id`, `createdAt` and `toHost`.
- It sends no agent event: do not import `notifyGuestMessage`. Mention the new action in the comment there
  that says a host message never triggers an agent run.
- `actions.unit.test.ts`: mock `@/lib/agent-events` and assert it is never called; the exact RPC call; no
  tenant id in the result; `limited`, `refused` and no user; revalidated only when sent.

### 6. InboxThread

- Hold the host's own messages in `useReducer(threadReducer, [])` and call `useMessageSending` with role
  `host`, `sendHostMessageAction` and `hostMessageLimitText`.
- Render `withOutgoing(messages, outgoing)` with `statusText(status, "host")` and `RetryButton` on a failed
  message. Keep `waitingMessageId` on the loaded `messages`. Scroll on the length of the rendered list.
- Without a `current` card show `MessageComposer` with the placeholder "Write to the guest" instead of the
  read-only line. With one, open or kept closed with a draft, show the answer form as today.
- Remove `NO_QUESTION_TEXT` and update the comments in `inbox-thread.tsx` and `[conversationId]/page.tsx`.
- `inbox-thread.dom.test.tsx`: add the new action to the mock, then
  - replace "is read-only when no question waits": the composer shows, the answer form does not;
  - with an open question the answer form shows and the composer does not;
  - a sent message shows as "You", clears the box, and is not doubled when the refresh brings its row;
  - a failed send offers Retry with the same client id; `limited` shows the host text and gives the text
    back;
  - a question arriving mid-draft swaps to the answer form, and the draft is back once it is closed;
  - the two other cases that used `NO_QUESTION_TEXT` assert the composer instead.
- `[conversationId]/page.unit.test.ts`: add the action to the mock. The handled conversation renders
  "Write to the guest" and no "Send answer"; the waiting one the reverse.

### 7. Guest email wording

- In `guestHostAnswerEmail` use wording that is true for an answer and for a free message: subject
  `<host> sent you a message`, intro `<host> sent you a message about <unit>.`, then "Read it in the
  chat: <link>". The link, the outbox kind and the schedule stay.
- Update `emails.unit.test.ts` to the new subject and text.

### 8. Integration test

- Extend `host-inbox.integration.test.ts`, using its fixture tenants, guests and cleanup:
  - Guest writes at tenant A, host A dismisses the item, then `sendHostMessage` as host A returns `sent`.
    The guest reads it with role `host` through `loadThreadMessages`, and the host's list previews it as
    `You:`.
  - A retry with the same client id returns the same id.
  - With the fixture's service client, exactly one outbox row has `dedupe_key`
    `guest-notify-<message id>` and kind `guest_host_answer`. Do not assert its status: a local worker may
    claim it.
  - Host B and the guest each get `refused`.

### 9. Documentation

- `host-inbox.md`: the composer, the kept draft, the action, the limit and the tests; remove the read-only
  line and "The host cannot write to the guest then."
- `guest-messages.md`: the shared composer, hook and `saveMessage`.
- `guest-conversation-agent-rls.md`: the migration, the RPC, the limit trigger, the lock-order rule and the
  new pgTAP files.
- `outbox-email-notifications.md`: the new subject, and that free host messages also queue the email.
- `docs/design/multi-tenant.md`: D9, a host can also write without a question; section 9, the host limit.
- `docs/conditional-docs.md`: add `send_host_message`, `message_host_before_insert` and the shared composer
  to the conditions of the existing entries. Add this plan to each doc's specification list.

### 10. Browser evidence

- No E2E spec: the profile says E2E is none, and `web` is reviewed from the diff, this plan and the test
  output. ADW must not start its dev server, so there are no screenshots. The DOM tests cover the switch.
- For a person checking by hand: `/dashboard/inbox/<conversationId>`, at 1280 px and 390 px wide. A handled
  conversation shows the message box under the thread; a waiting one shows the answer form.

### 11. Validate

- Run every command under `Validation Commands`.

## Testing Strategy

### Unit Tests

- `apps/web/src/lib`: `chat-thread`, `guest-messages` and `rate-limit` unit tests for the host variants.
- `apps/web/src/app/dashboard/inbox`: the action and the conversation page.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`: the wording.

### Test Coverage

- pgTAP, `send_host_message.test.sql`: catches a non-member or the thread's own guest writing as the host, a
  duplicate on retry, a missing email row, and a limit that blocks answers or can be bypassed.
- pgTAP, `host_messages_concurrent.test.sql`: catches two sends both passing at 19 of 20, and a deadlock
  between an answer and a guest message.
- Unit, `actions.unit.test.ts`: catches an agent event for a host message, or a tenant id sent to the
  browser.
- DOM, `inbox-thread.dom.test.tsx`: catches the wrong form for the conversation's state, a lost draft and a
  doubled bubble.
- Integration, `host-inbox.integration.test.ts`: catches a mismatch between the web call and the real RPC,
  and a guest who cannot read the message.
- Guest page unchanged: `chat-thread.dom.test.tsx` passes without edits. It does not fail without this
  feature; it guards the extraction.

### Edge Cases

- A question opens while the host is typing or sending; a teammate closes it later.
- The host is also a guest of another tenant: that thread is not in the inbox, and the RPC refuses it.
- The Realtime refresh arrives before the action returns, or the action returns first.
- A retry after a lost response, and a double submit.
- Chat turned off, a deleted unit, a conversation without messages.
- The limit is reached by free messages and an answer is still due.

## Acceptance Criteria

- A host opens a conversation with no waiting question, writes, and sees the message as "You". The guest
  sees it as a host bubble without a reload.
- One `guest_host_answer` email is queued for 5 minutes later. The existing worker skips it if the guest has
  read the message.
- No agent event is sent and no assistant reply follows a host message.
- A host of another tenant, the guest and an anonymous caller cannot send as the host.
- A retry never stores a second message or queues a second email.
- The 21st host message in an hour is refused, in the app and through the API; answers are never refused.
- With an open question the answer form, teaching and Dismiss work as before.
- `/chats` looks and behaves as before.
- Typecheck, lint, format, knip, em-dash check, all tests and the build pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent`: the new props
  and shared types.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`: import and hooks
  rules.
- `yarn prettier --check .`: formatting, docs and this plan included.
- `yarn knip`: nothing left over from the read-only line or the extraction.
- `yarn check:em-dash`: no em-dash in tracked files.
- `yarn supabase start`: the local stack the next commands need (idempotent; leave it running).
- `yarn supabase db reset`: the migration applies on a clean local database.
- `yarn supabase test db`: every pgTAP file, the new ones and the untouched answer and guest limit ones.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent`: unit, DOM and
  integration tests. Check that the host inbox integration test ran and was not skipped.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent`: the server and
  client boundaries.

## Notes

- No new dependency.
- **One email per message.** Several unread messages in a row each send an email, up to the limit of 20 an
  hour. The issue asks for the existing trigger, so this stays; grouping them would be a follow-up.
- **Email wording** is the one change beyond the issue's list. Without it a guest who asked nothing reads
  "answered your question". The wording also changes for real answers, which keeps the email context
  function untouched.
- **The assistant sees host messages.** `toModelMessages` already passes them to the model as
  `Host: ...`, so a later reply takes them into account. No change is needed.
- **An assistant reply already due still arrives.** If the guest wrote just before the host, the assistant
  still answers that guest message. Pausing it when a host steps in is out of scope.
- **Direct inserts** by a member may still hold up to 20000 characters, the existing CHECK for host rows. The
  app writes only through the RPC, which allows 4000.
- **Deploy order:** apply the migration before the web app. The email change can ship at any time.
