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

## Overview

Issue #51, D9. Questions the agent could not answer land in the host's inbox. A member answers
in the guest's conversation, optionally saving the answer as an FAQ so the agent can answer it
next time, or dismisses the question. Since issue #267 the inbox also holds the messages guests send
while the tenant is on Free (see "Direct items"). Database side: `supabase/app_docs/unanswered-question-inbox.md`.

## Navigation and badge

- `src/app/dashboard/layout.tsx` loads the flags for a logged-in user with a membership and
  renders `DashboardNav` (`src/app/dashboard/dashboard-nav.tsx`): Dashboard, Inbox, Bookings,
  Payouts and Plan, each only when allowed (`dashboardNavItems`), with the current page marked
  (`aria-current="page"`); otherwise it renders the page alone (pages keep their own redirects).
  See `app_docs/ui-shell.md`.
- `src/app/dashboard/inbox-badge.tsx` starts from `countOpenQuestions` (server side) and updates
  live through `subscribeToOpenQuestions` (`src/lib/open-questions-subscription.ts`): channel
  `unanswered_question:open`, a recount on every SUBSCRIBED (first join and every rejoin) and on
  every change of `unanswered_question`. No tenant filter: RLS and Realtime decide. It is a Radix
  `Badge` placed after the Inbox link and shows the count only above 0, with `aria-label` "N open questions" ("1 open question").
- `subscribeToOpenQuestions` builds on `subscribeToQuestionChanges` (same file). The badge and the
  inbox list use separate topics (`unanswered_question:open` and `unanswered_question:inbox`)
  because they share one browser client in the same tab.
- `subscribeToQuestionChanges` passes the callback a `QuestionChange` (`{ id, status }` from the
  Realtime payload, or `null` for a (re)join) and takes `{ skipFirstJoin }`, which skips only the
  first SUBSCRIBED (issue #66). The badge does not pass `skipFirstJoin`, so it still recounts on
  every SUBSCRIBED.

## Inbox

`inboxPath` is `/dashboard/inbox` (`src/app/dashboard/inbox/page.tsx`):

- Not logged in: redirect to login. No membership: redirect to the host home.
- `loadInboxQuestions` (`src/lib/inbox.ts`) calls the RPC `inbox_questions` without a tenant
  filter; RLS decides.
- Empty state "No open questions.". Each card shows the tenant name (only with several tenants),
  the unit name or "Deleted unit", the time, the guest message, the agent's question and the
  recent conversation.
- `page.tsx` loads `inbox_questions` on the server and passes the list to `InboxLiveRefresh`
  (`src/app/dashboard/inbox/inbox-live-refresh.tsx`, client), which renders the cards and the
  empty state (issue #66).
- The list refreshes live (issues #58, #66): `InboxLiveRefresh` subscribes through
  `subscribeToQuestionChanges` (`src/lib/open-questions-subscription.ts`) with
  `skipFirstJoin: true`. No refresh on the first join (the page was just rendered); every rejoin
  and every `unanswered_question` change the caller may see (RLS applies) calls
  `router.refresh()`, so `inbox_questions` re-reads the list. It writes nothing.
- Each refreshed server list is merged into the shown cards by `mergeInboxCards`
  (`src/lib/inbox-live.ts`): fresh questions in server order; a card that left the list is kept,
  closed, at its previous position only while its answer holds a draft (non-blank text, reported
  by `AnswerForm` through `onDraftChange`) and this tab did not answer or dismiss it itself;
  otherwise it is dropped.
- A kept card shows a note from `closedQuestionNote`: "Answered by a teammate" (payload status
  `answered`), "Dismissed" (`dismissed`) or "Closed by a teammate" (unknown, e.g. after a
  rejoin). Its fields stay visible and editable so the draft can be copied, "Send answer" is
  disabled (`closed` prop), "Dismiss" is hidden, and a "Remove" button removes the card on the
  client only (no write).
- A failed Dismiss keeps the card open with the error line "Could not dismiss the question. Try
  again.", and the card keeps its draft protection (a teammate's later close still keeps a draft).
- A redirect thrown by the Dismiss action (an expired session) is not a failure: the catch in
  `inbox-live-refresh.tsx` rethrows it with `unstable_rethrow` (`next/navigation`), so the host
  goes to login instead of seeing the error line. Covered by `inbox-live-refresh.dom.test.tsx`.
- Each open card shows how long the guest has waited next to the time ("waiting 3 hours", issue
  #264): `waitingText` (`src/lib/waiting-text.ts`), rounded down to minutes, hours or days. A closed
  card kept for its draft shows none. `page.tsx` passes the server's clock as `loadedAt`, so server
  and browser render the same first text; an interval then updates it every minute.

## Direct items (issue #267)

On Free no assistant runs, so a guest message goes straight to the inbox (`message.to_host`). An item
opened by such a message is a direct item (`unanswered_question.direct`).

- The first message opens one item. Later messages attach to it, and the card shows them all in the
  recent conversation (`context` of `inbox_questions`).
- An answer or a dismissal closes the item. The next message opens a new one.
- The hosts get one `host_new_question` email per item and none for an attached message.
- After a downgrade, a message attaches to the agent question that is still open in the conversation,
  if there is one, instead of opening a direct item.
- The question of a direct item is the fixed text "New message from the guest", never the guest's
  words.
- Live refresh: each attached message changes `last_direct_message_at`, so the existing
  `unanswered_question` subscription refreshes the list. The web app needs no second subscription.

## Reminder emails

While questions stay open every member gets one digest email per tenant (issue #264): 2 hours after
the anchor, at 12 hours, then once a day, never later than 7 days. The anchor is the oldest open
question, or the last answer or dismissal when that is newer, so closing a question in the inbox
restarts the schedule. The dedupe key is `host-waiting-<tenant_id>-<anchor epoch seconds>-<step>`.
Details: `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

## Answer and dismiss

- `answer-form.tsx` uses `useActionState`; its `client_message_id` is created once per form and
  kept across error retries, so a double submit replays and the database stores one host message.
- `parseAnswerForm` (`src/lib/inbox-form.ts`): answer 1 to 4000, FAQ question 1 to 200, FAQ
  answer 1 to 4000, scope `property` or a unit id.
- `answerQuestionAction` and `dismissQuestionAction` (`src/app/dashboard/inbox/actions.ts`).
  Outcomes: answered (`ANSWERED_TEXT` or `ANSWERED_SAVED_TEXT`), `already_answered`
  (`ALREADY_ANSWERED_TEXT`), not found (`QUESTION_NOT_FOUND_TEXT`, a 42501 from the RPC) or a
  database error.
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

- `senderLabel` in `src/lib/chat-thread.ts`: `You` for the guest, `Assistant` for the agent,
  `Host` for a host message, with no tenant name (issue #253).
- `src/app/chats/[conversationId]/chat-thread.tsx` sets `data-role` on each message and styles
  host messages differently.
- The `conversation_host_name` RPC and its pgTAP tests stay in the database, but the web app no
  longer calls it.
- Live delivery is the existing `message` Realtime subscription.

## Tests

`src/lib/inbox.unit.test.ts`, `src/lib/inbox-form.unit.test.ts`,
`src/lib/open-questions-subscription.unit.test.ts` (the badge recount and
`subscribeToQuestionChanges`, including `skipFirstJoin` and the payload passed to the callback),
`src/lib/inbox-live.unit.test.ts` (`mergeInboxCards`, `closedQuestionNote`),
`src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx` (cards, tenant name and empty state
from props, the waiting text),
`src/lib/waiting-text.unit.test.ts` (rounding, plurals, a clock behind the server),
`src/app/dashboard/inbox/inbox-live-refresh.dom.test.tsx` (also: the waiting text moves on, none on a
closed card),
`src/app/dashboard/inbox/actions.unit.test.ts`, `src/lib/chat-thread.unit.test.ts`, and the stay
and chats page tests. Tenant isolation itself is proven in pgTAP.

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
