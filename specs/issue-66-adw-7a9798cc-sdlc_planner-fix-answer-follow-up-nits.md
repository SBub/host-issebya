# Bug: M2.1 nits: host role in lookup, double-submit id matches the question, keep inbox drafts

## Metadata

issue_number: `66`
adw_id: `7a9798cc`
issue_json: `{"number":66,"title":"M2.1 nits: host role in lookup, double-submit id matches the question, keep inbox drafts","body":"Nits from the review of #58 (PR #63). Small, none blocks M2.\n\n1. Migration `20261215193307_unanswered_question_answer_follow_ups.sql`about lines 174-177: the lookup after the insert misses`and m.role = 'host'`, unlike the other two lookups. Add it (new migration).\n2. Same file about lines 136-140: the double-submit lookup by `client_message_id`does not check that the stored host message replies to this question's guest message. A reused id for a second question in the same conversation would return success without answering it. Match on`reply_to_message_id`too; pgTAP for it.\n3.`apps/web` `inbox-live-refresh.tsx`: a live refresh removes a card while a teammate is typing an answer in it, and the draft is lost silently. Keep a card that has a non-empty draft and show \"Answered by a teammate\" (or \"Dismissed\") on it instead, with the draft still visible; drop the extra refresh on the first connect. Component test.\n\nDone when: all tests, typecheck, lint, build pass, no applied migration edited, no em-dashes.\n"}`

## Bug Description

Three small defects left over from the review of #58 (PR #63):

1. **Host role missing in the post-insert lookup.** In `public.answer_unanswered_question`
   (migration `20261215193307_unanswered_question_answer_follow_ups.sql`, lines 174-177) the
   lookup after `insert ... on conflict do nothing` selects any message of the conversation with
   the given `client_message_id`, without `and m.role = 'host'`. When the id already belongs to a
   guest (or assistant) message of that conversation, the insert does nothing and the lookup
   returns that non-host message's id. The status update then fails in the trigger with a
   confusing 23514 ("a question is answered by a host message; use answer_unanswered_question").
   Expected: the lookup only ever returns a host message, and a used id gets a clear error.
2. **Double-submit lookup not tied to the question.** The two double-submit lookups (lines 136-140
   and 150-154) match a host message by `conversation_id` and `client_message_id` only. If a
   client reuses an id that already answered question Q1 to answer question Q2 in the same
   conversation, the first lookup finds Q1's host message and the function returns
   `{"status":"answered", "message_id": <Q1's reply>}`. Q2 stays open, no message is sent, but the
   host is told it was answered. Expected: a repeat only counts when the stored host message
   replies to this question's guest message (`reply_to_message_id = v_question.message_id`);
   otherwise the reused id is refused with an error and nothing changes.
3. **Inbox draft lost on a live refresh.** `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx`
   calls `router.refresh()` on every `unanswered_question` change. When a teammate answers or
   dismisses a question while this host is typing in its card, the refreshed server list no longer
   contains it, the card (and its `AnswerForm` state) unmounts and the typed answer disappears
   without a word. Expected: a card with a non-empty draft stays, shows "Answered by a teammate"
   (or "Dismissed") and keeps the draft visible. Also, the refresh fired on the first SUBSCRIBED
   is redundant (the server page has just rendered) and must go; refreshes on a rejoin stay.

## Problem Statement

`answer_unanswered_question` must identify "the same submit" by conversation, client id, host
role and the question's guest message, and refuse a client id already used by another message.
The inbox list must not silently drop a card the user is typing in, and must not refresh on the
first Realtime join.

## Solution Statement

1. New migration (never edit the applied one) that `create or replace`s
   `public.answer_unanswered_question` with the same signature, body and grants as
   `20261215193307`, except:
   - all three host-message lookups use the same predicate: `m.conversation_id =
v_question.conversation_id and m.client_message_id = <arg> and m.role = 'host' and
m.reply_to_message_id = v_question.message_id`;
   - when the post-insert lookup finds nothing (the insert hit the conversation's
     `(conversation_id, client_message_id)` UNIQUE on a message that is not this question's host
     reply), raise `'the client_message_id is already used by another message'` with errcode
     `23505`. Raised before the status update and the FAQ insert, so the whole call rolls back and
     the question stays open.
   - comment on the function updated to mention issue #66.
     pgTAP covering both cases.
2. `apps/web`: the inbox cards move from the server page into the client component in
   `inbox-live-refresh.tsx`, which keeps the cards it last showed and merges each refreshed server
   list with the cards that left it but still hold a non-empty draft the user did not submit or
   dismiss here. Those cards render a note ("Answered by a teammate", "Dismissed", or "Closed by a
   teammate" when the status is unknown), keep the `AnswerForm` mounted (same React key, so its
   draft state survives), disable sending, hide Dismiss and offer a client-only "Remove" button.
   The close status comes from the Realtime payload. `subscribeToQuestionChanges` gains the change
   payload and a `skipFirstJoin` option; the inbox uses it, the badge keeps its first recount.
   The merge and note logic is a pure helper with unit tests, plus a component test rendering the
   list with `renderToStaticMarkup`.

## Steps to Reproduce

Database (items 1 and 2), as a member of tenant A in pgTAP or `psql` against the local stack:

1. `yarn supabase start && yarn supabase db reset`.
2. In conversation A, create two guest messages and two open questions Q1, Q2 on them.
3. `select public.answer_unanswered_question(Q1, 'Yes.', X, false);` returns answered.
4. `select public.answer_unanswered_question(Q2, 'No.', X, false);` returns
   `{"status":"answered","message_id":<Q1's host message>}` while Q2 stays `open` and no host
   message replies to Q2's guest message (item 2).
5. Insert a guest message in conversation A with `client_message_id = Y`, then
   `select public.answer_unanswered_question(Q2, 'No.', Y, false);` fails with 23514 from the
   status trigger instead of a clear "already used" error (item 1).

Web (item 3), manual, outside ADW (never start a dev server in a run):

1. Two hosts of one tenant open `/dashboard/inbox` with the same open question.
2. Host 1 types an answer and does not send it.
3. Host 2 answers or dismisses the question.
4. Host 1's card disappears together with the typed text, with no message.

## Root Cause Analysis

- Items 1 and 2: the idempotency key of a host answer is really (conversation, client id, host
  role, replied-to guest message), but the function encoded only part of it. The message table's
  UNIQUE is `(conversation_id, client_message_id)` across all roles and all questions of the
  conversation, so `on conflict do nothing` can collide with a message that is not this
  question's reply; the lookups then accepted any such row as "the first result".
- Item 3: the inbox list is rendered by the server page and `InboxLiveRefresh` only calls
  `router.refresh()`. A refreshed RSC payload without the question removes its `<article>`, which
  unmounts `AnswerForm` and destroys its `useState` draft. Nothing on the client remembers the
  card or knows why it left. `subscribeToQuestionChanges` also calls back on the first SUBSCRIBED,
  which for the inbox re-renders a page that was just rendered.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `.adw/project.md` - repo rules (yarn only, no em-dashes, never edit an applied
  migration, lefthook).
- `docs/design/multi-tenant.md` - D3 and D9 (messages and the host inbox) the function implements.
- `supabase/app_docs/unanswered-question-inbox.md` - documents `answer_unanswered_question`;
  update the double-submit paragraph.
- `supabase/app_docs/guest-conversation-agent-rls.md` - message idempotency UNIQUEs, for context.
- `supabase/migrations/20261215193307_unanswered_question_answer_follow_ups.sql` - current body of
  `answer_unanswered_question`; copy it into the new migration. Do not edit.
- `supabase/tests/answer_unanswered_question_follow_ups.test.sql` and
  `supabase/tests/answer_unanswered_question.test.sql` - existing pgTAP for the function, the
  model for the new test (seed ids from `tests.seed_two_tenants()`), must keep passing.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as`,
  `tests.clear_authentication`.
- `apps/web/AGENTS.md` - `@/` imports only (also in `vi.mock`), writes only via server actions,
  anon key only.
- `apps/web/app_docs/host-inbox.md` - documents `InboxLiveRefresh` and the answer form; update.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx` - the live refresh; becomes the live
  card list.
- `apps/web/src/app/dashboard/inbox/page.tsx` - server page that renders the cards today; hands
  the list to the client component instead.
- `apps/web/src/app/dashboard/inbox/answer-form.tsx` - holds the draft; gains `onDraftChange` and
  a `closed` prop.
- `apps/web/src/app/dashboard/inbox/actions.ts` - `answerQuestionAction`,
  `dismissQuestionAction` (unchanged; imported by the client component).
- `apps/web/src/lib/open-questions-subscription.ts` and its `.unit.test.ts` - Realtime helper;
  gains the payload and `skipFirstJoin`.
- `apps/web/src/app/dashboard/inbox-badge.tsx` - other consumer of the helper; must keep working.
- `apps/web/src/lib/inbox.ts` - `InboxQuestion`, `InboxContextMessage` types used by the cards.
- `apps/web/src/lib/db-errors.ts` - `dbErrorText` shows a 23505 as "Could not save: ...", fine.
- `apps/web/vitest.config.ts` - `node` environment, `*.unit.test.ts` only; no DOM library.
- `apps/web/src/app/chats/page.unit.test.ts` - the `renderToStaticMarkup` pattern for the
  component test.
- `docs/conditional-docs.md` - index; entries already exist, extend their conditions only if
  needed.

### New Files

- `supabase/migrations/<timestamp>_answer_question_client_id_scope.sql` - created with
  `yarn supabase migration new answer_question_client_id_scope`.
- `supabase/tests/answer_unanswered_question_client_id_scope.test.sql` - pgTAP for items 1 and 2.
- `apps/web/src/lib/inbox-live.ts` - pure helpers: card merge and closed note.
- `apps/web/src/lib/inbox-live.unit.test.ts` - unit tests for them.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx` - component test. The
  current Vitest include globs only match `*.unit.test.ts`, so step 8 adds
  `src/**/*.unit.test.tsx` to `apps/web/vitest.config.ts`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration for `answer_unanswered_question`

- Run `yarn supabase migration new answer_question_client_id_scope` (local, creates an empty file
  with a later timestamp). Never touch `20261215193307_...sql`.
- Header comment: issue #66 items 1 and 2, D3, D9; what changes and why (no grant, policy or
  trigger change).
- Copy the full `create or replace function public.answer_unanswered_question(...)` from
  `20261215193307` (same signature, `security invoker`, `set search_path = ''`), then:
  - First lookup (old lines 136-140) and lock-wait lookup (old lines 150-154): add
    `and m.reply_to_message_id = v_question.message_id`.
  - Post-insert lookup (old lines 174-177): add `and m.role = 'host'` and
    `and m.reply_to_message_id = v_question.message_id`.
  - Right after the post-insert lookup:
    ```sql
    if v_message_id is null then
      raise exception 'the client_message_id is already used by another message'
        using errcode = '23505';
    end if;
    ```
    (before the status update and the FAQ insert, so nothing is written).
- Re-issue the `comment on function` (mention: a repeat counts only for the same question's host
  reply; a client id used by another message is refused with 23505; issues #51, #58, #66) and the
  same `revoke ... from public, anon` / `grant execute ... to authenticated` lines.
- No em-dashes.

### 2. pgTAP for items 1 and 2

- Create `supabase/tests/answer_unanswered_question_client_id_scope.test.sql`, modelled on
  `answer_unanswered_question_follow_ups.test.sql` (`begin; select plan(N); select
tests.seed_two_tenants(); ... select * from finish(); rollback;`). Use fresh ids in a range not
  used by the other files (for example `...-0005-000000000b6x`, `...-0008-000000000b6x`,
  `...-0009-000000000b6x`).
- Setup (as postgres): in conversation A (`00000000-0000-0000-0004-00000000000a`, tenant A
  `...0000-00000000000a`) insert three guest messages G1, G2, G3 (G3 with
  `client_message_id = Y`) and open questions Q1 on G1, Q2 on G2.
- Item 2 cases, as member `...0000-0000000000a1`:
  - Q1 answered with id X returns `status = answered`.
  - Q2 with the same id X `throws_ok(..., '23505', 'the client_message_id is already used by
another message', ...)`.
  - As postgres: Q2 still `open`, `answered_at` null; no host message replies to G2; exactly one
    message carries id X and it replies to G1.
  - Q1 again with X still returns the first result (`is(..., first result)`), so the legitimate
    double submit is unchanged.
- Item 1 case, as member: Q2 with id Y (the guest message G3's id) `throws_ok(..., '23505', ...)`;
  as postgres Q2 still `open`, no host message with id Y.
- Q2 with a fresh id then answers normally (`status = answered`, reply to G2), proving the refusal
  left no lock or partial state.
- The 23505 cases fail on the unfixed function (item 2 returns success, item 1 raises 23514).

### 3. `subscribeToQuestionChanges`: payload and `skipFirstJoin`

- In `apps/web/src/lib/open-questions-subscription.ts`:
  - `export type QuestionChange = { id: string; status: string | null } | null;` (`null` for a
    (re)join, no row).
  - Signature `subscribeToQuestionChanges(supabase, topic, onChange: (change: QuestionChange) =>
void, options: { skipFirstJoin?: boolean } = {})`.
  - Postgres change handler: read `payload.new` (INSERT, UPDATE) or `payload.old` (DELETE); pass
    `{ id, status }` (`status` null when absent), or `null` when there is no id.
  - SUBSCRIBED: skip the very first one when `skipFirstJoin` is true (a local `joined` flag);
    call `onChange(null)` on every later rejoin, and on every SUBSCRIBED when the option is off.
  - Update the file's comments. `subscribeToOpenQuestions` keeps the default (first recount stays).
- Extend `open-questions-subscription.unit.test.ts`: the fake channel's change handler receives a
  payload; assert the payload is passed as `{ id, status }`; with `skipFirstJoin` the first
  SUBSCRIBED does not call back and a second SUBSCRIBED does (`null`); the existing badge tests
  keep passing unchanged in behaviour.

### 4. Pure helpers `apps/web/src/lib/inbox-live.ts`

- `closedQuestionNote(status: string | null | undefined): string` returns
  `"Answered by a teammate"` for `answered`, `"Dismissed"` for `dismissed`, otherwise
  `"Closed by a teammate"`. Export the three texts as constants for the tests.
- `mergeInboxCards<T extends { id: string }>(shown: Array<{ question: T; closed: boolean }>,
fresh: T[], keep: (id: string) => boolean): Array<{ question: T; closed: boolean }>`:
  every `fresh` question in server order with `closed: false` (fresh data wins); every card of
  `shown` that is absent from `fresh` and `keep(id)` is true is kept with `closed: true`,
  re-inserted at its previous index clamped to the result length; a card absent from `fresh` that
  is not kept is dropped. A question that comes back in `fresh` is open again (`closed: false`).
- Client-safe: no server imports.

### 5. Unit tests `apps/web/src/lib/inbox-live.unit.test.ts`

- Note texts for `answered`, `dismissed`, `null`/unknown.
- Merge: a card removed with a draft is kept, `closed: true`, at its old position; a card removed
  without a draft (or closed here) is dropped; a new fresh question appears; a closed card already
  kept stays kept on the next refresh while `keep` is true and goes once `keep` is false.

### 6. Answer form: report the draft, support a closed card

- `apps/web/src/app/dashboard/inbox/answer-form.tsx`:
  - New optional props `onDraftChange?: (hasDraft: boolean) => void` and `closed?: boolean`.
  - In the answer textarea `onChange` (an event handler, no effect), after `setAnswer`, call
    `onDraftChange?.(event.target.value.trim() !== "")`.
  - When `closed`, the submit button is `disabled`; the fields stay visible and editable so the
    draft can be copied. Update the component comment.

### 7. Live card list in `inbox-live-refresh.tsx`

- Move `ContextList`, `formatCreatedAt`, `ROLE_LABELS`, `DELETED_UNIT_TEXT` and the `<article>`
  markup from `page.tsx` into `inbox-live-refresh.tsx` (all pure; `"use client"` file). Export one
  component, `InboxLiveRefresh({ questions, showTenantName }: { questions: InboxQuestion[];
showTenantName: boolean })`; keep it the only export so knip stays clean.
- State (no `useEffect` except the Realtime subscription, which is an external system):
  - `drafts: ReadonlySet<string>` (ids with a non-empty draft), updated from `onDraftChange`.
  - `closedHere: ReadonlySet<string>` (ids this tab closed): added in the dismiss form's
    `onSubmit`, and in a client wrapper around the answer action:
    `async (prev, formData) => { const next = await answerQuestionAction(question.id, prev,
formData); if (next.status === "saved") markClosedHere(question.id); return next; }`
    (also drop the id from `drafts` there).
  - `closedStatus: Record<string, string | null>` from Realtime payloads with a non-`open` status.
  - `cards`, derived with the "adjust state while rendering" pattern: keep the last `questions`
    prop in state; when the prop identity changes, set `cards` to `mergeInboxCards(cards,
questions, (id) => drafts.has(id) && !closedHere.has(id))`.
  - A client-only "Remove" button on a closed card drops it from `cards` (no write).
- Subscription: `useEffect(() => subscribeToQuestionChanges(createClient(),
"unanswered_question:inbox", (change) => { if (change?.status && change.status !== "open")
record it in closedStatus; router.refresh(); }, { skipFirstJoin: true }), [router])`.
- Rendering: each card keyed by `question.id` (so a kept card keeps its `AnswerForm` instance and
  draft). A closed card shows `<p role="status">{closedQuestionNote(closedStatus[id])}</p>`,
  passes `closed` to `AnswerForm`, hides the Dismiss form and shows "Remove". The empty state
  "No open questions." shows only when `cards` is empty.
- `page.tsx`: drop the moved code and render `<InboxLiveRefresh questions={questions}
showTenantName={tenants.length > 1} />` under the `<h1>`. Server actions are imported by the
  client component (`@/app/dashboard/inbox/actions`), bound per card there.
- `@/` imports only. No em-dashes.

### 8. Component test

- Add `"src/**/*.unit.test.tsx"` to `test.include` in `apps/web/vitest.config.ts`.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx`: `vi.mock("next/navigation",
() => ({ useRouter: () => ({ refresh: vi.fn() }) }))`, mock `@/lib/supabase/client` and
  `@/app/dashboard/inbox/actions` (no server code in the test). Render with
  `renderToStaticMarkup`:
  - a list of two questions shows both cards with "Send answer" and "Dismiss", no note;
  - an empty list shows "No open questions.".
- The interactive path (type, refresh, card kept) is proven by the `mergeInboxCards` unit tests
  in step 5, since the project has no DOM test environment; state that in the test file comment.
  Do not add jsdom or a testing library for this.

### 9. Documentation

- `supabase/app_docs/unanswered-question-inbox.md`: the double-submit rule now matches the host
  reply to this question; a client id used by another message is refused with 23505; name the new
  migration and test.
- `apps/web/app_docs/host-inbox.md`: the list is rendered by `InboxLiveRefresh` (client), no
  refresh on the first join, kept cards with a draft and their notes, the "Remove" button,
  `inbox-live.ts` and the new tests; add this spec to Specifications.
- `docs/conditional-docs.md`: add to the `apps/web/app_docs/host-inbox.md` entry a condition
  "When a live refresh removes or keeps an inbox card (`mergeInboxCards`, drafts)". No em-dashes.

### 10. Review evidence (no E2E)

- The profile has no E2E and ADW never starts the web dev server. The reviewer checks from the
  diff and test output that on `/dashboard/inbox` (desktop width) a card closed by a teammate
  while it holds a draft stays with "Answered by a teammate" or "Dismissed", the draft visible,
  Send disabled, Dismiss hidden, and "Remove" present. No screenshots are possible in a run.

### 11. Run the Validation Commands

## Test Coverage

- pgTAP `supabase/tests/answer_unanswered_question_client_id_scope.test.sql`: reusing a client id
  from Q1's answer for Q2, or a guest message's client id, is refused with 23505 and Q2 stays
  open. Fails on the unfixed function (item 2 returns success, item 1 raises 23514).
- Vitest unit `apps/web/src/lib/inbox-live.unit.test.ts`: a card that leaves the server list with
  a non-empty draft is kept, closed, at its position, with the right note. Fails today because no
  such logic exists and the card is dropped.
- Vitest unit `apps/web/src/lib/open-questions-subscription.unit.test.ts` (extended): with
  `skipFirstJoin` the first SUBSCRIBED does not call back; the payload reaches the callback.
- Vitest component `apps/web/src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx`: the list
  renders the cards and the empty state from props (the page markup moved without regression).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - types of the moved cards, new props and helper.
- `yarn turbo run lint --filter=./apps/web` - `@/` imports, React hooks rules.
- `yarn prettier --check .` - formatting of every changed file, SQL docs included.
- `yarn knip` - no unused export left by moving the cards (`InboxLiveRefresh` only export).
- `yarn turbo run test --filter=./apps/web` - new and extended unit and component tests.
- `yarn turbo run build --filter=./apps/web` - Next build with the client list.
- `yarn turbo run build` - unfiltered, because `supabase/` changed.
- `yarn supabase start` - local stack only (idempotent).
- `yarn supabase db reset` - applies the new migration on the local database.
- `yarn supabase test db` - all pgTAP, including the new file (before the migration, its 23505
  cases fail; after, they pass) and the existing `answer_unanswered_question*` files.
- `git diff --diff-filter=M --name-only origin/develop -- supabase/migrations` must print
  nothing (only an added migration, no applied migration edited).
- `git diff origin/develop | grep -n $'\xe2\x80\x94'` must print nothing (no em-dashes).

## Notes

- No new dependency. The component test uses `react-dom/server`, already used by page tests.
- The 23505 refusal is shown by `dbErrorText` as "Could not save: ...". The UI never reuses a
  client id across cards (one `crypto.randomUUID()` per form), so this path only guards direct
  RPC callers.
- The lock-wait double submit is still covered by the existing integration test in
  `apps/guest-communication-agent` (`escalate.integration.test.ts`); the new predicate keeps it
  passing because the waiting call looks up the same question's reply.
- Realtime delivers `payload.new.status` for an UPDATE the member may see (select policy
  `unanswered_question_select_member`, table already in `supabase_realtime`). If the status is
  unknown (a refresh caused by a rejoin), the note falls back to "Closed by a teammate".
- Commits (profile's Documentation section): `fix(db): ...` for the migration and pgTAP,
  `fix(web): ...` for the `apps/web` change (workspace name as scope), no scope for `specs/` and
  `docs/`. No `Co-Authored-By` line.
