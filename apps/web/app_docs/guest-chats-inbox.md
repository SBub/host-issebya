# Guest chats: two-pane inbox

**Specifications:**

- specs/issue-253-adw-d30df457-sdlc_planner-guest-chats-two-pane-inbox.md
- specs/issue-298-adw-9aa08e77-sdlc_planner-host-inbox-two-pane-chat.md

## Overview

Issue #253. A guest's conversations live in one inbox under `/chats`: the conversation list on the
left, the open conversation on the right, like a messaging app. The stay page no longer shows the
thread; its "Chat with us" button opens the conversation in the inbox. A host message is labelled
"Host" for the guest.

## Routes

- `/chats` (`src/app/chats/page.tsx`) redirects to the newest conversation (`chatPath`, the first
  row of the list) at every width. A server component cannot see the viewport, so it cannot keep
  the list alone on a phone and open a thread on a desktop.
- `/chats?list=1` (`chatListPath` in `src/lib/routes.ts`) shows the list alone and never
  redirects. It is the phone back link.
- `/chats/<conversationId>` (`src/app/chats/[conversationId]/page.tsx`) shows the list and the
  thread. The send box shows when chat is available for the unit; when chat is off or the unit
  was deleted the thread is read-only with `CHAT_OFF_TEXT` under it. The `isUuid`, login, guest
  profile and `guest_id` checks are in `guest-messages.md`.
- Without a guest profile or a conversation, `/chats` shows `CHATS_EMPTY_TEXT`, "No conversations
  yet".
- All of `/chats` is behind the login (`PROTECTED_PREFIXES` in `src/lib/routes.ts`).

## Last message

- `src/app/chats/load-chats.ts` `loadGuestChats` reads the list in one query, `GUEST_CHAT_SELECT`
  (`src/lib/guest-chats.ts`): each conversation with its `message` rows embedded, ordered by
  `created_at` and `id` descending and limited to one through `referencedTable`, so there is no
  message read per conversation.
- It runs under RLS with the user's own session (anon key, never the service role), filtered by
  the caller's `guest_id`, so a guest only sees their own conversations and messages, and the
  threads of a tenant they host stay out.
- Unit names come from the public `get_public_unit` RPC, once per distinct unit. A conversation
  whose unit was deleted shows `DELETED_UNIT_TEXT`, "Unit no longer listed", and cannot send. Any
  error goes through `failOnDbError`.
- `src/lib/guest-chats.ts` is pure: `previewText` ("You: ...", "Assistant: ...", "Host: ..." on
  one line, "No messages yet." without messages), `avatarLetter`, `listDate` ("20 Dec", in UTC)
  and `chatRows` (newest activity first, then by id).

## Layout

- `src/app/chats/chats-layout.tsx` `ChatsLayout` holds the two panes, each scrolling on its own.
  The list is 320px wide from the Radix `sm` breakpoint and full width below it.
- Its height is `calc(100dvh - 2 * var(--space-3) - var(--space-6) - 1px - 2 * var(--space-5))`:
  the top bar's padding, its one row, the separator and the page padding of `src/app/layout.tsx`.
  If the top bar stops being one row (or its padding changes), change this constant.
- `src/app/chats/chat-list.tsx`: a title ("Messages" for the guest) and the rows in a plain
  scroll box, each with an `Avatar` letter, the unit name, the date and the preview; the open one
  has `aria-current="page"`.
- `src/app/chats/[conversationId]/chat-header.tsx`: the unit's avatar and name, linking to its
  stay page (no link for a deleted unit).
- `src/app/chats/message-bubbles.tsx`: `MessageList` and `MessageBubble`, presentational only.
  Sending, Realtime and read receipts stay in `chat-thread.tsx`.

## Shared with the host inbox

`/dashboard/inbox` (issue #298, `host-inbox.md`) uses the same components, so a change to them
changes both. `ChatList` takes `title`, `emptyText`, `hrefFor` and optional per-row `badge` and
`caption`; keep it a server component, because `hrefFor` cannot cross into a client component.
`ChatHeader` takes `href`, `back`, `caption` and `aside`. `MessageBubble` takes `viewer`
(`guest` or `host`, which sets the side and the sender label) and `highlight`.
`loadThreadMessages` (`load-chats.ts`) reads a thread for both.

## Phone

Below `sm` only one pane shows: the list on `/chats?list=1`, the thread on
`/chats/<conversationId>`. The header's back arrow ("Back to chats") goes to `/chats?list=1`.

## Host label

`senderLabel` in `src/lib/chat-thread.ts` returns `You`, `Assistant` or `Host`, with no tenant
name. The `conversation_host_name` RPC and its pgTAP tests stay in the database, unused by the web
app.

## Stay page

`/stay/<unitId>` shows "Chat with us" (`stayChatView` `start`), "This is your property" (`own`) or
nothing (`none`). The button's server action `startChat` (`src/app/stay/[unitId]/actions.ts`)
calls `ensure_guest` and `ensure_conversation` and redirects to `/chats/<conversationId>`; a 42501
from `ensure_conversation` still redirects back to the stay page.
"Chat with us" sits in the page header when the booking card is shown and in the right column
otherwise (see `stay-listing.md`).

## Files

- `src/app/chats/page.tsx`, `chats-layout.tsx`, `chat-list.tsx`, `load-chats.ts`, `actions.ts`
  (`sendMessage`, `markMessagesRead`, moved from the stay folder)
- `src/app/chats/[conversationId]/page.tsx`, `chat-header.tsx`, `chat-thread.tsx` (moved from
  the stay folder)
- `src/lib/guest-chats.ts`, `src/lib/routes.ts` (`chatPath`, `chatListPath`),
  `src/lib/stay-view.ts`, `src/lib/chat-thread.ts`
- `src/app/stay/[unitId]/page.tsx`, `src/app/stay/[unitId]/actions.ts`

## Tests

- `src/lib/guest-chats.unit.test.ts`, `src/lib/routes.unit.test.ts`,
  `src/lib/stay-view.unit.test.ts`, `src/lib/chat-thread.unit.test.ts`
- `src/app/chats/page.unit.test.ts`, `src/app/chats/[conversationId]/page.unit.test.ts`,
  `src/app/chats/actions.unit.test.ts`
- `src/app/stay/[unitId]/actions.unit.test.ts`, `src/app/stay/[unitId]/page.unit.test.ts`
- `tests/integration/guest-messages.integration.test.ts`: the embedded last-message query returns
  the newest message and leaves another guest's conversation out.
- `tests/integration/login.integration.test.ts`: `stayChatView` for a host on their own unit and
  on another tenant's unit.
