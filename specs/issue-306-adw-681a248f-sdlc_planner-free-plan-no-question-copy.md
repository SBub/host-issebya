# Chore: Record the Free plan wording decision for a conversation without an open question

## Metadata

issue_number: `306`
adw_id: `681a248f`
issue_json: ``{"number": 306, "title": "tech debt: For a tenant on the Free plan, a conversation with no open question shows 'No question is waiting. T", "body": "Raised by the ADW review of https://github.com/SBub/host-issebya/pull/303 (run `9aa08e77`), which merged with this finding recorded as `tech_debt` rather than `blocker`.\n\n**Finding**\n\nFor a tenant on the Free plan, a conversation with no open question shows 'No question is waiting. The assistant is handling this conversation.' (`NO_QUESTION_TEXT` in apps/web/src/lib/host-inbox.ts). No assistant runs on Free, so the second sentence is wrong for those hosts, for example right after they answer a guest. The text matches the issue word for word, so the implementation is correct. The spec's Notes flag the inaccuracy as worth raising in the follow-up issue (#299 covers hosts writing without an open question).\n\n**Suggested resolution**\n\nGet the owner's decision on Free plan wording, ideally as part of issue #299, which changes this same area. If it should differ, choose the text by plan: `loadMemberTenants` already returns each tenant's plan, so pass it through `InboxConversation` to `InboxThread` and show only 'No question is waiting.' on Free. Cover both plans in inbox-thread.dom.test.tsx. If the owner keeps one text for all plans, close this with that decision.\n\nOriginal issue: #298\nBranch: `feat/issue-298-adw-9aa08e77-host-inbox-two-pane-chat`"}``

## Chore Description

The issue reports that on the Free plan a conversation with no open question showed "No question is
waiting. The assistant is handling this conversation." (`NO_QUESTION_TEXT`), although no assistant
runs on Free.

**Owner's decision** (comment on issue #306, 2026-12-24): on Free the line is only "No question is
waiting."; Pro keeps the full text. "If after #299 the line no longer renders in a case, keep the
plan-aware text wherever it still does."

**State of the code on `develop`:** the line no longer renders in any case, on any plan. Issue #299
(PR #307, commit `6f2d929`) removed `NO_QUESTION_TEXT`. Without an open question `InboxThread` now
shows the message box ("Write to the guest"), which says nothing about an assistant. A search of the
tracked files outside `specs/` finds neither sentence. The reported bug is therefore already fixed,
and there is no place left where the plan-aware text applies.

So this chore makes **no application code change**. In particular:

- Do not bring the line back above or next to the message box. The owner asked for the plan-aware
  text only where the line still renders.
- Do not pass the tenant plan through `InboxConversation`, the page and `InboxThread`. Nothing would
  read it.

What remains is to confirm this and record the decision in the feature doc, so that a status line
added later uses the right wording per plan.

## Relevant Files

Use these files to resolve the chore:

- `apps/web/app_docs/host-inbox.md`: the inbox feature doc. The only file to change.
- `apps/web/src/app/dashboard/inbox/inbox-thread.tsx`: read only. Shows `MessageComposer` when no
  question is open.
- `apps/web/src/lib/host-inbox.ts`: read only. `NO_QUESTION_TEXT` used to live here.
- `apps/web/src/app/dashboard/inbox/inbox-thread.dom.test.tsx` and
  `apps/web/src/app/dashboard/inbox/[conversationId]/page.unit.test.ts`: read only. They already
  cover the message box without an open question.
- `docs/conditional-docs.md`: read only. The existing `host-inbox.md` entry already covers changes to
  `InboxThread`, so it needs no new condition.
- `AGENTS.md`, `apps/web/AGENTS.md`: conventions.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm that the line is gone

- Run `git grep -nE "NO_QUESTION_TEXT|No question is waiting|assistant is handling" -- apps packages docs supabase`.
  Expected before step 2: no output (exit code 1).
- If it does print a match in `apps/web/src`, the premise of this plan is wrong: stop and report it.

### 2. Record the decision in `apps/web/app_docs/host-inbox.md`

- Append this file to the "Specifications" list at the top:
  `specs/issue-306-adw-681a248f-sdlc_planner-free-plan-no-question-copy.md`.
- In "Inbox", section "Thread", extend the bullet that starts "With no open question, the message
  box" with: no status line is shown with it, on any plan. If one is added again, on Free it says only
  "No question is waiting.", because no assistant runs there; on Pro it may add "The assistant is
  handling this conversation." (owner's decision, issue #306).
- Change nothing else in the file.

### 3. Run the validation commands

- Run every command under `Validation Commands`. `git diff --stat` must show no file under
  `apps/web/src`.

## Test Coverage

No test needed: no behaviour changes, so no test could fail without this change. The case is already
covered: "shows the message box when no question waits, the answer form when one does"
(`inbox-thread.dom.test.tsx`) and "shows the message box without an open question"
(`[conversationId]/page.unit.test.ts`). `InboxThread` does not receive the plan, so a test per plan
would run the same case twice.

No E2E spec or screenshot either: the profile has no E2E suite, forbids starting the `web` dev server,
and nothing visible changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `git grep -nE "NO_QUESTION_TEXT|No question is waiting|assistant is handling" -- apps/web/src || echo "none"`: must
  print only `none`; the wrong sentence is not in the app.
- `yarn turbo run typecheck --filter=./apps/web`: types.
- `yarn turbo run lint --filter=./apps/web`: lint.
- `yarn prettier --check .`: format, including the edited doc and this plan.
- `yarn knip`: no dead code.
- `yarn check:em-dash`: no em-dash in tracked files.
- `yarn turbo run test --filter=./apps/web`: the web tests, including the two cases named above.
- `yarn turbo run build --filter=./apps/web`: production build.

## Notes

- The issue can be closed as resolved by #299 once the decision is recorded. The commit has no code
  scope to speak of; use `docs(web): ...`.
- Seen while planning, not part of this issue: the answer form (`answer-form.tsx`, "Teach the
  assistant this answer" with the hint "Saved to the knowledge base, so next time the assistant answers
  by itself.") is also shown on Free, where no assistant answers. It is a different text, the owner's
  decision does not cover it, and it needs its own issue if it should differ by plan.
