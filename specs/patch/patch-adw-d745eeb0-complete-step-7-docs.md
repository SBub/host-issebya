# Patch: Complete spec step 7 docs (knowledge base review)

## Metadata

adw_id: `d745eeb0`
review_change_request: ``Issue #1: Spec step 7 (Documentation), which is also item 6 of the issue's Do list, is not implemented. The only Markdown file in `git diff origin/develop` is the spec itself. `apps/web/app_docs/host-content-edits.md`, `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `supabase/app_docs/guest-conversation-agent-rls.md`, `docs/design/multi-tenant.md` and `docs/conditional-docs.md` are unchanged, and none of them mentions `kb_document.confirmed_at`, `kb_review_due`, `confirm_kb_entry` or `host_kb_review`. The `kb_document` row of D2 in the design doc therefore no longer matches the schema. A later document phase would not reliably close this, because its command writes one feature doc plus one index line, while the spec names five files. Resolution: documentation edits only, no code change; then run `yarn prettier --check .` and `yarn check:em-dash`. Severity: blocker``

## Issue Summary

**Original Spec:** `specs/issue-279-adw-d745eeb0-sdlc_planner-kb-review-confirmations.md`
**Issue:** The five docs named by spec step 7 are unchanged on the branch, so they do not describe `confirmed_at`, the review rule, Still true, `/dashboard/kb` or the monthly email, and D2 no longer matches the schema.
**Solution:** Edit those five docs to describe what the branch already does. No code, SQL or test change.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/host-content-edits.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

Read, do not change (the source of every fact below):

- `supabase/migrations/20261223141059_kb_document_confirmed_at.sql`
- `supabase/tests/kb_review.test.sql`, `supabase/tests/kb_review_backfill.test.sql`
- `apps/web/src/lib/kb-review.ts`, `apps/web/src/lib/host-content.ts`, `apps/web/src/app/dashboard/kb-entry-list.tsx`, `apps/web/src/app/dashboard/kb/page.tsx`, `apps/web/src/app/dashboard/kb/actions.ts`
- `apps/guest-communication-agent/src/outbox/kb-review-email.ts`, `emails.ts`, `process-outbox.ts`, `outbox-db.ts`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `apps/web/app_docs/host-content-edits.md`

- Specifications list: append the original spec and this patch plan.
- Add `### Knowledge base review (issue #279)` at the end of "How it works", just before the `Files:` list. State:
  - `updated_at` is when the text or settings last changed; optimistic locking and the embedding sweeper's order depend on it. `confirmed_at` is when a host last edited or confirmed the entry. Triggers set it, never the client.
  - What sets each:

    | action                         | `updated_at` | `confirmed_at` |
    | ------------------------------ | ------------ | -------------- |
    | Create                         | now          | now (default)  |
    | Save, even without a change    | now          | now            |
    | Still true                     | kept         | now            |
    | Embedding save                 | kept         | kept           |
    | Source question of FAQ deleted | now          | kept           |

  - The rule: an entry is due when `confirmed_at` is 6 months old or older. The interval is written only in `private.kb_review_due`; the pages read it as the PostgREST computed field `kb_review_due`, and the monthly email uses the same helper. Never copy it to TypeScript.
  - Still true: `confirmKbAction` calls `confirmKbEntry`, then the RPC `confirm_kb_entry` (security invoker, so RLS decides; owners and staff). It returns the property id; null is a 404. It sends no `kb/changed`, because there is nothing to embed. An edit form opened before the confirmation still saves.
  - Pages: `KbEntryList` (`src/app/dashboard/kb-entry-list.tsx`) is shared by the property page and `/dashboard/kb` (`kbListPath`). Due entries sort first, then by title. A due row has the "To review" badge, "Last confirmed 14 March 2026" (en-GB, UTC) and Still true next to Edit; the count ("3 entries to review") is above the list. `/dashboard/kb` lists every entry of the caller's tenants, never selects the body, has no Add or Delete, and is linked from "Your listings" on the dashboard and from the email. The entry edit page always shows "Last confirmed ...".
  - The email: one line with a link to `outbox-email-notifications.md`.
- `Files:` list: add the migration, `src/lib/kb-review.ts` and `kb-entry-list.tsx`.
- "How to Use": add a step for reviewing entries on `/dashboard/kb`.
- "Testing": add an "Issue #279" bullet: pgTAP `kb_review.test.sql` and `kb_review_backfill.test.sql`; `kb-review.unit.test.ts`; `kb-entry-list.dom.test.tsx`; `kb/page.unit.test.ts`; the new cases in `kb/actions.unit.test.ts`, the property page test and `host-content.integration.test.ts`. A due entry is covered by pgTAP only, because no client can write an old `confirmed_at`.

### Step 2: Update `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`

- Specifications list: append the original spec and this patch plan. In "Overview", add one sentence after the issue #264 one: since issue #279 a scheduled job also queues a monthly knowledge base review email.
- Kinds table, after `host_questions_waiting`: `host_kb_review`; cause `private.queue_kb_review_emails` (job `kb-review-email`); key `kb-review-<tenant_id>-<YYYY-MM>`; payload `{tenant_id}`; `send_after` now.
- After the waiting questions digest and before "Table and statuses", add a short section on the monthly review email (issue #279, migration `20261223141059_kb_document_confirmed_at.sql`):
  - Cron `kb-review-email` (`src/outbox/kb-review-email.ts`, daily at 08:00 UTC) calls `public.queue_kb_review_emails()`, a wrapper around `private.queue_kb_review_emails(as_of)`; `as_of` is for tests. One row per tenant with at least one due entry and per UTC month, however often it runs.
  - An entry that becomes due after this month's email goes in next month's; the dashboard badge shows it at once.
  - Built from the entries due at send time: `outbox_kb_review_email(tenant_id)` (service role), read by `kbReviewEmailContext`, gives every member's email, `due_count` and the 10 entries confirmed longest ago, oldest first. `hostKbReviewEmail` has the subject `1 knowledge base entry to review` or `<n> knowledge base entries to review` (every due entry, not only those listed), lines `<title>, <property>` and the link `<WEB_APP_URL>/dashboard/kb`. Never the body: it can hold door codes.
  - A payload without `tenant_id` fails; the skips are `tenant_gone`, `nothing_to_review` and `no_recipients`, in that order. A skipped row still uses the month's key, so that tenant gets no other email that month.
- "Skipped reasons": add `host_kb_review` to `tenant_gone`; add `nothing_to_review` (every entry was confirmed, edited or deleted before the email went out); say `no_recipients` also covers a tenant without a member email for this kind.
- "Remaining gap": the exception paragraph names both `host_questions_waiting` and `host_kb_review`; the entry list can change between two attempts. Adjust the verbs to the plural.
- "Tests": add a `host_kb_review` (issue #279) bullet shaped like the `host_questions_waiting` one: `kb_review.test.sql`, `kb-review-email.unit.test.ts`, `emails`, `process-outbox` and `outbox-db` unit tests.

### Step 3: Update `supabase/app_docs/guest-conversation-agent-rls.md`

- Specifications and migrations lists: append the original spec, this patch plan and the migration.
- "Tables", `kb_document`: add `confirmed_at` (not null, default `now()`, set by triggers, see below).
- "Column privileges", `kb_document`: the migration adds `confirmed_at` to the `authenticated` update grant, with no insert grant.
- "Tenant token write path", write guard bullet: `confirmed_at` is also refused to the tenant token (`42501`).
- Add `## kb_document.confirmed_at (migration 20261223141059)` after the `kb_document.secret` section:
  - Backfilled from `updated_at` with `kb_document_set_updated_at` disabled.
  - `kb_document_confirm_on_edit` (`before update of title, body, kind, property_unit_id, secret`) confirms on every edit, even with unchanged values. It is a column list, so an embedding save and the set null on `source_unanswered_question_id` do not confirm.
  - `kb_document_still_true` (`before update of confirmed_at`) replaces the value with `now()` for `authenticated`, and keeps `updated_at` unless the entry itself changed in the same request.
  - Same-timing triggers fire in name order and the names rely on it: `confirm_on_edit`, `set_updated_at`, `still_true`, `tenant_id_immutable`, `write_guard`. Do not rename them.
  - Functions and grants: `private.kb_review_due` (`authenticated`, `service_role`); `public.kb_review_due(kb_document)` and `public.confirm_kb_entry(uuid)` (security invoker, `authenticated`; null when not found or not the caller's); both `queue_kb_review_emails` functions and `outbox_kb_review_email` (service role only).
  - Tests: `kb_review.test.sql` and `kb_review_backfill.test.sql`.

### Step 4: Update `docs/design/multi-tenant.md` and `docs/conditional-docs.md`

- `docs/design/multi-tenant.md`:
  - D2, `kb_document` row: add `confirmed_at` (when a host last edited or confirmed the entry; due for review after 6 months) after `updated_at`.
  - D6, one bullet at the end: a daily job queues at most one `host_kb_review` email per tenant and UTC month, listing the entries not confirmed for 6 months (issue #279).
- `docs/conditional-docs.md`, conditions under the existing entries only:
  - `guest-conversation-agent-rls.md`: when changing `kb_document.confirmed_at`, its triggers, `kb_review_due` or `confirm_kb_entry`.
  - `host-content-edits.md`: when changing Still true, the To review badge, `/dashboard/kb`, `confirmed_at` or the review rule (`kb_review_due`, `confirm_kb_entry`).
  - `outbox-email-notifications.md`: when changing the `host_kb_review` email, `queue_kb_review_emails`, `outbox_kb_review_email` or the `kb-review-email` job.

### Step 5: Format

- Run `yarn prettier --write` on the five files. It pads the tables again, so wide table diffs are expected.
- Stage new files so the em-dash check covers them.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - format passes.
- `yarn check:em-dash` - no em-dash in tracked files.
- `git grep -c -E "confirmed_at|kb_review_due|confirm_kb_entry|host_kb_review" -- apps/web/app_docs/host-content-edits.md apps/guest-communication-agent/app_docs/outbox-email-notifications.md supabase/app_docs/guest-conversation-agent-rls.md docs/design/multi-tenant.md docs/conditional-docs.md` - all five files are listed.
- `git diff --name-only HEAD` - only the five docs and this plan changed.

The spec's typecheck, lint, knip, test, database and build commands cover code this patch does not touch; the test phase runs them for the branch.

## Patch Scope

**Lines of code to change:** 0 lines of code; about 120 lines of Markdown in 5 files, plus table padding
**Risk level:** low
**Testing required:** Format and em-dash checks, and the grep above. No code, SQL or test file changes.
