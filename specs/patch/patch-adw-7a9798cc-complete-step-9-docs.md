# Patch: Complete spec step 9 documentation for issue 66

## Metadata

adw_id: `7a9798cc`
review_change_request: `Issue #1: Spec step 9 (Documentation) is not in the diff. supabase/app_docs/unanswered-question-inbox.md does not describe the new double-submit rule or name migration 20261216061402 and the new pgTAP file; apps/web/app_docs/host-inbox.md still says InboxLiveRefresh refreshes on every SUBSCRIBED and says nothing about the client-rendered list, the skipped first join, kept cards with a draft, the Remove button, inbox-live.ts or the new tests, and the spec is not under Specifications; docs/conditional-docs.md lacks the mergeInboxCards/drafts condition. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-66-adw-7a9798cc-sdlc_planner-fix-answer-follow-up-nits.md`
**Issue:** Step 9 of the spec (Documentation) was never done. The two feature docs describe the
pre-#66 behaviour (a repeat matched by `client_message_id` alone, a refresh on every SUBSCRIBED,
a server-rendered list) and the documentation index has no entry for the new card-merge logic.
**Solution:** A docs-only patch: update `supabase/app_docs/unanswered-question-inbox.md`,
`apps/web/app_docs/host-inbox.md` and `docs/conditional-docs.md` to match the code on this
branch. No code, migration or test changes. No em-dashes.

## Files to Modify

- `supabase/app_docs/unanswered-question-inbox.md`
- `apps/web/app_docs/host-inbox.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `supabase/app_docs/unanswered-question-inbox.md`

- Under `**Specifications:**`, append
  `specs/issue-66-adw-7a9798cc-sdlc_planner-fix-answer-follow-up-nits.md` and
  `specs/patch/patch-adw-7a9798cc-complete-step-9-docs.md`.
- In `## Functions`, the `answer_unanswered_question` bullet: after "Replaced by migration
  `20261215193307_...`", add that it is replaced again by
  `supabase/migrations/20261216061402_answer_question_client_id_scope.sql` (issue #66).
- Rewrite steps 3 and 4 (the replay lookups): a repeat counts only when a message matches the
  conversation, the `client_message_id`, `role = 'host'` and `reply_to_message_id` equal to the
  question's guest message (`message_id`). A guest or assistant message, or a host reply to another
  question, holding the same client id is never returned as a replay.
- Rewrite step 6 (insert): the insert uses `on conflict on constraint
message_conversation_id_client_message_id_key do nothing`; when it inserted nothing and the
  scoped lookup finds no host reply to this question, the client id is already used by another
  message and the call is refused with 23505 ("the client_message_id is already used by another
  message") before the status update and the FAQ insert, so the question stays `open`.
- In `## Tests`, add a bullet: `supabase/tests/answer_unanswered_question_client_id_scope.test.sql`
  (issue #66): reusing the client id of Q1's answer for Q2, or the client id of a guest message,
  is refused with 23505 and Q2 stays open; a true double submit on the same question still
  returns the first result.

### Step 2: Update `apps/web/app_docs/host-inbox.md`

- Under `**Specifications:**`, append
  `specs/issue-66-adw-7a9798cc-sdlc_planner-fix-answer-follow-up-nits.md` and
  `specs/patch/patch-adw-7a9798cc-complete-step-9-docs.md`.
- `## Navigation and badge` (line 23 area): keep that the badge recounts on every SUBSCRIBED
  (it does not pass `skipFirstJoin`); add that `subscribeToQuestionChanges` now passes the
  callback a `QuestionChange` (`{ id, status }` from the Realtime payload, or `null` for a
  (re)join) and takes `{ skipFirstJoin }`, which skips only the first SUBSCRIBED.
- `## Inbox`: replace the live-refresh bullet (lines 40 to 44) with:
  - `page.tsx` loads `inbox_questions` on the server and passes the list to `InboxLiveRefresh`
    (`src/app/dashboard/inbox/inbox-live-refresh.tsx`, client), which now renders the cards and
    the empty state.
  - It subscribes with `skipFirstJoin: true`: no refresh on the first join (the page was just
    rendered); every rejoin and every `unanswered_question` change the caller may see (RLS
    applies) calls `router.refresh()`, so `inbox_questions` re-reads the list. It writes nothing.
  - Each refreshed server list is merged into the shown cards by `mergeInboxCards`
    (`src/lib/inbox-live.ts`): fresh questions in server order; a card that left the list is kept,
    closed, at its previous position only while its answer holds a draft (non-blank text,
    reported by `AnswerForm` through `onDraftChange`) and this tab did not answer or dismiss it
    itself; otherwise it is dropped.
  - A kept card shows a note from `closedQuestionNote`: "Answered by a teammate" (payload status
    `answered`), "Dismissed" (`dismissed`) or "Closed by a teammate" (unknown, e.g. after a
    rejoin). Its fields stay visible and editable so the draft can be copied, "Send answer" is
    disabled (`closed` prop), "Dismiss" is hidden, and a "Remove" button removes the card on the
    client only (no write).
- `## Tests`: add `src/lib/inbox-live.unit.test.ts` (`mergeInboxCards`, `closedQuestionNote`),
  `src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx` (cards, tenant name and empty state
  from props), and note that `src/lib/open-questions-subscription.unit.test.ts` now also covers
  `skipFirstJoin` and the payload passed to the callback.

### Step 3: Update `docs/conditional-docs.md`

- In the `apps/web/app_docs/host-inbox.md` entry, append the condition
  `- When a live refresh removes or keeps an inbox card (\`mergeInboxCards\`, drafts)`after the
existing`InboxLiveRefresh` condition.

### Step 4: Format and check

- Run `yarn prettier --write` on the three files if `--check` reports them, then re-check.
- Confirm no em-dash was introduced.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `git diff origin/develop | grep -n $'\xe2\x80\x94'` must print nothing (no em-dashes).
- `git diff --name-only HEAD` lists only the three docs files and this patch plan.

## Patch Scope

**Lines of code to change:** about 45 lines of Markdown across three files
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code, migration or test changes.
