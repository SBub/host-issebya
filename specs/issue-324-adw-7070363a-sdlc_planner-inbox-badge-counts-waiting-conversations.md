# Bug: Inbox badge counts waiting conversations, not questions

## Metadata

issue_number: `324`
adw_id: `7070363a`
issue_json: ``{"number":324,"title":"Inbox badge counts waiting conversations, not questions","body":"## Why\n\nThe owner saw the Inbox badge say **3** while the inbox list showed **2** conversations. The badge counts open questions (`countOpenQuestions` in `apps/web/src/lib/open-questions-subscription.ts` counts `unanswered_question` rows with status `open`), while the list groups them by conversation. One guest who asks twice before the host answers makes the number look wrong.\n\nThe owner decided (2026-12-25): **the badge counts waiting conversations**, like email apps count threads. One answer in the composer covers every waiting question in a conversation, so the conversation is the host's unit of work.\n\n## Scope\n\n- Make the badge number the count of **distinct conversations** that have at least one open question the caller may see (RLS decides, no tenant filter, as today). Both the server first render (`account-menu.tsx`) and the live recount (`subscribeToOpenQuestions`) must use the same count.\n- Rename to match the meaning (for example `countWaitingConversations`, `subscribeToWaitingConversations`) and update the badge's `aria-label` (\"1 conversation waiting\" / \"N conversations waiting\").\n- Keep it one cheap query. Either select `conversation_id` of open questions and count distinct values in code (the numbers are small), or add a small read-only SQL function or view with an additive migration. If a migration is added, it must be backward compatible (only `create`, no change to existing objects), and RLS must still apply (security invoker).\n- Null on an error stays: the badge is a hint, never a reason to fail a page.\n- Update `apps/web/app_docs/host-inbox.md` to say what the badge counts and why.\n- Tests: two open questions in one conversation plus one in another give 2; answered questions are not counted; the error case returns null; the live recount uses the new count. If an SQL function is added, a pgTAP or integration test that another tenant's conversations are never counted.\n\n## Out of scope\n\nThe list, the thread and the \"N more questions are waiting in this conversation\" line stay as they are. Emails are not changed.\n\n## Acceptance\n\n- With two open questions in one conversation and one in another, the badge shows 2 and the list shows 2 rows.\n- Typecheck, lint, knip and all tests pass.\n"}``

## Bug Description

The badge next to the Inbox link in the top bar shows the number of open questions. The inbox list
shows one row per conversation. When one guest has several open questions, the two numbers disagree:
the owner saw a badge of 3 above a list of 2 conversations.

- Expected: the badge shows how many conversations wait for the host (2).
- Actual: the badge shows how many questions are open (3).

## Problem Statement

`countOpenQuestions` counts `unanswered_question` rows. The owner decided (2026-12-25) that the badge
counts distinct conversations with at least one open question. The server first render and the live
recount must both use that number, and the names and the `aria-label` must say what it means.

## Solution Statement

Replace `countOpenQuestions` with `countWaitingConversations`: one query that selects
`conversation_id` of the open questions, then counts the distinct ids in code with a `Set`. RLS still
decides which rows are visible, and an error still gives null. Rename the subscription to
`subscribeToWaitingConversations`, the `openCount` prop to `waitingCount`, and the label to
"1 conversation waiting" / "N conversations waiting".

No migration, no SQL function and no new dependency: the issue allows counting in code, and the
number of open questions is small.

## Steps to Reproduce

1. On a paid plan, have one conversation with two open questions and another with one (all
   `unanswered_question.status = 'open'`). On Free, messages attach to one open item per
   conversation, so the mismatch does not appear there.
2. Log in as the host and open `/dashboard/inbox`.
3. The badge shows 3; the list shows 2 conversations.

Without a browser: the unit test in step 1 of the tasks reproduces it. Rows with conversation ids
`c1`, `c1`, `c2` must give 2, which a row count cannot.

## Root Cause Analysis

`apps/web/src/lib/open-questions-subscription.ts` runs
`.select("id", { count: "exact", head: true }).eq("status", "open")`, which counts question rows.
`unanswered_question` is unique per guest message (`unanswered_question_message_id_key`), not per
conversation, so one conversation can hold several open rows. Since issue #298 the list has one row
per conversation (`inboxConversations`), but the badge kept the older per-question count. Both
callers (`account-menu.tsx` and the live recount) share the function, so both are wrong in the same
way and one change fixes both.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `apps/web/AGENTS.md`: conventions (absolute `@/` imports, no tenant filter where RLS
  decides, `*.dom.test.tsx` naming, fixture tenants in integration tests).
- `apps/web/app_docs/host-inbox.md`: documents the badge; matches the `docs/conditional-docs.md`
  condition "the dashboard navigation and badge". Must be updated.
- `apps/web/src/lib/open-questions-subscription.ts`: the wrong count and the live recount.
- `apps/web/src/app/account-menu.tsx`: the server first render of the count.
- `apps/web/src/app/header-nav.tsx`: passes `openCount` to the badge; has a comment naming the
  "open-question badge".
- `apps/web/src/app/dashboard/inbox-badge.tsx`: the badge, its label and its subscription.
- `apps/web/src/lib/inbox.unit.test.ts`: the tests of `countOpenQuestions`.
- `apps/web/src/lib/open-questions-subscription.unit.test.ts`: the tests of the live recount. Its fake
  client answers a `count`, so it must answer rows instead.
- `apps/web/src/app/header-nav.dom.test.tsx`: passes the `openCount` prop.
- `apps/web/src/testing/fake-supabase.ts`: the scripted client for the count tests (read only).
- `apps/web/tests/integration/host-inbox.integration.test.ts`: already builds two tenants and a host
  who is a guest of the other tenant; extended to check the count under real RLS.

### New Files

- `apps/web/src/app/dashboard/inbox-badge.dom.test.tsx`: the badge's number, label and live update.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing count tests

In `apps/web/src/lib/inbox.unit.test.ts`, replace `describe("countOpenQuestions")` with
`describe("countWaitingConversations")` and import the new name:

- Two open questions in one conversation and one in another give 2: the handler returns
  `ok([{ conversation_id: "c1" }, { conversation_id: "c1" }, { conversation_id: "c2" }])`. Also
  assert that `calls` has length 1, and that `calls[0]` has table `unanswered_question`, columns
  `conversation_id` and filters exactly `[["status", "open"]]` (no tenant filter).
- Answered and dismissed questions are not counted: the handler holds rows with a `status` and
  returns only those that match the recorded `status` filter. Use an open row in `c1`, an answered
  row in `c1`, an answered row in `c2` and a dismissed row in `c3`; expect 1. Without the filter the
  handler must return every row, so dropping the filter fails the test.
- No open question gives 0.
- An error gives null (keep the existing case).

### 2. Count distinct conversations

In `apps/web/src/lib/open-questions-subscription.ts`:

- Replace `countOpenQuestions` with:

  ```ts
  // Client-safe (no server imports): the server layout and the browser badge both count with it.
  // The conversations of the caller's tenants with at least one open question, for the navigation
  // badge: conversations, not questions, so the number matches the waiting rows of the inbox list.
  // No tenant filter: RLS decides. Null on an error: the badge is a hint, never a reason to fail a
  // page.
  export async function countWaitingConversations(
    supabase: SupabaseClient,
  ): Promise<number | null> {
    const { data, error } = await supabase
      .from("unanswered_question")
      .select("conversation_id")
      .eq("status", "open");
    return error ? null : new Set(data.map((row) => row.conversation_id)).size;
  }
  ```

- Rename `subscribeToOpenQuestions` to `subscribeToWaitingConversations`, make its `recount` call
  `countWaitingConversations`, and update its comment ("recounts the caller's waiting conversations on
  every question change").
- Keep the file name (it also holds `subscribeToQuestionChanges`), the topic
  `unanswered_question:open` and everything else in the file.

### 3. Update the callers and the label

- `apps/web/src/app/dashboard/inbox-badge.tsx`: use `subscribeToWaitingConversations`. Replace
  `openQuestionsLabel` with `waitingLabel`, returning `"1 conversation waiting"` for 1 and
  `` `${count} conversations waiting` `` otherwise. Update the component comment.
- `apps/web/src/app/account-menu.tsx`: call `countWaitingConversations`; rename the locals `open` and
  `openCount` to `waiting` and `waitingCount`; keep `?? 0`; pass `waitingCount` to `HeaderNav`.
- `apps/web/src/app/header-nav.tsx`: rename the prop `openCount` to `waitingCount`, and change the
  comment "live open-question badge" to "live badge of waiting conversations".
- `apps/web/src/app/header-nav.dom.test.tsx`: pass `waitingCount={3}`.
- Do not touch the unrelated `openCount` in `apps/web/src/app/dashboard/page.tsx` (see Notes).

### 4. Update the live recount tests

In `apps/web/src/lib/open-questions-subscription.unit.test.ts`:

- Change `fakeClient(counts: number[])` to take the conversation ids of the open questions per query
  (`string[][]`), and answer `{ data: ids.map((conversation_id) => ({ conversation_id })), error: null }`.
  Keep the "last answer repeats" behaviour. Update its comment and the other callers
  (`[0]` becomes `[[]]`, `[1]` becomes `[["c1"]]`).
- Rename `subscribeToOpenQuestions` everywhere in the file.
- In "counts on SUBSCRIBED and recounts on every change" use `[["c1"], ["c1", "c1", "c2"], []]` and
  expect 1, then 2, then 0. The second value proves that the live recount counts conversations.
- Add one case: a failed recount (`data: null` with an error) does not call `onCount`. Let the fake
  accept `null` as an answer that means an error.

### 5. Add the badge component test

Create `apps/web/src/app/dashboard/inbox-badge.dom.test.tsx`, modelled on
`apps/web/src/app/dashboard/inbox/inbox-index-pane.dom.test.tsx` (`Theme` wrapper,
`afterEach(cleanup)`, `@/` specifiers in `vi.mock`). Mock `@/lib/supabase/client` and
`subscribeToWaitingConversations` from `@/lib/open-questions-subscription`, capturing `onCount`:

- `initialCount={1}` shows "1" with the label "1 conversation waiting".
- `initialCount={2}` shows "2" with the label "2 conversations waiting".
- `initialCount={0}` shows no badge; `onCount(2)` inside `act` then shows "2 conversations waiting",
  and `onCount(0)` removes it again.

### 6. Check the count under real RLS

In the first test of `apps/web/tests/integration/host-inbox.integration.test.ts` ("lists only the
conversations of the caller's tenants, also after a dismissal"), add:

- after the inbox assertions of host A: `countWaitingConversations(hostA)` is 1. Host A is also a
  guest in a waiting conversation of tenant B, which must not count.
- after the inbox assertion of host B: `countWaitingConversations(hostB)` is 2, the same as the rows.
- after the dismissal: `countWaitingConversations(hostA)` is 0.

Do not insert extra questions with the service role: `apps/web/AGENTS.md` limits its use, and the
unit tests already prove the "two in one conversation" case.

### 7. Update the documentation

In `apps/web/app_docs/host-inbox.md`:

- "Navigation and badge": use the new function names and the new `aria-label` texts. Say that the badge
  counts distinct conversations with at least one open question, not questions, and why: the list has
  one row per conversation and the conversation is the host's unit of work, like threads in an email
  app (owner's decision 2026-12-25, issue #324). Mention that it is one query of `conversation_id`,
  counted in code, and null on an error.
- "Tests": add `src/app/dashboard/inbox-badge.dom.test.tsx`, say that the badge count is tested in
  `src/lib/inbox.unit.test.ts`, and that the integration test also checks the count.
- `docs/conditional-docs.md` needs no change: its entry for this file already covers the badge.

### 8. Browser coverage

None is needed. The profile says E2E is none and that `apps/web` is reviewed from the diff, the plan
and the test output. The DOM test covers the visible number and the label; layout and style do not
change.

### 9. Validate

- Run `git grep -nE "countOpenQuestions|subscribeToOpenQuestions|openQuestionsLabel" -- apps docs`: it
  must find nothing.
- Run every command under `Validation Commands`.

## Test Coverage

- **Regression test, unit** (`src/lib/inbox.unit.test.ts`): open questions in `c1`, `c1` and `c2` give 2.
  It catches a return to counting questions. The status case catches a lost `open` filter, and the
  error case catches a badge that could fail a page.
- **Unit** (`src/lib/open-questions-subscription.unit.test.ts`): the live recount gives 2 for the same
  rows. It catches a live number that differs from the first render.
- **DOM** (`src/app/dashboard/inbox-badge.dom.test.tsx`): the number, the singular and plural labels,
  and nothing at 0.
- **Integration** (`tests/integration/host-inbox.integration.test.ts`): the count under real RLS equals
  the waiting rows of the list, and another tenant's conversations never count.
- No pgTAP test: no SQL changes.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace web vitest run src/lib/inbox.unit.test.ts src/lib/open-questions-subscription.unit.test.ts src/app/dashboard/inbox-badge.dom.test.tsx src/app/header-nav.dom.test.tsx`:
  the tests of this fix. After step 1 and before step 2 the count tests must fail; at the end all pass.
- `yarn turbo run typecheck --filter=./apps/web`: the renamed functions and prop are used everywhere.
- `yarn turbo run lint --filter=./apps/web`: lint rules, including absolute imports.
- `yarn prettier --check .`: format.
- `yarn knip`: no unused export is left.
- `yarn check:em-dash`: no em-dash in tracked files.
- `yarn supabase start`: the local database, so the integration tests run instead of skipping.
- `yarn turbo run test --filter=./apps/web`: all web tests.
- `yarn turbo run build --filter=./apps/web`: the production build.
- `yarn supabase db reset`: rebuilds the local database (local only), as the profile's Tests section asks.
- `yarn supabase test db`: pgTAP, zero regressions in RLS and tenant isolation.

## Notes

- No new library and no migration.
- The Data API returns at most 1000 rows (`max_rows` in `supabase/config.toml`), so a host with more
  than 1000 open questions could see a number that is too low. That is far above real use for hosts
  with 1 to 5 units, and the badge is a hint. If it ever matters, a count over `conversation` with an
  inner join on open questions moves the work to the database.
- The dashboard card "Questions waiting for you" (`apps/web/src/app/dashboard/page.tsx`) still counts
  questions per tenant. Its label says questions, and the issue covers only the badge, so it stays. It
  can now differ from the badge; the owner may want a follow-up issue.
- The list also shows conversations that wait for nothing, so the badge equals the number of rows
  marked "Needs your answer", not always the number of all rows.
