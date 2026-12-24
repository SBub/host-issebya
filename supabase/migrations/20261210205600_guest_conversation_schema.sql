-- M0.2 guest, conversation, message and knowledge base schema
-- (docs/design/multi-tenant.md D2, D3, D4, D9).
--
-- Decisions fixed here:
-- - `guest` is not a tenant table: one profile per login (Supabase Auth email OTP) across all
--   hosts, so it has no tenant_id. Every other new table carries tenant_id (D1).
-- - Composite foreign keys include tenant_id (and property_id where a unit is named), so no row
--   can point at another tenant's row, nor at a unit of a different property of the same tenant.
-- - Idempotency lives in UNIQUE constraints (D3): one thread per guest per property, one guest
--   message per browser client id per conversation, one assistant reply per guest message.
-- - The agent identity (D4, option 1) is a JWT with role authenticated, a top-level tenant_id
--   claim and no sub. Its policies live in the next migration.
-- RLS and policies live in the next migration; nothing here is reachable by anon or
-- authenticated until those policies exist.

-- property_unit (existing) ---------------------------------------------------------------------
-- Target of the three-column foreign keys below: a unit named by a conversation or a knowledge
-- base entry must belong to the same tenant and the same property.

alter table public.property_unit
  add constraint property_unit_tenant_id_property_id_id_key unique (tenant_id, property_id, id);

-- guest ----------------------------------------------------------------------------------------

create table public.guest (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Email OTP gives no name; the guest may give one later.
  name text null check (name is null or char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint guest_user_id_key unique (user_id)
);

comment on table public.guest is 'A guest profile, one per login, shared across every host the guest talks to.';

-- guest_memory ---------------------------------------------------------------------------------

create table public.guest_memory (
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  guest_id uuid not null references public.guest (id) on delete cascade,
  preferences_summary text not null default '',
  updated_at timestamptz not null default now(),
  primary key (tenant_id, guest_id)
);

-- Covers the cascade from guest.
create index guest_memory_guest_id_idx on public.guest_memory (guest_id);

create trigger guest_memory_set_updated_at
  before update on public.guest_memory
  for each row execute procedure extensions.moddatetime (updated_at);

create trigger guest_memory_tenant_id_immutable
  before update of tenant_id on public.guest_memory
  for each row execute function private.prevent_tenant_id_change();

comment on table public.guest_memory is 'What the agent remembers about a guest, kept per tenant: one host never reads another host''s notes.';

-- conversation ---------------------------------------------------------------------------------

create table public.conversation (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  guest_id uuid not null references public.guest (id) on delete cascade,
  property_id uuid not null,
  property_unit_id uuid null,
  status text not null default 'open'
    check (status in ('open', 'waiting_for_host', 'human', 'closed')),
  created_at timestamptz not null default now(),
  constraint conversation_property_fkey foreign key (tenant_id, property_id)
    references public.property (tenant_id, id) on delete cascade,
  -- MATCH SIMPLE: skipped while property_unit_id is null; when set, the unit must be in the same
  -- tenant and the same property.
  constraint conversation_property_unit_fkey foreign key (tenant_id, property_id, property_unit_id)
    references public.property_unit (tenant_id, property_id, id) on delete cascade,
  -- One thread per guest per property (D3).
  constraint conversation_guest_id_property_id_key unique (guest_id, property_id),
  -- Target of the composite foreign key from message.
  constraint conversation_tenant_id_id_key unique (tenant_id, id)
);

create index conversation_tenant_id_property_id_idx
  on public.conversation (tenant_id, property_id);
create index conversation_tenant_id_property_id_property_unit_id_idx
  on public.conversation (tenant_id, property_id, property_unit_id);

create trigger conversation_tenant_id_immutable
  before update of tenant_id on public.conversation
  for each row execute function private.prevent_tenant_id_change();

comment on table public.conversation is 'One chat thread between a guest and a host about one property.';

-- message --------------------------------------------------------------------------------------

create table public.message (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  conversation_id uuid not null,
  role text not null check (role in ('guest', 'assistant', 'host')),
  content text not null,
  -- Model tool calls and results of an assistant turn, replayed into the next model call.
  turn_messages jsonb null,
  -- Created by the browser (crypto.randomUUID()) when the guest presses send (D3).
  client_message_id uuid null,
  reply_to_message_id uuid null,
  read_at timestamptz null,
  created_at timestamptz not null default now(),
  -- A guest message without a client id would bypass the retry UNIQUE below.
  constraint message_guest_has_client_message_id
    check (role <> 'guest' or client_message_id is not null),
  constraint message_conversation_fkey foreign key (tenant_id, conversation_id)
    references public.conversation (tenant_id, id) on delete cascade,
  -- Target of the reply foreign key below.
  constraint message_tenant_id_conversation_id_id_key unique (tenant_id, conversation_id, id),
  -- A reply points only at a message of the same conversation and tenant (MATCH SIMPLE: skipped
  -- while reply_to_message_id is null).
  constraint message_reply_to_fkey foreign key (tenant_id, conversation_id, reply_to_message_id)
    references public.message (tenant_id, conversation_id, id),
  -- A retried send never creates a second guest message (nulls are distinct, so assistant rows
  -- without a client id never collide).
  constraint message_conversation_id_client_message_id_key
    unique (conversation_id, client_message_id)
);

-- A retried agent run never creates a second AI reply to the same guest message (D3).
create unique index message_assistant_reply_to_message_id_key
  on public.message (reply_to_message_id) where role = 'assistant';

-- Thread loading; also covers the conversation foreign key.
create index message_tenant_id_conversation_id_created_at_idx
  on public.message (tenant_id, conversation_id, created_at);
-- Covers the reply foreign key.
create index message_tenant_id_conversation_id_reply_to_message_id_idx
  on public.message (tenant_id, conversation_id, reply_to_message_id)
  where reply_to_message_id is not null;

create trigger message_tenant_id_immutable
  before update of tenant_id on public.message
  for each row execute function private.prevent_tenant_id_change();

comment on table public.message is 'One message of a conversation, from the guest, the AI assistant or the host. Append-only.';

-- kb_document ----------------------------------------------------------------------------------

create table public.kb_document (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  property_id uuid not null,
  -- Null means the entry applies to the whole property.
  property_unit_id uuid null,
  kind text not null default 'entry' check (kind in ('entry', 'faq')),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  body text not null check (char_length(btrim(body)) > 0),
  embedding extensions.vector(1536) null,
  content_hash text null,
  embedded_hash text null,
  -- The question a host answered to create this FAQ (D9). Its foreign key arrives with
  -- unanswered_question in M2.
  source_unanswered_question_id uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint kb_document_property_fkey foreign key (tenant_id, property_id)
    references public.property (tenant_id, id) on delete cascade,
  constraint kb_document_property_unit_fkey foreign key (tenant_id, property_id, property_unit_id)
    references public.property_unit (tenant_id, property_id, id) on delete cascade,
  -- One FAQ per answered question, even after a double click.
  constraint kb_document_source_unanswered_question_id_key unique (source_unanswered_question_id),
  constraint kb_document_tenant_id_id_key unique (tenant_id, id)
);

-- Covers both composite foreign keys. No vector index yet (M1, with retrieval).
create index kb_document_tenant_id_property_id_property_unit_id_idx
  on public.kb_document (tenant_id, property_id, property_unit_id);

create trigger kb_document_set_updated_at
  before update on public.kb_document
  for each row execute procedure extensions.moddatetime (updated_at);

create trigger kb_document_tenant_id_immutable
  before update of tenant_id on public.kb_document
  for each row execute function private.prevent_tenant_id_change();

comment on table public.kb_document is 'A host''s private knowledge base entry for a property or unit. Read by the agent, never by guests.';
