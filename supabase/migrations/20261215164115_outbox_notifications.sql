-- M2.2 Outbox and email notifications for questions and answers (issue #52,
-- docs/design/multi-tenant.md D4, D6, D9).
--
-- 1. public.outbox: one row per email to send, written in the same transaction as its cause and
--    deduplicated by UNIQUE dedupe_key. Payload holds ids only, never message text.
-- 2. RLS on with no policies and no privileges for anon or authenticated: only the service role
--    worker (D4) reads and writes it.
-- 3. host_new_question: an AFTER INSERT trigger on unanswered_question writes uq-notify-<id>.
-- 4. guest_host_answer: an AFTER INSERT trigger on host messages writes guest-notify-<message id>,
--    due 5 minutes later (send_after) so a guest who reads the answer in the chat gets no email.
-- 5. Read receipts: a guest sets read_at, once, on the non-guest messages of their own
--    conversations, through public.mark_messages_read(conversation_id).
-- 6. public.claim_outbox(batch_size): the worker's claim (FOR UPDATE SKIP LOCKED, a 5 minute lease).
-- 7. public.outbox_host_question_email(question_id) and public.outbox_guest_answer_email(message_id):
--    what each email needs, for the service role only.

-- 1. Table -------------------------------------------------------------------------------------

create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  kind text not null check (kind in ('host_new_question', 'guest_host_answer')),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text null,
  send_after timestamptz not null default now(),
  locked_until timestamptz null,
  sent_at timestamptz null,
  provider_message_id text null,
  created_at timestamptz not null default now(),
  constraint outbox_dedupe_key_key unique (dedupe_key),
  constraint outbox_sent_fields check ((status = 'sent') = (sent_at is not null))
);

-- The claim: due pending rows and expired sending leases.
create index outbox_status_send_after_idx on public.outbox (status, send_after);
create index outbox_tenant_id_idx on public.outbox (tenant_id);

create trigger outbox_tenant_id_immutable
  before update of tenant_id on public.outbox
  for each row execute function private.prevent_tenant_id_change();

comment on table public.outbox is
  'Emails to send, written by triggers in the same transaction as their cause, sent by the service role worker (D6). UNIQUE dedupe_key; payload holds ids only.';

-- 2. RLS and privileges ------------------------------------------------------------------------
-- No policy at all: anon and authenticated have no privilege either; service_role bypasses RLS.
-- Not in supabase_realtime.

alter table public.outbox enable row level security;

revoke all on table public.outbox from anon, authenticated;

-- 3. host_new_question -------------------------------------------------------------------------
-- Security definer: the inserting role (the agent conversation token) has no privilege on outbox.
-- AFTER INSERT in the same transaction, so a rolled back question leaves no row.

create function private.outbox_on_unanswered_question_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.outbox (tenant_id, kind, payload, dedupe_key)
  values (
    new.tenant_id,
    'host_new_question',
    jsonb_build_object('unanswered_question_id', new.id, 'conversation_id', new.conversation_id),
    'uq-notify-' || new.id
  )
  on conflict on constraint outbox_dedupe_key_key do nothing;
  return null;
end;
$$;

revoke all on function private.outbox_on_unanswered_question_insert() from public;

create trigger unanswered_question_outbox
  after insert on public.unanswered_question
  for each row execute function private.outbox_on_unanswered_question_insert();

-- 4. guest_host_answer -------------------------------------------------------------------------
-- Same shape as 3: the inserting member has no privilege on outbox.

create function private.outbox_on_host_message_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.outbox (tenant_id, kind, payload, dedupe_key, send_after)
  values (
    new.tenant_id,
    'guest_host_answer',
    jsonb_build_object('message_id', new.id, 'conversation_id', new.conversation_id),
    'guest-notify-' || new.id,
    now() + interval '5 minutes'
  )
  on conflict on constraint outbox_dedupe_key_key do nothing;
  return null;
end;
$$;

revoke all on function private.outbox_on_host_message_insert() from public;

create trigger message_host_outbox
  after insert on public.message
  for each row
  when (new.role = 'host')
  execute function private.outbox_on_host_message_insert();

-- 5. Read receipts -----------------------------------------------------------------------------
-- read_at is the only column authenticated may update. Only the guest policy below matches rows,
-- so member and agent updates change nothing.

grant update (read_at) on public.message to authenticated;

create policy message_update_guest_read on public.message
  for update to authenticated
  using (
    role <> 'guest'
    and conversation_id in (
      select id from public.conversation
      where guest_id in (select private.current_guest_ids())
    )
  )
  with check (
    role <> 'guest'
    and conversation_id in (
      select id from public.conversation
      where guest_id in (select private.current_guest_ids())
    )
  );

-- For authenticated, read_at goes from null to now() once: no un-reading, backdating or future
-- timestamps. service_role and postgres are not restricted.
create function private.message_read_at_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if old.read_at is not null or new.read_at is null then
      raise exception 'read_at is set once' using errcode = '42501';
    end if;
    new.read_at := now();
  end if;
  return new;
end;
$$;

revoke all on function private.message_read_at_guard() from public;

create trigger message_read_at_guard
  before update of read_at on public.message
  for each row execute function private.message_read_at_guard();

comment on table public.message is
  'One message of a conversation, from the guest, the AI assistant or the host. Append-only, except read_at set once by the guest.';

-- Security invoker: RLS decides, so another guest's, a member's or an agent's call updates 0 rows.
create function public.mark_messages_read(conversation_id uuid)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if (select auth.uid()) is null then
    raise exception 'mark_messages_read requires a logged-in user' using errcode = '42501';
  end if;

  update public.message m
    set read_at = now()
    where m.conversation_id = mark_messages_read.conversation_id
      and m.role <> 'guest'
      and m.read_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function public.mark_messages_read(uuid) is
  'Marks the unread assistant and host messages of the caller''s own conversation read; returns how many. Security invoker, RLS decides (issue #52, D9).';

revoke all on function public.mark_messages_read(uuid) from public, anon;
grant execute on function public.mark_messages_read(uuid) to authenticated;

-- 6. claim_outbox ------------------------------------------------------------------------------
-- Two concurrent callers never get the same row: SKIP LOCKED plus the status and lease change.
-- A row whose worker died stays sending until locked_until, then is claimed again (attempts + 1).

create function public.claim_outbox(batch_size integer default 20)
returns setof public.outbox
language sql
volatile
security invoker
set search_path = ''
as $$
  with due as (
    select o.id
    from public.outbox o
    where (o.status = 'pending' and o.send_after <= now())
      or (o.status = 'sending' and o.locked_until < now())
    order by o.send_after, o.created_at
    limit least(greatest(claim_outbox.batch_size, 1), 100)
    for update skip locked
  )
  update public.outbox o
    set status = 'sending',
      locked_until = now() + interval '5 minutes',
      attempts = o.attempts + 1
    from due
    where o.id = due.id
    returning o.*;
$$;

comment on function public.claim_outbox(integer) is
  'Claims up to batch_size (1 to 100) due outbox rows for the worker: pending and due, or sending with an expired lease. Service role only (issue #52, D6).';

revoke all on function public.claim_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_outbox(integer) to service_role;

-- 7. Email context readers ---------------------------------------------------------------------
-- Security definer (auth.users), service role only. Each returns only what its email needs.

create function public.outbox_host_question_email(question_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  question text,
  unit_name text,
  question_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce(
      (
        select array_agg(distinct u.email::text)
        from public.tenant_member tm
        join auth.users u on u.id = tm.user_id
        where tm.tenant_id = q.tenant_id and u.email is not null
      ),
      '{}'::text[]
    ),
    t.name,
    q.question,
    pu.name,
    q.status
  from public.unanswered_question q
  join public.tenant t on t.id = q.tenant_id
  join public.conversation c on c.tenant_id = q.tenant_id and c.id = q.conversation_id
  left join public.property_unit pu
    on pu.tenant_id = c.tenant_id and pu.property_id = c.property_id and pu.id = c.property_unit_id
  where q.id = outbox_host_question_email.question_id;
$$;

comment on function public.outbox_host_question_email(uuid) is
  'The host email of a question: every member''s email, the tenant name, the question, the unit name and the question status. No row when the question is gone. Service role only (issue #52).';

revoke all on function public.outbox_host_question_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_host_question_email(uuid) to service_role;

create function public.outbox_guest_answer_email(message_id uuid)
returns table (
  recipient text,
  host_name text,
  conversation_id uuid,
  unit_id uuid,
  unit_name text,
  read_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    u.email::text,
    t.name,
    c.id,
    pu.id,
    pu.name,
    m.read_at
  from public.message m
  join public.conversation c on c.tenant_id = m.tenant_id and c.id = m.conversation_id
  join public.tenant t on t.id = m.tenant_id
  join public.guest g on g.id = c.guest_id
  left join auth.users u on u.id = g.user_id
  left join public.property_unit pu
    on pu.tenant_id = c.tenant_id and pu.property_id = c.property_id and pu.id = c.property_unit_id
  where m.id = outbox_guest_answer_email.message_id and m.role = 'host';
$$;

comment on function public.outbox_guest_answer_email(uuid) is
  'The guest email of a host answer: the guest''s login email, the tenant name, the conversation, its unit (null when gone) and the message read_at. No row for a missing or non-host message. Service role only (issue #52).';

revoke all on function public.outbox_guest_answer_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_guest_answer_email(uuid) to service_role;
