# Guest sends a message, saved once, shown live

**Specifications:**

- specs/issue-28-adw-595c6452-sdlc_planner-guest-send-message-realtime.md
- specs/issue-32-adw-4f931f8c-sdlc_planner-guest-reply-agent-token.md
- specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md
- specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md
- specs/issue-298-adw-9aa08e77-sdlc_planner-host-inbox-two-pane-chat.md
- specs/issue-299-adw-c839e752-sdlc_planner-host-write-to-guest.md

## Overview

A guest with a conversation on `/chats/<conversationId>` can type a message and send it. The message is
saved exactly once even when the guest retries after a network failure, and new rows appear in the
thread live through Supabase Realtime. Design reference: D3 in `docs/design/multi-tenant.md`.

## How it works

- `supabase/migrations/20261214195818_guest_send_message_realtime.sql`: adds
  `public.send_guest_message(conversation_id, client_message_id, content)` and adds
  `public.message` to the `supabase_realtime` publication. The function is security invoker and
  adds no rule of its own: RLS `message_insert_guest` stays the only gate. It returns the stored
  row for `(conversation_id, client_message_id)` when there is one (a retry, even if chat went off
  since), otherwise takes `tenant_id` from the conversation row, inserts the guest message with
  `ON CONFLICT DO NOTHING` on the UNIQUE and returns the stored row. It needs a logged-in user and
  raises `42501` when the conversation is not visible. Only `authenticated` may execute it.
  Realtime applies the SELECT policies per subscriber, so a guest only receives rows they can
  read. `message_turn` is deliberately not published.
- `apps/web/src/lib/guest-messages.ts`: `sendGuestMessage` trims and validates the input (UUIDs,
  1 to 4000 characters, `GUEST_MESSAGE_MAX_LENGTH`), calls the RPC and returns
  `{status: "sent", id, createdAt, toHost}` (plus `tenantId` and `conversationId` for the server
  action), `{status: "limited", retryAfterSeconds}` (a `PT429`, nothing was stored) or
  `{status: "refused"}` (a `42501` or bad input). Any other database error throws. The body is
  `saveMessage`, shared with `sendHostMessage`, which calls `send_host_message` (issue #299, see
  `host-inbox.md`).
- `apps/web/src/app/chats/actions.ts`: server action `sendMessage(conversationId,
clientMessageId, content)`; refuses without a session; no `revalidatePath`.
- `apps/web/src/lib/chat-thread.ts`: pure thread state. `threadReducer` handles `queued`, `sent`,
  `limited` (drops the pending message), `failed`, `refused`, `retry` and `received`, merging a pending message with its Realtime echo by
  `client_message_id` or id so it never shows twice. Sent rows sort by `created_at` then `id`;
  unsent ones follow in queue order. `deliver` turns the server action outcome into an action.
- `apps/web/src/app/chats/[conversationId]/chat-thread.tsx`: client component with the message list, the
  message box and a Retry button on a failed message. It subscribes through `subscribeToThread`
  (`src/lib/thread-subscription.ts`). The bubbles themselves are
  `src/app/chats/message-bubbles.tsx`, shared with the host inbox (see `host-inbox.md`).
- Also shared with the host inbox (issue #299): `src/app/chats/message-composer.tsx`
  (`MessageComposer`, the box, presentational) and `src/app/chats/use-message-sending.ts`
  (`useMessageSending`: the draft, the limit line, a new client id per message, Send and Retry). The
  reply wait and the analytics stay in `ChatThread`, through `onStart` and `onSettled`.
- `apps/web/src/lib/thread-subscription.ts` (issue #44): subscribes to INSERTs on `message`
  filtered by the conversation id and, on every `SUBSCRIBED` status (first join and each rejoin
  after a reconnect), reloads the conversation's messages with the browser client
  (`MESSAGE_COLUMNS`) and hands each row to the reducer's `received` action, which merges by id
  and `client_message_id`, so a row inserted between the server render and the join, or while
  disconnected, still shows. A reload error is ignored on the client: the next `SUBSCRIBED` or a
  page reload retries, and the server pages route auth errors. Returns the cleanup (removes the
  channel).
- `apps/web/src/lib/supabase/client.ts`: browser Supabase client (anon key plus session), used for
  Realtime only. Every write goes through the server action.
- `apps/web/src/app/stay/[unitId]/page.tsx` and `src/lib/stay-view.ts` (issue #253): the stay page
  no longer shows the thread. `stayChatView` picks `own`, `none` or `start`; `start` is the "Chat
  with us" button, whose server action `startChat` sends the guest to `/chats/<conversationId>`.
  One thread per unit, so two units of one property have separate threads.
- `apps/web/src/app/chats/[conversationId]/page.tsx` (issues #44 and #253): the thread page for
  every conversation, under the `/chats` protected prefix and inside the two-pane inbox (see
  `guest-chats-inbox.md`). `isUuid` check (else 404), no session redirects to
  `/login?next=/chats/<id>`, no guest profile or no conversation with that `id` and the caller's
  `guest_id` is a 404. The messages render in `ChatThread` with the send box when chat is
  available for the unit; when chat is off or the unit was deleted the thread is read-only with
  `CHAT_OFF_TEXT` under it. Both queries go through `failOnDbError` (an auth error redirects to
  session-expired). `/stay/<deleted unit id>` stays a 404.
- `apps/web/src/lib/agent-events.ts` (issue #32): after `send_guest_message` returns the stored
  row, `sendMessage` (`actions.ts`) calls `notifyGuestMessage`, which sends
  `tenant-agent/guest-message.sent` with id `msg-<message_id>` and data `{tenant_id,
conversation_id, message_id}`; `tenant_id` comes from the stored row, never the browser. It is
  sent on every `sent` result whose `toHost` is false, so a retry re-sends the same id and Inngest
  drops the duplicate; nothing is sent for a `toHost` message (the host answers it), on `limited` or
  on `refused`. The browser gets `{status, id, createdAt, toHost}`, never the tenant id. A send error
  is logged with ids only and swallowed: the message is stored and the GCA sweeper re-sends it
  within about 11 minutes. The event name and id rule are duplicated in
  `apps/guest-communication-agent/src/tenant-agent/events.ts`; change both together.
- Reply indicator (issue #32): `replyIndicator(messages, waitingSince, now)` in
  `src/lib/chat-thread.ts` returns `typing` ("Typing...", `TYPING_TEXT`) from Send or Retry until
  an assistant row whose `reply_to_message_id` is the last guest message arrives, `slow` ("Taking
  longer than usual.", `SLOW_REPLY_TEXT`) after `SLOW_REPLY_AFTER_MS` (60 seconds), and null on
  page load, after a failed or refused send, or when the last stored guest message went to the host.
  A pending message does not know its plan yet, so it follows the previous stored guest message;
  with none, nothing shows until it is stored. `page.tsx` loads `reply_to_message_id` and Realtime
  rows carry it; `chat-thread.tsx` holds `waitingSince` and one timer for the 60 second switch.

## Who answers and the rate limit (issue #267)

Guests can write on every plan when the unit has `chat_enabled`. The database decides who answers and
how much a guest may send (`supabase/migrations/20261223115704_free_plan_guest_messaging.sql`, see
`supabase/app_docs/guest-conversation-agent-rls.md`).

**Who answers.** The plan is read for each message when it is stored, and kept as `message.to_host`:

- On Free, `to_host` is true: the message goes to the host's Inbox (see `host-inbox.md`) and
  `sendMessage` sends no agent event.
- On a paid plan it is false and the AI assistant answers first.
- An upgrade applies from the next message. A message sent on Free stays with the host.

**The note.** `SENT_TO_HOST_TEXT` ("Your message was sent to the host. We'll email you when they
answer.") shows under the first `toHost` message since the host last wrote (`sentToHostNoteKey` in
`src/lib/chat-thread.ts`). It is derived from the stored rows, so it shows once per wait, also after a
reload. "Typing..." never shows for such a message.

**The message limit.** 20 guest messages per conversation per hour, on every plan, also through the
Supabase API. The database raises `PT429` with the seconds to wait in `details`, and
`sendGuestMessage` returns `{status: "limited", retryAfterSeconds}` (`src/lib/rate-limit.ts`; one hour
when `details` is not a number). The chat then:

- shows `messageLimitText` above the input: "You have sent many messages in a short time. The host
  will see all of them. You can write again in 12 minutes." (minutes rounded up);
- removes the bubble and puts the text back in the input, before anything typed since;
- clears the line on the next Send or Retry.

A retry of a message that was already stored returns the stored row and is never limited.

**The conversation limit.** 3 new conversations per guest per 24 hours; an existing thread always
opens. `openStayChat` (`src/app/stay/[unitId]/actions.ts`) returns `{kind: "limited",
retryAfterSeconds}` and the stay page's chat panel shows `conversationLimitText`: "You have opened
many chats in a short time. You can open a new one in 5 hours." (minutes below one hour).
`startChat` redirects back to the stay page.

## Read receipts

Issue #52. A host answer the guest has seen in the chat gets no email.

- `markMessagesRead(conversationId)` in `src/app/chats/actions.ts` ignores a non-uuid,
  calls `mark_messages_read` with the user's session and does not revalidate.
- `src/lib/read-receipts.ts`: `createReadMarker` calls it only when the page is visible, and a
  burst of requests collapses into at most one follow-up call; `watchVisibility` calls back each
  time the tab becomes visible.
- `chat-thread.tsx` requests it on load, on becoming visible and on each new host or assistant row
  while visible.
- The guest may set only `read_at`, once, from null, on non-guest messages of their own
  conversation. A read answer suppresses the guest email; see
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

## How to Use

1. Log in as a guest, open `/stay/<unitId>` of a unit with chat on and press "Chat with us": the
   conversation opens on `/chats/<conversationId>`.
2. Type a message and press Send. It shows "Sending..." and then the stored message.
3. If it fails, press Retry: the same client message id is sent again, so no duplicate is saved.
   On a paid plan the assistant's reply appears live and "Typing..." shows until then. On Free the
   note says the message was sent to the host, and the host's answer appears live.

## Configuration

`INNGEST_EVENT_KEY` (server only, production); never `NEXT_PUBLIC_`. Root `yarn dev` sets
`INNGEST_DEV=1` for web and agent; `apps/web/.env.development` needs it only when running
`yarn dev:web` with a hand-started Inngest. Realtime must be enabled in local Supabase (the default).

## Testing

- `supabase/tests/send_guest_message.test.sql` (pgTAP): idempotent retry, tenant from the
  conversation, refusals, isolation between guests.
- `apps/web/src/lib/guest-messages.unit.test.ts`, `chat-thread.unit.test.ts`, the `actions` and
  `page` unit tests under `src/app/chats/` and `src/app/chats/[conversationId]/`.
- `apps/web/tests/integration/guest-messages.integration.test.ts` (against local Supabase; chats on
  a fixture tenant it creates and deletes, not on Sea View, see `integration-test-fixture.md`). Its
  Free fixture case (issue #267) sends 20 messages into one Inbox item and gets `PT429` (HTTP 429)
  for the 21st, through `sendGuestMessage` and through a direct API insert.
- `apps/web/src/lib/rate-limit.unit.test.ts` (issue #267): the seconds in `details` and both texts.
- `apps/web/src/app/chats/[conversationId]/chat-thread.dom.test.tsx` (issue #267): the limit line, the
  text back in the input, the note shown once, and "Typing..." only when the assistant answers.
- `apps/web/src/lib/agent-events.unit.test.ts` (issue #32) and the extended `actions`,
  `guest-messages` and `chat-thread` unit tests (event sent once per `sent` result, the reply
  indicator).
- `apps/web/src/lib/read-receipts.unit.test.ts` and `src/app/chats/actions.unit.test.ts`
  (issue #52: `markMessagesRead`, the read marker's visibility and burst handling).

## Notes

- The reply itself is written by the GCA `guest-reply` function, see
  `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.
- The thread is styled with Radix, see `ui-shell.md`.
