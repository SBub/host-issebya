# Patch: Document the M2.1 review follow-ups (spec step 10)

## Metadata

adw_id: `527cccb0`
review_change_request: `Issue #1: Spec step 10 (Documentation) was not done. No change to supabase/app_docs/unanswered-question-inbox.md, apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md, tenant-agent-escalate-to-host.md, apps/web/app_docs/host-inbox.md or docs/conditional-docs.md; none mentions isEscalated, HOLDING_REPLY_TEXT, InboxLiveRefresh, subscribeToQuestionChanges or the 22023 answer check. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md`
**Issue:** Step 10 of the spec (Documentation) was skipped. The code on this branch (migration
`20261215193307_unanswered_question_answer_follow_ups.sql`, `HOLDING_REPLY_TEXT`,
`AgentStore.isEscalated`, `tests/tenant-agent/fixture-tenant.ts`, `InboxLiveRefresh`,
`subscribeToQuestionChanges`) is not described in any feature doc, and the conditional-docs index
lacks the fixture-tenant condition.
**Solution:** Edit the four existing feature docs and add one condition line to
`docs/conditional-docs.md`. Documentation only: no code, migration or test changes. No new doc, so
no new index entry. No em-dashes anywhere.

## Files to Modify

Use these files to implement the patch:

- `supabase/app_docs/unanswered-question-inbox.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`
- `apps/web/app_docs/host-inbox.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: `supabase/app_docs/unanswered-question-inbox.md`

- In `## Functions`, rewrite the `answer_unanswered_question(...)` bullet (keep its existing facts:
  42501, `client_message_id` replay, `already_answered`, one host message, one FAQ, 22023 for a
  foreign FAQ unit, full rollback, return shape) and add, citing migration
  `20261215193307_unanswered_question_answer_follow_ups.sql` (issue #58):
  - The order inside the function: check the answer, read the question, look up the host message
    by `client_message_id`, lock the row (`select ... for update`), look the host message up again
    (a double submit that waited on the lock returns the first result), check the status (a
    teammate who lost gets `already_answered`), insert the host message, update the status to
    `answered`, save the FAQ.
  - The answer must be 1 to 4000 characters after `btrim`, else 22023 (the form's limit, now
    enforced by the database too).
  - The FAQ title falls back to `left(btrim(question), 200)` when `faq_title` is null, so a long
    question never breaks the 200-character title check.
- In `## Update guard and column privileges`, add that the status trigger refuses a direct
  update to `answered` with 23514 unless a `host` message replies to the question's guest message
  (so only `answer_unanswered_question` can close a question as answered), while dismiss stays a
  direct `update ... set status = 'dismissed'` (allowed by the status column grant).
- In `## Tests`, add `supabase/tests/answer_unanswered_question_follow_ups.test.sql`: repeat
  `client_message_id` returns the first result, empty or over-long answer refused (22023), the
  fallback title stays within 200 characters, a direct update to `answered` without a host message
  refused (23514), dismiss still works.

### Step 2: guest-communication-agent docs

- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: where the fallback reply
  is described (Flow / `handleGuestReplyFailure`), add that after every retry failed the failure
  handler calls `AgentStore.isEscalated(message_id)` (reads `unanswered_question` by
  `message_id`; `onFailure` is a fresh run, so the database tells) and saves
  `HOLDING_REPLY_TEXT` ("The host has been asked and will reply here.", `src/tenant-agent/prompt.ts`)
  when the question was already escalated, `FALLBACK_REPLY_TEXT` otherwise. In `## Tests`, note
  `guest-reply.unit.test.ts` covers both fallback texts and `agent-db.unit.test.ts` covers
  `isEscalated`.
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`: add a short
  paragraph (under `## Tier and idempotency` or a new `## Holding fallback` section) pointing to
  the same holding fallback and `isEscalated`. In `## Tests`, replace the
  `escalate.integration.test.ts` line: it and `kb-search.integration.test.ts` own a fixture tenant
  through `tests/tenant-agent/fixture-tenant.ts` (service role of the local stack creates a pro
  tenant, its owner and membership; the owner's session inserts the property and chat unit;
  everything is deleted afterwards by cascade, so a run leaves the database as it found it), the
  code under test still uses the anon key, agent tokens or a user session; they skip when the
  local stack is down. Mention the concurrent double submit check (returns `answered` twice with
  one host message).

### Step 3: `apps/web/app_docs/host-inbox.md`

- In `## Inbox`, add that the list refreshes live: `InboxLiveRefresh`
  (`src/app/dashboard/inbox/inbox-live-refresh.tsx`) calls `router.refresh()` through
  `subscribeToQuestionChanges` (`src/lib/open-questions-subscription.ts`) on every SUBSCRIBED and on
  every `unanswered_question` change the caller may see (RLS applies), so `inbox_questions` re-reads
  the list on the server.
- In `## Navigation and badge`, add that the badge's `subscribeToOpenQuestions` now builds on
  `subscribeToQuestionChanges`, and the badge and the list use separate topics
  (`unanswered_question:open` and `unanswered_question:inbox`) because they share one browser
  client in the same tab.
- In `## Tests`, mention `open-questions-subscription.unit.test.ts`.

### Step 4: `docs/conditional-docs.md`

- Under the `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md` entry,
  append the condition:
  `- When writing an agent integration test that needs its own tenant (`fixture-tenant.ts`)`
- Optionally add to the `host-inbox.md` entry: "When changing the live inbox list or badge
  (`InboxLiveRefresh`, `subscribeToQuestionChanges`)". No other entries change.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --write supabase/app_docs/unanswered-question-inbox.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md apps/web/app_docs/host-inbox.md docs/conditional-docs.md` then `yarn prettier --check .` - formatting.
- `rg -n "\x{2014}" supabase/app_docs apps/guest-communication-agent/app_docs apps/web/app_docs docs/conditional-docs.md specs` returns nothing - no em-dashes.
- `rg -l "isEscalated|HOLDING_REPLY_TEXT|InboxLiveRefresh|subscribeToQuestionChanges|22023|fixture-tenant" supabase/app_docs/unanswered-question-inbox.md apps/guest-communication-agent/app_docs apps/web/app_docs/host-inbox.md docs/conditional-docs.md` lists all five files.
- `git diff --name-only origin/develop` now includes the five doc files; `git diff --name-only origin/develop -- supabase/migrations` still lists only the new migration.
- `yarn knip` - unchanged (docs only).

## Patch Scope

**Lines of code to change:** about 40 to 60 lines of Markdown across five files, no code.
**Risk level:** low
**Testing required:** formatting and em-dash checks plus the grep above; no code changed, so the
unit, integration and pgTAP suites are not affected.
