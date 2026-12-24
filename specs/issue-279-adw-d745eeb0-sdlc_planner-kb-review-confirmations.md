# Feature: Knowledge base review ("Still true", a To review badge and a monthly email)

## Metadata

issue_number: `279`
adw_id: `d745eeb0`
issue_json: ``{"number":279,"title":"Knowledge base review: \"Still true\" confirmations, a To review badge and a monthly email","body":"## Goal\n\nKnowledge base entries never go stale in the product's eyes. A fact that changed (paid parking, a new check-in time) stays in the assistant's answers with full confidence until the host happens to edit it. Owner decision: entries the host has not confirmed for **6 months** are marked **To review**; the host confirms them with one click or edits them, and gets **one email a month** listing them.\n\n## Do\n\n1. **`confirmed_at`.** A new migration (never edit applied ones) adds `kb_document.confirmed_at timestamptz not null`, backfilled from `updated_at`, default `now()`. One column, one meaning: `updated_at` stays \"the text last changed\" (the edit form's optimistic concurrency check and the embedding sweeper's order depend on it).\n   - Saving an edit sets `confirmed_at = now()` as well (editing is confirming).\n   - **Still true** sets only `confirmed_at = now()`: it must not change `updated_at`, `content_hash` or the embedding, and must not trigger re-embedding. Use a dedicated RPC or action for tenant members, RLS as for other entry edits.\n   - Re-embedding changes neither column (the existing trigger already keeps `updated_at`).\n2. **The rule in one place:** a constant of 6 months, and a SQL helper (for example `private.kb_review_due(confirmed_at)`) used by the page query and the email job.\n3. **Knowledge base page** (`dashboard/kb` and the property's knowledge base list): entries due for review show a **To review** badge with \"Last confirmed 14 March 2026\" (en-GB format), sort first, and a count at the top (\"3 entries to review\"). Each has a **Still true** button next to Edit. The entry edit page shows \"Last confirmed ...\" too.\n4. **Monthly email,** new outbox kind `host_kb_review` (the migration replaces `outbox_kind_check` with the current list plus this kind). A daily Inngest cron in `apps/guest-communication-agent` inserts, for each tenant with at least one entry due, one row with `dedupe_key = 'kb-review-' || tenant_id || '-' || to_char(<today in UTC>, 'YYYY-MM')` and `on conflict on constraint outbox_dedupe_key_key do nothing`. Payload: only `{ \"tenant_id\" }`. An entry that becomes due after this month's email is in next month's email (by design: the badge shows it at once).\n5. **Send time** (outbox worker): list the entries due **now** (up to 10, oldest confirmation first, title and property, with a link to the knowledge base page). If none are due any more, mark the row `skipped`. Subject: \"3 knowledge base entries to review\" (1 entry: \"1 knowledge base entry to review\").\n6. **Docs:** `apps/web/app_docs/host-content-edits.md`: the two columns and the review rule.\n\n## Rules\n\n- Tests: pgTAP for the backfill, \"Still true\" changing only `confirmed_at` (and not `updated_at` or the hash), an edit setting both, another tenant unable to confirm; the job writing one row per tenant per month however often it runs and a new row in the next month; skip at send time. DOM test for the badge, the count and the button.\n- The assistant's answers do not change in this issue (hedging on old entries is a later decision).\n- Radix Themes; no Tailwind. No em-dashes. Never touch a hosted Supabase project.\n"}``

## Feature Description

A knowledge base entry nobody has confirmed for 6 months is marked **To review**. The host confirms it with one click (**Still true**) or edits it (editing is confirming). Once a month, a tenant with entries to review gets one email that lists them. The assistant's answers do not change.

## User Story

As a host
I want to be told which knowledge base entries I have not confirmed for 6 months, and to confirm them in one click
So that the assistant does not keep giving guests facts that are no longer true

## Problem Statement

`kb_document.updated_at` says when the text last changed, not when the host last checked it. Nothing tells the host that an old entry may be wrong, and there is no way to say "I checked, it is still right" without changing `updated_at`, which optimistic locking and the embedding sweeper's order rely on.

## Solution Statement

- **Database:** a `confirmed_at` column kept by triggers, an RPC `confirm_kb_entry`, and one rule, `private.kb_review_due`, read by both the pages and the email job.
- **Web:** one shared entry list, used by the property page and by a new page `/dashboard/kb` (all entries of the caller's tenants).
- **Agent app:** a daily Inngest cron queues at most one `host_kb_review` outbox row per tenant per UTC month; the outbox worker builds the email from the entries due at send time.

### Facts found in the code

- `/dashboard/kb` has no list page today, only `/dashboard/kb/[kbId]`. The email needs one page that covers every property, so this issue adds it.
- `host_questions_waiting` (issue #264) is the pattern for the job, the outbox kind and the context reader. Copy its structure.
- The current `outbox_kind_check` list is in `supabase/migrations/20261223095217_host_questions_waiting_reminder.sql`. The current `private.kb_document_before_write` is in `supabase/migrations/20261217102704_kb_document_secret.sql`.
- PostgREST exposes only `public` (`supabase/config.toml`), so `private` helpers need thin `public` wrappers.

### Decisions the implementer must keep

1. **An edit confirms through a column trigger, not through app code.** `before update of title, body, kind, property_unit_id, secret` fires when a column is named in `SET`, even if its value is the same. So a Save without changes also confirms, and these do not: an embedding save, and the foreign key's `on delete set null` on `source_unanswered_question_id`. Do not replace it with "any update that is not an embedding save": deleting a question would then confirm its FAQ.
2. **Still true keeps `updated_at` through a second column trigger** (`before update of confirmed_at`). It restores `updated_at` only when no host-edited column changed, so a request that names both `title` and `confirmed_at` still moves the version and cannot hide a lost update.
3. **Trigger names decide the order** (same-timing triggers fire by name): `kb_document_confirm_on_edit`, `kb_document_set_updated_at`, `kb_document_still_true`, `kb_document_tenant_id_immutable`, `kb_document_write_guard`. `still_true` must run after `set_updated_at`, and the guard last.
4. **The client never chooses the time.** `authenticated` needs `update (confirmed_at)` because the RPC is `security invoker` (RLS decides, as for other edits). The trigger therefore replaces the value with `now()` for that role. There is no insert grant: a new entry takes the default.
5. **The agent cannot confirm.** The tenant token has an update policy on `kb_document`, so `confirmed_at` joins the write guard's forbidden list.
6. **Confirming never sends `kb/changed`.** The text did not change, so there is nothing to embed.
7. **6 months is written once,** inside `private.kb_review_due`. No copy in TypeScript: the web app reads a computed field.
8. **The subject counts every entry due**; the list shows at most 10.
9. **The top navigation bar is unchanged.** It is already tight on a phone. `/dashboard/kb` is linked from the "Your listings" heading of the dashboard and from the email.

### SQL design

```sql
-- the rule
create function private.kb_review_due(confirmed_at timestamptz, as_of timestamptz default now())
returns boolean language sql stable set search_path = ''
as $$ select confirmed_at <= as_of - interval '6 months' $$;

-- PostgREST computed field: select=...,kb_review_due and order=kb_review_due.desc
create function public.kb_review_due(entry public.kb_document)
returns boolean language sql stable security invoker set search_path = ''
as $$ select private.kb_review_due(entry.confirmed_at) $$;

-- Still true; returns the property id, or null when the entry is not found or not the caller's
create function public.confirm_kb_entry(kb_document_id uuid)
returns uuid language sql volatile security invoker set search_path = ''
as $$
  update public.kb_document k set confirmed_at = now()
  where k.id = confirm_kb_entry.kb_document_id
  returning k.property_id
$$;
```

## Relevant Files

Use these files to implement the feature:

Rules and docs

- `AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md`: repository rules, commands, the documentation index.
- `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: workspace rules (`@/` imports, `failOnDbError`, `isUuid`, Radix only, comment style).
- `docs/design/multi-tenant.md`: D2 (`kb_document` columns), D4 (service role jobs), D6 (outbox).
- `apps/web/app_docs/host-content-edits.md`: entry edits; the doc the issue asks to update.
- `apps/web/app_docs/ui-shell.md`: page and component patterns, DOM test helpers.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: kinds, skip reasons, resend limits.
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` and `supabase/app_docs/guest-conversation-agent-rls.md`: who may write which `kb_document` column.

Database

- `supabase/migrations/20261223095217_host_questions_waiting_reminder.sql`: the model for the kind, the queue function, its wrapper, the context reader and the grants.
- `supabase/migrations/20261217102704_kb_document_secret.sql`: the function to recreate with one more forbidden column.
- `supabase/migrations/20261215094411_kb_embeddings_match_kb.sql`: the backfill pattern (`disable trigger kb_document_set_updated_at`).
- `supabase/tests/host_questions_waiting.test.sql`, `supabase/tests/kb_document_secret.test.sql`, `supabase/tests/00000-test-helpers.sql`: test patterns, tenants A and B.

Web

- `apps/web/src/lib/host-content.ts`: `KbRow`, `KbSummary`, `KB_COLUMNS`, `loadPropertyForEdit`.
- `apps/web/src/lib/routes.ts`: paths.
- `apps/web/src/app/dashboard/kb/actions.ts` and `actions.unit.test.ts`: server actions.
- `apps/web/src/app/dashboard/kb/[kbId]/page.tsx`: the edit page.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx` and `page.unit.test.ts`: the property's entry list.
- `apps/web/src/app/dashboard/page.tsx`: the link to the new page.
- `apps/web/src/app/dashboard/inbox/page.tsx`: the login and membership redirects to copy.
- `apps/web/src/lib/billing.ts`: the `day numeric, month long, year numeric`, UTC, en-GB format to mirror.
- `apps/web/src/app/dashboard/chat-switch.dom.test.tsx`: DOM test pattern.
- `apps/web/tests/integration/host-content.integration.test.ts`: real API test to extend.

Agent app

- `apps/guest-communication-agent/src/outbox/waiting-questions-reminder.ts`: the job to copy.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts`, `emails.ts`, `process-outbox.ts`, `outbox-worker.ts`: the new kind.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: function registration.
- `apps/guest-communication-agent/tests/outbox/*.unit.test.ts`: tests to extend.

### New Files

- `supabase/migrations/<timestamp>_kb_document_confirmed_at.sql`
- `supabase/tests/kb_review.test.sql`
- `apps/web/src/lib/kb-review.ts` and `apps/web/src/lib/kb-review.unit.test.ts`
- `apps/web/src/app/dashboard/kb-entry-list.tsx` and `apps/web/src/app/dashboard/kb-entry-list.dom.test.tsx`
- `apps/web/src/app/dashboard/kb/page.tsx` and `apps/web/src/app/dashboard/kb/page.unit.test.ts`
- `apps/guest-communication-agent/src/outbox/kb-review-email.ts`
- `apps/guest-communication-agent/tests/outbox/kb-review-email.unit.test.ts`

## Implementation Plan

### Phase 1: Foundation

The migration (column, triggers, rule, RPC, outbox kind, queue function, context reader) and its pgTAP tests.

### Phase 2: Core Implementation

Web: data functions, the action, the shared list, the new page, the edit page. Agent app: the job and the email.

### Phase 3: Integration

Register the Inngest function, wire the worker, link the new page, extend the integration test, update the docs.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration

Create it with `yarn supabase migration new kb_document_confirmed_at`. Start with a header comment like the neighbouring migrations. Keep this order: the backfill test replays the statements up to and including `set not null`.

1. Column and backfill:
   - `alter table public.kb_document add column confirmed_at timestamptz;`
   - disable `kb_document_set_updated_at`, `update public.kb_document set confirmed_at = updated_at;`, enable it again
   - `alter table public.kb_document alter column confirmed_at set default now();`
   - `alter table public.kb_document alter column confirmed_at set not null;`
   - column comments: `updated_at` is when the text last changed; `confirmed_at` is when a host last edited or confirmed the entry.
2. `grant update (confirmed_at) on public.kb_document to authenticated;` (no insert grant).
3. Triggers, functions in `private` with `set search_path = ''`, `revoke all ... from public`:
   - `private.kb_document_confirm_on_edit()` sets `new.confirmed_at := now()`. Trigger `kb_document_confirm_on_edit`, `before update of title, body, kind, property_unit_id, secret`.
   - `private.kb_document_still_true()`: for `current_user = 'authenticated'` sets `new.confirmed_at := now()`; when `title`, `body`, `kind`, `property_id`, `property_unit_id`, `secret` and `source_unanswered_question_id` are all unchanged, sets `new.updated_at := old.updated_at`. Trigger `kb_document_still_true`, `before update of confirmed_at`.
   - One comment on why the names matter (decision 3).
4. Recreate `private.kb_document_before_write()` from `20261217102704` with `or new.confirmed_at is distinct from old.confirmed_at` in the tenant token's forbidden list; nothing else changes. Repeat its `revoke`.
5. The rule and the RPC as in "SQL design":
   - `private.kb_review_due(timestamptz, timestamptz)`: revoke from `public, anon`; grant to `authenticated, service_role`.
   - `public.kb_review_due(public.kb_document)` and `public.confirm_kb_entry(uuid)`: revoke from `public, anon`; grant to `authenticated`.
6. Replace `outbox_kind_check` with the current 13 kinds plus `host_kb_review`.
7. `private.queue_kb_review_emails(as_of timestamptz default now()) returns integer`: one row per tenant with at least one entry where `private.kb_review_due(k.confirmed_at, as_of)`. Kind `host_kb_review`, payload `{"tenant_id"}` only, dedupe key `'kb-review-' || tenant_id || '-' || to_char(as_of at time zone 'UTC', 'YYYY-MM')`, `on conflict on constraint outbox_dedupe_key_key do nothing`; returns how many rows it inserted. Wrapper `public.queue_kb_review_emails()` without `as_of`. Both service role only.
8. `public.outbox_kb_review_email(tenant_id uuid) returns table (recipients text[], due_count integer, entries jsonb)`: `stable security definer`, service role only. Recipients as in `outbox_questions_waiting_email` (every member's email). `due_count` counts every entry due now. `entries` is `[{title, property_name}]`, the 10 oldest by `confirmed_at, id`, in that order; `[]` when none. No row for an unknown tenant.
9. Add `comment on function` to each new function.

### 2. pgTAP tests

Create `supabase/tests/kb_review.test.sql`. `now()` is constant in a transaction, so give rows fixed old timestamps first (as `postgres`, setting only `confirmed_at` keeps `updated_at`). Scope outbox assertions to tenants A and B, because seed tenants exist too.

- **Backfill:** insert an entry with an old `updated_at`, `alter table public.kb_document drop column confirmed_at cascade`, then execute this migration's own statements from `supabase_migrations.schema_migrations` (find the version by its `name`; `unnest(statements) with ordinality`, up to the one that contains `alter column confirmed_at set not null`). Assert `confirmed_at = updated_at`, `updated_at` unchanged and the column not null. Put this in its own savepoint and roll back to it (keep the assertions' pgTAP counters valid), or in its own file `supabase/tests/kb_review_backfill.test.sql` if simpler.
- **Still true** as staff A through `confirm_kb_entry`: returns the property id; `confirmed_at = now()`; `updated_at`, `content_hash`, `embedded_hash` and `embedding` unchanged; the entry does not appear in `stale_kb_documents` when it was not stale before.
- **Client time ignored:** owner A updating `confirmed_at` to 2100 directly stores `now()`.
- **An edit** as staff A sets both `updated_at` and `confirmed_at` to `now()`; so does a save with unchanged values; so does a request naming `title` (changed) and `confirmed_at`.
- **Not a confirmation:** an embedding save by the tenant token changes neither column; deleting the source question leaves `confirmed_at` unchanged.
- **Isolation:** owner B, a guest and a stranger get null from `confirm_kb_entry` for an entry of A and the row is unchanged; the conversation token too; the tenant token of A gets 42501; anon cannot execute it.
- **Rule:** due at exactly 6 months, not due 1 second earlier; the computed field agrees with the helper.
- **Job:** nothing for a tenant with nothing due; one row however often it runs in a month (first and last day); a new row in the next month; the exact key, kind and payload; the month is the UTC month under another session time zone (`set local timezone = 'Pacific/Auckland'`, near a month boundary); tenant B's old entries give tenant A no row.
- **Context reader:** members' emails of A only; `due_count` 12 with 10 entries listed, oldest confirmation first, with property names; 0 and `[]` when nothing is due; no row for an unknown tenant.
- **Grants:** `anon` and `authenticated` cannot execute the queue functions or the reader; the service role can.

Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`.

### 3. Web data functions and action

- `apps/web/src/lib/kb-review.ts`:
  - `lastConfirmedText(iso)`: `Last confirmed 14 March 2026` (`en-GB`, day numeric, month long, year numeric, UTC).
  - `reviewCountText(count)`: `1 entry to review`, `3 entries to review`, null for 0.
- `apps/web/src/lib/host-content.ts`:
  - `confirmed_at` in `KbRow`, `KbSummary` and `KB_COLUMNS`; `kb_review_due: boolean` in `KbSummary`.
  - `loadPropertyForEdit`: select `confirmed_at, kb_review_due`, order by `kb_review_due` descending, then `title`.
  - `loadKbEntries(supabase)` for the new page: `id, title, property_unit_id, confirmed_at, kb_review_due, property(name), property_unit(name)`, same order, no tenant filter (RLS decides). Never select the body.
  - `confirmKbEntry(supabase, kbId)`: calls the RPC and returns `confirmed` with the property id, `not_found` on null, or `error`.
- `apps/web/src/lib/routes.ts`: `kbListPath = "/dashboard/kb"`.
- `apps/web/src/app/dashboard/kb/actions.ts`: `confirmKbAction(kbId): Promise<void>`, shaped like `deleteKbAction`: `isUuid`, the RPC, `failOnDbError` on error, `notFound()` when not found, then `revalidatePath` for `kbListPath`, `kbPath(kbId)` and the property. It never calls `notifyKbChanged`. `updateKbAction` and `deleteKbAction` also revalidate `kbListPath`.
- Unit tests: `kb-review.unit.test.ts` (date near midnight UTC, singular, plural, zero); `actions.unit.test.ts` (calls `rpc:confirm_kb_entry` with the id, sends no `kb/changed`, 404 for a bad id and for null, no RPC for a bad id).

### 4. Shared entry list and pages

- `apps/web/src/app/dashboard/kb-entry-list.tsx`, a server-compatible component (no `"use client"`, no hooks). Props per entry: id, title, place text, `confirmedAt`, `reviewDue`, optional warning, `canDelete`.
  - Above the list, `reviewCountText` when at least one entry is due.
  - Each row keeps today's title link, place text, warning callout and Delete form.
  - A due row adds an amber Radix `Badge` "To review" and the "Last confirmed ..." text.
  - Every row gets an **Edit** link button to `kbPath(id)`. A due row also gets **Still true** next to it, a `<form action={confirmKbAction.bind(null, id)}>` with a submit button. Give both an `aria-label` that starts with the visible text and adds the title (`Still true: Parking`), because the buttons repeat.
- `properties/[propertyId]/page.tsx`: replace the inline list with the component. Heading, description, empty text, warnings, Add entry and Delete (owner only) stay as they are.
- `dashboard/kb/page.tsx`: redirects as in the inbox page, `PageHeader title="Knowledge base"`, a link back to the dashboard, the component with place `<property name>, <unit name or "Whole property">`, no Delete, "No entries yet." when empty.
- `dashboard/kb/[kbId]/page.tsx`: show `lastConfirmedText(entry.confirmed_at)` under the title (`PageHeader` `description`).
- `dashboard/page.tsx`: a "Knowledge base" link to `kbListPath` beside the "Your listings" heading, wrapping on a phone.
- Tests:
  - `kb-entry-list.dom.test.tsx` (mock `@/app/dashboard/kb/actions`): badge and date only on due entries; "3 entries to review", "1 entry to review", no count at 0; clicking Still true calls `confirmKbAction` with that entry's id; no Still true on an entry not due; Edit points to the entry.
  - `properties/[propertyId]/page.unit.test.ts`: add the new fields and `confirmKbAction` to the mocks; assert the count for a due entry; every existing assertion stays.
  - `kb/page.unit.test.ts`: login redirect, redirect without a membership, entries with property and unit names, the empty text.

### 5. Integration test

Extend `apps/web/tests/integration/host-content.integration.test.ts` on its own tenant:

- a new entry has `kb_review_due` false through PostgREST (proves the computed field and the order clause work on the real API);
- `confirmKbEntry` moves `confirmed_at` and leaves `updated_at` byte for byte the same, so an edit form loaded before the confirmation still saves;
- another host's `confirmKbEntry` is `not_found`;
- with the test service client, set `confirmed_at` 7 months back on one entry: `loadPropertyForEdit` and `loadKbEntries` return it first with `kb_review_due` true. If `fixture-tenant.ts` rules forbid this use of the service client, leave the case to pgTAP and do not widen the rule.

### 6. Email job and email

- `src/outbox/kb-review-email.ts`: copy the structure of `waiting-questions-reminder.ts`. Function id `kb-review-email`, cron `0 8 * * *` (UTC), step `queue-emails`, RPC `queue_kb_review_emails`, result `{ queued }`. Register it in `src/app/api/inngest/route.ts`.
- `emails.ts`: `HostKbReviewContext { recipients, dueCount, entries: { title, propertyName }[] }` and `hostKbReviewEmail(ctx, webAppUrl)`:
  - subject `1 knowledge base entry to review` or `<n> knowledge base entries to review`;
  - an intro line that says nobody has confirmed these entries for 6 months, then one line `<title>, <property>` per entry, then the link `<WEB_APP_URL>/dashboard/kb` ("Review your knowledge base");
  - HTML through `htmlPage`, which must escape every value. Never the body: it can hold door codes.
  - The "6 months" in the text is copy, not the rule. Prefer wording without the number ("for a while") so the rule stays in one place.
- `outbox-db.ts`: `host_kb_review` in `OutboxKind`; `kbReviewEmailContext(tenantId)`.
- `process-outbox.ts`: `kbReviewContext` in `OutboxDeps`; `planHostKbReview`: fail without `tenant_id`; skip `tenant_gone`, then `nothing_to_review` (`dueCount === 0`), then `no_recipients`. Wire it in `outbox-worker.ts`.
- Unit tests, next to the `host_questions_waiting` ones: the job (count, database error); the email (singular, plural, 12 due with 10 listed, link, escaping); the plan (sent, the three skips, missing `tenant_id`); the context reader (mapping, no row, error).

### 7. Documentation

- `apps/web/app_docs/host-content-edits.md`: this spec in the list; a section on the two columns (what sets each), the 6 month rule and where it lives, Still true, the sort, `/dashboard/kb`; the new tests.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: the kind's table row, a short section (job, key, email, "due after this month's email goes in next month's"), the skip reasons, the tests. Add `host_kb_review` to the resend exception: its list can change between two attempts.
- `supabase/app_docs/guest-conversation-agent-rls.md`: `confirmed_at` in the columns, grants and write guard sections.
- `docs/design/multi-tenant.md`: `confirmed_at` in the `kb_document` row of D2; one line on the monthly email in D6.
- `docs/conditional-docs.md`: conditions under the existing entries of those docs (changing `confirmed_at`, `kb_review_due`, `confirm_kb_entry` or `/dashboard/kb`; changing `host_kb_review`, `queue_kb_review_emails` or the `kb-review-email` job).

### 8. Browser coverage

None. The profile has no E2E suite and no browser review yet. The DOM test covers the badge, the count and the button, and the integration test covers the real API. The reviewer works from the diff, this plan and the test output.

### 9. Validate

Run every command under `Validation Commands`.

## Testing Strategy

### Unit Tests

Date and count texts, the confirm action, the new page, the job, the email text, the send plan and the context reader (steps 3, 4 and 6).

### Test Coverage

Each fails without this feature.

| test                                                       | layer              | what it catches                                                                                                                           |
| ---------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/tests/kb_review.test.sql`                        | pgTAP              | a wrong backfill; Still true moving `updated_at` or the hash; an edit that does not confirm; cross-tenant confirms; two emails in a month |
| `kb-entry-list.dom.test.tsx`                               | Vitest jsdom       | a missing badge, a wrong count, a button that confirms the wrong entry                                                                    |
| `kb/actions.unit.test.ts`                                  | Vitest unit        | a confirmation that triggers re-embedding                                                                                                 |
| `kb-review.unit.test.ts`, page unit tests                  | Vitest unit        | the date format, singular and plural, redirects, the property page losing a warning or Delete                                             |
| `host-content.integration.test.ts`                         | Vitest integration | the computed field failing through PostgREST; a confirmation that makes an open edit form conflict                                        |
| `kb-review-email`, `emails`, `process-outbox`, `outbox-db` | Vitest unit        | the subject, the 10 entry cap, unescaped HTML, an email sent when nothing is due any more                                                 |

### Edge Cases

- Exactly 6 months, and one second less.
- A Save without changes confirms.
- An entry confirmed between the job and the send: the row is `skipped`.
- More than 10 entries due.
- The last day of a UTC month, with a session in another time zone.
- Still true while a teammate has the edit form open: their save still works.
- Still true on a deleted entry: 404.
- An FAQ whose source question is deleted keeps its `confirmed_at`.

## Acceptance Criteria

- `kb_document.confirmed_at` is `not null`, defaults to `now()`, and existing rows got their `updated_at`.
- Still true changes `confirmed_at` only and sends no `kb/changed` event; an edit sets both columns; an embedding save sets neither.
- A user of another tenant, a guest, anon and the agent cannot confirm an entry.
- The 6 month interval appears once, in `private.kb_review_due`, and the pages and the job both use it.
- `/dashboard/kb` and the property page show due entries first, with the badge, the date, Still true next to Edit, and the count at the top. The edit page shows "Last confirmed ...".
- However often the job runs, a tenant gets at most one `host_kb_review` row per UTC month, with only `tenant_id` in the payload.
- The email lists up to 10 entries due at send time, oldest confirmation first; a row with nothing due is `skipped`.
- No applied migration is edited, the assistant's prompt, search and replies are unchanged, and every validation command passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of both apps
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule
- `yarn prettier --check .` - format
- `yarn knip` - no unused export or file
- `yarn check:em-dash` - no em-dash in tracked files (stage new files first)
- `yarn supabase start` - local database, reused when running
- `yarn supabase db reset` - applies the new migration from scratch (local only)
- `yarn supabase test db` - pgTAP
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, DOM and integration tests
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build

## Notes

- No new dependency.
- On the first deploy, existing entries older than 6 months become due at once, because the backfill uses `updated_at`. The first job run then queues one email for each such tenant.
- Deploy the migration before the apps: the pages select `confirmed_at` and `kb_review_due`.
- The page lists at most 1000 entries (`max_rows`). Due entries sort first, so they are the last to be cut.
- A person who belongs to several tenants sees all their entries on `/dashboard/kb`, while each email covers one tenant, so the two counts can differ.
- Out of scope: hedged answers on old entries, a setting for the interval, unsubscribe.
