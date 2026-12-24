-- Guest messaging on every plan, straight to the host's Inbox on Free, with a rate limit
-- (issue #267, docs/design/multi-tenant.md D2, D3, D8, D9 and section 9 "Hosts and guests").
--
-- 1. Chat is available on every plan when the unit has chat_enabled: public.unit_chat_available and
--    public.get_public_unit no longer read the plan. The AI assistant stays the paid add-on.
-- 2. message.to_host: the guest message was sent while the tenant was on Free, so the host answers
--    it and the agent never does. unanswered_question.direct marks an Inbox item opened by such a
--    message; a partial UNIQUE allows one open direct item per conversation.
-- 3. private.guest_message_before_insert: at most 20 guest messages per conversation per hour, on
--    every plan (PT429), and sets to_host from the plan.
-- 4. private.guest_message_to_inbox: a to_host message attaches to the open item of its
--    conversation or opens one. unanswered_question_outbox then writes one email per item.
-- 5. private.guest_conversation_before_insert: at most 3 new conversations per guest per 24 hours
--    (PT429). conversation_insert_guest also requires created_at = now().
-- 6. Readers: unanswered_guest_messages skips to_host messages, inbox_questions shows every message
--    attached to an item, outbox_host_question_email returns direct, and a direct item makes no
--    eval_candidate.
--
-- PT429 is PostgREST's custom status form: the API answers HTTP 429. DETAIL carries the whole
-- seconds to wait.

-- 1. Chat on every plan --------------------------------------------------------------------------

-- Security definer: a guest cannot read property_unit. An unknown unit is false.
create or replace function public.unit_chat_available(p_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select pu.chat_enabled from public.property_unit pu where pu.id = p_unit_id),
    false
  );
$$;

comment on function public.unit_chat_available(uuid) is
  'Whether a guest can write about this unit: its chat_enabled, on every plan; false for an unknown unit. On Free the host answers, on a paid plan the AI assistant answers first (message.to_host). Anyone may call it (issues #19, #267).';

comment on column public.property_unit.chat_enabled is
  'The host turned guest messages on for this unit, on any plan (public.unit_chat_available). The tenant plan decides who answers: the host on Free, the AI assistant first on a paid plan.';

create or replace function public.get_public_unit(unit_id uuid)
returns table (
  id uuid,
  name text,
  property_id uuid,
  property_name text,
  chat_available boolean,
  type text,
  description text,
  max_guests integer,
  nightly_price_cents integer,
  currency text,
  check_in_time time,
  check_out_time time,
  amenities text[],
  house_rules text,
  timezone text,
  has_calendar_feeds boolean,
  has_seasonal_prices boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    pu.id,
    pu.name,
    p.id,
    p.name,
    pu.chat_enabled,
    pu.type,
    pu.description,
    pu.max_guests,
    pu.nightly_price_cents,
    pu.currency,
    pu.check_in_time,
    pu.check_out_time,
    pu.amenities,
    pu.house_rules,
    p.timezone,
    exists (select 1 from public.ical_feed f where f.property_unit_id = pu.id),
    exists (
      select 1
      from public.price_period pp
      where pp.property_unit_id = pu.id
        and pp.end_date > (pg_catalog.now() at time zone p.timezone)::date
    )
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  where pu.id = get_public_unit.unit_id;
$$;

comment on function public.get_public_unit(uuid) is
  'The public fields of a unit page, selected by a fixed column list: ids, names, chat_available (the unit''s chat_enabled, on every plan), the public listing fields, the property''s IANA time zone, has_calendar_feeds (whether the unit has any calendar feed: one boolean, never a feed URL or id) and has_seasonal_prices (whether the unit has a seasonal price that has not ended in the property''s time zone: one boolean, never a period name, date or price). Never the iCal token, hashes, embeddings, tenant_id or the cancellation policy. Anyone may call it (issues #26, #114, #127, #267).';


-- 2. Columns and constraints ---------------------------------------------------------------------
-- No grants: authenticated has column grants on unanswered_question, so members and the agent
-- cannot write the new columns; message.to_host is always overwritten by the trigger below.

alter table public.message
  add column to_host boolean not null default false,
  add constraint message_to_host_is_guest check (role = 'guest' or not to_host);

comment on column public.message.to_host is
  'The guest message was sent while the tenant was on Free: it goes to the host''s Inbox and the agent never answers it, also after an upgrade. Set by private.guest_message_before_insert.';

-- The rate count.
create index message_guest_conversation_id_created_at_idx
  on public.message (conversation_id, created_at) where role = 'guest';

alter table public.unanswered_question
  add column direct boolean not null default false,
  add column last_direct_message_at timestamptz null;

comment on column public.unanswered_question.direct is
  'Opened by a guest message sent on the Free plan, not by the agent. Its question is a fixed text, never the guest''s words.';
comment on column public.unanswered_question.last_direct_message_at is
  'When the newest to_host message was attached. It changes on every attached message, so Realtime refreshes the open Inbox.';

-- Direct items only: on a paid plan one conversation may hold several open agent questions.
create unique index unanswered_question_open_direct_key
  on public.unanswered_question (conversation_id) where status = 'open' and direct;

-- 3. Guest message: rate limit and routing -------------------------------------------------------
-- Security definer: a guest cannot read tenant. Only the thread's own guest is counted; anyone else
-- falls through to the RLS refusal (42501) and learns nothing about the thread. The service role
-- and postgres have no auth.uid() and are not limited.
--
-- LANDMINE: for no key update, never for update. answer_unanswered_question locks the question and
-- then inserts a host message, whose foreign key takes a key share lock on the conversation; this
-- insert locks the conversation and then (guest_message_to_inbox) the question. For update
-- conflicts with key share, so an answer and a guest message at the same moment would deadlock.

create function private.guest_message_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_guest uuid;
  v_oldest timestamptz;
begin
  select c.tenant_id, c.guest_id into v_tenant, v_guest
  from public.conversation c
  where c.id = new.conversation_id;
  if not found then
    return new;
  end if;
  if (select auth.uid()) is not null
    and v_guest not in (select private.current_guest_ids()) then
    return new;
  end if;

  perform 1 from public.conversation c where c.id = new.conversation_id for no key update;

  -- A double send of one client id that waited on the lock: the UNIQUE settles it, not the limit.
  if (select auth.uid()) is not null and not exists (
    select 1 from public.message m
    where m.conversation_id = new.conversation_id
      and m.client_message_id = new.client_message_id
  ) then
    -- The 20th newest message of the last hour, when there is one. A statement of its own, so after
    -- a lock wait it sees the message the other transaction committed.
    select m.created_at into v_oldest
    from public.message m
    where m.conversation_id = new.conversation_id
      and m.role = 'guest'
      and m.created_at > now() - interval '1 hour'
    order by m.created_at desc
    offset 19
    limit 1;
    if found then
      raise exception 'too many messages in this conversation'
        using errcode = 'PT429',
          detail = greatest(
            1, ceil(extract(epoch from v_oldest + interval '1 hour' - now()))::integer
          )::text;
    end if;
  end if;

  new.to_host := coalesce(
    (select t.plan = 'free' from public.tenant t where t.id = v_tenant), false
  );
  return new;
end;
$$;

revoke all on function private.guest_message_before_insert() from public;

comment on function private.guest_message_before_insert() is
  'Guest messages on every plan: refuses the 21st message of a conversation in one hour with PT429 (DETAIL: seconds to wait) and sets to_host when the tenant is on Free, whatever the caller sent (issue #267, D3, D8).';

create trigger message_guest_before_insert
  before insert on public.message
  for each row
  when (new.role = 'guest')
  execute function private.guest_message_before_insert();

-- 4. A Free message reaches the Inbox ------------------------------------------------------------
-- Security definer: the guest has no privilege on unanswered_question. Same transaction as the
-- message, so a message is never stored without reaching the host.

create function private.guest_message_to_inbox()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item uuid;
begin
  for i in 1..3 loop
    -- status = 'open' again outside: an answer that committed during the lock wait closed the item.
    update public.unanswered_question q
      set last_direct_message_at = new.created_at
      where q.id = (
        select o.id
        from public.unanswered_question o
        where o.conversation_id = new.conversation_id and o.status = 'open'
        order by o.direct desc, o.created_at desc, o.id desc
        limit 1
      )
      and q.status = 'open'
      returning q.id into v_item;
    if v_item is not null then
      return null;
    end if;

    -- A fixed question: emails and lists show it, and they never carry the guest's words.
    insert into public.unanswered_question (
      tenant_id, conversation_id, message_id, question, direct, last_direct_message_at
    )
    values (
      new.tenant_id, new.conversation_id, new.id, 'New message from the guest', true,
      new.created_at
    )
    on conflict (conversation_id) where status = 'open' and direct do nothing
    returning id into v_item;
    if v_item is not null then
      return null;
    end if;
  end loop;

  raise exception 'the message could not be added to the inbox';
end;
$$;

revoke all on function private.guest_message_to_inbox() from public;

comment on function private.guest_message_to_inbox() is
  'A guest message sent on Free attaches to the open Inbox item of its conversation, or opens a direct one (one email, unanswered_question_outbox) (issue #267, D9).';

create trigger message_guest_to_inbox
  after insert on public.message
  for each row
  when (new.role = 'guest' and new.to_host)
  execute function private.guest_message_to_inbox();

-- 5. New conversations ---------------------------------------------------------------------------
-- LANDMINE: the unit is locked before the guest, the order of create_booking_hold (unit for update,
-- then guest for no key update). The conversation's foreign key takes the same key share lock on the
-- unit later anyway; taking the guest first would deadlock a first chat message with a hold.

create function private.guest_conversation_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_oldest timestamptz;
begin
  if new.guest_id not in (select private.current_guest_ids()) then
    return new;
  end if;

  perform 1 from public.property_unit pu where pu.id = new.property_unit_id for key share;
  perform 1 from public.guest g where g.id = new.guest_id for no key update;

  -- ensure_conversation inserts with on conflict do nothing, and this fires before the conflict
  -- check: an existing thread is never refused.
  if exists (
    select 1 from public.conversation c
    where c.guest_id = new.guest_id and c.property_unit_id = new.property_unit_id
  ) then
    return new;
  end if;

  select c.created_at into v_oldest
  from public.conversation c
  where c.guest_id = new.guest_id
    and c.created_at > now() - interval '24 hours'
  order by c.created_at desc
  offset 2
  limit 1;
  if found then
    raise exception 'too many new conversations'
      using errcode = 'PT429',
        detail = greatest(
          1, ceil(extract(epoch from v_oldest + interval '24 hours' - now()))::integer
        )::text;
  end if;

  return new;
end;
$$;

revoke all on function private.guest_conversation_before_insert() from public;

comment on function private.guest_conversation_before_insert() is
  'Refuses a guest''s 4th new conversation in 24 hours with PT429 (DETAIL: seconds to wait); an existing thread is never refused. Lock order: unit, guest (issue #267, D3).';

create trigger conversation_guest_before_insert
  before insert on public.conversation
  for each row execute function private.guest_conversation_before_insert();

-- As in 20261214094327 plus created_at = now(), so a direct insert cannot backdate a conversation
-- past the 24 hour count.
drop policy conversation_insert_guest on public.conversation;

create policy conversation_insert_guest on public.conversation
  for insert to authenticated
  with check (
    guest_id in (select private.current_guest_ids())
    and status = 'open'
    and created_at = now()
    and property_unit_id is not null
    and public.unit_chat_available(property_unit_id)
    and tenant_id not in (select private.member_tenant_ids())
  );

-- 6. Readers -------------------------------------------------------------------------------------

-- to_host is checked on the newest message, outside distinct on: inside, an older message sent on a
-- paid plan would surface behind a newer Free one.
create or replace function public.unanswered_guest_messages(
  min_age interval default '1 minute',
  max_age interval default '1 hour',
  max_rows integer default 100
)
returns table (tenant_id uuid, conversation_id uuid, message_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select n.tenant_id, n.conversation_id, n.id
  from (
    select distinct on (m.conversation_id)
      m.tenant_id, m.conversation_id, m.id, m.created_at, m.to_host
    from public.message m
    where m.role = 'guest'
      and m.created_at >= now() - unanswered_guest_messages.max_age
    order by m.conversation_id, m.created_at desc, m.id desc
  ) n
  join public.conversation c on c.tenant_id = n.tenant_id and c.id = n.conversation_id
  where not n.to_host
    and n.created_at <= now() - unanswered_guest_messages.min_age
    and c.property_unit_id is not null
    and public.unit_chat_available(c.property_unit_id)
    and not exists (
      select 1 from public.message r
      where r.reply_to_message_id = n.id and r.role = 'assistant'
    )
  order by n.created_at
  limit least(greatest(unanswered_guest_messages.max_rows, 0), 500);
$$;

comment on function public.unanswered_guest_messages(interval, interval, integer) is
  'Ids of the newest unanswered guest message per conversation, for the service role sweeper that re-sends lost agent events; nothing when that message is to_host (the host answers it) (issues #32, #267, D3).';

-- context: the item's guest message with up to 5 messages before it, plus every to_host message
-- since. An item without to_host messages returns what it did before.
create or replace function public.inbox_questions(max_rows integer default 50)
returns table (
  id uuid,
  tenant_id uuid,
  tenant_name text,
  conversation_id uuid,
  property_id uuid,
  property_unit_id uuid,
  unit_name text,
  guest_message text,
  question text,
  created_at timestamptz,
  context jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    q.id,
    q.tenant_id,
    t.name,
    q.conversation_id,
    c.property_id,
    c.property_unit_id,
    u.name,
    m.content,
    q.question,
    q.created_at,
    coalesce(ctx.messages, '[]'::jsonb)
  from public.unanswered_question q
  join public.tenant t on t.id = q.tenant_id
  join public.conversation c on c.tenant_id = q.tenant_id and c.id = q.conversation_id
  join public.message m
    on m.tenant_id = q.tenant_id and m.conversation_id = q.conversation_id and m.id = q.message_id
  left join public.property_unit u
    on u.tenant_id = c.tenant_id and u.property_id = c.property_id and u.id = c.property_unit_id
  left join lateral (
    select jsonb_agg(
      jsonb_build_object('role', r.role, 'content', r.content, 'created_at', r.created_at)
      order by r.created_at, r.id
    ) as messages
    from (
      (
        select x.role, x.content, x.created_at, x.id
        from public.message x
        where x.tenant_id = q.tenant_id
          and x.conversation_id = q.conversation_id
          and (x.created_at, x.id) <= (m.created_at, m.id)
        order by x.created_at desc, x.id desc
        limit 6
      )
      -- union, not union all: a message in both parts is shown once.
      union
      select x.role, x.content, x.created_at, x.id
      from public.message x
      where x.tenant_id = q.tenant_id
        and x.conversation_id = q.conversation_id
        and x.role = 'guest'
        and x.to_host
        and x.created_at >= m.created_at
    ) r
  ) ctx on true
  where q.status = 'open'
  order by q.created_at desc, q.id
  limit least(greatest(inbox_questions.max_rows, 0), 200);
$$;

comment on function public.inbox_questions(integer) is
  'Open unanswered questions of the caller''s tenants, newest first, with unit name, guest message and context: up to 5 messages before the guest message, the message, and every guest message sent to the host since. Security invoker, RLS decides (issues #51, #267, D9).';

-- The return type changes, so create or replace is not enough.
drop function public.outbox_host_question_email(uuid);

create function public.outbox_host_question_email(question_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  question text,
  unit_name text,
  question_status text,
  direct boolean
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
    q.status,
    q.direct
  from public.unanswered_question q
  join public.tenant t on t.id = q.tenant_id
  join public.conversation c on c.tenant_id = q.tenant_id and c.id = q.conversation_id
  left join public.property_unit pu
    on pu.tenant_id = c.tenant_id and pu.property_id = c.property_id and pu.id = c.property_unit_id
  where q.id = outbox_host_question_email.question_id;
$$;

comment on function public.outbox_host_question_email(uuid) is
  'The host email of a question: every member''s email, the tenant name, the question, the unit name, the question status and direct (a guest message sent on Free, not an agent question). No row when the question is gone. Service role only (issues #52, #267).';

revoke all on function public.outbox_host_question_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_host_question_email(uuid) to service_role;

-- A direct item is no evidence about the assistant.
drop trigger unanswered_question_eval_candidate on public.unanswered_question;

create trigger unanswered_question_eval_candidate
  after update of status on public.unanswered_question
  for each row
  when (old.status = 'open' and new.status = 'answered' and not new.direct)
  execute function private.eval_candidate_after_answer();
