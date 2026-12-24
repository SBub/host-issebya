# Feature: Host inbox as a two-pane chat, sharing the guest components

## Metadata

issue_number: `298`
adw_id: `9aa08e77`
issue_json: `{"number":298,"title":"Host inbox: two-pane chat layout reusing the guest components","body":"## Why\n\nThe host inbox (`/dashboard/inbox`) is a long page of question cards. It looks nothing like the guest's Messages page (`/chats`), which is a two-pane chat: conversations on the left, the thread on the right. The owner wants one consistent design with reused components. Decided in a design interview with the owner (2026-12-24).\n\n## Design (decided)\n\n```\n+------------------------+----------------------------------------------+\n| Sea View Apartment  *  |  Sea View Apartment        waiting 5 hours   |\n| How can i contact...   |  ------------------------------------------- |\n| 5h  Needs your answer  |  (guest)  Is there parking?                  |\n|                        |  (assistant) Public garage two streets away  |\n| Loft                   |  (guest)  How can i contact the host ?  [!]  |\n| Is there parking?      |  ------------------------------------------- |\n| 1d                     |  Your reply to the guest  [ text box ]       |\n|                        |  [x] Teach the assistant this answer ...     |\n|                        |  [ Send answer ]  [ Dismiss ]                |\n+------------------------+----------------------------------------------+\n```\n\n- **Left pane: ALL guest conversations of the host's tenants** (owner's choice), not only the waiting ones. Conversations with an open question come first (oldest waiting first), with the existing \"Needs your answer\" badge; then the rest, newest message first. Each row: avatar letter, unit name, last message date, one-line preview, like the guest list.\n- **Right pane: the selected conversation as a chat thread**, with the same bubbles as the guest view (guest, assistant, host colours from `chat-thread.tsx`). The waiting question is highlighted as today.\n- **Bottom of the right pane, when the conversation has an open question:** the existing answer form from `dashboard/inbox/answer-form.tsx`, unchanged in behaviour: reply, \"Teach the assistant this answer\" (question, answer to save, applies to, contains codes), Send answer, Dismiss.\n- **When the conversation has no open question:** read only for now, with the line \"No question is waiting. The assistant is handling this conversation.\" Writing freely to the guest is the follow-up issue.\n- Small screens: one pane at a time, as `ChatsLayout`already does.\n- Routes:`/dashboard/inbox`(list, first waiting conversation selected on wide screens) and`/dashboard/inbox/[conversationId]`.\n\n## Scope\n\n1. **Reuse, do not copy.** Generalize the guest components so both sides use them: `ChatsLayout`, `ChatList`(rows passed in, a link builder prop instead of the hard-coded`chatPath`, an optional badge), and the bubble rendering of `chat-thread.tsx`(extract a presentational`MessageBubbles`or similar, keep guest sending and read receipts in the guest wrapper). The guest page must look and behave exactly as before.\n2. **Data.** A host-side loader that lists the conversations of the caller's tenants with the last message embedded (one query, RLS with the host's session, no N+1), plus which ones have an open`unanswered_question`. Add an RPC or view only if RLS does not already let members read their tenant's conversations and messages; if a migration is needed, it is additive only. Keep live refresh (the existing `InboxLiveRefresh`behaviour) for new questions and new messages.\n3. Tests: component or unit tests for the list ordering (waiting first, then newest), for the generalized`ChatList`link builder, and that the guest`/chats`page is unchanged; the host loader against the local stack (only the caller's tenants appear).\n\n## Out of scope\n\n- The host writing to a guest without an open question (follow-up issue).\n- Any change to how answering, teaching or dismissing works.\n- Feature flags: the new inbox replaces the old one directly, no flag (owner's decision). Remove the old card layout and any code only it used.\n\n## Acceptance\n\n- A host opening`/dashboard/inbox`sees the two-pane inbox: all conversations, waiting first, the thread on the right, and the answer form at the bottom for a waiting question. Answer and Dismiss work as before.\n-`/chats` for a guest is unchanged.\n- Typecheck, lint, knip and all tests pass.\n"}`

## Feature Description

`/dashboard/inbox` becomes a two-pane chat like the guest's `/chats`: every guest conversation of the
host's tenants on the left (waiting ones first), the selected conversation as a chat thread on the
right, and the existing answer form under the thread when a question is waiting. The layout, the list,
the header and the bubbles are the guest's own components, generalized, not copies. The old page of
question cards is removed, with no feature flag.

## User Story

As a host
I want to see all my guest conversations in one chat-like inbox, with the waiting ones first
So that I can read the whole thread and answer the guest in the same place

## Problem Statement

The inbox is a long page of question cards with at most a few messages of context. It shows only
waiting questions, so a host cannot see the conversations the assistant handles, and it looks nothing
like the guest's Messages page.

## Solution Statement

- **Generalize** `ChatsLayout` (already generic), `ChatList`, `ChatHeader` and the bubbles, and use
  them from both sides. Guest sending, retry, Realtime rows and read receipts stay in `ChatThread`.
- **One list query, no migration.** RLS already lets members read `conversation`, `message`,
  `property_unit` and `unanswered_question`. One PostgREST query embeds the unit name, the last
  message and the open questions. It was checked against the local API: every relationship resolves
  without ambiguity. `tenant` cannot be embedded (no foreign key from `conversation`), so tenant names
  come from `loadMemberTenants`.
- **Tenant filter needed.** `conversation` has a member policy and a guest policy, so a host who is
  also a guest elsewhere would see their own guest threads. The query filters
  `tenant_id in (<ids from loadMemberTenants>)`.
- **Selection by URL.** `/dashboard/inbox` renders the list. On a wide screen a small client component
  replaces the URL with the first row's `/dashboard/inbox/<conversationId>`. A phone stays on the list.
  The URL then pins the selection: if the server chose "the first waiting conversation" on every
  render, a live refresh could switch the pane and lose a draft.
- **Live refresh and draft protection** keep today's rules (`mergeInboxCards`, `closedQuestionNote`,
  `subscribeToQuestionChanges`), and new messages now refresh the page too.

### Decisions the issue leaves open

1. **Several open questions in one conversation** are possible on a paid plan. The pane shows one form,
   for the oldest open question. The next one appears once it is answered or dismissed. A line above
   the form says how many more are waiting.
2. **No question is waiting anywhere:** on wide screens the newest conversation is selected (the first
   row), the same as the guest page.
3. **Bubble side in the host view:** the guest on the left, the assistant and the host on the right, as
   the inbox does today. Colours are those of the guest view. Labels are "Guest", "Assistant", "You".
4. **Several tenants:** the tenant name, shown on each card today, moves to the list row and the header,
   still only when the caller has more than one tenant.

## Relevant Files

Use these files to implement the feature (paths under `apps/web/` unless they start with `docs/` or
`supabase/`):

- `AGENTS.md`: web rules (anon key only, `failOnDbError`, `isUuid`, `@/` imports, Radix only).
- `src/app/chats/chats-layout.tsx`: the two-pane frame. Reused as is; only its comment changes.
- `src/app/chats/chat-list.tsx`: generalize (title, empty text, link builder, badge, caption).
- `src/app/chats/[conversationId]/chat-header.tsx`: generalize (back link, optional link, aside).
- `src/app/chats/[conversationId]/chat-thread.tsx`: extract the bubbles, keep the guest behaviour.
- `src/app/chats/page.tsx`, `src/app/chats/[conversationId]/page.tsx`: pass the new props.
- `src/app/chats/load-chats.ts`: gains the shared `loadThreadMessages`.
- `src/lib/guest-chats.ts`: `previewText`, `avatarLetter`, `listDate`, the row type.
- `src/lib/chat-thread.ts`: `MessageRow`, `MESSAGE_COLUMNS`, `senderLabel`.
- `src/app/dashboard/inbox/page.tsx`: the route to replace.
- `src/app/dashboard/inbox/inbox-live-refresh.tsx`: the card list. Its state logic moves to the new
  pane, then the file is deleted.
- `src/app/dashboard/inbox/answer-form.tsx`: reused unchanged.
- `src/app/dashboard/inbox/actions.ts`: only `revalidatePath` changes, to cover the nested route.
- `src/lib/inbox.ts`: `loadInboxQuestions` and its types are removed; answer and dismiss stay.
- `src/lib/inbox-live.ts`, `src/lib/waiting-text.ts`, `src/lib/plain-text.ts`: reused unchanged.
- `src/lib/open-questions-subscription.ts`: gains an option to also listen for new messages.
- `src/lib/profiles.ts`: `loadMemberTenants`.
- `src/lib/routes.ts`: gains `inboxConversationPath`.
- `src/testing/fake-supabase.ts`: the fake client of the unit tests.
- `tests/integration/guest-messages.integration.test.ts`: uses `loadInboxQuestions` today.
- `tests/integration/fixture-tenant.ts`, `local-supabase.ts`: integration test helpers.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql`,
  `20261215154834_unanswered_question_inbox.sql`, `20261223115704_free_plan_guest_messaging.sql`:
  read only, the policies and the direct item rules.
- Documentation matched in `docs/conditional-docs.md`: `app_docs/host-inbox.md`,
  `app_docs/guest-chats-inbox.md`, `app_docs/guest-messages.md`, `app_docs/ui-shell.md`,
  `app_docs/integration-test-fixture.md`, `app_docs/analytics.md`,
  `supabase/app_docs/unanswered-question-inbox.md`; also `docs/manual-test.md` (step 2).

### New Files

- `src/app/chats/message-bubbles.tsx`: presentational `MessageList` and `MessageBubble`.
- `src/lib/host-inbox.ts`: pure select string, types, row building and ordering, waiting message.
- `src/app/dashboard/inbox/load-inbox.ts`: the host loader and the shared page guard.
- `src/app/dashboard/inbox/[conversationId]/page.tsx`: the inbox with one conversation open.
- `src/app/dashboard/inbox/inbox-thread.tsx`: the client right pane (replaces `InboxLiveRefresh`).
- `src/app/dashboard/inbox/inbox-index-pane.tsx`: the client right pane of `/dashboard/inbox`.
- `src/app/dashboard/inbox/use-inbox-refresh.ts`: the live refresh hook both panes use.
- Tests: `src/app/chats/chat-list.unit.test.tsx`, `src/lib/host-inbox.unit.test.ts`,
  `src/app/dashboard/inbox/page.unit.test.ts`,
  `src/app/dashboard/inbox/[conversationId]/page.unit.test.ts`,
  `src/app/dashboard/inbox/inbox-thread.dom.test.tsx`,
  `src/app/dashboard/inbox/inbox-index-pane.dom.test.tsx`,
  `tests/integration/host-inbox.integration.test.ts`.

## Implementation Plan

### Phase 1: Foundation

Generalize the guest components with no visible change on `/chats`. The existing `/chats` tests must
pass without edits.

### Phase 2: Core Implementation

Add the pure list logic, the loader, the live refresh hook, the two client panes and the two routes.

### Phase 3: Integration

Delete the card layout and the code only it used, move its tests, cover the loader against the local
stack and update the docs.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Record the guest markup before refactoring

- In a temporary, uncommitted test, write the `renderToStaticMarkup` output of `/chats?list=1` and
  `/chats/[conversationId]` (guest, assistant and host messages) to files outside the repository, using
  the setups of the two existing page tests.
- Compare against it after step 3, then delete the temporary test. It is not committed: a stored
  snapshot of Radix class names would break on every restyle.

### 2. Generalize the list and the header

- `src/lib/guest-chats.ts`: add
  `ChatRow = { id: string; name: string; letter: string; lastAt: string; preview: string; badge?: string; caption?: string }`
  and define `ChatListRow` as `ChatRow & { unitId: string | null; chatAvailable: boolean }`.
- `ChatList` props: `rows: ChatRow[]`, `activeId?`, `title`, `emptyText`,
  `hrefFor: (id: string) => string`. It stays a server component, because a function prop cannot cross
  into a client component. Render `caption` (small gray text) and `badge` (amber `Badge`, size 1) only
  when set, so guest rows produce the same markup as before.
- `ChatHeader` props: `name`, `letter`, `href: string | null`, `back: { href: string; label: string }`,
  `caption?`, `aside?: ReactNode` (right-aligned).
- Guest pages pass `title="Messages"`, `emptyText="No chats yet."`, `hrefFor={chatPath}`,
  `back={{ href: chatListPath, label: "Back to chats" }}` and the stay page link.
- Add `chat-list.unit.test.tsx`: links come from `hrefFor`, only the active row has `aria-current`,
  badge and caption show only on rows that have them, title and empty text come from props.

### 3. Extract the bubbles

- `src/lib/chat-thread.ts`: `export type Viewer = "guest" | "host"` and
  `senderLabel(role, viewer = "guest")`. For the host viewer: `Guest`, `Assistant`, `You`. Give
  `previewText` the same optional second parameter. Extend their unit tests.
- `message-bubbles.tsx` (no `"use client"`, no state): move `bubbleStyle` there. `MessageList` is the
  `ul`, with "No messages yet." when empty. `MessageBubble` is one `li[data-role]` with props `role`,
  `content`, `viewer`, `status?`, `action?` (inside the box), `note?` (under the box) and
  `highlight?: string` (an amber outline on the box and an amber `Badge` with this text).
- Alignment: guest viewer as today (guest at the end, the others at the start); host viewer reversed.
- `ChatThread` renders them and passes the status text, the Retry button and the sent-to-host note.
  Its reducer, effects, Realtime and read receipts do not change.
- Move the message query of `chats/[conversationId]/page.tsx` to
  `loadThreadMessages(supabase, conversationId): Promise<MessageRow[]>` in `load-chats.ts`, with the
  same columns, order and error text, and call it from the page.
- Compare with the output of step 1: it must be identical. Run the existing tests of `/chats`,
  `/chats/[conversationId]` and `ChatThread` without editing them.

### 4. Add the pure host list logic

- `src/lib/routes.ts`: `inboxConversationPath(conversationId)`, returning
  `/dashboard/inbox/<conversationId>`. Extend `routes.unit.test.ts`: the path needs a login and still
  marks Inbox in the navigation.
- `src/lib/host-inbox.ts`:
  - `HOST_INBOX_SELECT = "id, tenant_id, property_unit_id, created_at, property_unit(name), message(role, content, created_at), unanswered_question(id, message_id, question, created_at)"`.
  - `InboxQuestion = { id; message_id; question; created_at }`.
  - `InboxConversation`: a `ChatRow` plus `unit: { id, name } | null` and `questions: InboxQuestion[]`
    (open only, oldest first).
  - `inboxConversations(rows, tenantNames)`: name is the unit name or "Deleted unit"; preview is
    `previewText(last, "host")`; `badge` is `NEEDS_ANSWER_TEXT` ("Needs your answer") when a question is
    open; `caption` is the tenant name only when there is more than one tenant. Order: conversations
    with an open question by their oldest open question, ascending; then the rest by last activity,
    descending; ties by id. Compare times with `Date.parse`, as `chatRows` does.
  - `waitingMessageId(messages, question)`: the last guest message with `to_host` created at or after
    the question's message, else `question.message_id`. This is the message highlighted today, also for
    a direct item with later messages attached.
  - Texts: `NEEDS_ANSWER_TEXT` and
    `NO_QUESTION_TEXT = "No question is waiting. The assistant is handling this conversation."`.
- Add `host-inbox.unit.test.ts`: waiting first (oldest first) even when another conversation has a newer
  message, the rest newest first, ties, several open questions, no messages, deleted unit, caption with
  one and two tenants, and `waitingMessageId` for an agent question, a direct item and a direct item
  with later messages.

### 5. Add the host loader

- `src/app/dashboard/inbox/load-inbox.ts`:
  - `loadInboxConversations(supabase, tenants: MemberTenant[])`: one `conversation` query with
    `HOST_INBOX_SELECT`, `.in("tenant_id", ids)`, `.eq("unanswered_question.status", "open")` (it
    filters the embedded rows only, not the conversations), `created_at` descending, and the embedded
    `message` ordered by `created_at`, `id` descending with limit 1 through `referencedTable`. Errors go
    through `failOnDbError(..., "Could not load the inbox")`.
  - Comment why the tenant filter exists: a member who is also a guest elsewhere can read those threads
    through the guest policy, so RLS alone does not decide here.
  - `loadHostInbox(loginNext)`: the guards of today's page (login redirect, redirect to
    `hostHomePath(0)` without a membership), then `{ supabase, conversations }`.

### 6. Extend the live refresh

- `subscribeToQuestionChanges`: add the option `newMessages?: boolean`. It adds a second
  `postgres_changes` binding on the same channel (`INSERT` on `public.message`, no filter, RLS decides)
  that calls `onChange(null)`. The badge does not use it. Extend the test's fake channel to record
  several bindings, and cover the option on, off, and after cleanup.
- `use-inbox-refresh.ts`: `useInboxRefresh(scope: string, onQuestionChange?)` subscribes with
  `{ skipFirstJoin: true, newMessages: true }` and calls `router.refresh()` on every change and rejoin.
- Topic: `inbox:<scope>`, where scope is `list` or the conversation id. `supabase.channel()` returns the
  existing channel for a topic that is still being removed, so moving between conversations must not
  reuse one topic.

### 7. Build the right pane

- `inbox-thread.tsx` (`"use client"`), `InboxThread` props: `conversationId`, `name`, `letter`,
  `tenantName: string | null`, `unit`, `messages: MessageRow[]`, `questions: InboxQuestion[]`,
  `loadedAt`.
- Move the state logic of `InboxLiveRefresh` here unchanged in meaning: drafts, `closedHere`,
  `dismissFailed`, `closedStatus`, the merge during render with `mergeInboxCards`, the one-minute clock,
  `answerAction` with the `inbox_answered` event, and `dismissAction` with `unstable_rethrow`.
- Render the first card only (`cards[0]`). `mergeInboxCards` keeps a closed draft at its index, so a
  card a teammate closed stays in front until the host presses Remove.
- Layout, top to bottom:
  - `ChatHeader` with `href={null}`, `back={{ href: inboxPath, label: "Back to inbox" }}`, the tenant
    name as caption, and `waitingText` in a `<time dateTime>` as the aside while a question is open.
  - The scrolling thread: `MessageList` and `MessageBubble` with `viewer="host"`, and
    `highlight={NEEDS_ANSWER_TEXT}` on `waitingMessageId` while the card is open. Scroll to the newest
    message on mount and when the message count or the current question changes.
  - The bottom area with a top border, `maxHeight: "60%"` and its own scroll. The full form is tall, and
    without a limit it would squeeze the thread to nothing.
- Bottom area content:
  - A card exists: the closed note if closed, "1 more question is waiting in this conversation." or
    "N more questions are waiting in this conversation." when more are open, then `AnswerForm` with
    `key={question.id}`, Dismiss or Remove as `secondary`, and the Dismiss error.
  - `AnswerForm`'s `question` prop is the content of the message `question.message_id`, else
    `question.question`, as today.
  - No card: `NO_QUESTION_TEXT` in gray.
- `inbox-index-pane.tsx` (`"use client"`), props `firstId: string | null`: calls
  `useInboxRefresh("list")`. An effect (the viewport is an external system) calls
  `router.replace(inboxConversationPath(firstId))` when `firstId` is set and
  `window.matchMedia("(min-width: 768px)")` matches, which is the Radix `sm` breakpoint `ChatsLayout`
  uses. It shows "Select a conversation.", or "No conversations yet" (`CHATS_EMPTY_TEXT`) without rows.

### 8. Add the routes

- `dashboard/inbox/page.tsx`: `loadHostInbox(inboxPath)`, then `ChatsLayout focus="list"` with
  `ChatList` (`title="Inbox"`, `emptyText="No conversations yet."`, `hrefFor={inboxConversationPath}`)
  and `InboxIndexPane` with the first row's id.
- `dashboard/inbox/[conversationId]/page.tsx`: `isUuid` or `notFound()`, `loadHostInbox` with this path
  as the login `next`, find the conversation in the list or `notFound()`, `loadThreadMessages`, then
  `ChatsLayout focus="thread"` with the list (`activeId`) and
  `<InboxThread key={conversationId} ... loadedAt={new Date().toISOString()} />`.
- `actions.ts`: the three `revalidatePath(inboxPath)` calls become `revalidatePath(inboxPath, "layout")`,
  which covers `/dashboard/inbox/[conversationId]`. Update the two assertions in
  `actions.unit.test.ts`. Nothing else in the actions changes.
- Unit tests for both pages with `fakeSupabase`: login and no-membership redirects; one `conversation`
  query filtered by the caller's tenant ids; waiting conversation first with its badge; the form for a
  waiting question; `NO_QUESTION_TEXT` and no form otherwise; 404 for a bad id and for a conversation
  that is not in the list; sign-out on an auth error.

### 9. Remove the old card layout and move its tests

- Delete `inbox-live-refresh.tsx`, `inbox-live-refresh.unit.test.tsx` and
  `inbox-live-refresh.dom.test.tsx`.
- `inbox-thread.dom.test.tsx` keeps every behaviour the old files covered: the draft kept with the note
  after a teammate's answer, Remove, the disabled Send, the `inbox_answered` age, the waiting text
  moving on and its timer cleared, a failed Dismiss, and a redirect from Dismiss that propagates. New
  cases: the highlighted bubble, host labels and sides, the next question after an answer, the "more
  questions" line, and the read-only line.
- `inbox-index-pane.dom.test.tsx`: with `matchMedia` mocked, a wide screen replaces the URL with the
  first conversation; a phone does not; no rows, no navigation.
- `src/lib/inbox.ts`: remove `loadInboxQuestions`, `InboxQuestion` and `InboxContextMessage`, and their
  cases in `inbox.unit.test.ts`.
- Keep the database function `inbox_questions` and its pgTAP tests: migrations are additive only.

### 10. Test the loader against the local stack

- `tests/integration/host-inbox.integration.test.ts`, with two `createFixtureTenant` tenants, full
  cleanup in `afterAll`, and `skipOrFail` as in `guest-messages.integration.test.ts`:
  - Guests write to tenant A (plan `free`, so a message opens a direct item without an agent) and to
    tenant B. Host A's `loadInboxConversations` returns only tenant A's conversations.
  - Host A also chats as a guest on tenant B's unit. That conversation is not in host A's inbox. This
    fails without the tenant filter.
  - The last message is the newest one, the unit name is set, and the open question is listed. After
    `dismissQuestion` the conversation is still listed, with no open question.
- `guest-messages.integration.test.ts`: replace `loadInboxQuestions` with `loadInboxConversations`.
  Assert one conversation with one open question, and the two messages through `loadThreadMessages`.

### 11. Update the documentation

- `app_docs/host-inbox.md`: rewrite "Inbox", the live refresh parts and "Tests" for the two panes, the
  routes, the ordering, the tenant filter, several open questions and the pinned selection. Remove the
  card wording from "Direct items". List this spec.
- `app_docs/guest-chats-inbox.md`, `app_docs/guest-messages.md` and `app_docs/ui-shell.md`: the shared
  components and who uses them.
- `app_docs/analytics.md`: `inbox_answered` now comes from `dashboard/inbox/inbox-thread.tsx`.
- `supabase/app_docs/unanswered-question-inbox.md`: the web app no longer calls `inbox_questions`.
- `docs/conditional-docs.md`: update the `host-inbox.md` conditions (`InboxThread`, `useInboxRefresh`)
  and add to `guest-chats-inbox.md` "When changing `ChatList`, `ChatHeader` or `MessageBubble`, which the
  host inbox shares".
- `docs/manual-test.md` step 2: the conversation is first in the list with "Needs your answer"; after
  Send answer, the form gives way to the read-only line.

### 12. Browser evidence

- The profile has no E2E suite and marks `web` as not startable by ADW, so there is no spec to add and
  no screenshots. The review works from the diff, this plan and the test output.
- For a person checking by hand: `/dashboard/inbox` at 1280px (moves to the first conversation, two
  panes, the form scrolls under the thread) and at 390px (list only, then the thread with a back arrow),
  and `/chats` at both widths, unchanged.

### 13. Validate

- Run every command under `Validation Commands`.

## Testing Strategy

### Unit Tests

- `host-inbox.unit.test.ts`: ordering, badge, names, waiting message.
- `chat-list.unit.test.tsx`: the link builder, badge and caption.
- `chat-thread.unit.test.ts`, `guest-chats.unit.test.ts`: host labels and previews; existing cases stay.
- `open-questions-subscription.unit.test.ts`: the new message binding.
- `page.unit.test.ts` for both inbox routes; `actions.unit.test.ts` for the revalidated path.

### Test Coverage

- Unit, `host-inbox.unit.test.ts`: catches a waiting conversation sorted below a newer, answered one.
- Unit, `chat-list.unit.test.tsx`: catches a host row linking to `/chats/...`.
- Unit, the inbox page tests: catch a missing form, a missing read-only line, or an N+1 read.
- DOM, `inbox-thread.dom.test.tsx`: catches a lost draft, or a wrong question answered after a refresh.
- DOM, `inbox-index-pane.dom.test.tsx`: catches a phone being sent past the list.
- Integration, `host-inbox.integration.test.ts`: catches another tenant's conversation, or the host's own
  guest thread, appearing in the inbox, and a broken embed.
- Guest page unchanged: the existing `/chats`, `/chats/[conversationId]` and `ChatThread` tests pass
  without edits. They do not fail without this feature; they guard the refactor.
- pgTAP: none needed, since no schema, policy or function changes.

### Edge Cases

- The host is also a guest of another tenant.
- Several open questions in one conversation; a new one arrives while the host is typing.
- A teammate answers while the host has a draft; the draft stays, closed.
- A direct item with later messages: the newest attached message is highlighted.
- Deleted unit: "Deleted unit", and the form offers only "Whole property".
- A conversation without messages; a host without conversations.
- A bad or foreign conversation id: 404. An expired session: login, then back to the same conversation.

## Acceptance Criteria

- `/dashboard/inbox` lists all conversations of the caller's tenants and no others: waiting first (oldest
  waiting first, "Needs your answer"), then newest message first.
- On a wide screen the first conversation opens on the right. On a phone the list shows alone.
- The thread uses the same `MessageBubble` as `/chats`, and the waiting message is highlighted.
- A waiting question shows the unchanged answer form; Send answer, teaching and Dismiss work as before.
- Without a waiting question the pane shows "No question is waiting. The assistant is handling this
  conversation." and no input.
- New questions and new messages appear without a reload, and a draft survives a teammate's answer.
- The list costs one conversation query. No migration is added.
- The markup of `/chats` is identical and its existing tests pass unedited.
- `inbox-live-refresh.tsx` and `loadInboxQuestions` are gone.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web`: the changed component props and removed types.
- `yarn turbo run lint --filter=./apps/web`: import rules and React hooks rules.
- `yarn prettier --check .`: formatting, docs and this plan included.
- `yarn knip`: no code left over from the card layout.
- `yarn check:em-dash`: no em-dash in tracked files.
- `yarn supabase start`: the integration tests need the local stack (idempotent; leave it running).
- `yarn turbo run test --filter=./apps/web`: unit, DOM and integration tests.
- `yarn turbo run build --filter=./apps/web`: the new route and the server/client boundaries.

## Notes

- No new dependency and no migration.
- **Drafts and navigation:** opening another conversation drops an unsent draft, as on the guest page.
  Today all cards share one page, so this is new for hosts. Keeping drafts across conversations fits the
  follow-up issue on free writing.
- **List limit:** PostgREST returns at most 1000 rows (`max_rows`), newest conversations first. Beyond
  that, an old conversation with a waiting question would be missing from the list. Year one volumes are
  far below this; add paging before a host gets close.
- **Free plan wording:** on Free no assistant runs, so "The assistant is handling this conversation." is
  not accurate there after the host answers. The text is the owner's decision and is kept; worth raising
  in the follow-up issue.
- The email links to `/dashboard/inbox` keep working.
