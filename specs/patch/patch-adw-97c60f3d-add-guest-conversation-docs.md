# Patch: Add Step 13 documentation for guest, conversation, message and kb tables

## Metadata

adw_id: `97c60f3d`
review_change_request: `Issue #1: Spec Step 13 (Documentation) is missing from the diff. supabase/app_docs/guest-conversation-agent-rls.md does not exist, docs/conditional-docs.md has no entry for it, tenant-core-schema.md's 'Adding a new tenant table' checklist lacks the agent-policy step, the immutability-trigger catalog note and the link, and docs/design/multi-tenant.md D2 rows and D4 option-1 note were not synced. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-2-adw-97c60f3d-sdlc_planner-guest-conversation-tables-rls.md`
**Issue:** The branch contains the migrations and pgTAP tests but none of Step 13's documentation,
so the acceptance criterion "`supabase/app_docs/guest-conversation-agent-rls.md` exists and is
indexed in `docs/conditional-docs.md`" fails.
**Solution:** Bring in `origin/develop` (it gained `6e35b16`, which edits
`docs/design/multi-tenant.md` in lines this patch does not touch) by merging the base branch, then
write the new app doc, index it, extend the part 1 checklist and sync D2 and D4. Documentation
only; no migration, test or code change.

## Files to Modify

- `supabase/app_docs/guest-conversation-agent-rls.md` (new)
- `supabase/app_docs/tenant-core-schema.md`
- `docs/conditional-docs.md`
- `docs/design/multi-tenant.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Bring the base branch in

- `git fetch origin develop && git merge --no-edit origin/develop` (merging the base branch is the
  allowed form; never rebase or reset). `6e35b16` only touches the "whole property" bullets and the
  M4 build-plan row, so the merge is clean and the D2/D4 edits below apply on top of it.

### Step 2: Create `supabase/app_docs/guest-conversation-agent-rls.md`

Same layout as `tenant-core-schema.md` (H1, short intro, `##` sections, a "Running the tests"
section last). Take every fact from the two migrations
(`supabase/migrations/20261210205600_guest_conversation_schema.sql`,
`supabase/migrations/20261210205602_guest_conversation_rls.sql`), the spec's Phase 2 and the test
files; never describe something the SQL does not do. Sections:

- `## Overview`: milestone M0.2 part 2, D2/D3/D4 of `docs/design/multi-tenant.md`; the two
  migration files and what each holds; the `property_unit (tenant_id, property_id, id)` UNIQUE
  added as a foreign key target; link back to `tenant-core-schema.md`.
- `## Tables`: `guest`, `guest_memory`, `conversation`, `message`, `kb_document`, one short
  paragraph or table each: columns, checks, every UNIQUE and what it prevents
  (`guest.user_id`; `conversation (guest_id, property_id)`; `message (conversation_id,
client_message_id)` per conversation with nulls distinct; partial `message (reply_to_message_id)
where role = 'assistant'`; `kb_document.source_unanswered_question_id`, foreign key arrives in M2;
  `guest_memory` primary key (`tenant_id`, `guest_id`)), the `message_guest_has_client_message_id`
  check, the composite foreign keys (unit must belong to the same tenant and property, a reply stays
  inside its conversation), the `<table>_tenant_id_immutable` triggers, `guest` having no `tenant_id`.
- `## Agent token`: claims `role = authenticated`, top-level `tenant_id`, no `sub`;
  `private.agent_tenant_id()` returns the claim only when `sub` is null, so a user token can never
  act as an agent; why `authenticated` (policies are `to authenticated`, no new Postgres role);
  minting it (signing, expiry, how the Inngest run gets it) is M1 work and must follow the current
  Supabase signing-key docs; a custom access token hook must never add a top-level `tenant_id`
  to user tokens.
- `## Policy shape`: the shapes (member, owner, agent, own guest, own conversation) and the
  Phase 2 policy table copied from the spec, re-checked against the RLS migration.
- `## Column privileges`: `guest` update (name) only; `conversation` update (status) only;
  `guest_memory` update (preferences_summary) only; `message` no update or delete for `anon` and
  `authenticated` (append-only); `kb_document` table-wide update kept; why for each (RLS limits
  rows, not columns; no re-pointing a row to another guest or property).
- `## Why guest messages cannot carry turn_messages`: stored turn messages are replayed to the
  model as tool calls and results, so a guest could forge a tool result (a fake price);
  `reply_to_message_id` is reserved for assistant and host replies.
- `## Recursion and the private helpers`: `guest` member/agent policies read `conversation`; if
  `conversation` policies read `guest` under RLS Postgres raises `42P17`, hence the
  `security definer` `private.current_guest_ids()`; both helpers use `set search_path = ''`,
  `revoke all from public`, `grant execute to authenticated`.
- `## Deliberately left out`: the Notes list of the spec (guest `read_at` update in M2, Realtime
  in M1, vector index and public listing view in M1, `memory_fold`, agent write to `kb_document`
  embeddings).
- `## Tests`: fixture UUIDs the extended `tests.seed_two_tenants()` creates (copy them from
  `supabase/tests/00000-test-helpers.sql`), the new helpers `tests.authenticate_as_agent(p_tenant_id)`
  and `tests.tables_with_rows_of_tenant(p_tenant_id)`, one line per new test file
  (`guest`, `guest_memory`, `conversation`, `message`, `kb_document`, `agent_token`) and the
  `rls_enabled.test.sql` extension (catalog check for the immutability trigger).
- `## Running the tests`: the same three local commands as `tenant-core-schema.md`
  (`yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`), local 5453x only.
- No em-dashes.

### Step 3: Extend `supabase/app_docs/tenant-core-schema.md`

- In `## Adding a new tenant table`, insert after step 5 a new step: agent policies,
  `tenant_id = (select private.agent_tenant_id())`, `to authenticated`, only the commands the
  agent run needs (see `guest-conversation-agent-rls.md`); renumber the following steps.
- Extend the paragraph after the list: `rls_enabled.test.sql` now also fails for any `public`
  table with a `tenant_id` column that lacks a `<table>_tenant_id_immutable` trigger, and
  `agent_token.test.sql` checks every `public` table from the catalog for cross-tenant agent reads.
- Add a link to `guest-conversation-agent-rls.md` for guest and agent policies.

### Step 4: Index the doc in `docs/conditional-docs.md`

Append at the end of the `## supabase` section (after the `tenant-core-schema.md` entry), same
format:

```md
- `supabase/app_docs/guest-conversation-agent-rls.md`
  - Conditions:
    - When adding or changing a policy for guests or agent runs, or a table guests or the agent touch
    - When minting or using the agent token or writing `tests.authenticate_as_agent` tests
    - When inserting messages, conversations or knowledge base entries (idempotency UNIQUEs, append-only messages)
```

### Step 5: Sync `docs/design/multi-tenant.md` D2 and D4

- D2 table: `kb_document` row gains `kind` (entry, faq) and `source_unanswered_question_id`
  (UNIQUE, foreign key in M2); `conversation` status becomes (open, waiting_for_host, human,
  closed); `message` row gains `read_at`.
- D2 UNIQUE table: change `message.client_message_id` to `message (conversation_id,
client_message_id)` (a retried send creating two guest messages); add
  `conversation (guest_id, property_id)` (more than one thread per guest per property);
  add `kb_document.source_unanswered_question_id` (one knowledge base entry per answered question).
- D4: after the option list, add that option 1 is implemented in M0.2 (`role = authenticated`,
  top-level `tenant_id`, no `sub`, `private.agent_tenant_id()`; minting is M1), pointing to
  `supabase/app_docs/guest-conversation-agent-rls.md`.
- Only these rows and the D4 note; leave `6e35b16`'s text untouched. No em-dashes.
- Run `yarn prettier --write` on the four files so tables realign.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `test -f supabase/app_docs/guest-conversation-agent-rls.md && grep -n "guest-conversation-agent-rls.md" docs/conditional-docs.md supabase/app_docs/tenant-core-schema.md docs/design/multi-tenant.md`
- `! LC_ALL=C grep -n $'\xe2\x80\x94' supabase/app_docs/guest-conversation-agent-rls.md supabase/app_docs/tenant-core-schema.md docs/conditional-docs.md docs/design/multi-tenant.md` (no em-dashes)
- `yarn prettier --check .`
- `yarn turbo run typecheck && yarn turbo run lint && yarn knip && yarn turbo run test && yarn turbo run build` (unfiltered: docs and `supabase/` only)
- `yarn supabase start && yarn supabase db reset && yarn supabase test db` (local 5453x only; `supabase/tests/` exists, and the merge must not break any pgTAP file)

## Patch Scope

**Lines of code to change:** about 200 lines of Markdown (new doc about 170, edits about 30)
**Risk level:** low
**Testing required:** prettier and em-dash checks on the docs; the profile's full suite plus the
local pgTAP run to confirm the merge of `origin/develop` changed nothing else.
