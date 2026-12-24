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
- `specs/issue-32-adw-4f931f8c-sdlc_planner-guest-reply-agent-token.md`
- `specs/patch/patch-adw-4f931f8c-complete-step-15-docs.md`
- `specs/issue-40-adw-55c1327f-sdlc_planner-kb-embeddings-search-tool.md`
- `specs/patch/patch-adw-55c1327f-complete-step-14-docs.md`
- `specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md`
- `specs/patch/patch-adw-d0c8f3fa-complete-step-9-docs.md`
- `specs/issue-51-adw-2e8527d0-sdlc_planner-unanswered-questions-host-inbox.md`
- `specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md`
- `specs/issue-279-adw-d745eeb0-sdlc_planner-kb-review-confirmations.md`
- `specs/patch/patch-adw-d745eeb0-complete-step-7-docs.md`
- `specs/issue-299-adw-c839e752-sdlc_planner-host-write-to-guest.md`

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
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql`: per-conversation agent
  token, narrowed agent policies, `save_assistant_reply`, `unanswered_guest_messages` and the
  sweeper index (issue #32, see below).
- `supabase/migrations/20261223115704_free_plan_guest_messaging.sql`: guest messages on every plan,
  `message.to_host` and the guest rate limits (issue #267, see below).
- `supabase/migrations/20261223141059_kb_document_confirmed_at.sql`: `kb_document.confirmed_at`, the
  review rule, `confirm_kb_entry` and the monthly email's functions (issue #279, see below).
- `supabase/migrations/20261224163359_host_send_message.sql`: `send_host_message` and the host rate
  limit (issue #299, see below).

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
- `conversation`: one thread between a guest and a host about one unit. `status` is `open`
  (default), `waiting_for_host` or `human`. One thread per guest per unit (UNIQUE `conversation_guest_id_property_unit_id_key`), kept forever; `property_id` stays for the composite foreign keys and the host inbox. Composite foreign keys (`tenant_id`,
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
  browser with `crypto.randomUUID()` on send), `reply_to_message_id`, `read_at`, `created_at`,
  `to_host` (not null, default false: the guest message was sent while the tenant was on Free, so the
  host answers it and the agent never does; set by a trigger, issue #267).
  - Check `message_content_length`: `content` is 1 to 4000 characters for `guest`, 1 to 20000
    for other roles.
  - Check `message_assistant_has_reply_to`: an `assistant` row must carry `reply_to_message_id`,
    so the partial one-reply UNIQUE below always applies (it treats nulls as distinct).
  - Check `message_guest_has_client_message_id`: a guest message must carry a client id, or it
    would bypass the retry UNIQUE.
  - Check `message_to_host_is_guest`: only a guest message can be `to_host`.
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
    (`tenant_id`, `conversation_id`, `reply_to_message_id`) where it is not null. Partial index
    `message_guest_conversation_id_created_at_idx` on (`conversation_id`, `created_at`) where
    `role = 'guest'`, for the rate count, and `message_host_conversation_id_created_at_idx`, the same
    where `role = 'host'`.
- `message_turn`: the model tool calls and results of one assistant message, replayed into the
  next model call. It can hold a door code read from `kb_document`. Columns `message_id` (primary
  key), `tenant_id`, `conversation_id`, `turn_messages jsonb not null`, `created_at`. Composite
  foreign key (`tenant_id`, `conversation_id`, `message_id`) to
  `message (tenant_id, conversation_id, id)` (cascade). Index (`tenant_id`, `conversation_id`).
  Append-only. Existing `message.turn_messages` values were copied over before that column was
  dropped.
- `kb_document`: a host's private knowledge base entry for a property, or for one unit
  (`property_unit_id` null means the whole property). `kind` is `entry` (default) or `faq`;
  `title` 1 to 200 visible characters; `body` not blank; `embedding vector(1536)`, `content_hash`
  (set by `kb_document_write_guard`), `embedded_hash`; `updated_at` maintained by `kb_document_set_updated_at`;
  `confirmed_at` (not null, default `now()`, set by triggers, see below). The same two composite
  foreign keys as `conversation`, except that both cascade: deleting a unit removes its entries.
  UNIQUE `source_unanswered_question_id` (the question a host
  answered to create the FAQ, D9): one knowledge base entry per answered question, even after a
  double click; its foreign key arrives with `unanswered_question` in M2. UNIQUE (`tenant_id`,
  `id`) for future child tables. No vector index, on purpose (migration `20261215094411`).

`guest_memory`, `conversation`, `message`, `message_turn` and `kb_document` each have a
`<table>_tenant_id_immutable` trigger calling `private.prevent_tenant_id_change()` (see
Invariants in `tenant-core-schema.md`).

## Agent token

An agent run (Inngest, no user) acts with a JWT whose claims are `role = authenticated`,
`aud = authenticated`, a top-level `tenant_id`, a top-level `conversation_id` and **no `sub`**. It
is signed ES256 with a `kid` header, and `exp` is at most 5 minutes after `iat`.

- `private.agent_tenant_id()` returns that `tenant_id` only when `sub` is null, and null
  otherwise, so a user token can never act as an agent even if it carries a `tenant_id` claim.
- `private.agent_conversation_id()` (sql, stable, security invoker, empty `search_path`, execute
  to `authenticated` only) returns the `conversation_id` claim as uuid only when `sub` is null and
  `tenant_id` is not null, and null otherwise (a user token, or a tenant-only token with no
  `conversation_id`).

Agent policies on `tenant`, `property`, `property_unit` and `kb_document` compare `tenant_id`
only; those on `conversation`, `message`, `message_turn` and `guest_memory` also require the
token's conversation (migration `20261214204355`, see below).

The token uses the existing `authenticated` role, not a new Postgres role: every policy is
`to authenticated`, and the agent policies simply match a different claim. A token with no `sub`
also cannot call `public.create_tenant` (it refuses with `42501`). A custom access token hook must
never add a top-level `tenant_id` to user tokens.

Minting, the signing key, local setup and the hosted checklist:
`apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`.

## Policy shape

Every policy is `to authenticated` (none for `anon`, so anon reads 0 rows), and every UPDATE
policy has both `using` and `with check`.

- **member**: `tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))`
- **owner**: member plus `and role = 'owner'`
- **agent** (tenant-wide): `tenant_id = (select private.agent_tenant_id())`
- **agent conversation**: `tenant_id = (select private.agent_tenant_id()) and conversation_id = (select private.agent_conversation_id())`
  (`id = ...` on `conversation`; on `guest_memory`, `guest_id in (select c.guest_id from public.conversation c where c.id = (select private.agent_conversation_id()) and c.tenant_id = guest_memory.tenant_id)`)
- **own guest**: `guest_id in (select private.current_guest_ids())`
- **own conversation**: `conversation_id in (select id from public.conversation where guest_id in (select private.current_guest_ids()))`

| Table           | Members (owners and staff)                         | Owners only | Guest                                                                                                                                                                                                                                                                           | Agent token                                                               |
| --------------- | -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `tenant`        | (part 1)                                           | (part 1)    | none                                                                                                                                                                                                                                                                            | select own tenant (`id = agent_tenant_id()`)                              |
| `tenant_member` | (part 1)                                           | (part 1)    | none                                                                                                                                                                                                                                                                            | none                                                                      |
| `property`      | (part 1)                                           | (part 1)    | none (public listing views come in M1)                                                                                                                                                                                                                                          | select                                                                    |
| `property_unit` | (part 1)                                           | (part 1)    | none                                                                                                                                                                                                                                                                            | select                                                                    |
| `guest`         | select guests with a conversation in their tenants | -           | select, insert, update own row (`user_id = (select auth.uid())`)                                                                                                                                                                                                                | select the guest of the token's conversation (through `conversation` RLS) |
| `guest_memory`  | select                                             | delete      | none                                                                                                                                                                                                                                                                            | select, insert, update only for the guest of the token's conversation     |
| `conversation`  | select, update                                     | delete      | select own; insert own with `status = 'open'`, `created_at = now()`, a unit with chat available, not in a tenant the caller is a member of                                                                                                                                      | select, update the token's conversation only                              |
| `message`       | select; insert with `role = 'host'`                | -           | select own conversations; insert `role = 'guest'` into an own conversation (any status) while `unit_chat_available` holds for the conversation's unit (not null) and the caller is not a member of its tenant, `reply_to_message_id` null, `read_at` null, `created_at = now()` | select the token's conversation; insert `role = 'assistant'` into it      |
| `message_turn`  | select                                             | -           | none                                                                                                                                                                                                                                                                            | select the token's conversation; insert for an `assistant` message of it  |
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
  open a guest conversation on their own tenant's units through a direct PostgREST insert. Since
  migration `20261223115704` it also requires `created_at = now()`, so a guest cannot backdate a
  conversation past the 24 hour count.
- The agent `guest_memory` select, insert and update policies check `conversation` for the
  token's conversation (migration `20261214204355`): only the guest of that thread. There is no recursion: `conversation` policies never read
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
- `kb_document` (migration `20261215094411`): insert (`id`, `tenant_id`, `property_id`,
  `property_unit_id`, `kind`, `title`, `body`, `source_unanswered_question_id`) and update
  (`tenant_id`, `property_id`, `property_unit_id`, `kind`, `title`, `body`, `embedding`,
  `embedded_hash`) to `authenticated`. Nobody but the trigger sets `content_hash`. Members edit
  content and scope inside their tenant; the immutability trigger and the composite foreign keys
  hold the tenant. Migration `20261217102704` adds `secret` to the `authenticated` insert and
  update grants, so members may set it. Migration `20261223141059` adds `confirmed_at` to the
  `authenticated` update grant, with no insert grant: a new entry takes the default.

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
- A public listing view of `kb_document` (M1).
- `memory_fold` (M1 or later, when memory is ported).

The foreign key from `kb_document.source_unanswered_question_id` now exists (migration
`20261215154834`, issue #51): see `supabase/app_docs/unanswered-question-inbox.md`.

## Chat availability and reply rule (migration 20261214081135)

`supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql` (issue #19):

- One owned tenant per login (item 3) is documented in `tenant-core-schema.md`.
- Chat opt-in per unit (item 4):
  - `property_unit.chat_enabled boolean not null default false`. No grant change: owners and
    staff flip it through the existing `property_unit_update_member` policy.
  - `public.unit_chat_available(uuid)`: `security definer`, `search_path = ''`, granted to `anon`
    and `authenticated`. True for a unit with `chat_enabled`, on every plan (until migration
    `20261223115704` the plan also had to be other than `free`); false for an unknown unit. It returns one boolean for one id and lists nothing, so a guest (who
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
- The status set is `open`, `waiting_for_host`, `human`: one thread per guest per unit (since migration 20261215104621), kept
  forever. Existing `closed` rows became `open`, `conversation_status_check` was recreated,
  `message_insert_guest` no longer checks the status, `ensure_conversation` no longer reopens
  and `private.reopen_closed_conversation` was dropped.

## Guest message insert re-checks chat (migration 20261214122144)

`supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql` (issue #24) recreates
`message_insert_guest`:

- Besides the earlier conditions, the conversation's `property_unit_id` must be not null and
  `public.unit_chat_available` must hold for it, and
  `tenant_id not in (select private.member_tenant_ids())`.
- So a guest can no longer post into an existing thread after chat is turned off, the unit is
  deleted (null unit) or the guest becomes a member of the tenant. Reading old messages is
  unchanged. A plan change to `free` does not close the thread (since migration `20261223115704`):
  the message goes to the host.
- Both helpers are security definer and read no table whose policy reads `message`, so there is
  no recursion.

## Per-conversation agent token, assistant reply and sweeper (migration 20261214204355)

`supabase/migrations/20261214204355_agent_conversation_token_reply.sql` (issue #32):

- Why: D4 decision M1.3. A bug or a prompt injection in one chat cannot read or write another
  guest's thread of the same host.
- The agent policies on `conversation` (select, update), `message` (select, insert),
  `message_turn` (select, insert) and `guest_memory` (select, insert, update) were recreated with
  the **agent conversation** shape above. Those on `tenant`, `property`, `property_unit` and
  `kb_document` stay tenant-wide: the agent needs the host's facts. `guest_select_agent` reads
  `public.conversation` under RLS, so it narrows to the conversation's guest without a change.
- `public.save_assistant_reply(reply_to_message_id uuid, content text, turn jsonb) returns
public.message`: plpgsql, security invoker, empty `search_path`, the agent's only write path for
  a reply. It raises `42501` when the token has no tenant or no conversation, or when the guest
  message is not visible. It returns the existing assistant reply when there is one; otherwise it
  inserts the assistant row (tenant and conversation from the guest row,
  `on conflict (reply_to_message_id) where role = 'assistant' do nothing`) and, only when a row was
  inserted, one `message_turn` with `turn` as `turn_messages`. It then re-selects and returns the
  reply, so two calls leave one row. `turn` shape: `{messages, model, input_tokens,
output_tokens, started_at, finished_at, fallback}`. Execute revoked from `public` and `anon`,
  granted to `authenticated`.
- `public.unanswered_guest_messages(min_age default '1 minute', max_age default '1 hour',
max_rows default 100)` returns `(tenant_id, conversation_id, message_id)`: the newest guest
  message per conversation aged between `min_age` and `max_age`, with no assistant reply, on a
  unit with `unit_chat_available`, at most `least(max_rows, 500)` rows, ids only. Security
  invoker; execute granted to `service_role` only (revoked from `public`, `anon` and
  `authenticated`). Used by the GCA sweeper. Since migration `20261223115704` a conversation whose
  newest guest message is `to_host` is skipped, also after an upgrade. The check is on the newest
  message only, so an older message sent on a paid plan never surfaces behind it.
- Index `message_guest_created_at_idx` on `message (created_at) where role = 'guest'`, for the
  sweeper.

## Tenant token write path for kb_document embeddings (migration 20261215094411)

- Migration `supabase/migrations/20261215094411_kb_embeddings_match_kb.sql` (issue #40, D2, D4)
  drops `property_unit.content_hash`, `embedded_hash` and `embedding`: unit facts go into the
  prompt in full, only `kb_document` is embedded.
- `private.kb_document_content_hash(title, body)`: sha256 hex of
  `jsonb_build_array(title, body)::text` (the array keeps "a|b" + "c" and "a" + "b|c" apart).
  Existing rows were backfilled with `kb_document_set_updated_at` disabled.
- Trigger `kb_document_write_guard` (`private.kb_document_before_write()`, before insert or
  update, sorts after `kb_document_set_updated_at`):
  - always recomputes `content_hash`, so a forged value is overwritten;
  - the tenant token (agent tenant id, no conversation id) gets `42501` if it changes `title`,
    `body`, `kind`, `property_id`, `property_unit_id` or `source_unanswered_question_id`, and since
    later migrations `secret` or `confirmed_at`;
  - a member or a conversation token gets `42501` if it changes `embedding` or `embedded_hash`;
  - `service_role` and `postgres` pass;
  - an update that changes only the embedding columns keeps `updated_at`, so the dashboard's
    optimistic locking sees no host edit.
- Why a trigger: members and agent tokens share the `authenticated` role, so column grants cannot
  give the tenant token a column members lack.
- Policy `kb_document_update_tenant_token`: update, `using` and `with check`
  `tenant_id = private.agent_tenant_id()` and `private.agent_conversation_id() is null`. The
  per-conversation token has no write on `kb_document`. The embedding job saves with
  compare-and-set on `content_hash`.
- `public.match_kb(...)`: security invoker, execute to `authenticated` only; RLS
  (`kb_document_select_agent`, `kb_document_select_member`) decides the tenant. Details in
  `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md`.
- `public.stale_kb_documents(max_rows default 100)` (ids, tenant and hash; at most 500) lists the
  newest edit first (`order by updated_at desc, id`, migration
  `20261215115400_stale_kb_documents_newest_first.sql`, issue #48) so entries that keep failing
  cannot starve new edits. It and `public.kb_document_tenant(kb_document_id)` are security invoker,
  with execute to `service_role` only.

## One conversation per guest per unit (migration 20261215104621_conversation_per_unit)

`supabase/migrations/20261215104621_conversation_per_unit.sql` (issue #44, D2, D3):

- Chat availability, the guest insert policies and the agent's facts all read
  `conversation.property_unit_id`, but the UNIQUE was per property, so a second unit of a
  property reused the first unit's thread.
- `conversation_guest_id_property_id_key` is dropped and
  `conversation_guest_id_property_unit_id_key UNIQUE (guest_id, property_unit_id)` added.
  `property_id` stays (composite foreign keys, host inbox by property, existing indexes).
- Null rule: nulls never collide in the UNIQUE, so a guest may hold several threads whose unit
  was deleted. That is fine: such a thread accepts no new message (`message_insert_guest`
  requires `unit_chat_available`), it is history only.
- `private.assert_unique_unit_conversations()`: security invoker, revoked from `public`, `anon`
  and `authenticated`. Raises if any non-null `(guest_id, property_unit_id)` pair has more than
  one row; the migration calls it before swapping the constraint, so it refuses to apply until
  duplicates are merged by hand. A function so pgTAP can prove it fires.
- `public.ensure_conversation(property_unit_id)`: `create or replace` with the same signature,
  security and checks; the insert now uses
  `on conflict on constraint conversation_guest_id_property_unit_id_key do nothing` (named,
  because the parameter name makes a column list ambiguous) and the final select is by
  `guest_id` and `property_unit_id`. Two racing first messages on one unit still open one thread.

## Guest send and Realtime (migration 20261214195818)

`supabase/migrations/20261214195818_guest_send_message_realtime.sql` (issue #28, D3). The web side
is described in `apps/web/app_docs/guest-messages.md`.

- `public.send_guest_message(conversation_id, client_message_id, content)` is security invoker
  and adds no rule of its own: RLS `message_insert_guest` stays the only gate. Execute is granted
  to `authenticated` only (revoked from `public` and `anon`).
- On a retry it first looks up the caller's stored row for `(conversation_id, client_message_id)`
  and returns it, even when chat has since been turned off. Otherwise it reads `tenant_id` from the
  conversation row (never from the caller) and inserts with
  `on conflict on constraint message_conversation_id_client_message_id_key do nothing`, then returns
  the stored row, so a retry never duplicates or errors.
- It raises 42501 when there is no logged-in user, when the conversation is not visible to the
  caller ("conversation not found"), or when the `message_insert_guest` policy refuses the insert.
- Since migration `20261223115704` the insert can also raise `PT429` (the message limit). A retry
  returns the stored row first, so it is never limited.
- `public.message` is in the `supabase_realtime` publication. Realtime evaluates the SELECT
  policies (`message_select_guest`, `message_select_member`, `message_select_agent`) for each
  subscriber, so a subscriber only receives rows they could read.
- `public.message_turn` (the agent's tool results) is deliberately not published; see "Why guests
  neither read nor write message_turn" above.

## Guest messaging on every plan and the rate limit (migration 20261223115704)

`supabase/migrations/20261223115704_free_plan_guest_messaging.sql` (issue #267, D3, D8). The web side
is in `apps/web/app_docs/guest-messages.md`. All trigger functions here are security definer with an
empty `search_path`.

- `message_guest_before_insert` (`private.guest_message_before_insert()`, before insert of a `guest`
  message):
  1. Locks the conversation.
  2. Refuses the 21st guest message of the conversation in one hour. A client id that is already
     stored is left to the UNIQUE, not counted.
  3. Sets `to_host` to whether the tenant's plan is `free` at that moment, whatever the caller sent.
- `conversation_guest_before_insert` (`private.guest_conversation_before_insert()`, before insert of a
  conversation): refuses a guest's 4th new conversation in 24 hours. An existing thread is never
  refused.
- `message_guest_to_inbox` (after insert of a `to_host` message) puts the message in the host's Inbox:
  see `unanswered-question-inbox.md`.

A refusal is SQLSTATE `PT429`, which PostgREST answers as HTTP 429. `DETAIL` holds the whole seconds
to wait.

Who is counted: only the thread's own guest. Another user falls through to the RLS refusal (42501) and
learns nothing about the thread. The service role has no `auth.uid()` and is not limited, but its
guest messages still get `to_host`.

Lock order, to keep when changing any of these functions:

- Conversation, then question. `answer_unanswered_question` locks the question and then inserts a host
  message, whose foreign key takes a key share lock on the conversation.
- Unit (`for key share`), then guest. This is the order of `create_booking_hold`.
- The conversation and guest locks are `FOR NO KEY UPDATE`, never `FOR UPDATE`. `FOR UPDATE` conflicts
  with a key share lock, so a host answer and a guest message at the same moment could deadlock.

## kb_document.secret (migration 20261217102704)

- Migration `supabase/migrations/20261217102704_kb_document_secret.sql` (issue #130) adds
  `kb_document.secret boolean not null default false`: the host marks an entry as holding codes,
  passwords or other access details.
- Members (`authenticated`) get insert and update on `secret`; the RLS policies are unchanged, so
  only members of the entry's tenant can set it.
- The tenant token may not: `private.kb_document_before_write` adds `secret` to its forbidden
  list, so the tenant token still may change only `embedding` and `embedded_hash` (`42501`
  otherwise). The rest of the function is unchanged.
- The agent's conversation token reads `secret` through the existing `kb_document_select_agent`
  policy (tenant-wide) and never sends one unit's values from such entries to a guest of another
  unit. Details in
  `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`.
- Tests: `supabase/tests/kb_document_secret.test.sql`.

## kb_document.confirmed_at (migration 20261223141059)

- Migration `supabase/migrations/20261223141059_kb_document_confirmed_at.sql` (issue #279) adds
  `kb_document.confirmed_at timestamptz not null default now()`: when a host last edited the entry
  or confirmed that it is still true. Existing rows were backfilled from `updated_at` with
  `kb_document_set_updated_at` disabled.
- Trigger `kb_document_confirm_on_edit` (before update of `title`, `body`, `kind`,
  `property_unit_id`, `secret`) confirms on every edit, even with unchanged values. It is a column
  list, so an embedding save and the set null on `source_unanswered_question_id` do not confirm.
- Trigger `kb_document_still_true` (`before update of confirmed_at`) replaces the value with
  `now()` for `authenticated`, and keeps `updated_at` unless the entry itself changed in the same
  request.
- Triggers of the same timing fire in name order, and the names rely on it:
  `kb_document_confirm_on_edit`, `kb_document_set_updated_at`, `kb_document_still_true` (restores
  what `set_updated_at` wrote), `kb_document_tenant_id_immutable`, `kb_document_write_guard` (sees
  the final `confirmed_at`). Do not rename them.
- The tenant token may not change it: `confirmed_at` is in the forbidden list of
  `private.kb_document_before_write` (`42501`).
- Functions and grants:
  - `private.kb_review_due(confirmed_at, as_of default now())`: the only place with the 6 months.
    Execute to `authenticated` and `service_role`.
  - `public.kb_review_due(kb_document)`: its PostgREST computed field. Security invoker, execute to
    `authenticated`.
  - `public.confirm_kb_entry(uuid)`: the Still true button. Security invoker, execute to
    `authenticated`. Returns the property id, null when the entry is not found or not the caller's.
  - `private.queue_kb_review_emails(as_of)`, its wrapper `public.queue_kb_review_emails()` and
    `public.outbox_kb_review_email(tenant_id)` (security definer, for `auth.users`): service role
    only. Details in `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.
- Tests: `supabase/tests/kb_review.test.sql` and `supabase/tests/kb_review_backfill.test.sql`.

## Host message without a question (migration 20261224163359)

`supabase/migrations/20261224163359_host_send_message.sql` (issue #299, D3, D9). The web side is in
`apps/web/app_docs/host-inbox.md`.

- `public.send_host_message(conversation_id, client_message_id, content)`: security invoker, empty
  `search_path`, execute to `authenticated` only. Returns the stored `message` row.
  - `42501` unless the caller is a member of the conversation's tenant. The check is explicit, because a
    guest can also see their own conversation, and it comes before any stored message is looked up.
    `message_insert_host` is the second gate.
  - `22023` for content that is not 1 to 4000 characters after trimming, or a null client id.
  - A retry returns the stored row. Only a `host` message without `reply_to_message_id` counts as one;
    a client id used by any other message raises `23505`.
  - An open question stays open. No assistant work follows.
- `message_host_before_insert` (`private.host_message_before_insert()`, security definer, before insert
  of a `host` message) refuses the 21st host message of a conversation in one hour with `PT429`, also
  for a direct insert, and sets `created_at` to `now()`. Answers count, but an answer to an open question
  is never refused. A non-member falls through to the RLS refusal. Without `auth.uid()` (the service role)
  nothing is limited.
- `message_host_outbox` queues the guest email for these messages too.
- Lock order: the trigger returns for an answer **before** it locks the conversation.
  `answer_unanswered_question` already holds the question then, and a guest message locks the
  conversation and then the question, so the two would deadlock. The lock is `FOR NO KEY UPDATE`.

## match_kb exclusion and match_kb_private_shared (migration 20261217173805)

- Migration `supabase/migrations/20261217173805_match_kb_private_shared.sql` (issue #149). A ticked
  whole-property entry (`secret = true`, `property_unit_id is null`), a private shared entry, is
  never returned to the agent; it learns only the entry's id and rank and escalates the guest's
  question. No data changes.
- The old five-argument `public.match_kb(extensions.vector, uuid, uuid, integer, double precision)`
  is dropped and recreated with six arguments: `(query_embedding, property_id, property_unit_id,
match_count default 5, min_similarity default 0.3, exclude_private_shared boolean default true)`.
  The body, return columns (`id, title, body, property_unit_id, similarity`), `security invoker`
  and `search_path = ''` are unchanged; the only addition is
  `and not (exclude_private_shared and k.secret and k.property_unit_id is null)`. The grants are
  the same: all revoked from `public` and `anon`, execute to `authenticated`.
- `public.match_kb_private_shared(query_embedding, property_id, property_unit_id, match_count
default 5, min_similarity default 0.3)` returns `(id uuid, rank integer)` only, never title or
  body: the ticked whole-property entries among the unfiltered top `match_count` rows (same scope,
  similarity floor, order by distance then id, and clamp to 1..20 as `match_kb`), with their
  `row_number()` rank among all those rows, ordered by rank. It is `security invoker`, so the
  caller's RLS (`kb_document_select_agent`, `kb_document_select_member`) limits it to the caller's
  tenant. Grants: all revoked from `public` and `anon`, execute to `authenticated`.
- Agent use: `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md` and
  `tenant-agent-kb-search.md`.
- Tests: `supabase/tests/match_kb_private_shared.test.sql` (new); `supabase/tests/match_kb.test.sql`
  now checks `anon` against the six-argument signature.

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
  `role = authenticated`, `tenant_id`, no `sub`). It stays a tenant-only token.
- `tests.authenticate_as_agent(p_tenant_id, p_conversation_id)` (migration `20261214204355`): act
  as an agent run of one conversation (claims `role`, `tenant_id`, `conversation_id`, no `sub`).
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
- `guest_message_chat_rules.test.sql` (issues #24, #267): chat turned off, a deleted unit, a
  conversation without a unit and a new staff membership each refuse the guest message insert;
  reading the thread still works. A `free` plan accepts the insert and sends it to the host.
- `message_turn.test.sql`: guests read nothing; members and the agent read only their tenant's
  turn data; only the agent writes it, and only for an assistant message; no update or delete;
  tenant isolation.
- `kb_document.test.sql`: members read, insert and update; owners delete; the conversation token
  only reads; the tenant token's body update throws `42501`; guests never see it; deleting a unit
  still removes its entries.
- `agent_token.test.sql`: an agent sees no row of the other tenant in any `public` table (from
  the catalog) and never `tenant_member`; it cannot write `tenant` or `property` nor create a
  tenant; a user token with a `tenant_id` claim does not act as an agent; a token with no `sub`
  and no `tenant_id` sees nothing.

`rls_enabled.test.sql` gains a catalog check: every `public` table with a `tenant_id` column has
its `<table>_tenant_id_immutable` trigger. It and `agent_token.test.sql` cover `message_turn`.
`property_unit.test.sql` (part 1) gains a line: `type = 'castle'` is refused.

Migration `20261214081135` adds `chat_availability.test.sql`: `chat_enabled` defaults to false;
`unit_chat_available` and `get_public_unit.chat_available` follow the flag on `free` and `pro` (issue
#267), for `anon` and an unknown unit; a `free` plan opens a conversation when chat is on; `ensure_conversation` and a direct guest insert (also one without a unit) refused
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

Migration `20261214204355` adds `agent_conversation_token.test.sql` (an agent reads only its
conversation's messages and turns, its tenant's `tenant`, property, units and kb, nothing of
tenant B, only guest X and X's memory; it cannot write into conversation A2; a mismatched pair
sees nothing; a token with `sub` gets no agent access; `agent_conversation_id()` is null with
`sub`), `save_assistant_reply.test.sql` (one row and one turn on two calls; `42501` for another
conversation, a tenant-only token or a guest; `23514` for a non-guest reply target) and
`unanswered_guest_messages.test.sql` (age window, answered, newer message, chat off, `max_rows`,
only `service_role` may execute). Adapted to the two-argument helper: `agent_token.test.sql`
(plus: a tenant-only token sees only `tenant`, `property`, `property_unit` and `kb_document`),
`conversation.test.sql`, `guest.test.sql`, `guest_memory.test.sql`, `message.test.sql` and
`message_turn.test.sql`.

Migration `20261215094411` adds `kb_embedding.test.sql` (content hash, forged hash overwritten,
compare-and-set, `updated_at` kept, the tenant token cannot change the text, tenant B updates 0
rows, the conversation token updates 0 rows, members get `42501` on the embedding columns and
`content_hash`, `stale_kb_documents` and `kb_document_tenant` executable by the service role
only), `match_kb.test.sql` (isolation with "The gate code is 4471.", unit scoping, null embedding,
threshold, order, limit, `anon` and guest) and `property_unit_embedding_dropped.test.sql`.

Migration `20261217173805` adds `match_kb_private_shared.test.sql` (16 tests): `match_kb` with the
default and with `exclude_private_shared => true` never returns a ticked whole-property entry, but
still returns the unticked whole-property entry and the unit's own ticked entry; with `false` it
returns it; a unit never gets another unit's ticked entry; `match_kb_private_shared` returns only
the ticked whole-property id, ranked after the entries above it, nothing outside `match_count` or
below `min_similarity`, and clamps `match_count` above 20; tenant B's conversation token never
gets tenant A's private shared entry while A's finds its own; `anon` cannot run it. In
`match_kb.test.sql` the `anon` privilege check uses the six-argument signature.

Migration `20261215104621` adds `conversation_per_unit.test.sql`: same guest and unit give one
conversation, two units of one property give two, another guest on the same unit gets their own,
the `(guest_id, property_unit_id)` UNIQUE, and the duplicate guard raises. Adapted:
`conversation.test.sql` and `ensure_conversation.test.sql` assert the new UNIQUE (another unit of
the same property now returns a different conversation).

Migration `20261223115704` adds:

- `guest_rate_limit.test.sql`: both limits on Free and Pro, the seconds in `DETAIL`, only the last
  hour counts, a retry at the limit returns the stored row, a backdated conversation is refused, and
  another guest gets the RLS refusal.
- `free_plan_guest_messages.test.sql`: `to_host` per message, one Inbox item and one email for several
  messages, a new item after an answer or a dismissal, nothing for the agent or its sweeper, and the
  upgrade and downgrade cases.
- `guest_messages_concurrent.test.sql` (real overlaps through `dblink`): two first messages make one
  item, two messages at 19 of 20 or two chats at 2 of 3 never both pass, and there is no deadlock with
  a host answer or a booking hold.

`send_guest_message.test.sql` and `unanswered_guest_messages.test.sql` were adapted to `to_host`.

Migration `20261224163359` adds:

- `send_host_message.test.sql`: members only (another tenant, the guest and an agent token get 42501),
  one row and one email per client id, no assistant work, the rate limit, and answers at the limit.
- `host_messages_concurrent.test.sql` (through `dblink`): two messages at 19 of 20 never both pass, a
  double send stores one message, and an answer and a guest message do not deadlock.

## Running the tests

Against this project's own local database only (ports 5453x):

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```
