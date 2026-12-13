# Patch: Update the guest RLS feature doc and docs index for message_turn

## Metadata

adw_id: `c78ba7ef`
review_change_request: `Issue #1: Spec step 5 (Update documentation) is only partly done. supabase/app_docs/guest-conversation-agent-rls.md and docs/conditional-docs.md were not updated; the feature doc still describes message.turn_messages and misses message_turn, the unit-delete SET NULL rule, content limits, the assistant reply rule, unit types, the narrower guest insert and the narrower agent guest_memory policies. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-11-adw-c78ba7ef-sdlc_planner-close-guest-side-rls-holes.md`
**Issue:** Migration `supabase/migrations/20261213154207_close_guest_side_holes.sql` moved agent
turn data to `public.message_turn`, dropped `message.turn_messages`, narrowed the guest message
insert and the agent `guest_memory` policies, changed the conversation unit foreign key to
`on delete set null (property_unit_id)` and added content, assistant-reply and unit-type CHECKs.
`supabase/app_docs/guest-conversation-agent-rls.md` still describes the old schema (line 50
`turn_messages` on `message`, line 115 policy row, section at line 139, Tests at line 204) and
`docs/conditional-docs.md` lacks the `message_turn` condition.
**Solution:** Docs-only edit of those two files, exactly as spec step 5 lists, then
`yarn prettier --write .`. No SQL, test or code change.

## Files to Modify

- `supabase/app_docs/guest-conversation-agent-rls.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Header, migrations list and Tables in the feature doc

- Specifications list: add `specs/issue-11-adw-c78ba7ef-sdlc_planner-close-guest-side-rls-holes.md`
  and this patch file. Overview: one sentence that M0.2b (issue #11) closes the guest-side holes
  from the M0.2 review.
- Migrations list: add `supabase/migrations/20261213154207_close_guest_side_holes.sql`: moves
  agent turn data to `message_turn`, narrows the guest message insert and the agent memory
  policies, adds the content, assistant-reply and unit-type CHECKs and the unit-delete SET NULL.
- `conversation` bullet: the (`tenant_id`, `property`) key still cascades, but the unit key
  `conversation_property_unit_fkey` is now `on delete set null (property_unit_id)` (column list
  matters: a plain SET NULL would also null `tenant_id` and `property_id`); deleting a unit keeps
  the conversation and its messages with `property_unit_id` null. `kb_document` keeps its cascade
  (adjust the "same two composite foreign keys" sentence in the `kb_document` bullet).
- `message` bullet: remove `turn_messages` from the column list. Add sub-bullets:
  `message_content_length` (`content` 1 to 4000 characters for `guest`, 1 to 20000 for other
  roles); `message_assistant_has_reply_to` (an `assistant` row must carry `reply_to_message_id`,
  so the partial one-reply UNIQUE always applies, since it treats nulls as distinct).
- New `message_turn` bullet: the model tool calls and results of one assistant message, replayed
  into the next model call, which can hold a door code read from `kb_document`. Columns
  `message_id` (primary key), `tenant_id`, `conversation_id`, `turn_messages jsonb not null`,
  `created_at`. Composite foreign key (`tenant_id`, `conversation_id`, `message_id`) to
  `message (tenant_id, conversation_id, id)` (cascade). Index (`tenant_id`, `conversation_id`).
  Append-only. Existing `turn_messages` rows were copied over before the column was dropped.
- New short note on `property_unit` (part 1 table): `property_unit_type_check` limits `type` to
  `room`, `apartment`, `studio`, `house`.
- Immutability trigger sentence: add `message_turn` to the list (`message_turn_tenant_id_immutable`).

### Step 2: Policy shape, Column privileges and the renamed section

- Policy table: `guest_memory` agent cell becomes "select; insert, update only for a guest with a
  conversation in its tenant". `message` guest cell becomes "select own conversations; insert
  `role = 'guest'`, own conversation not `closed`, `reply_to_message_id` null, `read_at` null,
  `created_at = now()`". Add a `message_turn` row: members select; owners only -; guest none;
  agent select, insert for an `assistant` message of its tenant.
- Bullets under the table: guests never read `message_turn`; `created_at = now()` is safe
  because the default and the policy both use the transaction start time (no backdating, no
  message arriving already read); a guest cannot post into a `closed` conversation; the agent
  memory policies check `conversation` (no recursion, conversation policies never read
  `guest_memory`).
- Column privileges: add `message_turn`: no update and no delete for `anon` and `authenticated`.
  Add a paragraph on why a separate table: guests, members and the agent token all connect as
  the role `authenticated`, so `revoke select (turn_messages) ... from authenticated` would hide
  the column from members and the agent too; RLS limits rows, not columns, so only a separate
  table with member and agent policies and no guest policy gives "guests nothing, members and
  agent all".
- Rename "Why guest messages cannot carry turn_messages" to "Why guests neither read nor write
  message_turn" and rewrite: stored turn data is replayed as tool calls and results; a guest who
  wrote it could forge a tool result (a fake price, a fake availability), and one who read it
  could see a door code. `message_turn` has no guest policy and its insert requires an
  `assistant` message of the agent's tenant. Keep the sentence that the guest insert requires
  `reply_to_message_id is null`.

### Step 3: Tests section of the feature doc

- Fixture: `tests.seed_two_tenants()` also creates one `message_turn` per assistant reply
  (`...0005-0000000000aa` tenant A, `...0005-0000000000bb` tenant B).
- New file `message_turn.test.sql`: guests read nothing, members and the agent read only their
  tenant's turn data, only the agent writes it and only for an assistant message, no update or
  delete, tenant isolation.
- Extend existing entries: `message.test.sql` (`turn_messages` column gone; backdated and pre-read
  guest inserts refused, a normal guest insert stored with `now()` and null `read_at`; content
  limits per role; assistant row without `reply_to_message_id` refused; guest insert into a
  `closed` conversation refused); `conversation.test.sql` (unit delete keeps the conversation and
  messages with `property_unit_id` null); `kb_document.test.sql` (unit delete still removes its
  entries); `property_unit.test.sql` (`type = 'castle'` refused, new line); `guest_memory.test.sql`
  (agent cannot insert or update memory for a guest with no conversation in its tenant);
  `rls_enabled.test.sql` and `agent_token.test.sql` cover `message_turn`.

### Step 4: Docs index and formatting

- `docs/conditional-docs.md`: append to the `supabase/app_docs/guest-conversation-agent-rls.md`
  conditions: `- When reading or writing \`message_turn\` (agent turn data)`.
- Run `yarn prettier --write .` (the policy table is padded). Use no em-dashes.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `grep -nP "\x{2014}" supabase/app_docs/guest-conversation-agent-rls.md docs/conditional-docs.md` (must print nothing)
- `grep -n "message_turn" docs/conditional-docs.md` (must print the new condition) and
  `grep -n "turn_messages" supabase/app_docs/guest-conversation-agent-rls.md` (every hit is about `message_turn`)
- `yarn knip`
- `yarn supabase start && yarn supabase db reset && yarn supabase test db` (no SQL changed; confirms the doc matches a passing schema)

## Patch Scope

**Lines of code to change:** about 60 to 90 lines of Markdown, 0 lines of code
**Risk level:** low
**Testing required:** formatting and em-dash checks; pgTAP suite rerun only as a regression guard
