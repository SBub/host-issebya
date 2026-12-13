# Bug: Close guest-side holes from the M0.2 review

## Metadata

issue_number: `11`
adw_id: `c78ba7ef`
issue_json: `{"number":11,"title":"M0.2b Close guest-side holes from the M0.2 review"}` (full body in issue #11)

## Bug Description

The M0.2 schema and RLS (`20261210205600_guest_conversation_schema.sql`,
`20261210205602_guest_conversation_rls.sql`) leave eight holes, found in the review of PR #9:

1. A guest can read `message.turn_messages` of the assistant replies in their own thread. That
   column holds the agent's tool calls and results (for example a door code read from
   `kb_document`), so it gets around "guests never read `kb_document`". Expected: guests read
   every message column except the turn data; tenant members and the agent token read it all.
2. A guest insert may set `created_at` (backdate to 2000-01-01) and `read_at` (arrive already
   read), reordering the thread and hiding it from the host's unread view. Expected: `created_at`
   comes from `now()`, `read_at` stays null.
3. Deleting a `property_unit` cascades to `conversation` and from there to `message`: guest
   history is wiped. Expected: the conversation survives with `property_unit_id` null.
   `kb_document` keeps its cascade.
4. `message.content` has no length limit (a 5 MB guest message is accepted and sent to the model
   every turn). Expected: 1 to 4000 characters for guests, 1 to 20000 for other roles.
5. An assistant row may have `reply_to_message_id` null, which the partial unique index
   `message_assistant_reply_to_message_id_key` never sees as a duplicate. Expected: every
   assistant row names the guest message it answers.
6. A guest can post into a `closed` conversation. Expected: refused.
7. `property_unit.type` is free text. Expected: one of `room`, `apartment`, `studio`, `house`.
8. The agent token can write `guest_memory` for any guest id under its tenant, including guests
   that never talked to that tenant. Expected: only for a guest with a `conversation` in the
   agent's tenant.

## Problem Statement

Close all eight holes with one new migration (no applied migration is edited) and prove each one
with a pgTAP test that fails on the current schema, while keeping every existing test, the RLS
catalog test and the tenant isolation sweep green.

## Solution Statement

One new migration `supabase/migrations/<timestamp>_close_guest_side_holes.sql`, created with
`yarn supabase migration new close_guest_side_holes`:

1. **Move turn data to its own table `public.message_turn`.** Column grants cannot do this job:
   guests, tenant members and the agent token all connect as the same Postgres role
   `authenticated`, so revoking `select (turn_messages)` from `authenticated` would also take it
   from members and the agent, which the issue forbids. RLS limits rows, not columns. A separate
   table with member and agent policies and no guest policy is the only shape that gives "guests
   nothing, members and agent everything". Shape:
   - `message_id uuid primary key`, `tenant_id uuid not null`, `conversation_id uuid not null`,
     `turn_messages jsonb not null`, `created_at timestamptz not null default now()`.
   - `constraint message_turn_message_fkey foreign key (tenant_id, conversation_id, message_id)
references public.message (tenant_id, conversation_id, id) on delete cascade` (the target
     UNIQUE `message_tenant_id_conversation_id_id_key` already exists).
   - Index `message_turn_tenant_id_conversation_id_idx on (tenant_id, conversation_id)` for
     replaying a thread.
   - Trigger `message_turn_tenant_id_immutable` (required by the catalog test).
   - RLS enabled; policies `message_turn_select_member`, `message_turn_select_agent`,
     `message_turn_insert_agent` (with check: `tenant_id = private.agent_tenant_id()` and the
     referenced message exists with `role = 'assistant'` and the same tenant, conversation and
     id). No guest policy. `revoke update, delete on public.message_turn from anon,
authenticated` (append-only, like `message`).
   - Copy existing data: `insert into public.message_turn (message_id, tenant_id,
conversation_id, turn_messages) select id, tenant_id, conversation_id, turn_messages from
public.message where turn_messages is not null`.
   - `drop policy message_insert_guest` (it references the column), then
     `alter table public.message drop column turn_messages`, then recreate the policy (item 2/6).
2. **Guest insert policy** `message_insert_guest`, recreated with, in addition to the existing
   `role = 'guest'`, `reply_to_message_id is null` and tenant/conversation match:
   `read_at is null`, `created_at = now()` (the column default is `now()`, the transaction
   timestamp, so a defaulted value always matches and any other value is refused), and the
   conversation subquery also requires `status <> 'closed'`. Only guests are narrowed; members
   and the agent keep their policies unchanged.
3. `alter table public.conversation drop constraint conversation_property_unit_fkey`, then re-add
   it as `foreign key (tenant_id, property_id, property_unit_id) references public.property_unit
(tenant_id, property_id, id) on delete set null (property_unit_id)` (Postgres 15+ column list;
   local major_version is 17). The column list matters: a plain `set null` on a composite key
   would null `tenant_id` and `property_id` too. `kb_document_property_unit_fkey` is untouched.
4. `alter table public.message add constraint message_content_length check
(char_length(content) between 1 and case when role = 'guest' then 4000 else 20000 end)`.
5. `alter table public.message add constraint message_assistant_has_reply_to check
(role <> 'assistant' or reply_to_message_id is not null)`.
6. Covered by the recreated guest insert policy (item 2 above).
7. `alter table public.property_unit add constraint property_unit_type_check check
(type in ('room', 'apartment', 'studio', 'house'))`.
8. Drop and recreate `guest_memory_insert_agent` and `guest_memory_update_agent`, adding to the
   tenant check `and exists (select 1 from public.conversation c where c.tenant_id =
guest_memory.tenant_id and c.guest_id = guest_memory.guest_id)` (in `with check`, and in
   `using` for the update). The agent reads `conversation` of its own tenant through
   `conversation_select_agent`; conversation policies never read `guest_memory`, so no recursion.

## Steps to Reproduce

All on the local database only (`yarn supabase start`, `yarn supabase db reset`), then in a
`begin; select tests.seed_two_tenants(); ... rollback;` block via `psql` on port 54532, or simply
by adding the new pgTAP assertions below before the migration and running `yarn supabase test db`:

1. `select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1'); select turn_messages
from public.message;` returns rows (guest reads turn data).
2. As guest X, insert a guest message into conversation A with `created_at = '2000-01-01'` and
   `read_at = now()`: accepted.
3. As owner A, `delete from public.property_unit where id = '...0002-00000000000a'`: conversation
   A and its messages are gone.
4. As guest X, insert a guest message with `repeat('x', 5000)`: accepted.
5. As postgres, insert an assistant row with `reply_to_message_id` null: accepted.
6. As postgres set conversation A `status = 'closed'`; as guest X insert a guest message: accepted.
7. Insert a `property_unit` with `type = 'castle'`: accepted.
8. As agent B, insert `guest_memory (tenant B, guest X)` (guest X has no conversation with
   tenant B): accepted.

## Root Cause Analysis

- Items 1 and 2: RLS filters rows, never columns, and every caller (guest, member, agent) is the
  same `authenticated` role, so a row-level guest SELECT policy exposes every column, and the
  guest INSERT policy checked only `role`, `turn_messages`, `reply_to_message_id` and ownership,
  not `created_at` or `read_at`.
- Item 3: `conversation_property_unit_fkey` was declared `on delete cascade`, copying
  `kb_document`, although a conversation belongs to the property and the unit is optional.
- Items 4, 5, 7: missing CHECK constraints. For 5, the partial UNIQUE index treats NULLs as
  distinct, so the one-reply rule silently does not apply to a null `reply_to_message_id`.
- Item 6: the guest insert policy's conversation subquery does not look at `status`.
- Item 8: `guest_memory_insert_agent` / `_update_agent` check only `tenant_id`, not that the guest
  belongs to that tenant.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md` - repo rules (yarn only, conventional commits, lefthook).
- `.adw/project.md` - Protected section: new migration only, local Supabase only, no em-dashes.
- `docs/conditional-docs.md` - points to the two docs below for this task.
- `docs/design/multi-tenant.md` - D2 table rows for `message`, `conversation` (and a new
  `message_turn` row); testing plan rule that a new table needs isolation tests.
- `supabase/app_docs/guest-conversation-agent-rls.md` - the guest and agent policies doc to update
  (items 1, 2, 3, 6; also its Tables, Column privileges, "Why guest messages cannot carry
  turn_messages" and Tests sections).
- `supabase/app_docs/tenant-core-schema.md` - conventions for tenant tables, policies and pgTAP
  tests (read only).
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - current `message`,
  `conversation`, `kb_document` definitions (read only, never edit).
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - current policies, helpers
  `private.agent_tenant_id()` and `private.current_guest_ids()` (read only, never edit).
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property_unit` definition and
  `private.prevent_tenant_id_change()` (read only).
- `supabase/tests/00000-test-helpers.sql` - fixture `tests.seed_two_tenants()`; add a
  `message_turn` row per tenant for the seeded assistant replies.
- `supabase/tests/message.test.sql` - items 1, 2, 4, 5, 6 tests; existing turn_messages
  assertions must move to `message_turn`.
- `supabase/tests/conversation.test.sql` - item 3 test.
- `supabase/tests/property_unit.test.sql` - item 7 test.
- `supabase/tests/guest_memory.test.sql` - item 8 tests.
- `supabase/tests/kb_document.test.sql` - item 3 counterpart: unit delete still cascades to its
  kb entries.
- `supabase/tests/rls_enabled.test.sql` - RLS catalog test; add `has_table` for `message_turn`.
- `supabase/tests/agent_token.test.sql` - tenant sweep `set_eq` lists gain `message_turn`.
- `.github/workflows/ci.yml` - CI runs `supabase start`, `db reset`, `test db` (read only).

### New Files

- `supabase/migrations/<timestamp>_close_guest_side_holes.sql` - the single new migration.
- `supabase/tests/message_turn.test.sql` - isolation tests for the new table.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing tests first

- `supabase/tests/message.test.sql` (update `plan(n)` to the new count):
  - Item 1: `select hasnt_column('public', 'message', 'turn_messages', ...)`. Rewrite the existing
    "guest X cannot write turn_messages" test as "guest X cannot write a message_turn row"
    (insert into `public.message_turn` for assistant message `...0005-0000000000aa` as guest X,
    `throws_ok ... '42501'`). Rewrite the existing agent insert ("agent A replies to the new guest
    message", which passes `turn_messages '[]'`) to insert the message without `turn_messages`,
    then a `lives_ok` insert into `public.message_turn` for it.
  - Item 2: as guest X, `throws_ok` 42501 for a guest insert with `created_at =
'2000-01-01 00:00:00+00'`; `throws_ok` 42501 for a guest insert with `read_at = now()`; the
    existing "guest X sends a guest message" `lives_ok` stays, followed (as postgres) by an
    `ok(created_at = now() and read_at is null)` check on that row.
  - Item 4: as postgres, `throws_ok` 23514 for a guest message of `repeat('x', 4001)`, `lives_ok`
    for `repeat('x', 4000)`; `throws_ok` 23514 for a host message of `repeat('x', 20001)`,
    `lives_ok` for `repeat('x', 20000)`; `throws_ok` 23514 for `content = ''`. Use fresh
    `client_message_id`/`reply_to_message_id` values so no UNIQUE fires first.
  - Item 5: as postgres, `throws_ok` 23514 for an assistant row with no `reply_to_message_id`;
    the existing "a second AI reply to the same guest message is refused" (23505) stays.
  - Item 6: as postgres set conversation A to `closed`, then as guest X `throws_ok` 42501 for a
    guest message into it (place this after the other guest writes, or restore the status).
  - So each negative test keeps failing for its intended reason, add a valid
    `reply_to_message_id` (`'00000000-0000-0000-0005-00000000000a'`) to the existing assistant
    inserts that expect 42501 ("guest X cannot write an assistant message", "staff A cannot write
    an assistant message", and use `...0005-00000000000b` for "agent A cannot write into
    conversation B"), so they do not depend on whether RLS or the new CHECK is evaluated first.
- `supabase/tests/conversation.test.sql`, item 3: as owner A delete unit A
  (`...0002-00000000000a`); then as postgres `is` conversation A still exists with
  `property_unit_id` null and `tenant_id`/`property_id` unchanged, and its two seeded messages
  are still there. Place it at the end, or use a dedicated extra unit/conversation if earlier
  assertions in the file rely on unit A.
- `supabase/tests/kb_document.test.sql`, item 3 counterpart: as postgres delete unit B; `is_empty`
  kb document B (`...0006-00000000000b`), proving kb cascade is kept.
- `supabase/tests/property_unit.test.sql`, item 7: as postgres `throws_ok` 23514 for a unit with
  `type = 'castle'`; `lives_ok` for `studio` and `house` (fresh names, no `ical_export_token`).
- `supabase/tests/guest_memory.test.sql`, item 8: as agent B, `throws_ok` 42501 inserting memory
  `(tenant B, guest X)` (guest X has no conversation in tenant B). For update: as postgres insert
  `(tenant B, guest X)` memory, then as agent B `is_empty` on `update ... where tenant_id =
tenant B and guest_id = guest X returning guest_id`. The existing "agent A inserts memory for
  guest Y in tenant A" `lives_ok` (guest Y has conversation `...0004-0000000000ab` there) proves
  the allowed case.
- Run `yarn supabase db reset` and `yarn supabase test db` before writing the migration and confirm
  the new assertions fail (this is the reproduction).

### 2. Create the migration

- `yarn supabase migration new close_guest_side_holes`.
- Write it in this order, with a header comment naming issue #11 and the items, in the style of
  the existing migrations (no em-dashes):
  1. `property_unit_type_check`.
  2. Re-create `conversation_property_unit_fkey` with `on delete set null (property_unit_id)`.
  3. `message_content_length` and `message_assistant_has_reply_to` CHECKs.
  4. Create `public.message_turn` (columns, FK, index, immutability trigger, comment), copy data
     from `message.turn_messages`, enable RLS, its three policies, `revoke update, delete ...
from anon, authenticated`.
  5. `drop policy message_insert_guest on public.message`; `alter table public.message drop
column turn_messages`; recreate `message_insert_guest` with `role = 'guest'`,
     `reply_to_message_id is null`, `read_at is null`, `created_at = now()`, and
     `(tenant_id, conversation_id) in (select tenant_id, id from public.conversation where
guest_id in (select private.current_guest_ids()) and status <> 'closed')`.
  6. Drop and recreate `guest_memory_insert_agent` and `guest_memory_update_agent` with the
     conversation existence check.
- Policy shape rules from M0.1/M0.2: every policy `to authenticated`, `(select auth.uid())` and
  `(select private.agent_tenant_id())` wrapped in a subselect, UPDATE policies with both `using`
  and `with check`.

### 3. Update the fixture and the sweep tests

- `supabase/tests/00000-test-helpers.sql`: in `tests.seed_two_tenants()` insert one
  `message_turn` row per seeded assistant reply (`...0005-0000000000aa` tenant A,
  `...0005-0000000000bb` tenant B, e.g. `'[{"type":"tool_result","content":"Door code A"}]'`);
  update the header comment fixture list.
- `supabase/tests/agent_token.test.sql`: add `'message_turn'` to both agent `set_eq` arrays.
- `supabase/tests/rls_enabled.test.sql`: add `has_table('public', 'message_turn', ...)`, bump
  `plan`.

### 4. Add `supabase/tests/message_turn.test.sql`

Modelled on `message.test.sql`:

- Guest X and guest Y: `is_empty` on `select * from public.message_turn` (guest sees no turn data,
  even of their own thread); anon and the stranger: `is_empty`.
- Owner A and staff A: `results_eq` only the tenant A row; agent A: only the tenant A row, with
  `turn_messages` readable; agent B / owner B symmetrical.
- Agent A: `lives_ok` insert for a new assistant message of tenant A; `throws_ok` 42501 for a
  row pointing at a guest message (not assistant) and for tenant B; member and guest inserts
  `throws_ok` 42501; update and delete by agent `throws_ok` 42501.
- As postgres: FK refuses a row whose `(tenant_id, conversation_id, message_id)` does not match a
  message (23503); deleting the message as postgres removes its turn (cascade); tenant_id
  immutable (`42501`, `'tenant_id is immutable'`).

### 5. Update documentation

- `supabase/app_docs/guest-conversation-agent-rls.md`: Tables (add `message_turn`, `message`
  without `turn_messages`, conversation unit delete rule SET NULL, content limits, assistant
  reply rule, unit types), Policy shape (guest insert: `created_at = now()`, `read_at is null`,
  not into `closed`; agent memory only for guests with a conversation in its tenant), Column
  privileges (why a separate table: all callers share role `authenticated`), rename "Why guest
  messages cannot carry turn_messages" to cover `message_turn` (guests neither read nor write
  it), Tests section (new file and new assertions).
- `docs/design/multi-tenant.md` D2 table: `message` row drops `turn_messages`; add a
  `message_turn` row (`message_id`, `tenant_id`, `conversation_id`, `turn_messages`,
  `created_at`); `conversation` row notes `property_unit_id` (optional, set null when the unit is
  deleted). Run `yarn prettier --write .` afterwards, the table is padded.
- `docs/conditional-docs.md`: extend the `guest-conversation-agent-rls.md` conditions with "when
  reading or writing `message_turn` (agent turn data)".

### 6. Run the validation commands

- Run every command in `Validation Commands`; all must pass. No browser coverage: this change is
  confined to `supabase/`, which has no browser surface (profile: no web app until M1), and the
  profile lists E2E as none.

## Test Coverage

pgTAP (`supabase/tests/*.test.sql`), the database layer the profile names. Each assertion fails
on the current schema and passes after the migration:

- `message.test.sql`: `message.turn_messages` absent; guest backdated / pre-read inserts refused,
  normal guest insert stored with `now()` and null `read_at`; content length limits for guest and
  other roles; assistant row without `reply_to_message_id` refused (second reply still refused);
  guest message into a `closed` conversation refused.
- `message_turn.test.sql`: guests read nothing, members and agent read their tenant's turn data,
  only the agent writes it, tenant isolation.
- `conversation.test.sql`: deleting a unit keeps the conversation and messages with
  `property_unit_id` null; `kb_document.test.sql`: unit delete still removes its kb entries.
- `property_unit.test.sql`: `type = 'castle'` refused.
- `guest_memory.test.sql`: agent cannot insert or update memory for a guest with no conversation
  in its tenant; allowed for one that has.
- `rls_enabled.test.sql` and `agent_token.test.sql`: catalog and sweep cover `message_turn`.
  No Vitest test: no TypeScript changes.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local Docker database for this project only (ports 5453x), idempotent.
- `yarn supabase db reset` - applies every migration including the new one from scratch, and the
  seed; proves the migration applies cleanly (also run before step 2 to see the new tests fail).
- `yarn supabase test db` - runs every pgTAP file: the new assertions, the RLS catalog test and
  all existing isolation tests.
- `yarn turbo run typecheck` - repo-wide (a `supabase/`-only change has no filter target).
- `yarn turbo run lint` - repo-wide, unchanged code must stay clean.
- `yarn prettier --check .` - formats the edited Markdown (D2 table) and spec.
- `yarn knip` - dead-code check, unaffected but part of the commit hook.
- `yarn turbo run test` - Vitest suite, must stay green.
- `yarn turbo run build` - unfiltered build for a `supabase/`-only change.

## Notes

- Never edit `20261210205600_guest_conversation_schema.sql` or
  `20261210205602_guest_conversation_rls.sql`; everything goes in the new migration. Never run
  `supabase link`, `db push` or anything `--linked`. No em-dashes in any file.
- Why not column grants for item 1: the issue offers them, but members and the agent token use the
  same `authenticated` role as guests, so `revoke select (turn_messages) ... from authenticated`
  would break the "members and agent keep full access" requirement. Item 2 also deliberately
  uses the guest insert policy, not column grants, for the same reason (only guests are narrowed).
- `created_at = now()` in the policy is safe: the default `now()` and the policy's `now()` are both
  the transaction start time.
- The app (`apps/guest-communication-agent`) still uses the legacy `whatsapp_messages` table and
  does not touch `public.message`; no app code changes. When the agent is wired to the new schema
  it writes the assistant `message` and its `message_turn` in the same transaction (or an RPC).
- Commit scope: `db` (for example `fix(db): close guest-side rls holes from the m0.2 review`);
  docs changes in the same commit are acceptable as part of the db change, or a separate `docs:`
  commit.
- No new dependency.
