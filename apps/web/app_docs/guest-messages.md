# Guest sends a message, saved once, shown live

**Specifications:**

- specs/issue-28-adw-595c6452-sdlc_planner-guest-send-message-realtime.md

## Overview

A guest with a conversation on `/stay/<unitId>` can type a message and send it. The message is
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
  `{status: "sent", id, createdAt}` or `{status: "refused"}` (a `42501` or bad input). Any other
  database error throws.
- `apps/web/src/app/stay/[unitId]/actions.ts`: server action `sendMessage(conversationId,
clientMessageId, content)`; refuses without a session; no `revalidatePath`.
- `apps/web/src/lib/chat-thread.ts`: pure thread state. `threadReducer` handles `queued`, `sent`,
  `failed`, `refused`, `retry` and `received`, merging a pending message with its Realtime echo by
  `client_message_id` or id so it never shows twice. Sent rows sort by `created_at` then `id`;
  unsent ones follow in queue order. `deliver` turns the server action outcome into an action.
- `apps/web/src/app/stay/[unitId]/chat-thread.tsx`: client component with the message list, the
  Send form and a Retry button on a failed message. It subscribes to INSERTs on `message`
  filtered by the conversation id.
- `apps/web/src/lib/supabase/client.ts`: browser Supabase client (anon key plus session), used for
  Realtime only. Every write goes through the server action.
- `apps/web/src/app/stay/[unitId]/page.tsx` and `src/lib/stay-view.ts`: the page now loads the
  guest's thread even when chat is off. New view `history` shows past messages read-only with
  `CHAT_OFF_TEXT`; `thread` shows the message box.

## How to Use

1. Log in as a guest, open `/stay/<unitId>` of a unit with chat on and press "Chat with us".
2. Type a message and press Send. It shows "Sending..." and then the stored message.
3. If it fails, press Retry: the same client message id is sent again, so no duplicate is saved.
4. If chat was turned off, "Not sent: chat is not available for this unit right now." appears.

## Configuration

No new environment variable. Realtime must be enabled in local Supabase (the default).

## Testing

- `supabase/tests/send_guest_message.test.sql` (pgTAP): idempotent retry, tenant from the
  conversation, refusals, isolation between guests.
- `apps/web/src/lib/guest-messages.unit.test.ts`, `chat-thread.unit.test.ts`, the `actions` and
  `page` unit tests under `src/app/stay/[unitId]/`.
- `apps/web/tests/integration/guest-messages.integration.test.ts` (against local Supabase).

## Notes

- The agent's reply path is not part of this feature; only guest messages are written here.
- The UI is unstyled markup, like the rest of the stay page.
