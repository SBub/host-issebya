# Feature: guest chats as a two-pane inbox; stay page gets a Chat with us button

## Metadata

issue_number: `253`
adw_id: `d30df457`
issue_json: `{"number":253,"title":"UI: guest chats as a two-pane inbox; stay page gets a Chat with us button"}`

## Feature Description

A guest's chats become one two-pane page, like the Airbnb inbox. On `/chats/<conversationId>`, the
left pane lists the guest's conversations. Each row shows a round avatar with the unit name's first
letter, the unit name, the date of the last message and a one-line preview of the last message.
The open conversation is highlighted. The right pane shows only that conversation. Its header
(avatar, unit name, ">") links to `/stay/<unitId>`. Below the header are the message bubbles,
which keep the current styles and behaviour, and the message box sits at the bottom. The page
fills the viewport under the top bar, and the two panes scroll independently. Below the Radix `sm`
breakpoint, only one pane shows at a time: the list on `/chats` and the conversation on
`/chats/<id>`, which gets a back arrow.

The stay page `/stay/[unitId]` loses its chat panel and its "Your conversation" section. It shows
a **Chat with us** button instead. `startChat` keeps `ensure_conversation` and then redirects to
`/chats/<conversationId>`.

A host message is labelled "Host" in the guest's thread, never the tenant name. There is no host
name or host detail anywhere on the chats page.

## User Story

As a guest who has asked about one or more stays
I want all my conversations in one inbox, with the open conversation next to the list
So that I can switch between properties and keep chatting without going back to each stay page

## Problem Statement

Today a guest's thread lives inside the stay page, below the unit details. `/chats` is a plain
list of links back to those stay pages. `/chats/[conversationId]` exists only as the read-only
history of a deleted unit. Switching between conversations means reloading whole stay pages.
The thread competes with the listing for space, and the guest sees the host's tenant name on
host replies. The owner decided in the demo design review to move chatting into a dedicated
two-pane inbox and to give the stay page a single entry point.

## Solution Statement

- Move the guest thread to `/chats/[conversationId]` for every conversation the guest owns:
  - a live unit's conversation (it can send while the unit's `chat_available` is true);
  - a deleted unit's conversation (read-only, with `CHAT_OFF_TEXT`, as today).
- Build the left pane from one conversation query. It embeds each conversation's last message
  through PostgREST: `message(role, content, created_at)` with
  `order(..., { referencedTable: "message" })` and `limit(1, { referencedTable: "message" })`.
  The query runs with the guest's own client, so RLS applies, and it is one query, not N+1.
- Unit names come from the existing `get_public_unit` RPC, called once per distinct unit, as
  `/chats` already does.
- Put pure logic (row building, sorting by last activity, preview text, avatar letter, list date)
  in `src/lib/guest-chats.ts` so it is unit tested.
- `/chats` (no id) redirects server-side to the newest conversation. Next cannot know the
  viewport width on the server, so the redirect applies at every width. Per item 7 of the issue,
  the phone back arrow goes to `/chats?list=1`, which renders the list and never redirects.
- Responsive panes use Radix responsive props only:
  `display={{ initial: "none", sm: "flex" }}` and the reverse.
- `senderLabel` drops the host name: a host message is "Host". `loadConversationHostName` and its
  callers go away. The `conversation_host_name` RPC stays in the database untouched (no DB
  change).
- The stay page keeps the unit details, the own-property callout and the busy calendar. The chat
  section becomes a "Chat with us" form button for every non-member visitor while chat is
  available, whether or not they already have a conversation. `startChat` redirects to
  `/chats/<id>` after `ensure_conversation`. The stay page no longer reads the guest's
  conversation or messages at all.
- Move `chat-thread.tsx` and the `sendMessage` / `markMessagesRead` actions next to their only
  user, under `src/app/chats/`. `startChat` stays in `src/app/stay/[unitId]/actions.ts`.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `apps/web/AGENTS.md`: conventions. The ones that matter here are
  Radix only, the `@/` imports, `failOnDbError`, `isUuid` and no service role key.
- `.adw/project.md`: test commands and the review rules (no E2E, the reviewer reads the diff and
  screenshots).
- `docs/conditional-docs.md`: index. Add the new doc's entry at the end of the `## apps/web`
  section.
- `apps/web/app_docs/ui-shell.md`: Radix setup, the restyled guest pages and the chat bubbles.
  Update the guest pages section.
- `apps/web/app_docs/guest-messages.md`: the guest message box, the retry, Realtime and read
  receipts. Update it, because the thread moves from `/stay` to `/chats/<id>`.
- `apps/web/app_docs/host-inbox.md`: its "Guest label" section documents
  `<tenant name> (host)` and `loadConversationHostName`. Update it to "Host".
- `apps/web/app_docs/login.md`: documents `startChat`, `ensure_conversation`, `/chats` and the
  `stayChatView` states. Update the redirect target and the view list.
- `apps/web/src/app/layout.tsx`: the top bar (`Container py="3"`, `Separator`) and the page
  `Container py="5"`. The chats page height is computed from these tokens. Do not change it.
- `apps/web/src/app/page-header.tsx`: `PageHeader`. The list pane's "My chats" title stays an
  `h1`, through `PageHeader` or an equivalent `Heading as="h1"`.
- `apps/web/src/app/chats/page.tsx`: the current list. It becomes the redirect, the list-only
  view and the empty state.
- `apps/web/src/app/chats/page.unit.test.ts`: rewrite for the new behaviour.
- `apps/web/src/app/chats/[conversationId]/page.tsx`: the current deleted-unit history, which
  redirects live units to `/stay`. It becomes the two-pane page for every conversation.
- `apps/web/src/app/chats/[conversationId]/page.unit.test.ts`: rewrite for the new behaviour.
- `apps/web/src/app/stay/[unitId]/page.tsx`: remove the thread, the conversation and message
  reads and `hostName`. Keep the "Chat with us" form.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts`: update the chat cases. Remove the thread,
  history and host-label tests. Rename "shows the calendar below the chat".
- `apps/web/src/app/stay/[unitId]/actions.ts`: `startChat` redirects to `/chats/<id>`.
  `sendMessage` and `markMessagesRead` move out.
- `apps/web/src/app/stay/[unitId]/actions.unit.test.ts`: the `startChat` success case changes.
  The `sendMessage` and `markMessagesRead` blocks move.
- `apps/web/src/app/stay/[unitId]/chat-thread.tsx`: the client thread. Move it, change the label
  and the layout (scrolling message list, box at the bottom).
- `apps/web/src/lib/chat-thread.ts` and `chat-thread.unit.test.ts`: change `senderLabel` to
  "Host" and update its comment, which still says the thread is on `/stay/<unitId>`.
- `apps/web/src/lib/guest-messages.ts` and `guest-messages.unit.test.ts`: remove
  `loadConversationHostName` (knip flags it once unused).
- `apps/web/src/lib/stay-view.ts` and `stay-view.unit.test.ts`: simplify `StayChatView`.
- `apps/web/tests/integration/login.integration.test.ts`: it calls `stayChatView` with
  `hasConversation`. Update it to the new signature.
- `apps/web/tests/integration/guest-messages.integration.test.ts`: already creates a fixture
  tenant, guests, conversations and messages. Extend it with the embedded last-message query.
- `apps/web/src/testing/fake-supabase.ts`: the unit-test client. `order` and `limit` ignore their
  arguments and `select` records `columns`. Assert the embedded select through `columns`.
- `apps/web/src/lib/routes.ts`: `/chats` is already protected. Add a `chatPath(id)` and
  `chatListPath` there if they are used in more than one place (the routes rule in `AGENTS.md`).
- `apps/web/src/lib/unit-display.ts`: holds the existing formatting helpers. Follow its style for
  the date helper.

### New Files

- `apps/web/src/lib/guest-chats.ts`: pure inbox logic. It holds the `ChatListRow` type,
  `chatRows(conversations, units)` (attach unit names, pick the last message, sort by last
  activity, newest first), `previewText(lastMessage)` (`"You: ..."`, `"Assistant: ..."`,
  `"Host: ..."` via `senderLabel`; `"No messages yet."` when empty), `avatarLetter(name)` and
  `listDate(iso)` (for example "20 Dec", `en-GB`, `timeZone: "UTC"`, deterministic for tests).
  It also exports `CHATS_EMPTY_TEXT = "No conversations yet"`, `DELETED_UNIT_TEXT =
"Unit no longer listed"` (the existing sentence, now shared) and the `GUEST_CHAT_SELECT`
  column string with the embedded message.
- `apps/web/src/lib/guest-chats.unit.test.ts`: unit tests for the above.
- `apps/web/src/app/chats/load-chats.ts`: the server loader `loadGuestChats(supabase, guestId)`.
  It runs one conversation query with the embedded last message, calls `get_public_unit` once
  per distinct unit, sends every error through `failOnDbError` and returns
  `chatRows(...)`.
- `apps/web/src/app/chats/chat-list.tsx`: the left pane, a server component. It renders the
  "My chats" `h1`, then `ScrollArea` with one row per conversation: Radix `Avatar`
  (`radius="full"`, `fallback` = letter), name, date and a one-line preview (`truncate`). Each
  row is a `Link asChild` around `next/link` to `/chats/<id>`. The active row gets
  `aria-current="page"` and an accent background (`var(--accent-a3)`). Without rows it shows the
  existing "No chats yet.".
- `apps/web/src/app/chats/chats-layout.tsx`: the two-pane frame, a server component. It takes
  `list`, `pane` and `focus: "list" | "thread"`. Below `sm`, `focus` decides which pane shows. It
  sets the bounded height and the left pane width (`sm` and up: for example `width="320px"` with
  a border on the right via `var(--gray-a5)`).
- `apps/web/src/app/chats/[conversationId]/chat-header.tsx`: the right pane header. On phone only
  (`display={{ initial: "inline-flex", sm: "none" }}`), a back link "←" with
  `aria-label="Back to chats"` to `/chats?list=1`. Then one link to `/stay/<unitId>` that wraps
  the avatar, the unit name and a "›" (`aria-hidden`). For a deleted unit, the same avatar and
  `DELETED_UNIT_TEXT`, no link.
- `apps/web/src/app/chats/[conversationId]/chat-thread.tsx`: moved from `stay/[unitId]`.
- `apps/web/src/app/chats/actions.ts` and `actions.unit.test.ts`: `sendMessage` and
  `markMessagesRead`, moved unchanged with their tests.
- `apps/web/app_docs/guest-chats-inbox.md`: the feature doc.

## Implementation Plan

### Phase 1: Foundation

- Make `senderLabel` hostless ("Host").
- Remove `loadConversationHostName`.
- Add the pure `guest-chats.ts` with its tests.
- Simplify `stay-view.ts`.
- Move `chat-thread.tsx` and the message actions under `src/app/chats/`.
- No database, RLS or migration change.

### Phase 2: Core Implementation

- Add the loader.
- Add the list, frame and header components.
- Rewrite `/chats` and `/chats/[conversationId]` on top of them.
- Restructure `ChatThread` so its messages scroll inside the pane and the form sits at the
  bottom.

### Phase 3: Integration

- Point `startChat` at `/chats/<id>`.
- Strip the chat from the stay page.
- Update every test that matched removed markup.
- Extend the integration test to prove the embedded query works under RLS.
- Update the docs and the index, then run the validation commands.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Hostless sender label

- `src/lib/chat-thread.ts`: change it to `senderLabel(role: string): string`, returning "You",
  "Host" or "Assistant". Update its comment: a host message is "Host", so a person never reads as
  the AI, and there is no host name. Fix the module comment, which still says the thread is on
  `/stay/<unitId>`.
- `src/lib/chat-thread.unit.test.ts`: assert "You", "Assistant" and "Host". Assert that no input
  returns a string containing "(host)".
- `src/lib/guest-messages.ts`: delete `loadConversationHostName`, and the
  `guest-messages.unit.test.ts` cases for it if any. Grep the repo for the name; nothing may
  remain under `src/`.

### 2. Pure inbox logic

- Create `src/lib/guest-chats.ts` with the exports listed under New Files.
- Input types: a conversation is `{ id, property_unit_id, created_at,
message: { role, content, created_at }[] }`; a unit is `{ id, name }`.
- `chatRows` builds `{ id, unitId | null, name, lastAt, preview, letter }`:
  - `name` is the unit name, or `DELETED_UNIT_TEXT` when the unit is null or its lookup found
    nothing;
  - `lastAt` is the last message's `created_at`, else the conversation's `created_at`;
  - rows are sorted by `lastAt` descending, then by `id` for stability.
- `previewText` collapses whitespace to one line. It does not cut the text; `Text truncate` does
  that visually.
- `avatarLetter` returns the first letter, upper-cased, of the trimmed name ("?" when empty).
- `listDate` returns, for example, "20 Dec".
- `GUEST_CHAT_SELECT = "id, property_unit_id, created_at, message(role, content, created_at)"`.
- Create `src/lib/guest-chats.unit.test.ts` (see Testing Strategy).

### 3. Stay view states

- `src/lib/stay-view.ts`: change it to `StayChatView = "own" | "none" | "start"` and
  `stayChatView({ isOwnUnit, chatAvailable })`. `own` wins. `none` means chat is off and shows
  nothing. `start` is the "Chat with us" button for guests and logged-out visitors. Keep
  `OWN_PROPERTY_TEXT` and `CHAT_OFF_TEXT`; the latter is now used by `/chats/<id>`. Update the
  header comment.
- `src/lib/stay-view.unit.test.ts`: update the table.
- `tests/integration/login.integration.test.ts`: drop `hasConversation` from its two
  `stayChatView` calls. The expected values "own" and "start" stay.

### 4. Move the thread and the message actions

- `git mv apps/web/src/app/stay/[unitId]/chat-thread.tsx
apps/web/src/app/chats/[conversationId]/chat-thread.tsx`.
- Create `src/app/chats/actions.ts` (`"use server"`) and move `sendMessage` and
  `markMessagesRead` into it verbatim, imports and comments included.
- Move their `describe` blocks from `stay/[unitId]/actions.unit.test.ts` into
  `src/app/chats/actions.unit.test.ts`, with the same mocks. Keep the `startChat` block where it
  is.
- In the thread, import from `@/app/chats/actions`. Remove the `hostName` prop and call
  `senderLabel(message.role)`.

### 5. Thread layout inside the pane

- In `chat-thread.tsx`, the root becomes `Flex direction="column" height="100%"`:
  - the messages `ul` (or "No messages yet.") and the "Typing..." status go inside a Radix
    `ScrollArea` (`type="auto"`, `scrollbars="vertical"`) with `Box flexGrow="1" minHeight="0"`;
  - the form, or the read-only note passed as a `footer` prop (`CHAT_OFF_TEXT`), is the last
    flex child, with a top border (`var(--gray-a5)`), so the message box stays at the bottom.
- Scroll to the newest message on mount and whenever the message count or the indicator changes.
  Use a ref on an end sentinel and `scrollIntoView({ block: "end" })` in an effect; the DOM is an
  external system.
- Keep unchanged:
  - `bubbleStyle`, `data-role`, the `ul`/`li`, `role="status"` and the `Message` label;
  - the Retry button, `STATUS_TEXT`, `deliver`, `newClientMessageId`;
  - the Realtime subscription and the read marker;
  - `GUEST_MESSAGE_MAX_LENGTH`.
    Only the wrapper layout and the label change.

### 6. Loader

- Create `src/app/chats/load-chats.ts`: `loadGuestChats(supabase, guestId)`.
  - It runs `supabase.from("conversation").select(GUEST_CHAT_SELECT)`, then
    `.eq("guest_id", guestId)` (keeps the caller's own tenant's threads out, as today),
    `.order("created_at", { ascending: false })`,
    `.order("created_at", { referencedTable: "message", ascending: false })`,
    `.order("id", { referencedTable: "message", ascending: false })` and
    `.limit(1, { referencedTable: "message" })`.
  - An error goes to `failOnDbError(..., "Could not load chats")`.
  - Then it runs `get_public_unit` once per distinct non-null `property_unit_id` in a
    `Promise.all`, the same RPC and failure text ("Could not load the unit") as the current
    `/chats`, and returns `chatRows(conversations, units)`.
- Add a short comment: one query with the last message embedded per conversation, read under
  RLS; unit names through the public RPC, as before.

### 7. List, frame and header components

- `src/app/chats/chat-list.tsx`: `ChatList({ rows, activeId })` as described under New Files.
  - Rows are `Flex gap="3" align="center" p="3"`, and the link has `underline="none"` and
    `highContrast`.
  - Name: `Text weight="medium" truncate`. Date: `Text size="1" color="gray"`.
  - Preview: `Text size="2" color="gray" truncate` under the name.
- `src/app/chats/chats-layout.tsx`: `ChatsLayout({ list, pane, focus })`.
  - The outer `Flex` uses the height `calc(100dvh - 2 * var(--space-3) - var(--space-6) - 1px -
2 * var(--space-5))`, plus a floor such as `minHeight: 420px`. This is the top bar padding,
    the account row, the separator and the page container padding from `layout.tsx`. Define it as
    one named constant with that comment.
  - The outer `Flex` has a gray border and `var(--radius-3)`, and it hides its own overflow.
  - The list pane is `display={focus === "list" ? "flex" : { initial: "none", sm: "flex" }}`,
    full width below `sm` and a fixed width from `sm` up.
  - The right pane is `display={focus === "thread" ? "flex" : { initial: "none", sm: "flex" }}`
    with `flexGrow="1" minWidth="0"`.
  - Both panes are `direction="column"` with `minHeight="0"`, so each scrolls on its own.
- `src/app/chats/[conversationId]/chat-header.tsx`: `ChatHeader({ unitId, name, letter })` as
  described under New Files. Use `Link asChild` around `next/link`; the two links are siblings,
  never nested. Give the header a bottom border.

### 8. `/chats/[conversationId]`

- Rewrite `page.tsx` (rename the component, for example `ConversationPage`):
  - Keep `isUuid` (404 on a bad id), the login redirect (`/login?next=/chats/<id>`), the
    `loadGuestProfile` check (404 without a guest) and the conversation lookup by `id` and
    `guest_id` (404 for unknown or another guest's).
  - Remove the redirect to `/stay`.
  - Load the messages (`MESSAGE_COLUMNS`, the same order and failure text) and
    `loadGuestChats`.
  - When the conversation has a unit, take its name and `chat_available` from the list's lookup.
    Do not call `get_public_unit` a second time; have the loader also return a
    `units: Map<id, { name, chat_available }>`, or add `chatAvailable` to the row.
  - `canSend = unit !== null && unit.chat_available`. When it is false, pass the `CHAT_OFF_TEXT`
    footer.
  - Render `<main>`, then
    `<ChatsLayout focus="thread" list={<ChatList rows activeId={conversationId} />} pane={...}/>`,
    where `pane` is `<ChatHeader .../>` followed by `<ChatThread key={conversationId} ... />`.
    The `key` resets the reducer when navigating between conversations.
- There is no unit description, availability, calendar, host name or `conversation_host_name`
  call on this page.

### 9. `/chats`

- Rewrite `page.tsx` with `searchParams: Promise<{ list?: string | string[] }>`:
  - Without a user, redirect to `/login?next=/chats`.
  - Without a guest profile, there are no rows.
  - With rows and no `list=1`, `redirect(`/chats/${rows[0].id}`)` (newest first).
  - Otherwise, render `ChatsLayout focus="list"` with `ChatList` (no `activeId`). The right pane
    (shown from `sm` up) holds a centred gray text: `CHATS_EMPTY_TEXT` when there are no rows,
    else nothing beyond a quiet "Select a conversation." (only reachable at desktop width through
    the phone back link).
- If `chatPath` and `chatListPath` helpers are used by the page, the header and `startChat`, add
  them to `src/lib/routes.ts` with unit tests in `routes.unit.test.ts`.

### 10. `startChat` and the stay page

- `src/app/stay/[unitId]/actions.ts`, `startChat`:
  - Keep `isUuid`, the login redirect to `/login?next=/stay/<unitId>`, `ensure_guest`, and the
    42501 redirect back to `/stay/<unitId>`.
  - On success, `revalidatePath("/chats", "layout")` and
    `redirect(`/chats/${conversation.data.id}`)`.
  - Update the comment.
- `src/app/stay/[unitId]/actions.unit.test.ts`: the success case asserts the redirect to
  `/chats/<id>` (the fake returns `{ id }`) and the revalidation.
- `src/app/stay/[unitId]/page.tsx`:
  - Remove the guest profile, conversation and message reads, `hostName`, `ChatThread`,
    `CHAT_OFF_TEXT`, `MESSAGE_COLUMNS` and the "Your conversation" sections.
  - Keep `getUser` and `isOwnUnit`.
  - `view = stayChatView({ isOwnUnit: ownUnit, chatAvailable: unit.chat_available })`. `own`
    shows the callout; `start` shows the existing `<form action={startChat.bind(null, unit.id)}>`
    with the "Chat with us" button; `none` shows nothing. Logged-out visitors get `start` too,
    and `startChat` sends them to login, as today.
  - Remove the now unused imports (`loadGuestProfile`, `MessageRow` and others).
- `src/app/stay/[unitId]/page.unit.test.ts`:
  - Remove the "shows the guest's thread", "shows past messages read-only", "shows each unit's
    own thread" and "labels a host reply" tests, the conversation/message auth-error tests, and
    `hostNameCalls`.
  - Add:
    - a guest with an existing conversation sees the "Chat with us" button and no
      "Your conversation", no `ul`/message markup, and makes no `conversation` or `message`
      query;
    - a logged-out visitor sees the button;
    - with chat off, a guest sees no button and no `CHAT_OFF_TEXT`;
    - "This is your property" without a button.
  - Rename "shows the calendar below the chat" to fit (for example, the calendar is below the
    "Chat with us" button).

### 11. Page tests

- `src/app/chats/[conversationId]/page.unit.test.ts`, rewritten with `fakeSupabase`. Mock
  `@/app/chats/actions`. The `conversation` handler answers both the single lookup (via
  `maybeSingle`) and the list query (distinguish them by `call.columns`). The `rpc:get_public_unit`
  handler answers per unit id. Cases:
  - a live unit with chat available:
    - the header links to `/stay/<unitId>` with the unit name;
    - the message box (`aria-label="Message"`) is present;
    - the list shows both conversations, the active row has `aria-current="page"` and
      `href="/chats/<id>"`;
    - the back link `href="/chats?list=1"` is present;
    - no `rpc:conversation_host_name` call is made, and no description or price text appears;
  - a live unit with chat off: no message box, `CHAT_OFF_TEXT` shown;
  - a deleted unit: `DELETED_UNIT_TEXT` in the header, no `/stay/` link in the header, read-only,
    `CHAT_OFF_TEXT`;
  - a host message renders "Host" and never the tenant name, using a message row with
    `role: "host"`;
  - keep: 404 on an unknown or another guest's conversation, 404 on an invalid id, and the
    `sessionExpiredPath` sign-out on conversation and message auth errors;
  - the "sends a conversation that still has a unit to its stay page" test is removed (that
    behaviour is gone).
- `src/app/chats/page.unit.test.ts`, rewritten:
  - it redirects to the conversation with the newest last message, which is not the newest
    `created_at` (proves the activity sort);
  - `?list=1` renders both rows with unit names, previews ("You: ..." and "Assistant: ..."),
    dates and `href="/chats/<id>"`, and no redirect;
  - no conversations shows "No conversations yet" (and "No chats yet."), no redirect; the same
    without a guest profile;
  - exactly one `conversation` call, whose `columns` contain `message(`, and zero `message`
    table calls (no N+1);
  - a unit lookup auth error signs out (kept from today).

### 12. Integration proof of the embedded query

- `tests/integration/guest-messages.integration.test.ts`: after the existing messages are
  written, add an `it` (or extend the existing flow) that runs, as guest 1's client, the exact
  `loadGuestChats` query shape:
  `from("conversation").select(GUEST_CHAT_SELECT).eq("guest_id", ...)` with the referenced-table
  order and limit.
  - Assert one row per conversation of guest 1 only.
  - Assert `message.length === 1` and that it equals the newest message of that conversation.
  - Assert that guest 2's conversation is absent.
- Reuse the file's fixture and `afterAll` cleanup, and create no new user or tenant. It skips
  without a local stack, as the file already does. Import `GUEST_CHAT_SELECT` from
  `@/lib/guest-chats` so the test and the app cannot drift.

### 13. Documentation

- Create `apps/web/app_docs/guest-chats-inbox.md`. Cover:
  - the routes and the redirect, including `?list=1` and why (no server-side viewport);
  - the one-query last message and the RLS reasoning;
  - the layout height constant;
  - the phone behaviour;
  - the "Host" label;
  - `startChat` → `/chats/<id>`;
  - the files and the tests.
- `docs/conditional-docs.md`: append it at the end of the `## apps/web` section, with conditions
  such as:
  - when changing `/chats`, `/chats/[conversationId]`, the conversation list, its previews or
    the two-pane layout;
  - when changing where `startChat` sends the guest or the stay page's "Chat with us" button;
  - when changing how a host message is labelled for the guest.
- Update `apps/web/app_docs/ui-shell.md`: the guest pages section (the thread file moved, the
  two-pane frame, `ScrollArea`, `Avatar`). Update `guest-messages.md`: the thread now lives on
  `/chats/<id>`, and its index conditions that mention `/stay/[unitId]` for the message box.
  Update `host-inbox.md` "Guest label" to "Host", with no tenant name and no
  `loadConversationHostName`. Update `login.md`: `startChat` redirect and the `stayChatView`
  states.
- No em-dash anywhere. Run `yarn check:em-dash`.

### 14. Browser review (no E2E suite exists)

- The profile says E2E: none and the dev server is not started by ADW. The review phase checks
  from the diff, the plan and the test output. Where it takes screenshots, it should open:
  - `/chats/<id>` at 1280x800: list on the left with the open row highlighted; the header with
    the avatar, the unit name and "›" linking to the stay page; bubbles (guest right on the
    accent, assistant gray, host amber labelled "Host"); the message box at the bottom. The page
    does not scroll; only the panes do.
  - `/chats/<id>` at 375x812: only the conversation, with the "←" back arrow.
  - `/chats?list=1` at 375x812: only the list.
  - `/chats` with no conversations: "No conversations yet".
  - `/stay/<unitId>` at 1280x800 as a guest with a conversation: unit details, the
    "Chat with us" button, no "Your conversation" section. As the unit's host: "This is your
    property", no button.

### 15. Validation

- Run every command in `Validation Commands`, in order, and fix anything they report without
  weakening a rule, type or test.

## Testing Strategy

### Unit Tests

- `src/lib/guest-chats.unit.test.ts`:
  - `chatRows` orders by last message time, not by conversation `created_at`, and falls back to
    `created_at` for an empty conversation;
  - a null unit or a missing lookup gives "Unit no longer listed";
  - `previewText` gives "You: ...", "Assistant: ...", "Host: ..." and "No messages yet.", and
    turns multi-line content into one line;
  - `avatarLetter` handles a lowercase, spaced or empty name;
  - `listDate("2026-12-20T15:02:00Z")` is "20 Dec".
- `src/lib/chat-thread.unit.test.ts`: `senderLabel("host")` is "Host".
- `src/lib/stay-view.unit.test.ts`: the new three-state table.
- `src/app/chats/page.unit.test.ts`, `src/app/chats/[conversationId]/page.unit.test.ts`,
  `src/app/stay/[unitId]/page.unit.test.ts`, `src/app/stay/[unitId]/actions.unit.test.ts` and
  `src/app/chats/actions.unit.test.ts`: as listed in steps 4, 10 and 11.

### Test Coverage

- `guest-chats.unit.test.ts` (unit) catches a wrong row order, wrong preview prefix or wrong
  avatar or date in the list; nothing tests these today because they do not exist.
- `chats/page.unit.test.ts` (unit, server render with `fakeSupabase`):
  - catches `/chats` not redirecting to the newest conversation;
  - catches `?list=1` redirecting anyway;
  - catches a missing "No conversations yet";
  - catches the list falling back to an N+1 message read (asserts one `conversation` query with
    embedded `message(` and no `message` query).
    It fails today: the current page renders links to `/stay`.
- `chats/[conversationId]/page.unit.test.ts` (unit) catches a live unit's conversation still
  redirecting to `/stay`, a missing list or active highlight, the header not linking to the stay
  page, a host name leaking (`conversation_host_name` called or the tenant name rendered), a
  missing back link, and chat-off or deleted units being writable. It fails today: the page
  redirects live units.
- `stay/[unitId]/page.unit.test.ts` (unit) catches the stay page still rendering a thread or
  "Your conversation", or hiding the button from a guest who already has a conversation. It
  fails today: such a guest sees the thread, not the button.
- `stay/[unitId]/actions.unit.test.ts` (unit) catches `startChat` still redirecting to the stay
  page.
- `chat-thread.unit.test.ts` (unit) catches "Demo Host (host)" style labels coming back.
- `guest-messages.integration.test.ts` (integration, local Supabase) catches the embedded
  last-message query returning more than one message per conversation, the wrong one, or another
  guest's conversation under RLS. Only a real PostgREST can prove `referencedTable` ordering and
  limiting.
- The responsive one-pane-at-a-time behaviour is a Radix responsive class, not logic; it is left
  to the review screenshots (step 14), since the profile has no E2E layer.

### Edge Cases

- A guest with no guest profile (a host who never chatted) on `/chats` gets the empty state, not
  an error. On `/chats/<id>` it is a 404.
- A conversation without messages: preview "No messages yet.", date from the conversation's
  `created_at`, thread shows "No messages yet.".
- A deleted unit: the row and header say "Unit no longer listed", with no stay link, and the
  conversation is read-only with `CHAT_OFF_TEXT`.
- A unit whose chat was turned off (free plan, `chat_enabled` false): the conversation is still
  listed and readable, the message box is hidden and `CHAT_OFF_TEXT` is shown. The stay page shows
  no button.
- The caller is also a host. The `guest_id` filter keeps their tenant's guest threads out of the
  list and makes another guest's conversation id a 404.
- An invalid or unknown id is a 404. An auth error signs the user out through `failOnDbError`.
- Two conversations with the same last-message time are ordered by id, deterministically.
- A very long message or unit name stays on one line in the list (`truncate`) and wraps in the
  bubble.
- Navigating between conversations resets the thread state (`key={conversationId}`), so no
  optimistic message leaks into another thread.
- A `startChat` 42501 (chat turned off meanwhile, or the caller became a member) still lands
  back on the stay page, which shows no button or "This is your property".
- A logged-out visitor clicking "Chat with us" goes to `/login?next=/stay/<unitId>`, as today.

## Acceptance Criteria

- `/chats/<id>` shows the guest's conversation list on the left, newest activity first. The open
  row is highlighted (`aria-current="page"`), and each row has an avatar letter, the unit name,
  the last message date and a "You: / Assistant: / Host:" preview.
- The right pane shows only a header linking to `/stay/<unitId>` (avatar, unit name, "›"), the
  messages and the message box. There are no unit details, no availability, and no host name or
  host detail.
- Bubble colours, Realtime updates, "Typing...", retry with the same client message id and read
  marking work as before. A host message is labelled "Host".
- `/chats` redirects to the newest conversation. With none, it shows "No conversations yet".
  `/chats?list=1` shows the list without redirecting.
- The page fills the viewport under the top bar, the list and the thread scroll independently,
  and the message box stays at the bottom.
- Below the `sm` breakpoint, `/chats/<id>` shows only the conversation with a back arrow to
  `/chats?list=1`, and `/chats?list=1` shows only the list.
- `/stay/<unitId>` has no thread and no "Your conversation". A guest (with or without a
  conversation) and a logged-out visitor see "Chat with us". Chat off and own unit show no
  button, and own unit keeps "This is your property".
- "Chat with us" runs `ensure_conversation` and lands on `/chats/<conversationId>`.
- No database, migration or RLS change. Radix Themes only, no new dependency, no em-dash, and
  `loadConversationHostName` is removed.
- Every validation command passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web`: types after the moved files, the new
  `senderLabel` signature and the `stayChatView` change.
- `yarn turbo run lint --filter=./apps/web`: `@/` imports only, and the Next/React rules.
- `yarn prettier --check .`: formatting of the new files, the spec and the docs.
- `yarn knip`: no dead exports left behind (`loadConversationHostName`, the old stay imports).
- `yarn check:em-dash`: no em-dash in any tracked file.
- `yarn turbo run test --filter=./apps/web`: all unit and DOM tests, plus the integration tests
  (they skip without a local stack).
- `yarn supabase start`: the local stack (idempotent), so the integration tests actually run.
- `yarn supabase db reset`: a clean local database from migrations and seed (local only).
- `yarn supabase test db`: pgTAP, a regression check (no DB change expected).
- `REQUIRE_LOCAL_STACK=1 yarn turbo run test --filter=./apps/web`: the integration tests,
  including the embedded last-message query, must run and pass, not skip.
- `yarn turbo run build --filter=./apps/web`: the Next build of the new routes.

## Notes

- No new library. Avatar, ScrollArea, Link, Flex and Text are all in `@radix-ui/themes`. The
  "›" and "←" glyphs are plain characters marked `aria-hidden`, and the back link has an
  `aria-label`. `@radix-ui/react-icons` is not installed and is not added.
- Server-side redirect at every width: Next server components cannot see the viewport, so per
  item 7 of the issue `/chats` always redirects and the phone back arrow uses `/chats?list=1`.
- The unit names still come from one `get_public_unit` call per distinct unit (the existing
  pattern, as the issue says to reuse existing RPCs). Only the last message, which the issue
  constrains, is read in the single embedded query. A batched public-unit RPC would be a later
  database change.
- The `conversation_host_name` RPC and its pgTAP tests stay in the database. Only the web app
  stops calling it. Removing it would need a migration, which this issue forbids.
- The ASCII mock shows the sender and time above each bubble. The issue says to keep the current
  bubble styles, so the label stays inside the bubble ("Host: ..."). A per-message time line is a
  possible follow-up.
- The height calc depends on the top bar in `layout.tsx` staying one row (account menu with
  `size="1"` controls). If the top bar changes, update the constant in `chats-layout.tsx`. The
  feature doc says so.
- Commits: `feat(web): ...` for the app, and no scope for the spec and the docs index.
