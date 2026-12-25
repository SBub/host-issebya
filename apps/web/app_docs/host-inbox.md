# Host inbox: answer guest questions and save them as FAQ

**ADW ID:** 2e8527d0
**Date:** 2026-12-15
**Specifications:**

- `specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md`
- `specs/patch/patch-adw-2e8527d0-complete-step-24-docs.md`
- `specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md`
- `specs/issue-66-adw-7a9798cc-sdlc_planner-fix-answer-follow-up-nits.md`
- `specs/patch/patch-adw-7a9798cc-complete-step-9-docs.md`
- `specs/issue-84-adw-ce1809ae-sdlc_planner-bundle-review-followup-fixes.md`
- `specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md`
- `specs/patch/patch-adw-0869f9c7-complete-step-9-docs.md`
- `specs/issue-175-adw-8b22b6b3-sdlc_planner-kb-split-never-copy-unnamed-codes.md`
- `specs/issue-264-adw-d7600ada-sdlc_planner-host-question-digest-reminders.md`
- `specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md`
- `specs/issue-298-adw-9aa08e77-sdlc_planner-host-inbox-two-pane-chat.md`
- `specs/issue-299-adw-c839e752-sdlc_planner-host-write-to-guest.md`
- `specs/issue-306-adw-681a248f-sdlc_planner-free-plan-no-question-copy.md`
- `specs/issue-314-adw-8b085ce2-sdlc_planner-host-email-guest-message-preview.md`
- `specs/issue-324-adw-7070363a-sdlc_planner-inbox-badge-counts-waiting-conversations.md`

## Overview

Issue #51, D9. Questions the agent could not answer land in the host's inbox, a two-pane chat
(issue #298) of every guest conversation of the host's tenants. A member answers
in the guest's conversation, optionally saving the answer as an FAQ so the agent can answer it
next time, or dismisses the question. Since issue #267 the inbox also holds the messages guests send
while the tenant is on Free (see "Direct items"). Database side: `supabase/app_docs/unanswered-question-inbox.md`.

## Navigation and badge

- `src/app/dashboard/layout.tsx` loads the flags for a logged-in user with a membership and
  renders `DashboardNav` (`src/app/dashboard/dashboard-nav.tsx`): Dashboard, Inbox, Bookings,
  Payouts and Plan, each only when allowed (`dashboardNavItems`), with the current page marked
  (`aria-current="page"`); otherwise it renders the page alone (pages keep their own redirects).
  See `app_docs/ui-shell.md`.
- `src/app/dashboard/inbox-badge.tsx` starts from `countWaitingConversations` (server side) and updates
  live through `subscribeToWaitingConversations` (`src/lib/open-questions-subscription.ts`): channel
  `unanswered_question:open`, a recount on every SUBSCRIBED (first join and every rejoin) and on
  every change of `unanswered_question`. No tenant filter: RLS and Realtime decide. It is a Radix
  `Badge` placed after the Inbox link and shows the count only above 0, with `aria-label`
  "N conversations waiting" ("1 conversation waiting").
- The badge counts distinct conversations with at least one open question, not questions: a guest who
  asks twice counts once. The list has one row per conversation, and the conversation is the host's
  unit of work, like threads in an email app (owner's decision 2026-12-25, issue #324). So the badge
  equals the number of rows marked "Needs your answer". It is one query of `conversation_id`, counted
  in code, and null on an error (the badge is a hint, never a reason to fail a page). The dashboard
  card "Questions waiting for you" still counts questions per tenant, so it can differ from the badge.
- `subscribeToWaitingConversations` builds on `subscribeToQuestionChanges` (same file). The badge and the
  inbox pages use separate topics (`unanswered_question:open` and `inbox:<scope>`)
  because they share one browser client in the same tab.
- `subscribeToQuestionChanges` passes the callback a `QuestionChange` (`{ id, status }` from the
  Realtime payload, or `null` for a (re)join) and takes `{ skipFirstJoin }`, which skips only the
  first SUBSCRIBED (issue #66). The badge does not pass `skipFirstJoin`, so it still recounts on
  every SUBSCRIBED. With `{ newMessages: true }` it also calls back, with `null`, on every
  `message` INSERT the caller may read; the badge does not pass it.

## Inbox

Two routes, both built from the guest's `/chats` components (`guest-chats-inbox.md`):

- `/dashboard/inbox` (`inboxPath`, `src/app/dashboard/inbox/page.tsx`): the conversation list, and
  `InboxIndexPane` on the right.
- `/dashboard/inbox/<conversationId>` (`inboxConversationPath`,
  `src/app/dashboard/inbox/[conversationId]/page.tsx`): the list and the open thread. An id that
  is not a UUID or not in the caller's list is a 404.

Both start with `loadHostInbox` (`src/app/dashboard/inbox/load-inbox.ts`): not logged in
redirects to login (and back to the same page), no membership to the host home.

On a wide screen (`min-width: 768px`, where `ChatsLayout` shows two panes) `InboxIndexPane`
replaces the URL with the first row's conversation. The URL then pins the selection, so a live
refresh never switches the conversation under a draft. A phone stays on the list, and the thread
header has a back arrow ("Back to inbox").

### List

- `loadInboxConversations` reads all conversations of the caller's tenants in one query
  (`HOST_INBOX_SELECT`, `src/lib/host-inbox.ts`): unit name, last message and open questions
  embedded. No migration and no RPC; it runs under RLS with the host's session.
- It also filters by the ids from `loadMemberTenants`. This is needed although RLS decides: a
  host who is a guest of another tenant can read those threads through the guest policy.
- `inboxConversations` orders it: conversations with an open question first, oldest waiting
  first, with the badge "Needs your answer"; then the rest, newest message first.
- Each row has the avatar letter, unit name (or "Deleted unit"), last message date, one-line
  preview (`Guest:`, `Assistant:` or `You:`) and, only with several tenants, the tenant name.
- A host without conversations sees "No conversations yet.".

### Thread

`InboxThread` (`src/app/dashboard/inbox/inbox-thread.tsx`, client) shows:

- A header with the unit name, the tenant name (several tenants only) and, while a question is
  open, how long the guest has waited ("waiting 3 hours", issue #264): `waitingText`
  (`src/lib/waiting-text.ts`), rounded down to minutes, hours or days. The page passes the
  server's clock as `loadedAt`, so server and browser render the same first text; an interval
  then updates it every minute.
- All messages (`loadThreadMessages`) as `MessageBubble`s with `viewer="host"`: the guest on the
  left, the assistant and hosts on the right, in the guest view's colours. The waiting message
  (`waitingMessageId`: the question's own, or the newest message sent to the host since) is
  outlined and badged "Needs your answer".
- Under the thread, the answer form (`answer-form.tsx`) with Dismiss for the oldest open
  question. With more open (possible on a paid plan) a line says how many are waiting; the next
  one appears once this one is answered or dismissed.
- With no open question, the message box, so the host can write to the guest (see "Write without a
  question"). No status line is shown with it, on any plan. If one is added again, on Free it says
  only "No question is waiting.", because no assistant runs there; on Pro it may add "The assistant is
  handling this conversation." (owner's decision, issue #306).

An unsent draft is lost when the host opens another conversation.

### Write without a question

Issue #299. The box is the guest's own `MessageComposer`, with the placeholder "Write to the guest",
and `useMessageSending` sends (both described in `guest-messages.md`).

- `sendHostMessageAction` (`src/app/dashboard/inbox/actions.ts`) calls `sendHostMessage`, which calls
  the `send_host_message` RPC. It revalidates the inbox when the message was stored and never sends an
  agent event: a host message starts no assistant reply.
- `InboxThread` keeps the messages sent from this tab in a `threadReducer` and shows them after the
  loaded ones (`withOutgoing`), until a refresh brings the row with the same client id.
- A failed message has a Retry button, which reuses the client id. A refused one says "Not sent: you
  cannot write in this conversation." (`statusText`).
- The limit is 20 host messages per conversation per hour, answers included. At the limit the text goes
  back into the box under `hostMessageLimitText`: "You have sent many messages in a short time. You can
  write again in 12 minutes." An answer to an open question is never refused.
- When a question arrives while the host types, the answer form replaces the box. The draft lives in
  `InboxThread`, so it is back once the question is closed. It is never copied into the answer form.
- Writing also works while chat is off for the unit or after the unit was deleted. The guest's page is
  read-only then, but shows the message.
- The guest gets one email per message after 5 minutes, unless they have read it.

### Live refresh

- `useInboxRefresh(scope)` (`src/app/dashboard/inbox/use-inbox-refresh.ts`) is used by both
  pages (issues #58, #66, #298). It subscribes through `subscribeToQuestionChanges` with
  `skipFirstJoin` and `newMessages`, on the topic `inbox:list` or `inbox:<conversationId>`.
- No refresh on the first join (the page was just rendered); every rejoin, question change and
  new message the caller may see calls `router.refresh()`. It writes nothing.
- `InboxThread` merges each refreshed question list into what it shows with `mergeInboxCards`
  (`src/lib/inbox-live.ts`): fresh questions in server order; a question that left the list is
  kept, closed, at its previous position only while its form holds a draft (non-blank text,
  reported by `AnswerForm` through `onDraftChange`) and this tab did not answer or dismiss it
  itself; otherwise it is dropped.
- A kept form shows a note from `closedQuestionNote`: "Answered by a teammate" (payload status
  `answered`), "Dismissed" (`dismissed`) or "Closed by a teammate" (unknown, e.g. after a
  rejoin). Its fields stay editable so the draft can be copied, "Send answer" is disabled
  (`closed` prop), "Dismiss" is replaced by "Remove", which only drops the form on the client,
  and the waiting time is hidden.
- A failed Dismiss keeps the form open with the error line "Could not dismiss the question. Try
  again.", and keeps its draft protection (a teammate's later close still keeps a draft).
- A redirect thrown by the Dismiss action (an expired session) is not a failure: the catch in
  `inbox-thread.tsx` rethrows it with `unstable_rethrow` (`next/navigation`), so the host goes
  to login instead of seeing the error line.

## Direct items (issue #267)

On Free no assistant runs, so a guest message goes straight to the inbox (`message.to_host`). An item
opened by such a message is a direct item (`unanswered_question.direct`).

- The first message opens one item. Later messages attach to it; the thread shows them all and
  highlights the newest.
- An answer or a dismissal closes the item. The next message opens a new one.
- The hosts get one `host_new_question` email per item and none for an attached message.
- After a downgrade, a message attaches to the agent question that is still open in the conversation,
  if there is one, instead of opening a direct item.
- The stored question of a direct item is the fixed text "New message from the guest", never the
  guest's words. The host emails show a short preview of the guest's latest message instead (issue
  #314): the host needs to see what is asked, and the email goes only to the tenant's own members.
- Live refresh: each attached message changes `last_direct_message_at`, so the existing
  `unanswered_question` subscription also refreshes the inbox for it.

## Reminder emails

While questions stay open every member gets one digest email per tenant (issue #264): 2 hours after
the anchor, at 12 hours, then once a day, never later than 7 days. The anchor is the oldest open
question, or the last answer or dismissal when that is newer, so closing a question in the inbox
restarts the schedule. The dedupe key is `host-waiting-<tenant_id>-<anchor epoch seconds>-<step>`.
Each line shows the agent's question, or a preview of the guest's latest message for a direct item,
and in HTML links to its conversation (`/dashboard/inbox/<conversationId>`).
Details: `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

## Answer and dismiss

- `answer-form.tsx` uses `useActionState`; its `client_message_id` is created once per form and
  kept across error retries, so a double submit replays and the database stores one host message.
- `parseAnswerForm` (`src/lib/inbox-form.ts`): answer 1 to 4000, FAQ question 1 to 200, FAQ
  answer 1 to 4000, scope `property` or a unit id.
- `answerQuestionAction` and `dismissQuestionAction` (`src/app/dashboard/inbox/actions.ts`).
  Outcomes: answered (`ANSWERED_TEXT` or `ANSWERED_SAVED_TEXT`), `already_answered`
  (`ALREADY_ANSWERED_TEXT`), not found (`QUESTION_NOT_FOUND_TEXT`, a 42501 from the RPC) or a
  database error. The actions revalidate `inboxPath` as a `"layout"`, which covers the
  conversation route.
- `dismissQuestion` updates with a `status = open` filter; 0 rows is `already_closed` (a teammate
  closed it first) and just refreshes the inbox.
- No guest message event is ever sent: a host message never triggers the agent.

## FAQ prefill and kb/changed

- "Save to knowledge base" is ticked by default.
- The FAQ question starts as the agent's question (`faqTitlePrefill`, cut to 200 characters); the
  FAQ answer mirrors the answer until the host edits it; the scope defaults to the conversation's
  unit when the conversation has one, else the whole property (the database checks it again).
- For a direct item the FAQ question starts as the fixed text "New message from the guest". The host
  rewrites it before saving, or unticks "Save to knowledge base".
- The `faq_secret` box "Contains codes or passwords" is pre-ticked while the FAQ answer looks like
  codes (`looksLikeCodes`) and the scope is the unit; once the host clicks it, the host's choice
  wins. On a whole-property FAQ with the box ticked the form shows `TICKED_SHARED_NOTICE` ("A
  ticked whole-property entry is never sent to guests. The assistant will ask you instead.").
  `parseAnswerForm` reads `faq_secret === "on"` and `src/lib/inbox.ts` sends it as the RPC's
  `faq_secret`.
- When the conversation has a unit, the FAQ answer looks like codes (`looksLikeCodes`), the scope
  is Whole property and the box is not ticked, the form shows `wholePropertyCodesWarning(unit.name)`
  as `<p role="status">`: "This answer is shown to guests of every unit. Keep it on <unit> if the
  code is only for that unit." It is a warning only and does not block the send; ticking the box
  replaces it with `TICKED_SHARED_NOTICE`.
- After a saved FAQ the action awaits `notifyKbChanged` with the returned id, content hash and
  `updated_at`. A lost event is repaired by the agent's hourly kb sweeper.

## Guest label

- `senderLabel` in `src/lib/chat-thread.ts`, for the guest viewer: `You` for the guest,
  `Assistant` for the agent, `Host` for a host message, with no tenant name (issue #253). The
  host viewer reads `Guest`, `Assistant`, `You`.
- `src/app/chats/message-bubbles.tsx` sets `data-role` on each message and styles host messages
  differently.
- The `conversation_host_name` RPC and its pgTAP tests stay in the database, but the web app no
  longer calls it.
- Live delivery is the existing `message` Realtime subscription.

## Tests

`src/lib/host-inbox.unit.test.ts` (ordering, badge, names, waiting message),
`src/app/dashboard/inbox/page.unit.test.ts` and `[conversationId]/page.unit.test.ts` (guards,
tenant filter, answer form or message box, 404),
`src/app/dashboard/inbox/inbox-thread.dom.test.tsx` (drafts, closed forms, Dismiss, highlight,
waiting text, and the message box: sending, Retry, the limit, the kept draft), `src/app/dashboard/inbox/inbox-index-pane.dom.test.tsx` (wide screen and phone),
`src/app/dashboard/inbox/actions.unit.test.ts`, `src/app/chats/chat-list.unit.test.tsx`,
`src/app/dashboard/inbox-badge.dom.test.tsx` (number, label, live update),
`src/lib/inbox.unit.test.ts` (including the badge count), `src/lib/inbox-form.unit.test.ts`,
`src/lib/open-questions-subscription.unit.test.ts` (the badge recount and
`subscribeToQuestionChanges`, including `skipFirstJoin`, `newMessages` and the payload),
`src/lib/inbox-live.unit.test.ts` (`mergeInboxCards`, `closedQuestionNote`),
`src/lib/waiting-text.unit.test.ts`, `src/lib/chat-thread.unit.test.ts`, and the stay and chats
page tests. `tests/integration/host-inbox.integration.test.ts` checks the list query against the
local stack: only the caller's tenants, never the host's own guest thread, and the same for the badge count; and a host message without
a question: stored once, read by the guest, one email queued, refused for others. Tenant isolation
itself is proven in pgTAP.

`src/app/dashboard/inbox/answer-form.dom.test.tsx` covers the whole-property code warning (a code
answer on the whole property; none for plain text, the unit scope, a ticked box or a conversation
without a unit) (issue #175).

## Manual steps

For humans only; ADW never starts a dev server. Steps 3 to 9 need the demo tenant on Pro
(`yarn workspace web admin:set-plan`, see `login.md`): on Free the message goes straight to the inbox
and no assistant replies.

1. `yarn supabase start`.
2. Outside ADW, start the agent stack as `apps/guest-communication-agent/README.md` describes, and
   the web app (`yarn workspace web dev`).
3. As the demo guest, open a chat-enabled unit and ask a question the facts and the knowledge base
   do not cover.
4. See the agent's holding reply: it says the host will reply here, or the fixed text "The host has
   been asked. We'll email you when they answer."
5. Log in as the host and see the Inbox badge "1".
6. Open `/dashboard/inbox` and answer with "Save to knowledge base" ticked.
7. See the guest chat update without a reload, the answer labelled "Host".
8. See the FAQ on the property page.
9. Ask the same question again as the guest and get the answer from the FAQ.
10. Ask a second unknown question, then dismiss it in the inbox.
