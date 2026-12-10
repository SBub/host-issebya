# Feature: M0.2 Guest, conversation, message and knowledge base tables with guest and agent RLS

## Metadata

issue_number: `2`
adw_id: `97c60f3d`
issue_json: `{"number":2,"title":"M0.2 Guest, conversation, message and knowledge base tables with guest and agent RLS"}` (body: Milestone M0 part 2 of 2; tables `guest`, `guest_memory`, `conversation`, `message`, `kb_document`; RLS for tenant members, guests and agent tokens; pgTAP isolation tests; app doc indexed in `docs/conditional-docs.md`)

## Feature Description

Milestone M0 part 2 (build plan, section 9 of `docs/design/multi-tenant.md`). Part 1 (issue #1,
plus the invariants of issue #6) created `tenant`, `tenant_member`, `property`, `property_unit`,
RLS on them and the pgTAP isolation library. This part adds the guest and conversation side of
D2 and D4:

- Five new tables: `guest`, `guest_memory`, `conversation`, `message`, `kb_document`, with every
  UNIQUE constraint the issue names (D2 UNIQUE rule) and composite foreign keys that include
  `tenant_id`, so no row can point at another tenant's row.
- Row Level Security for three kinds of caller:
  - tenant members (owners and staff), with the member shape of part 1;
  - logged-in guests (Supabase Auth email OTP), who see only their own `guest` row, conversations
    and messages, and insert only `role = 'guest'` messages into their own conversations;
  - agent runs (D4, option 1): a JWT with a top-level `tenant_id` claim and no user (`sub`),
    allowed to read and write only that tenant's rows.
- pgTAP tests extending the isolation library: guest X versus guest Y, guests never reading
  `kb_document` or `guest_memory`, an agent token for tenant A against tenant B in every table,
  anon reading nothing, every UNIQUE refusing a duplicate, and the RLS catalog test.
- A feature doc in `supabase/app_docs/` for the guest and agent policies, indexed in
  `docs/conditional-docs.md`.

## User Story

As a host business (tenant) on the platform, and as a guest chatting with that host's agent
I want conversations, messages, guest memory and the knowledge base stored so that the database
itself decides who sees which row
So that one guest never sees another guest's thread, a guest never reads the host's private
knowledge base (door codes), and an agent run for one tenant can never read or write another
tenant's data, whatever the application code does.

## Problem Statement

M1 (walking skeleton) needs a guest chat and an agent that replies (D3). Neither can be built
until the tables exist and their isolation holds. The riskiest parts of the design are exactly
here: guest-to-guest leaks, guests reading `kb_document`, the agent using the service role (which
skips RLS), and duplicate messages or duplicate AI replies after a retry. The build plan puts
them first so that isolation and idempotency are proven before any feature exists.

## Solution Statement

Two new migrations, following the split of part 1 (schema, then RLS):

1. **Schema migration**: the five tables, their CHECKs, UNIQUEs (including the partial unique
   index on `message (reply_to_message_id) where role = 'assistant'`), composite foreign keys,
   covering indexes, `updated_at` triggers and the `<table>_tenant_id_immutable` triggers from
   issue #6. One extra UNIQUE on the existing `property_unit (tenant_id, property_id, id)` so a
   conversation or knowledge base entry can never name a unit of a different property.
2. **RLS migration**: RLS on all five tables, three `private` helpers
   (`private.current_guest_ids()`, `private.agent_tenant_id()`, plus the existing
   `private.member_tenant_ids()` where recursion would otherwise happen), member, guest and agent
   policies, agent read policies on `tenant`, `property`, `property_unit`, and column-level
   UPDATE grants where a row-level UPDATE policy alone would let a caller re-point a row
   (for example a member changing `conversation.guest_id`).

The agent identity is a JWT with `role = authenticated`, a top-level `tenant_id` claim and no
`sub`. `private.agent_tenant_id()` returns that claim only when `sub` is absent, so a normal user
token can never act as an agent even if a claim named `tenant_id` were ever added to it. A test
helper `tests.authenticate_as_agent(tenant_id)` sets exactly such claims.

Tests extend `supabase/tests/00000-test-helpers.sql` (fixture plus helpers) and add one test file
per new table, one agent-token file, and new assertions in `rls_enabled.test.sql`.

## Relevant Files

Use these files to implement the feature:

- `README.md` - repository overview (design phase, layout).
- `AGENTS.md` - repo-wide rules: yarn only, conventional commits, four-file doc convention,
  documentation index rule, local Supabase only on 5453x, never linked to a hosted project.
- `.adw/project.md` - ADW profile: Tests section (database commands), Protected section (never
  edit an applied migration, never `--linked`), Documentation section (doc and index locations,
  `db` commit scope), Review section (what the reviewer checks for database work).
- `docs/conditional-docs.md` - documentation index; gets a new entry in the `supabase` section.
- `docs/design/multi-tenant.md` - D2 (tables, UNIQUE table, guest memory per tenant), D3 (message
  flow, `client_message_id`, `reply_to_message_id`, UNIQUE (`guest_id`, `property_id`)), D4 (who
  sees what, agent identity option 1, `kb_document` agent only), D9 (`conversation.status = 'human'`,
  `kb_document.kind = 'faq'`, `source_unanswered_question_id`, `read_at`), section 7 (testing plan).
- `supabase/app_docs/tenant-core-schema.md` - part 1 doc: policy shape, invariants, the eight-step
  "Adding a new tenant table" checklist this plan follows, how to run the tests.
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - table, CHECK, composite foreign key,
  index and `moddatetime` patterns to copy. Never edit it.
- `supabase/migrations/20261210140108_tenant_core_rls.sql` - member and owner policy shapes,
  `private.member_tenant_ids()` / `private.owner_tenant_ids()` pattern for avoiding `42P17`. Never
  edit it.
- `supabase/migrations/20261210140110_create_tenant_function.sql` - refuses a session without `sub`
  (an agent token must also be refused here; test it). Never edit it.
- `supabase/migrations/20261210174336_tenant_core_invariants.sql` - `private.prevent_tenant_id_change()`
  and the column-grant pattern (`revoke update ... grant update (col)`). Never edit it.
- `supabase/tests/00000-test-helpers.sql` - `tests.create_user`, `tests.authenticate_as`,
  `tests.authenticate_as_anon`, `tests.clear_authentication`, `tests.seed_two_tenants()`; extended
  here.
- `supabase/tests/property_unit.test.sql` - structure to copy for every new table test file.
- `supabase/tests/rls_enabled.test.sql` - RLS catalog test; extended here.
- `supabase/tests/tenant_invariants.test.sql`, `tenant_member.test.sql`, `create_tenant.test.sql`,
  `tenant.test.sql`, `property.test.sql` - must keep passing after the fixture grows (none of them
  counts rows of the new tables or `auth.users`).
- `supabase/config.toml` - Postgres 17, ports 5453x, `private` not in `[api] schemas` (helpers are not
  exposed). Read only; do not change.
- `supabase/seed.sql` - stays empty (M1 adds demo tenants).
- `.github/workflows/ci.yml` - `db` job already runs `supabase start`, `db reset`, `test db`; no change.

### New Files

- `supabase/migrations/<timestamp>_guest_conversation_schema.sql` - created with
  `yarn supabase migration new guest_conversation_schema`.
- `supabase/migrations/<timestamp>_guest_conversation_rls.sql` - created with
  `yarn supabase migration new guest_conversation_rls` (after the schema one, so it sorts later).
- `supabase/tests/guest.test.sql`
- `supabase/tests/guest_memory.test.sql`
- `supabase/tests/conversation.test.sql`
- `supabase/tests/message.test.sql`
- `supabase/tests/kb_document.test.sql`
- `supabase/tests/agent_token.test.sql`
- `supabase/app_docs/guest-conversation-agent-rls.md`

## Implementation Plan

### Phase 1: Foundation

- Fixed decisions (write them as comments at the top of each migration):
  - The agent token is `{"role": "authenticated", "tenant_id": "<uuid>"}` with no `sub`.
    Supabase user tokens carry user-editable data only under `user_metadata` / `app_metadata`,
    never as a top-level `tenant_id`, and `private.agent_tenant_id()` additionally ignores the
    claim whenever `sub` is present.
  - `guest` is not a tenant table (one profile per login across all hosts) and has no
    `tenant_id`. Every other new table does.
  - Recursion between `guest` and `conversation` policies is avoided the same way part 1 avoids it
    on `tenant_member`: a `security definer` helper in `private`.
- One UNIQUE added to the existing `property_unit` in the new schema migration (new migration,
  not an edit of the applied one).

### Phase 2: Core Implementation

Schema, then RLS, then the test library, then one test file per table.

Table definitions (all in `public`, singular names, `gen_random_uuid()` ids):

**`property_unit` (existing)**: `alter table public.property_unit add constraint
property_unit_tenant_id_property_id_id_key unique (tenant_id, property_id, id);` (target of the
three-column foreign keys below).

**`guest`**

- `id uuid primary key default gen_random_uuid()`
- `user_id uuid not null references auth.users (id) on delete cascade`
- `name text null check (name is null or char_length(btrim(name)) between 1 and 200)` (email OTP
  gives no name; the guest may give one later)
- `created_at timestamptz not null default now()`
- `constraint guest_user_id_key unique (user_id)`
- No tenant trigger (no `tenant_id`).

**`guest_memory`**

- `tenant_id uuid not null references public.tenant (id) on delete cascade`
- `guest_id uuid not null references public.guest (id) on delete cascade`
- `preferences_summary text not null default ''`
- `updated_at timestamptz not null default now()` plus `guest_memory_set_updated_at` moddatetime trigger
- `primary key (tenant_id, guest_id)`
- index `guest_memory_guest_id_idx (guest_id)` (cascade from `guest`)
- `guest_memory_tenant_id_immutable` trigger

**`conversation`**

- `id`, `tenant_id uuid not null`, `guest_id uuid not null references public.guest (id) on delete cascade`,
  `property_id uuid not null`, `property_unit_id uuid null`
- `status text not null default 'open' check (status in ('open', 'waiting_for_host', 'human', 'closed'))`
- `created_at timestamptz not null default now()`
- `constraint conversation_property_fkey foreign key (tenant_id, property_id) references public.property (tenant_id, id) on delete cascade`
- `constraint conversation_property_unit_fkey foreign key (tenant_id, property_id, property_unit_id) references public.property_unit (tenant_id, property_id, id) on delete cascade`
  (MATCH SIMPLE: skipped while `property_unit_id` is null; when set, the unit must be in the same
  tenant **and** the same property)
- `constraint conversation_guest_id_property_id_key unique (guest_id, property_id)` (one thread per
  guest per property, D3)
- `constraint conversation_tenant_id_id_key unique (tenant_id, id)` (target for `message`)
- indexes: `(tenant_id, property_id)`, `(tenant_id, property_id, property_unit_id)`
- `conversation_tenant_id_immutable` trigger

**`message`**

- `id`, `tenant_id uuid not null`, `conversation_id uuid not null`
- `role text not null check (role in ('guest', 'assistant', 'host'))`
- `content text not null`
- `turn_messages jsonb null`
- `client_message_id uuid null` (browser `crypto.randomUUID()`, D3)
- `reply_to_message_id uuid null`
- `read_at timestamptz null`, `created_at timestamptz not null default now()`
- `constraint message_guest_has_client_message_id check (role <> 'guest' or client_message_id is not null)`
  (a guest message without a client id would bypass the retry UNIQUE)
- `constraint message_conversation_fkey foreign key (tenant_id, conversation_id) references public.conversation (tenant_id, id) on delete cascade`
- `constraint message_tenant_id_conversation_id_id_key unique (tenant_id, conversation_id, id)`
- `constraint message_reply_to_fkey foreign key (tenant_id, conversation_id, reply_to_message_id) references public.message (tenant_id, conversation_id, id)`
  (a reply points only at a message of the same conversation and tenant; MATCH SIMPLE when null)
- `constraint message_conversation_id_client_message_id_key unique (conversation_id, client_message_id)`
  (nulls distinct, so assistant rows without a client id do not collide)
- `create unique index message_assistant_reply_to_message_id_key on public.message (reply_to_message_id) where role = 'assistant';`
- indexes: `(tenant_id, conversation_id, created_at)` (thread loading, covers the conversation
  foreign key), `(tenant_id, conversation_id, reply_to_message_id) where reply_to_message_id is not null`
- `message_tenant_id_immutable` trigger

**`kb_document`**

- `id`, `tenant_id uuid not null`, `property_id uuid not null`, `property_unit_id uuid null`
  (null = whole property)
- `kind text not null default 'entry' check (kind in ('entry', 'faq'))`
- `title text not null check (char_length(btrim(title)) between 1 and 200)`
- `body text not null check (char_length(btrim(body)) > 0)`
- `embedding extensions.vector(1536) null`, `content_hash text null`, `embedded_hash text null`
- `source_unanswered_question_id uuid null` with `constraint kb_document_source_unanswered_question_id_key unique (source_unanswered_question_id)`;
  comment that the foreign key arrives with `unanswered_question` in M2
- `created_at`, `updated_at` (moddatetime trigger `kb_document_set_updated_at`)
- composite foreign keys to `property (tenant_id, id)` and `property_unit (tenant_id, property_id, id)`,
  both `on delete cascade`
- `constraint kb_document_tenant_id_id_key unique (tenant_id, id)`
- index `(tenant_id, property_id, property_unit_id)`; no vector index yet (M1, with retrieval)
- `kb_document_tenant_id_immutable` trigger

RLS (every policy `to authenticated`, every UPDATE policy with `using` and `with check`):

Helpers in `private`, `set search_path = ''`, `revoke all ... from public`, `grant execute ... to authenticated`:

- `private.current_guest_ids() returns setof uuid`, `stable security definer`:
  `select id from public.guest where user_id = (select auth.uid())`.
- `private.agent_tenant_id() returns uuid`, `stable` (invoker):
  `select case when (select auth.jwt()) ->> 'sub' is null then ((select auth.jwt()) ->> 'tenant_id')::uuid end`.

Shapes used below: **member** = `tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))`;
**owner** = member plus `and role = 'owner'`; **agent** = `tenant_id = (select private.agent_tenant_id())`;
**own guest** = `guest_id in (select private.current_guest_ids())`;
**own conversation** = `conversation_id in (select id from public.conversation where guest_id in (select private.current_guest_ids()))`.

| Table           | Members (owners and staff)                         | Owners only | Guest                                                                                                               | Agent token                                     |
| --------------- | -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `tenant`        | (part 1)                                           | (part 1)    | none                                                                                                                | select own tenant (`id = agent_tenant_id()`)    |
| `tenant_member` | (part 1)                                           | (part 1)    | none                                                                                                                | none                                            |
| `property`      | (part 1)                                           | (part 1)    | none (public listing views come in M1)                                                                              | select                                          |
| `property_unit` | (part 1)                                           | (part 1)    | none                                                                                                                | select                                          |
| `guest`         | select guests with a conversation in their tenants | -           | select, insert, update own row (`user_id = (select auth.uid())`)                                                    | select guests with a conversation in its tenant |
| `guest_memory`  | select                                             | delete      | none                                                                                                                | select, insert, update                          |
| `conversation`  | select, update                                     | delete      | select own; insert own with `status = 'open'`                                                                       | select, update                                  |
| `message`       | select; insert with `role = 'host'`                | -           | select own conversations; insert `role = 'guest'`, own conversation, `turn_messages` and `reply_to_message_id` null | select; insert with `role = 'assistant'`        |
| `kb_document`   | select, insert, update                             | delete      | none                                                                                                                | select                                          |

Column privileges (Supabase grants table-wide UPDATE to `anon`/`authenticated` by default; RLS
limits rows, not columns):

- `guest`: `revoke update ... from anon, authenticated; grant update (name) ... to authenticated;`
  (a guest cannot re-point `user_id`).
- `conversation`: `revoke update ...; grant update (status) ...` (a member or agent cannot change
  `guest_id`, which would push a thread into another guest's view, nor `property_id`).
- `guest_memory`: `revoke update ...; grant update (preferences_summary) ...` (no re-pointing memory
  to another guest).
- `message`: `revoke update, delete ... from anon, authenticated` (no update or delete policy
  exists; history is append-only for every caller but the service role).
- `kb_document`: table-wide UPDATE stays (members edit content and scope inside their tenant; the
  immutability trigger and composite foreign keys hold the tenant).

Why the guest message insert refuses `turn_messages`: stored turn messages are replayed into the
model as tool calls and results; a guest who could write them could forge a tool result (a fake
price). `reply_to_message_id` is reserved for assistant and host replies.

Why guest policies use `private.current_guest_ids()`: the `guest` member and agent policies read
`conversation`; if `conversation` policies read `guest` under RLS, Postgres raises `42P17`.

### Phase 3: Integration

- `tests.seed_two_tenants()` grows one row per tenant in every new table, so every existing and
  future test file sees a full fixture.
- `rls_enabled.test.sql` lists the new tables and gains a catalog check that every `public` table
  with a `tenant_id` column has a `<table>_tenant_id_immutable` trigger.
- Docs: new `supabase/app_docs/guest-conversation-agent-rls.md`; part 1 doc's "Adding a new tenant
  table" checklist gains an agent-policy step and a pointer to the new doc; `docs/conditional-docs.md`
  entry; D2 table rows in `docs/design/multi-tenant.md` synced (conversation status `human`,
  `kb_document.kind` and `source_unanswered_question_id`, `message.read_at`, UNIQUE
  (`conversation_id`, `client_message_id`)), and D4 records that option 1 was chosen.
- CI: no change; the `db` job already runs every file in `supabase/tests/`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before writing

- Read `supabase/app_docs/tenant-core-schema.md`, the four existing migrations,
  `supabase/tests/00000-test-helpers.sql`, `property_unit.test.sql`, `rls_enabled.test.sql`, and
  D2, D3, D4, D9 and section 7 of `docs/design/multi-tenant.md`.
- `yarn supabase start` (idempotent; this project's own local Docker database on 5453x only).

### 2. Create the schema migration

- `yarn supabase migration new guest_conversation_schema`.
- Header comment: M0.2, D2/D3/D4/D9, the decisions from Phase 1.
- Add the `property_unit (tenant_id, property_id, id)` UNIQUE, then `guest`, `guest_memory`,
  `conversation`, `message`, `kb_document` exactly as in Phase 2, with `comment on table` for each,
  the moddatetime triggers (`extensions.moddatetime (updated_at)`) and the
  `<table>_tenant_id_immutable` triggers (`before update of tenant_id ... execute function private.prevent_tenant_id_change()`)
  on `guest_memory`, `conversation`, `message`, `kb_document`.
- No em-dashes anywhere.

### 3. Create the RLS migration

- `yarn supabase migration new guest_conversation_rls` (sorts after the schema migration).
- `alter table ... enable row level security` on the five tables.
- `private.current_guest_ids()` and `private.agent_tenant_id()` with revokes and grants as in Phase 2.
- Agent select policies on `tenant` (`tenant_select_agent`), `property` (`property_select_agent`),
  `property_unit` (`property_unit_select_agent`).
- Policies for the five tables per the table in Phase 2. Names follow
  `<table>_<command>_<who>` (`message_insert_guest`, `message_insert_host`, `message_insert_agent`,
  `conversation_update_member`, `guest_memory_delete_owner`, ...).
- Column privileges per Phase 2.
- `yarn supabase db reset` must succeed.

### 4. Extend the test library (`supabase/tests/00000-test-helpers.sql`)

- Update the fixture comment block with the new fixed UUIDs:
  - users: guest X `...0000000000d1` (`guest-x@test.local`), guest Y `...0000000000d2` (`guest-y@test.local`)
  - guests: X `00000000-0000-0000-0003-0000000000d1`, Y `00000000-0000-0000-0003-0000000000d2`
  - conversations: A `00000000-0000-0000-0004-00000000000a` (tenant A, guest X, property A, unit A),
    B `00000000-0000-0000-0004-00000000000b` (tenant B, guest Y, property B, no unit)
  - messages: guest message A `00000000-0000-0000-0005-00000000000a` (client id
    `00000000-0000-0000-0007-00000000000a`), assistant reply A `...0005-0000000000aa` replying to it;
    same for B with `...0005-00000000000b`, `...0007-00000000000b`, `...0005-0000000000bb`
  - kb documents: A `00000000-0000-0000-0006-00000000000a` (property A, whole property, `entry`),
    B `00000000-0000-0000-0006-00000000000b` (property B, unit B, `faq`)
  - guest memory: (tenant A, guest X), (tenant B, guest Y)
- Insert them at the end of `tests.seed_two_tenants()`.
- Add `tests.authenticate_as_agent(p_tenant_id uuid)`: sets `request.jwt.claims` to
  `json_build_object('role', 'authenticated', 'tenant_id', p_tenant_id)` (no `sub`) and `role` to
  `authenticated`, both transaction-local, like `tests.authenticate_as`.
- Add `tests.tables_with_rows_of_tenant(p_tenant_id uuid) returns setof text` (security invoker,
  `plpgsql`, `search_path = ''`): loops over `pg_catalog` for every table in `public` with a
  `tenant_id` column (plus `tenant` itself by `id`) and returns the names of those where
  `exists (select 1 from public.<t> where tenant_id = p_tenant_id)` is true for the current role.
  Uses `pg_catalog`, not `information_schema`, so the list does not depend on the caller's grants.
  This makes "reads 0 rows of tenant B in every table" automatic for future tables too.
- Keep `grant execute on all functions in schema tests to anon, authenticated` after the new
  functions.

### 5. `supabase/tests/guest.test.sql`

Copy the structure of `property_unit.test.sql`. Cover:

- guest X sees only their own guest row; guest Y the same; anon sees none; a stranger sees none.
- owner A and staff A see guest X (conversation in A) and not guest Y; owner B sees guest Y only.
- agent A sees guest X only; agent B sees guest Y only.
- a logged-in user with no guest row inserts their own guest row (stranger `...c1`); inserting a
  guest row for another `user_id` fails `42501`.
- guest X updates their `name`; guest X updating guest Y's row affects no row; guest X updating
  their own `user_id` fails `42501` (column privilege).
- UNIQUE `user_id`: a second guest row for user `...d1` fails `23505` (as postgres).
- name CHECK: blank name fails `23514`.

### 6. `supabase/tests/guest_memory.test.sql`

- owner A and staff A read only tenant A's memory; agent A reads only (A, X); guests X and Y read
  nothing (even their own memory); anon reads nothing.
- agent A inserts memory for (A, guest Y); agent A inserting (B, guest X) fails `42501`;
  agent A updating (B, Y) affects no row; agent A updates (A, X) `preferences_summary` and
  `updated_at` advances (use a fixed old `updated_at` as in `property_unit.test.sql`).
- agent A updating `guest_id` fails `42501` (column privilege).
- staff A cannot delete (no row affected); owner A deletes (A, X).
- primary key: a second (A, X) row fails `23505`.
- `tenant_id` immutable: as postgres, `update ... set tenant_id = B` fails `42501` `tenant_id is immutable`.

### 7. `supabase/tests/conversation.test.sql`

Add a third conversation in the file: guest Y on property A (`...0004-0000000000ab`).

- guest X sees only conversation A; guest Y sees B and `...ab` and never A; anon and a stranger
  see none.
- owner A and staff A see A and `...ab`, never B; agent A the same; agent B only B.
- guest X inserts a conversation on property B (status `open`) and sees it; guest X inserting a
  conversation for guest Y fails `42501`; guest X inserting with `status = 'human'` fails `42501`.
- guest X updating conversation A affects no row (no guest update policy).
- staff A sets conversation A to `human`; owner A updating conversation B affects no row; agent A
  sets A to `waiting_for_host`; agent A updating B affects no row; agent A cannot insert a
  conversation (`42501`).
- member or agent updating `guest_id` fails `42501` (column privilege).
- staff A cannot delete; owner A can.
- foreign keys as postgres: tenant A with property B fails `23503`; property A with unit B fails
  `23503`; a second unit inside property B used with property A fails `23503` (unit of another
  property, same tenant: insert an extra property and unit of tenant A for this).
- UNIQUE (`guest_id`, `property_id`): a second conversation for guest X on property A fails `23505`.
- status CHECK: `'archived'` fails `23514`.
- `tenant_id` immutable.

### 8. `supabase/tests/message.test.sql`

- guest X sees only the two messages of conversation A; guest Y only B's; anon and a stranger
  none; members and agent of A see only A's.
- guest X inserts a `guest` message into conversation A with a new `client_message_id`.
- guest X inserting into conversation B fails `42501`; with `role = 'assistant'` fails `42501`;
  with `role = 'host'` fails `42501`; with `turn_messages` set fails `42501`; with
  `reply_to_message_id` set fails `42501`; with tenant B's id into conversation A fails (`42501` or
  `23503`, assert `42501` as RLS runs first for the guest; the composite foreign key is tested as
  postgres below).
- guest X updating or deleting their own message affects no row / fails `42501` (privileges revoked).
- staff A inserts a `host` message into A; staff A inserting a `guest` or `assistant` message
  fails `42501`; owner A inserting into conversation B fails `42501`.
- agent A inserts an `assistant` reply to a new guest message in A; agent A inserting into B fails
  `42501`; agent A inserting `role = 'guest'` fails `42501`; agent A updating any message affects
  no row or fails `42501`.
- constraints as postgres:
  - UNIQUE (`conversation_id`, `client_message_id`): repeating guest message A's client id in
    conversation A fails `23505`; the same client id in conversation B succeeds.
  - partial UNIQUE: a second `assistant` row replying to guest message A fails `23505`; a `host`
    row replying to guest message A succeeds.
  - a guest message without `client_message_id` fails `23514`.
  - `reply_to_message_id` pointing at a message of conversation B from conversation A fails `23503`.
  - tenant A with conversation B fails `23503`.
  - role CHECK: `'system'` fails `23514`.
  - `tenant_id` immutable.

### 9. `supabase/tests/kb_document.test.sql`

- owner A, staff A and agent A see only kb A; guest X and guest Y see nothing (guest X has a
  conversation in tenant A); anon and a stranger see nothing.
- staff A inserts an `faq` for property A; staff A inserting into tenant B fails `42501`; staff
  A updates kb A; updating kb B affects no row; moving kb A to tenant B fails `42501`.
- staff A cannot delete; owner A can.
- agent A cannot insert (`42501`) and updating kb A affects no row (select only).
- guest X inserting a kb document fails `42501`.
- constraints as postgres: tenant A with property B `23503`; property A with unit B `23503`;
  kind `'note'` `23514`; blank title and blank body `23514`; two rows with the same
  `source_unanswered_question_id` fail `23505`, two rows with it null succeed; `updated_at`
  advances on update; `tenant_id` immutable.

### 10. `supabase/tests/agent_token.test.sql`

- agent A: `tests.tables_with_rows_of_tenant(B)` is empty (every table, including part 1's);
  `tests.tables_with_rows_of_tenant(A)` contains `tenant`, `property`, `property_unit`,
  `conversation`, `message`, `kb_document`, `guest_memory` and not `tenant_member`.
- agent B mirror check against A.
- anon: `tests.tables_with_rows_of_tenant` is empty for A and for B; `select from public.guest` is empty.
- guest X: `tests.tables_with_rows_of_tenant(B)` is empty.
- agent A cannot write part 1 tables: updating `tenant` A's name fails `42501` or affects no row
  (assert the observed behaviour: no UPDATE policy for the agent means no row); inserting a
  property for tenant A fails `42501`; updating property A affects no row.
- agent A calling `public.create_tenant('x')` fails `42501` (no `sub`).
- a token with both `sub` (owner B) and a `tenant_id` claim for A (set `request.jwt.claims` by hand
  in the test) does not see tenant A's conversations: `private.agent_tenant_id()` ignores the claim
  when `sub` is present.
- a token with no `tenant_id` and no `sub` sees nothing.

### 11. Extend `supabase/tests/rls_enabled.test.sql`

- `has_table` for `guest`, `guest_memory`, `conversation`, `message`, `kb_document`; bump `plan()`.
- New `is_empty` check: tables in `public` with a `tenant_id` column that have no trigger named
  `<table>_tenant_id_immutable`.
- Existing checks (RLS on every table, no policy to `anon` or `public`) must still pass.

### 12. Run the database tests

- `yarn supabase db reset` then `yarn supabase test db`; fix the migrations or tests until every
  file passes. Never weaken a policy or a test to make it pass.

### 13. Documentation

- New `supabase/app_docs/guest-conversation-agent-rls.md` (same layout as `tenant-core-schema.md`):
  overview and migrations; tables and constraints; the agent token (claims, why no `sub`, why
  `role = authenticated`, that minting it is M1 work and must follow current Supabase signing-key
  docs, that a custom access token hook must never add a top-level `tenant_id` to user tokens);
  policy table from Phase 2; column privileges and why; why guest messages cannot carry
  `turn_messages`; recursion and the `private` helpers; fixture UUIDs and the new test helpers;
  how to run the tests.
- `supabase/app_docs/tenant-core-schema.md`: in "Adding a new tenant table", add a step for agent
  policies (`tenant_id = (select private.agent_tenant_id())`, only the commands the agent needs)
  and note that `rls_enabled.test.sql` now also fails without the immutability trigger; link the new doc.
- `docs/conditional-docs.md`: append to the end of the `supabase` section:
  `supabase/app_docs/guest-conversation-agent-rls.md` with conditions: when adding or changing a
  policy for guests or agent runs, or a table guests or the agent touch; when minting or using the
  agent token or writing `tests.authenticate_as_agent` tests; when inserting messages,
  conversations or knowledge base entries (idempotency UNIQUEs, append-only messages).
- `docs/design/multi-tenant.md`: sync the D2 rows for `conversation` (status `human`), `message`
  (`read_at`), `kb_document` (`kind`, `source_unanswered_question_id`), the UNIQUE table row for
  `message.client_message_id` (per conversation) and `conversation (guest_id, property_id)`; in D4
  record that option 1 is implemented in M0.2.
- No em-dashes in any file.

### 14. Commit

- Conventional Commits: `feat(db): ...` for migrations and tests; `docs: ...` for
  `docs/` changes (or one `feat(db)` commit if kept together with the app doc). No
  `Co-Authored-By`. Never `--no-verify`.

### 15. Run the Validation Commands

- Execute every command in `Validation Commands` below; all must pass.

No browser coverage: this change is confined to `supabase/` (no browser surface, and no web app
exists until M1), so there is neither an E2E spec nor screenshots; the reviewer reviews from the
diff, the plan and the pgTAP output per the profile's Review section.

## Testing Strategy

### Unit Tests

No Vitest tests: no TypeScript changes. All coverage is pgTAP in `supabase/tests/`, the layer the
profile names for schema, constraints, RLS and tenant isolation.

### Test Coverage

- `supabase/tests/guest.test.sql` (pgTAP): a guest reads and edits only their own profile, members
  and agents see only guests of their tenant, UNIQUE `user_id`; fails without the table and policies.
- `supabase/tests/guest_memory.test.sql` (pgTAP): memory per tenant, invisible to guests, agent
  writes only its tenant, cannot re-point to another guest.
- `supabase/tests/conversation.test.sql` (pgTAP): guest X never sees guest Y's threads, UNIQUE
  (`guest_id`, `property_id`), unit must belong to the conversation's property, no re-pointing
  `guest_id`.
- `supabase/tests/message.test.sql` (pgTAP): guests insert only `guest` messages without
  `turn_messages` into their own conversations, UNIQUE (`conversation_id`, `client_message_id`),
  one assistant reply per guest message, reply stays inside its conversation.
- `supabase/tests/kb_document.test.sql` (pgTAP): guests never read the knowledge base, agent read
  only, UNIQUE `source_unanswered_question_id`.
- `supabase/tests/agent_token.test.sql` (pgTAP): an agent token for A reads 0 rows of B in every
  `public` table (catalog-driven, so future tables are covered), cannot write B or part 1 tables,
  a user token cannot act as an agent.
- `supabase/tests/rls_enabled.test.sql` (pgTAP, extended): the new tables have RLS, and any future
  tenant table without the `tenant_id` immutability trigger fails the catalog test.

### Edge Cases

- A tenant member who is also a guest elsewhere: policies OR together; they see their tenant's
  rows plus only their own guest threads (covered implicitly: owner B sees nothing of tenant A).
- A user token carrying a top-level `tenant_id` claim (custom hook misconfiguration): ignored
  because `sub` is present.
- A malformed `tenant_id` claim: the uuid cast raises `22P02` and the query fails closed.
- Conversation with a unit from another property of the same tenant: refused by the three-column
  foreign key.
- Assistant reply pointing at a message in another conversation: refused by the self foreign key.
- Assistant rows with null `client_message_id`: not colliding with each other (nulls distinct).
- Host reply and assistant reply to the same guest message: both allowed (partial index covers
  assistant only).
- Deleting a guest's `auth.users` row cascades to `guest`, their conversations, messages and memory.
- Deleting a tenant cascades through property to conversations, messages and knowledge base.

## Acceptance Criteria

- `yarn supabase db reset` succeeds and `yarn supabase test db` passes every file, locally and in
  the CI `db` job.
- The five tables exist with every column the issue lists, RLS enabled, every UNIQUE from the issue
  (`guest.user_id`, `conversation (guest_id, property_id)`, `message (conversation_id, client_message_id)`,
  partial `message (reply_to_message_id) where role = 'assistant'`,
  `kb_document.source_unanswered_question_id`, `guest_memory` primary key (`tenant_id`, `guest_id`)),
  and composite foreign keys with `tenant_id` wherever a row points at a tenant row.
- Every new tenant table has the `tenant_id` immutability trigger; every policy is `to authenticated`.
- Guest X reads 0 of guest Y's conversations and messages; guests read 0 `kb_document` and
  `guest_memory` rows; guests insert only `role = 'guest'` messages into their own conversations.
- An agent token for tenant A reads 0 rows of tenant B in every `public` table and cannot write
  B's rows; anon reads nothing.
- `tests.authenticate_as_agent(tenant_id)` exists in `supabase/tests/00000-test-helpers.sql`.
- `supabase/app_docs/guest-conversation-agent-rls.md` exists and is indexed in `docs/conditional-docs.md`.
- No applied migration edited; no em-dashes; lefthook passes without `--no-verify`.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

The change is `supabase/` and docs only, so the profile's commands run unfiltered.

- `yarn turbo run typecheck` - no TypeScript regressions (none expected; required by the test phase).
- `yarn turbo run lint` - lint stays green.
- `yarn prettier --check .` - formatting of the new and edited Markdown files.
- `yarn knip` - no dead code or dependency drift.
- `yarn turbo run test` - Vitest suites still pass.
- `yarn turbo run build` - build is unaffected (unfiltered for a `supabase/`-only change).
- `yarn supabase start` - local Docker database on 5453x (idempotent, reuses a running instance).
- `yarn supabase db reset` - rebuilds the local database from all migrations including the two new ones; proves they apply cleanly.
- `yarn supabase test db` - runs every pgTAP file: the new isolation tests, the extended catalog test and all part 1 tests.

## Notes

- No new dependency.
- Minting the agent token (signing, expiry, where the Inngest run gets it) is M1 work. Hosted
  Supabase projects now use JWT signing keys; check the current docs before choosing how to sign.
  This migration only fixes the claim contract: `role = authenticated`, top-level `tenant_id`,
  no `sub`.
- The issue's UNIQUE on `client_message_id` is per conversation (`conversation_id`,
  `client_message_id`), narrower than the D2 table's global wording; the design doc is synced.
- Deliberately left out, for later milestones: guest update of `message.read_at` (D9 guest
  notification, M2, a column grant `update (read_at)` plus a guest policy on non-guest messages);
  the foreign key from `kb_document.source_unanswered_question_id` (M2); Realtime publication of
  `message` (M1); a vector index on `kb_document.embedding` and a public listing view (M1);
  `memory_fold` (M1 or later, when memory is ported); agent write access to `kb_document`
  embeddings (decide in M1 whether the embedding job uses the agent token or the service role).
- `docs/conditional-docs.md` says "Never plan a reset" under `supabase/config.toml`; the profile's
  Tests section explicitly allows `yarn supabase db reset` on this project's own local database,
  which is what this plan runs. Never `--linked`, `--db-url`, `link` or `db push`.
