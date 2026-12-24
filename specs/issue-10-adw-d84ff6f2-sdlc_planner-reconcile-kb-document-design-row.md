# Chore: Reconcile the D2 `kb_document` row in the design doc with the migration

## Metadata

issue_number: `10`
adw_id: `d84ff6f2`
issue_json: `{"number":10,"title":"tech debt: After this branch, the D2 kb_document row in docs/design/multi-tenant.md (line 255) lists both `sour","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/9 (run `97c60f3d`), which merged with this finding recorded as `tech_debt` rather than `blocker`. ... Suggested resolution: In docs/design/multi-tenant.md, edit the D2 `kb_document` row. Remove `source` (tenant, answered_question) if `kind` plus `source_unanswered_question_id` replace it, which is what supabase/migrations/20261210205600_guest_conversation_schema.sql implements. If a separate `source` column is still wanted, record that and the milestone that adds it in the row. Also consider adding `created_at` to the row, since the table has one. Run `yarn prettier --check .` after editing the table. Original issue: #2"}`

## Chore Description

The D2 tables list in `docs/design/multi-tenant.md` (line 255) describes `kb_document` with three
overlapping columns: `source` (tenant, answered_question), `kind` (entry, faq) and
`source_unanswered_question_id`. The applied migration
`supabase/migrations/20261210205600_guest_conversation_schema.sql` (lines 145 to 169) creates only
`kind` (`entry` default, or `faq`) and `source_unanswered_question_id` (nullable, UNIQUE, foreign key
in M2); there is no `source` column. It also creates `created_at`, which the row omits.

Decision: `source` is dropped, not deferred. `kind` plus `source_unanswered_question_id` carry
everything `source` did: a host-written entry is `kind = 'entry'` with a null
`source_unanswered_question_id` (old `source = tenant`); an FAQ saved from an answered question is
`kind = 'faq'` with `source_unanswered_question_id` set (old `source = answered_question`). D9's
"Tenant answers" transaction in the same doc (around line 623) already inserts
`kind = 'faq', ..., source_unanswered_question_id` and never mentions `source`, so the doc's own
flow agrees. Keeping a third column would duplicate state that can drift. No milestone adds it.

The fix is documentation only: edit the one table row so the design doc matches the schema
every later issue builds from. No migration, code or test changes.

## Relevant Files

Use these files to resolve the chore:

- `docs/design/multi-tenant.md` - the file to edit. Line 255 is the D2 `kb_document` row; the
  D9 "Tenant answers" block (around lines 616 to 625) is the cross-check that `kind = 'faq'` plus
  `source_unanswered_question_id` is the designed shape. The UNIQUE table (line 286) already lists
  `kb_document.source_unanswered_question_id` and stays as is.
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - source of truth for the
  real columns (lines 145 to 169): `id`, `tenant_id`, `property_id`, `property_unit_id`, `kind`,
  `title`, `body`, `embedding`, `content_hash`, `embedded_hash`, `source_unanswered_question_id`,
  `created_at`, `updated_at`. Read only; never edit an applied migration.
- `supabase/app_docs/guest-conversation-agent-rls.md` - feature doc for this table (lines 88 to 96).
  It already describes `kind` and `source_unanswered_question_id` without `source`; read to confirm
  no change is needed there.
- `docs/conditional-docs.md` - documentation index. `docs/design/multi-tenant.md` is already
  indexed under `docs/design`; no new doc is added, so no entry changes.
- `AGENTS.md`, `.adw/project.md` - conventions: no em-dashes, Conventional Commits with no scope for
  `docs/`, lefthook must pass.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the schema

- Re-read `supabase/migrations/20261210205600_guest_conversation_schema.sql` lines 145 to 169 and
  confirm there is no `source` column, and that `kind`, `source_unanswered_question_id` and
  `created_at` exist. Run `grep -rn "source (tenant\|answered_question)" docs supabase/app_docs`
  to confirm line 255 is the only place `source` (tenant, answered_question) appears (the
  `legacy-migrations/` folder is out of scope).

### 2. Edit the D2 `kb_document` row in `docs/design/multi-tenant.md`

- Replace the key-columns cell of the `kb_document` row (line 255) with, in the migration's order:
  `` `id`, `tenant_id`, `property_id`, `property_unit_id` (empty = whole property), `kind` (entry, faq), `title`, `body` (length limit in the UI), `embedding`, `content_hash`, `embedded_hash`, `source_unanswered_question_id` (set on FAQs saved from an answered question; UNIQUE, foreign key in M2), `created_at`, `updated_at` ``
- That removes `source` (tenant, answered_question), moves `kind` next to the scope columns as in
  the migration, adds `created_at`, and states in the row itself how `kind` plus
  `source_unanswered_question_id` replace the old `source` values.
- Do not touch any other row, the UNIQUE table or the D9 section. Use plain hyphens or commas, no
  em-dashes.

### 3. Re-align the table

- Run `yarn prettier --write docs/design/multi-tenant.md` so the markdown table padding is
  re-aligned (the row length changes). Then `git diff docs/design/multi-tenant.md` and check that
  only the D2 tables block changed (whitespace in other rows of that table is acceptable only if
  prettier changed the column width; the `property_unit` row is the longest, so widths should stay
  the same).

### 4. Run the validation commands

- Run every command in `Validation Commands` below and confirm each exits 0.

## Test Coverage

No test needed: this is a documentation-only change to one row of a design table. No schema,
policy, function or application code changes, so no pgTAP or Vitest test could fail without it.
The existing `supabase/tests/kb_document.test.sql` already covers the real table. No UI changes, so
no E2E spec or screenshots either.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `grep -n "source\` (tenant" docs/design/multi-tenant.md`- must print nothing: the stale`source` column is gone.
- `grep -n "kb_document\` " docs/design/multi-tenant.md`- shows the edited row with`kind`, `source_unanswered_question_id`, `created_at`and`updated_at`.
- `yarn prettier --check .` - the edited markdown table is formatted (the issue asks for this explicitly; lefthook runs it on commit).
- `yarn turbo run typecheck` - repo-root/docs-only change, so unfiltered per the profile; confirms no regression.
- `yarn turbo run lint` - unfiltered, same reason.
- `yarn knip` - dead-code check run by lefthook on commit.
- `yarn turbo run test` - unfiltered unit tests, run by lefthook on push.
- `yarn turbo run build` - unfiltered build for a docs-only change.
- `yarn supabase start` - required because `supabase/tests/` exists; reuses a running local instance.
- `yarn supabase db reset` - local only; rebuilds the local database from the unchanged migrations.
- `yarn supabase test db` - pgTAP suite still passes (sanity check; the schema is unchanged).

## Notes

- Decision recorded for reviewers: `source` is dropped for good. `kind = 'entry'` with a null
  `source_unanswered_question_id` is a host-written entry; `kind = 'faq'` with it set is an answer
  saved from the inbox (D9). If a future milestone needs another origin (for example an import),
  it extends `kind` with a new migration and updates this row.
- Commit message (no scope, `docs/` change): `docs: drop stale source column from kb_document design row`.
- Never edit `supabase/migrations/20261210205600_guest_conversation_schema.sql`; it is applied.
- Only local Supabase commands from the profile; never `--linked`, `link` or `db push`.
