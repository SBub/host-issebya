# Guest, conversation, message and knowledge base tables, agent token and RLS

**ADW ID:** 97c60f3d
**Date:** 2026-12-10
**Specifications:**

- `specs/issue-2-adw-97c60f3d-sdlc_planner-guest-conversation-tables-rls.md`
- `specs/patch/patch-adw-97c60f3d-add-guest-conversation-docs.md`
- `specs/issue-11-adw-c78ba7ef-sdlc_planner-close-guest-side-rls-holes.md`
- `specs/patch/patch-adw-c78ba7ef-update-guest-rls-feature-docs.md`
- `specs/issue-19-adw-47bcedd1-sdlc_planner-open-redirect-profiles-chat-optin.md`
- `specs/issue-24-adw-20e1288c-sdlc_planner-guest-message-insert-recheck-chat-rules.md`

## Overview

Milestone M0.2 part 2 adds the tables a guest conversation needs (`guest`, `guest_memory`,
`conversation`, `message`, `kb_document`), Row Level Security for three kinds of caller (tenant
members, guests, agent runs) and their pgTAP isolation tests. It implements the guest side of D2
(tables, UNIQUE constraints), the idempotency UNIQUEs of D3 and option 1 of D4 (the agent token)
in `docs/design/multi-tenant.md`. It builds on part 1, `tenant-core-schema.md`, whose member and
owner policy shapes, immutability trigger and test helpers it reuses. M0.2b (issue #11) closes
the guest-side holes found in the M0.2 review.

Migrations, in order:

- `supabase/migrations/20261210205600_guest_conversation_schema.sql`: the five tables, their
  checks, UNIQUEs, composite foreign keys, indexes and triggers.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql`: RLS on the five tables, the
  helpers `private.current_guest_ids()` and `private.agent_tenant_id()`, every policy (including
  agent select policies on `tenant`, `property` and `property_unit`) and the column privileges.
- `supabase/migrations/20261213154207_close_guest_side_holes.sql`: moves agent turn data to
  `message_turn`, narrows the guest message insert and the agent memory policies, adds the
  content, assistant-reply and unit-type CHECKs and the unit-delete SET NULL.
- `supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql`: chat availability per unit,
  the reply trigger and reopening a closed conversation (issue #19, the reopen was removed by
  `20261214094327`, see below).
- `supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql`: hosts cannot
  chat on their own units; no `closed` status (issue #22, see below).
- `supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql`: the guest message
  insert re-checks chat availability and membership (issue #24, see below).

The schema migration also adds UNIQUE (`tenant_id`, `property_id`, `id`) on the existing
`property_unit` (`property_unit_tenant_id_property_id_id_key`). It is the target of the
three-column foreign keys below: a unit named by a conversation or a knowledge base entry must
belong to the same tenant and the same property. The M0.2b migration also adds
`property_unit_type_check` on that part 1 table: `type` is one of `room`, `apartment`, `studio`,
`house`.

## Tables

- `guest`: one profile per login (Supabase Auth email OTP), shared across every host the guest
  talks to, so it has **no `tenant_id`** and no immutability trigger. `user_id` references
  `auth.users` (cascade) and is UNIQUE (`guest_user_id_key`: two guest profiles for one login).
  `name` is optional (email OTP gives none), 1 to 200 visible characters when set.
- `guest_memory`: what the agent remembers about a guest, kept per tenant so one host never reads
  another host's notes. Primary key (`tenant_id`, `guest_id`): one memory row per guest per tenant.
  `preferences_summary` defaults to `''`; `updated_at` maintained by `guest_memory_set_updated_at`
  (`moddatetime`). Index on `guest_id` for the cascade from `guest`.
- `conversation`: one thread between a guest and a host about one property. `status` is `open`
  (default), `waiting_for_host` or `human`. One thread per guest per property, kept forever. Composite foreign keys (`tenant_id`,
  `property_id`) to `property (tenant_id, id)` and (`tenant_id`, `property_id`,
  `property_unit_id`) to `property_unit (tenant_id, property_id, id)`. The second is MATCH SIMPLE,
  so it is skipped while `property_unit_id` is null and otherwise requires a unit of the same
  tenant and property. The property key cascades; the unit key `conversation_property_unit_fkey`
  is `on delete set null (property_unit_id)`. The column list matters: a plain SET NULL would also
  null `tenant_id` and `property_id`. Deleting a unit keeps the conversation and its messages,
  with `property_unit_id` null. UNIQUE (`guest_id`, `property_id`): one thread per guest per
  property (D3). UNIQUE (`tenant_id`, `id`) as the target for `message`.
- `message`: one message from the guest, the AI assistant or the host (`role` is `guest`,
  `assistant` or `host`). Append-only. Columns `content`, `client_message_id` (made by the
  browser with `crypto.randomUUID()` on send), `reply_to_message_id`, `read_at`, `created_at`.
  - Check `message_content_length`: `content` is 1 to 4000 characters for `guest`, 1 to 20000
    for other roles.
  - Check `message_assistant_has_reply_to`: an `assistant` row must carry `reply_to_message_id`,
    so the partial one-reply UNIQUE below always applies (it treats nulls as distinct).
  - Check `message_guest_has_client_message_id`: a guest message must carry a client id, or it
    would bypass the retry UNIQUE.
  - UNIQUE (`conversation_id`, `client_message_id`): a retried send never creates a second guest
    message. Nulls are distinct, so assistant rows without a client id never collide.
  - Partial UNIQUE index `message_assistant_reply_to_message_id_key` on `reply_to_message_id`
    where `role = 'assistant'`: a retried agent run never creates a second AI reply to one guest
    message.
  - Composite foreign key (`tenant_id`, `conversation_id`) to `conversation (tenant_id, id)`
    (cascade), and (`tenant_id`, `conversation_id`, `reply_to_message_id`) to
    `message (tenant_id, conversation_id, id)`: a reply stays inside its own conversation and
    tenant (MATCH SIMPLE, skipped while null). UNIQUE (`tenant_id`, `conversation_id`, `id`) is
    that foreign key's target.
  - Indexes on (`tenant_id`, `conversation_id`, `created_at`) for thread loading, and on
    (`tenant_id`, `conversation_id`, `reply_to_message_id`) where it is not null.
- `message_turn`: the model tool calls and results of one assistant message, replayed into the
  next model call. It can hold a door code read from `kb_document`. Columns `message_id` (primary
  key), `tenant_id`, `conversation_id`, `turn_messages jsonb not null`, `created_at`. Composite
  foreign key (`tenant_id`, `conversation_id`, `message_id`) to
  `message (tenant_id, conversation_id, id)` (cascade). Index (`tenant_id`, `conversation_id`).
  Append-only. Existing `message.turn_messages` values were copied over before that column was
  dropped.
- `kb_document`: a host's private knowledge base entry for a property, or for one unit
  (`property_unit_id` null means the whole property). `kind` is `entry` (default) or `faq`;
  `title` 1 to 200 visible characters; `body` not blank; `embedding vector(1536)`, `content_hash`,
  `embedded_hash`; `updated_at` maintained by `kb_document_set_updated_at`. The same two composite
  foreign keys as `conversation`, except that both cascade: deleting a unit removes its entries.
  UNIQUE `source_unanswered_question_id` (the question a host
  answered to create the FAQ, D9): one knowledge base entry per answered question, even after a
  double click; its foreign key arrives with `unanswered_question` in M2. UNIQUE (`tenant_id`,
  `id`) for future child tables. No vector index yet.

`guest_memory`, `conversation`, `message`, `message_turn` and `kb_document` each have a
`<table>_tenant_id_immutable` trigger calling `private.prevent_tenant_id_change()` (see
Invariants in `tenant-core-schema.md`).

## Agent token

An agent run (Inngest, no user) acts with a JWT whose claims are `role = authenticated`, a
top-level `tenant_id` and **no `sub`**. `private.agent_tenant_id()` returns that `tenant_id` only
when `sub` is null, and null otherwise, so a user token can never act as an agent even if it
carries a `tenant_id` claim. Agent policies compare `tenant_id = (select private.agent_tenant_id())`.

The token uses the existing `authenticated` role, not a new Postgres role: every policy is
`to authenticated`, and the agent policies simply match a different claim. A token with no `sub`
also cannot call `public.create_tenant` (it refuses with `42501`).

Minting the token (signing, expiry, how the Inngest run gets it) is M1 work and must follow the
current Supabase signing-key documentation. M0.2 only fixes the claim contract. A custom access
token hook must never add a top-level `tenant_id` to user tokens.

## Policy shape

Every policy is `to authenticated` (none for `anon`, so anon reads 0 rows), and every UPDATE
policy has both `using` and `with check`.

- **member**: `tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))`
- **owner**: member plus `and role = 'owner'`
- **agent**: `tenant_id = (select private.agent_tenant_id())`
- **own guest**: `guest_id in (select private.current_guest_ids())`
- **own conversation**: `conversation_id in (select id from public.conversation where guest_id in (select private.current_guest_ids()))`

| Table           | Members (owners and staff)                         | Owners only | Guest                                                                                                                                                                                                                                                                           | Agent token                                                               |
| --------------- | -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `tenant`        | (part 1)                                           | (part 1)    | none                                                                                                                                                                                                                                                                            | select own tenant (`id = agent_tenant_id()`)                              |
| `tenant_member` | (part 1)                                           | (part 1)    | none                                                                                                                                                                                                                                                                            | none                                                                      |
| `property`      | (part 1)                                           | (part 1)    | none (public listing views come in M1)                                                                                                                                                                                                                                          | select                                                                    |
| `property_unit` | (part 1)                                           | (part 1)    | none                                                                                                                                                                                                                                                                            | select                                                                    |
| `guest`         | select guests with a conversation in their tenants | -           | select, insert, update own row (`user_id = (select auth.uid())`)                                                                                                                                                                                                                | select guests with a conversation in its tenant                           |
| `guest_memory`  | select                                             | delete      | none                                                                                                                                                                                                                                                                            | select; insert, update only for a guest with a conversation in its tenant |
| `conversation`  | select, update                                     | delete      | select own; insert own with `status = 'open'`, a unit with chat available, not in a tenant the caller is a member of                                                                                                                                                            | select, update                                                            |
| `message`       | select; insert with `role = 'host'`                | -           | select own conversations; insert `role = 'guest'` into an own conversation (any status) while `unit_chat_available` holds for the conversation's unit (not null) and the caller is not a member of its tenant, `reply_to_message_id` null, `read_at` null, `created_at = now()` | select; insert with `role = 'assistant'`                                  |
| `message_turn`  | select                                             | -           | none                                                                                                                                                                                                                                                                            | select; insert for an `assistant` message of its tenant                   |
| `kb_document`   | select, insert, update                             | delete      | none                                                                                                                                                                                                                                                                            | select                                                                    |

- Guests never read `kb_document` (it holds door codes) nor `guest_memory`.
- The guest message insert matches (`tenant_id`, `conversation_id`) together against the guest's
  own conversations, so a guest cannot label a message with another tenant's id.
- `guest` has no delete policy: the row goes with the `auth.users` row.
- Guests never read `message_turn` (see below).
- `created_at = now()` in the guest insert is safe: the column default and the policy both use
  the transaction start time, so a defaulted insert passes and a guest can neither backdate a
  message nor make it arrive already read (`read_at` null).
- A guest posts into their own conversation whatever its status (there is no `closed` status,
  migration `20261214094327`).
- The guest conversation insert (`conversation_insert_guest`) requires the caller's own
  `guest_id`, `status = 'open'`, `property_unit_id is not null` and
  `public.unit_chat_available(property_unit_id)` (migration `20261214081135`) and, since migration
  `20261214094327`, `tenant_id not in (select private.member_tenant_ids())`, so a member cannot
  open a guest conversation on their own tenant's units through a direct PostgREST insert.
- The agent `guest_memory` insert and update policies check `conversation` for a thread of that
  guest in the agent's tenant. There is no recursion: `conversation` policies never read
  `guest_memory`.

## Column privileges

RLS limits rows, not columns, and Supabase grants table-wide UPDATE to `anon` and
`authenticated`. Where a row-level UPDATE policy alone would let a caller re-point a row, UPDATE
is revoked and granted back on the editable columns only:

- `guest`: update (`name`) only, so a guest cannot re-point `user_id` to another login.
- `conversation`: update (`status`) only, so a member or the agent cannot change `guest_id`
  (pushing a thread into another guest's view) nor `property_id`.
- `guest_memory`: update (`preferences_summary`) only, so memory is never re-pointed to another
  guest.
- `message`: no update and no delete for `anon` and `authenticated`. History is append-only for
  every caller but the service role.
- `message_turn`: no update and no delete for `anon` and `authenticated`.
- `kb_document`: table-wide UPDATE is kept. Members edit content and scope inside their tenant;
  the immutability trigger and the composite foreign keys hold the tenant.

Why `message_turn` is a separate table: guests, members and the agent token all connect as the
role `authenticated`, so `revoke select (turn_messages) ... from authenticated` would hide the
column from members and the agent too. RLS limits rows, not columns, so only a separate table
with member and agent policies and no guest policy gives "guests nothing, members and agent all".

## Why guests neither read nor write message_turn

Stored turn data is replayed into the model as tool calls and tool results. A guest who could
write it could forge a tool result (a fake price, a fake availability); a guest who could read it
could see a door code the agent read from `kb_document`. `message_turn` therefore has no guest
policy, and its insert policy requires an `assistant` message of the agent's tenant. The guest
message insert also requires `reply_to_message_id is null`: replies are reserved for assistant and
host messages.

## Recursion and the private helpers

The `guest` member and agent policies read `conversation`. If the `conversation` policies read
`guest` under RLS, Postgres raises `42P17` (infinite recursion). Guest-facing policies therefore
call `private.current_guest_ids()`, a `security definer` function that returns the caller's guest
id without RLS, the same way part 1 reads `tenant_member`.

Both helpers (`private.current_guest_ids()` and `private.agent_tenant_id()`, the latter invoker)
use `set search_path = ''`, have `revoke all ... from public` and `grant execute ... to
authenticated`, and live in the `private` schema, which PostgREST does not expose.

## Deliberately left out

- Guest update of `message.read_at` (D9 guest notification, M2): a column grant
  `update (read_at)` plus a guest policy on non-guest messages.
- The foreign key from `kb_document.source_unanswered_question_id` (M2, with
  `unanswered_question`).
- Realtime publication of `message` (M1).
- A vector index on `kb_document.embedding` and a public listing view (M1).
- `memory_fold` (M1 or later, when memory is ported).
- Agent write access to `kb_document` embeddings (decide in M1 whether the embedding job uses the
  agent token or the service role).

## Chat availability and reply rule (migration 20261214081135)

`supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql` (issue #19):

- One owned tenant per login (item 3) is documented in `tenant-core-schema.md`.
- Chat opt-in per unit (item 4):
  - `property_unit.chat_enabled boolean not null default false`. No grant change: owners and
    staff flip it through the existing `property_unit_update_member` policy.
  - `public.unit_chat_available(uuid)`: `security definer`, `search_path = ''`, granted to `anon`
    and `authenticated`. True only for an enabled unit of a tenant whose plan is not `free`; false
    for an unknown unit. It returns one boolean for one id and lists nothing, so a guest (who
    cannot read `property_unit` or `tenant`) learns nothing else.
  - `public.get_public_unit` also returns `chat_available`. The return type changed, so it was
    dropped and recreated (same grants).
  - `public.ensure_conversation` raises 42501 "chat is not available for this unit" for a unit
    without chat available.
  - `conversation_insert_guest` now also requires `property_unit_id is not null` and
    `public.unit_chat_available(property_unit_id)`, so a direct PostgREST insert cannot bypass the
    check in `ensure_conversation`.
- A reply points at a guest message (item 8): the trigger `message_reply_to_guest_message`
  (`private.ensure_reply_to_guest_message()`, before insert or update of `reply_to_message_id` on
  `message`) raises 23514 "a reply must point at a guest message" when the target is not a
  `guest` message. It is security invoker on purpose: RLS limits it to the caller's own tenant, so
  it never reveals another tenant's rows, and a cross-tenant attempt still fails with the RLS 42501. A target missing from that conversation hits the composite foreign key (23503).

## Hosts never chat on their own units, no closed status (migration 20261214094327)

`supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql` (issue #22):

- A member (owner or staff) of a tenant cannot open a guest conversation on that tenant's units.
  `public.ensure_conversation` raises 42501 "a host cannot chat on their own property" when the
  unit's tenant is in `private.member_tenant_ids()`. The check comes after the guest row check
  (a member without a guest row still gets P0002) and before the chat availability check.
  `conversation_insert_guest` adds `tenant_id not in (select private.member_tenant_ids())`, so a
  direct insert cannot bypass it. A host still chats as a guest on other tenants' units.
- The status set is `open`, `waiting_for_host`, `human`: one thread per guest per property, kept
  forever. Existing `closed` rows became `open`, `conversation_status_check` was recreated,
  `message_insert_guest` no longer checks the status, `ensure_conversation` no longer reopens
  and `private.reopen_closed_conversation` was dropped.

## Guest message insert re-checks chat (migration 20261214122144)

`supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql` (issue #24) recreates
`message_insert_guest`:

- Besides the earlier conditions, the conversation's `property_unit_id` must be not null and
  `public.unit_chat_available` must hold for it, and
  `tenant_id not in (select private.member_tenant_ids())`.
- So a guest can no longer post into an existing thread after chat is turned off, the plan drops
  to `free`, the unit is deleted (null unit) or the guest becomes a member of the tenant. Reading
  old messages is unchanged.
- Both helpers are security definer and read no table whose policy reads `message`, so there is
  no recursion.

## Tests

`tests.seed_two_tenants()` in `supabase/tests/00000-test-helpers.sql` now also creates:

- guest users X `00000000-0000-0000-0000-0000000000d1` (`guest-x@test.local`) and Y
  `00000000-0000-0000-0000-0000000000d2` (`guest-y@test.local`);
- guests X `00000000-0000-0000-0003-0000000000d1` and Y `00000000-0000-0000-0003-0000000000d2`;
- conversations A `00000000-0000-0000-0004-00000000000a` (tenant A, guest X, property A, unit A)
  and B `00000000-0000-0000-0004-00000000000b` (tenant B, guest Y, property B, no unit);
- messages: guest message A `00000000-0000-0000-0005-00000000000a` (client id
  `00000000-0000-0000-0007-00000000000a`) with assistant reply A
  `00000000-0000-0000-0005-0000000000aa`; guest message B `00000000-0000-0000-0005-00000000000b`
  (client id `00000000-0000-0000-0007-00000000000b`) with assistant reply B
  `00000000-0000-0000-0005-0000000000bb`;
- kb documents A `00000000-0000-0000-0006-00000000000a` (property A, whole property, `entry`) and B
  `00000000-0000-0000-0006-00000000000b` (property B, unit B, `faq`);
- guest memory (tenant A, guest X) and (tenant B, guest Y);
- one `message_turn` per assistant reply (`...0005-0000000000aa` tenant A, `...0005-0000000000bb`
  tenant B).

New helpers:

- `tests.authenticate_as_agent(p_tenant_id)`: act as an agent run of one tenant (claims
  `role = authenticated`, `tenant_id`, no `sub`).
- `tests.tables_with_rows_of_tenant(p_tenant_id)`: the `public` tables in which the current role
  sees at least one row of the tenant (every table with a `tenant_id` column, plus `tenant` by
  id). Reads `pg_catalog`, so new tenant tables are covered automatically.

New test files:

- `guest.test.sql`: a guest reads, creates and renames only their own profile; members and agents
  read only guests with a conversation in their tenant; `user_id` cannot be re-pointed.
- `guest_memory.test.sql`: per tenant, written by that tenant's agent, read by members, deleted
  by owners, never visible to guests; the agent cannot insert or update memory for a guest with
  no conversation in its tenant.
- `conversation.test.sql`: guests read their own threads and open new ones; members and the agent
  change the status; owners delete; no move to another guest, tenant or another property's unit;
  deleting a unit keeps the conversation and its messages with `property_unit_id` null.
- `message.test.sql`: guests write only `guest` messages in their own threads, never replies;
  members write `host`, the agent `assistant`; no update or delete; the idempotency UNIQUEs hold;
  the `turn_messages` column is gone; backdated and pre-read guest inserts are refused, a normal
  guest insert is stored with `now()` and null `read_at`; content limits per role; an assistant
  row without `reply_to_message_id` is refused; `closed` is refused by the status CHECK and a
  guest posts into a `human` thread.
- `guest_message_chat_rules.test.sql` (issue #24): chat turned off, a `free` plan, a deleted unit,
  a conversation without a unit and a new staff membership each refuse the guest message insert;
  reading the thread still works.
- `message_turn.test.sql`: guests read nothing; members and the agent read only their tenant's
  turn data; only the agent writes it, and only for an assistant message; no update or delete;
  tenant isolation.
- `kb_document.test.sql`: members read, insert and update; owners delete; the agent only reads;
  guests never see it; deleting a unit still removes its entries.
- `agent_token.test.sql`: an agent sees no row of the other tenant in any `public` table (from
  the catalog) and never `tenant_member`; it cannot write `tenant` or `property` nor create a
  tenant; a user token with a `tenant_id` claim does not act as an agent; a token with no `sub`
  and no `tenant_id` sees nothing.

`rls_enabled.test.sql` gains a catalog check: every `public` table with a `tenant_id` column has
its `<table>_tenant_id_immutable` trigger. It and `agent_token.test.sql` cover `message_turn`.
`property_unit.test.sql` (part 1) gains a line: `type = 'castle'` is refused.

Migration `20261214081135` adds `chat_availability.test.sql`: `chat_enabled` defaults to false;
`unit_chat_available` and `get_public_unit.chat_available` over flag and plan, for `anon` and an
unknown unit; `ensure_conversation` and a direct guest insert (also one without a unit) refused
for a unit without chat; owners and staff flip `chat_enabled` only in their own tenant and never
the plan; the function is security definer with an empty `search_path`. Adapted files:
`conversation.test.sql`, `ensure_conversation.test.sql` (`human` and `waiting_for_host` stay as
they are), `get_public_unit.test.sql` (`chat_available`) and
`message.test.sql` (the reply trigger).

Migration `20261214094327` adds `own_unit_chat.test.sql`: an owner and a staff member are refused
(42501) through `ensure_conversation` and a direct insert on their own tenant's unit and no row is
created; staff of tenant A and the owner of tenant B open a conversation on the other tenant's
unit (owner A too). Adapted files: `conversation.test.sql` and `message.test.sql` (`closed`
refused by the CHECK), `ensure_conversation.test.sql` (`closed` refused,
`private.reopen_closed_conversation` gone, `human` and `waiting_for_host` kept).

## Running the tests

Against this project's own local database only (ports 5453x):

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```
