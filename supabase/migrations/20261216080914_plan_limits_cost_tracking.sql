-- M2.3 Cost tracking and plan limits (issue #59, docs/design/multi-tenant.md D3, D4, D6, D8).
--
-- 1. public.plan: the monthly AI reply allowance of each plan in one place (free 0, pro 500, 10
--    percent overage). tenant.plan references it.
-- 2. private.current_period_start(): the first day of the current calendar month in UTC.
-- 3. public.tenant_quota: one reply counter per tenant per month, created on demand.
-- 4. public.usage_event: what the tenant is charged, one billable reply per guest message (UNIQUE
--    message_id), reserved, charged or released.
-- 5. public.llm_call: what we pay, one row per model or embedding call, failed ones and retries
--    included. No UNIQUE: every paid call is a row.
-- 6. public.reserve_reply(message_id), public.charge_reply(message_id),
--    public.release_reply(message_id): the agent conversation token's only write path into
--    tenant_quota and usage_event. Security definer: authenticated has no write privilege there,
--    so each function verifies the token claims and the message itself.
-- 7. public.save_assistant_reply replaced: a saved reply charges its reservation in the same
--    transaction.
-- 8. Outbox kind host_quota_warning (queued once per tenant and month at 80 percent) and its
--    service role email context, public.outbox_host_quota_email(tenant_id, period_start).

-- 1. plan --------------------------------------------------------------------------------------

create table public.plan (
  name text primary key,
  included_replies integer not null check (included_replies >= 0),
  overage_percent integer not null default 10 check (overage_percent between 0 and 100)
);

insert into public.plan (name, included_replies, overage_percent) values
  ('free', 0, 10),
  ('pro', 500, 10);

comment on table public.plan is
  'The monthly AI reply allowance of each plan: included replies plus overage_percent more before the limit (D8). Prices come with Stripe (M2.4).';

alter table public.plan enable row level security;

create policy plan_select_authenticated on public.plan
  for select to authenticated
  using (true);

revoke all on table public.plan from anon, authenticated;
grant select on table public.plan to authenticated;

alter table public.tenant
  add constraint tenant_plan_fkey foreign key (plan) references public.plan (name);

-- 2. current_period_start ----------------------------------------------------------------------

create function private.current_period_start()
returns date
language sql
stable
set search_path = ''
as $$
  select (date_trunc('month', now() at time zone 'utc'))::date;
$$;

revoke all on function private.current_period_start() from public;

-- 3. tenant_quota ------------------------------------------------------------------------------
-- included is fixed when a month's row is created: a plan change applies from the next month.

create table public.tenant_quota (
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  period_start date not null check (extract(day from period_start) = 1),
  included integer not null check (included >= 0),
  used integer not null default 0,
  warned_at timestamptz null,
  updated_at timestamptz not null default now(),
  constraint tenant_quota_tenant_id_period_start_key unique (tenant_id, period_start),
  constraint tenant_quota_used_check check (used >= 0)
);

create trigger tenant_quota_tenant_id_immutable
  before update of tenant_id on public.tenant_quota
  for each row execute function private.prevent_tenant_id_change();

comment on table public.tenant_quota is
  'AI replies used by a tenant in one calendar month (UTC), against the included replies of its plan when the row was created. Written only by reserve_reply and release_reply (issue #59, D8).';

alter table public.tenant_quota enable row level security;

create policy tenant_quota_select_member on public.tenant_quota
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.tenant_quota from anon, authenticated;
grant select on table public.tenant_quota to authenticated;

-- 4. usage_event -------------------------------------------------------------------------------

create table public.usage_event (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  conversation_id uuid not null,
  message_id uuid not null,
  period_start date not null check (extract(day from period_start) = 1),
  status text not null default 'reserved' check (status in ('reserved', 'charged', 'released')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint usage_event_conversation_fkey foreign key (tenant_id, conversation_id)
    references public.conversation (tenant_id, id) on delete cascade,
  -- The guest message is in the same conversation and tenant.
  constraint usage_event_message_fkey foreign key (tenant_id, conversation_id, message_id)
    references public.message (tenant_id, conversation_id, id) on delete cascade,
  -- One billable reply per guest message, however often the run is retried (D3).
  constraint usage_event_message_id_key unique (message_id)
);

create index usage_event_tenant_id_period_start_idx
  on public.usage_event (tenant_id, period_start);
create index usage_event_tenant_id_conversation_id_idx
  on public.usage_event (tenant_id, conversation_id);

create trigger usage_event_tenant_id_immutable
  before update of tenant_id on public.usage_event
  for each row execute function private.prevent_tenant_id_change();

comment on table public.usage_event is
  'What a tenant is charged: one AI reply per guest message, reserved before the model call, charged with the saved reply, released when the run fails or the limit is reached (issue #59, D8).';

alter table public.usage_event enable row level security;

create policy usage_event_select_member on public.usage_event
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.usage_event from anon, authenticated;
grant select on table public.usage_event to authenticated;

-- 5. llm_call ----------------------------------------------------------------------------------

create table public.llm_call (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  conversation_id uuid null,
  run_id text not null check (char_length(run_id) between 1 and 200),
  purpose text not null check (purpose in ('guest_reply', 'embedding')),
  model text not null check (char_length(model) between 1 and 200),
  input_tokens integer null check (input_tokens >= 0),
  output_tokens integer null check (output_tokens >= 0),
  cost_usd numeric(14, 8) null check (cost_usd >= 0),
  status text not null check (status in ('ok', 'error', 'timeout')),
  error text null check (char_length(error) <= 1000),
  started_at timestamptz not null,
  finished_at timestamptz not null,
  constraint llm_call_status_error check ((status = 'ok') = (error is null)),
  constraint llm_call_finished_after_started check (finished_at >= started_at),
  -- The cost outlives a deleted conversation: only the column is nulled, tenant_id stays.
  constraint llm_call_conversation_fkey foreign key (tenant_id, conversation_id)
    references public.conversation (tenant_id, id) on delete set null (conversation_id)
);

create index llm_call_tenant_id_started_at_idx on public.llm_call (tenant_id, started_at);
create index llm_call_tenant_id_conversation_id_idx
  on public.llm_call (tenant_id, conversation_id) where conversation_id is not null;

create trigger llm_call_tenant_id_immutable
  before update of tenant_id on public.llm_call
  for each row execute function private.prevent_tenant_id_change();

comment on table public.llm_call is
  'What we pay: one row per model or embedding call, failed calls and retries included, with tokens and the OpenRouter cost in USD (issue #59, D8).';

alter table public.llm_call enable row level security;

create policy llm_call_select_member on public.llm_call
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

-- The tenant token has no conversation claim, so it may only insert rows without a conversation.
create policy llm_call_insert_agent on public.llm_call
  for insert to authenticated
  with check (
    tenant_id = (select private.agent_tenant_id())
    and (conversation_id is null or conversation_id = (select private.agent_conversation_id()))
  );

revoke all on table public.llm_call from anon, authenticated;
grant select, insert on table public.llm_call to authenticated;

-- 6. reserve_reply, charge_reply, release_reply ------------------------------------------------

-- The guest message of the caller's agent conversation token, else 42501 (the same error whether
-- the message is missing or another conversation's, so nothing leaks). Called only from the
-- security definer functions below, where RLS does not apply.
create function private.agent_guest_message(p_message_id uuid, p_caller text)
returns public.message
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := (select private.agent_tenant_id());
  v_conversation uuid := (select private.agent_conversation_id());
  v_message public.message;
begin
  if v_tenant is null or v_conversation is null then
    raise exception '% requires an agent token', p_caller using errcode = '42501';
  end if;

  select * into v_message from public.message m where m.id = p_message_id;
  if not found
    or v_message.role <> 'guest'
    or v_message.tenant_id <> v_tenant
    or v_message.conversation_id <> v_conversation
  then
    raise exception 'message not found' using errcode = '42501';
  end if;

  return v_message;
end;
$$;

revoke all on function private.agent_guest_message(uuid, text) from public;

-- Race free: the FOR UPDATE row lock serialises concurrent reservations of a tenant's month, so
-- the conditional UPDATE always sees the latest committed used (read committed re-reads the row
-- after the lock wait). The 80 percent notice is a compare-and-set on warned_at under the same
-- lock, with the outbox UNIQUE dedupe_key as the second guard.
create function public.reserve_reply(message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_message public.message;
  v_period date := private.current_period_start();
  v_event_id uuid;
  v_event_status text;
  v_event_period date;
  v_overage integer;
  v_prev_warned timestamptz;
  v_used integer;
  v_included integer;
  v_warned timestamptz;
begin
  v_message := private.agent_guest_message(reserve_reply.message_id, 'reserve_reply');

  insert into public.usage_event (tenant_id, conversation_id, message_id, period_start)
  values (v_message.tenant_id, v_message.conversation_id, v_message.id, v_period)
  on conflict on constraint usage_event_message_id_key do nothing
  returning id into v_event_id;

  -- A retried step: answer from the stored event, never count again.
  if v_event_id is null then
    select e.status, e.period_start into v_event_status, v_event_period
    from public.usage_event e
    where e.message_id = v_message.id;

    select q.used, q.included into v_used, v_included
    from public.tenant_quota q
    where q.tenant_id = v_message.tenant_id and q.period_start = v_event_period;

    return jsonb_build_object(
      'status', case when v_event_status = 'released' then 'limit_reached' else 'reserved' end,
      'used', coalesce(v_used, 0),
      'included', coalesce(v_included, 0)
    );
  end if;

  insert into public.tenant_quota (tenant_id, period_start, included)
  select t.id, v_period, p.included_replies
  from public.tenant t
  join public.plan p on p.name = t.plan
  where t.id = v_message.tenant_id
  on conflict on constraint tenant_quota_tenant_id_period_start_key do nothing;

  select q.warned_at into v_prev_warned
  from public.tenant_quota q
  where q.tenant_id = v_message.tenant_id and q.period_start = v_period
  for update;

  select p.overage_percent into v_overage
  from public.tenant t
  join public.plan p on p.name = t.plan
  where t.id = v_message.tenant_id;

  update public.tenant_quota q
    set used = q.used + 1,
      warned_at = coalesce(
        q.warned_at,
        case when q.included > 0 and (q.used + 1) * 100 >= q.included * 80 then now() end
      ),
      updated_at = now()
    where q.tenant_id = v_message.tenant_id
      and q.period_start = v_period
      and q.used < q.included + ceil(q.included * coalesce(v_overage, 0) / 100.0)
    returning q.used, q.included, q.warned_at into v_used, v_included, v_warned;

  if not found then
    update public.usage_event e
      set status = 'released', updated_at = now()
      where e.id = v_event_id;

    select q.used, q.included into v_used, v_included
    from public.tenant_quota q
    where q.tenant_id = v_message.tenant_id and q.period_start = v_period;

    return jsonb_build_object(
      'status', 'limit_reached',
      'used', coalesce(v_used, 0),
      'included', coalesce(v_included, 0)
    );
  end if;

  if v_prev_warned is null and v_warned is not null then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_message.tenant_id,
      'host_quota_warning',
      jsonb_build_object('tenant_id', v_message.tenant_id, 'period_start', v_period),
      'quota-80-' || v_message.tenant_id || '-' || v_period
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
  end if;

  return jsonb_build_object('status', 'reserved', 'used', v_used, 'included', v_included);
end;
$$;

comment on function public.reserve_reply(uuid) is
  'Reserves one AI reply of the tenant''s monthly allowance for a guest message before the first model call: {"status": "reserved" | "limit_reached", "used", "included"}. Idempotent per message, race free under the quota row lock, queues the 80 percent notice once. Agent conversation token only, security definer (issue #59, D8).';

revoke all on function public.reserve_reply(uuid) from public, anon;
grant execute on function public.reserve_reply(uuid) to authenticated;

create function public.charge_reply(message_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_message public.message;
begin
  v_message := private.agent_guest_message(charge_reply.message_id, 'charge_reply');

  update public.usage_event e
    set status = 'charged', updated_at = now()
    where e.message_id = v_message.id and e.status = 'reserved';
  return found;
end;
$$;

comment on function public.charge_reply(uuid) is
  'Charges the reserved reply of a guest message; true when this call charged it, false when it was not reserved. Agent conversation token only, security definer (issue #59, D8).';

revoke all on function public.charge_reply(uuid) from public, anon;
grant execute on function public.charge_reply(uuid) to authenticated;

-- The event's own period_start, not the current month: a run that reserved on the last day of a
-- month and fails on the 1st gives the reply back to the right month.
create function public.release_reply(message_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_message public.message;
  v_tenant uuid;
  v_period date;
begin
  v_message := private.agent_guest_message(release_reply.message_id, 'release_reply');

  update public.usage_event e
    set status = 'released', updated_at = now()
    where e.message_id = v_message.id and e.status = 'reserved'
    returning e.tenant_id, e.period_start into v_tenant, v_period;
  if not found then
    return false;
  end if;

  update public.tenant_quota q
    set used = q.used - 1, updated_at = now()
    where q.tenant_id = v_tenant and q.period_start = v_period and q.used > 0;
  return true;
end;
$$;

comment on function public.release_reply(uuid) is
  'Gives the reserved reply of a guest message back to its month; true when this call released it, false on a repeat or when nothing was reserved. Agent conversation token only, security definer (issue #59, D8).';

revoke all on function public.release_reply(uuid) from public, anon;
grant execute on function public.release_reply(uuid) to authenticated;

-- 7. save_assistant_reply ----------------------------------------------------------------------
-- Same signature and body as 20261214204355, plus charge_reply right after the first insert. A
-- limit or fallback reply finds its event released (or none at all) and charges nothing.

create or replace function public.save_assistant_reply(
  reply_to_message_id uuid,
  content text,
  turn jsonb
)
returns public.message
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_target public.message;
  v_row public.message;
begin
  if (select private.agent_tenant_id()) is null
    or (select private.agent_conversation_id()) is null then
    raise exception 'save_assistant_reply requires an agent token' using errcode = '42501';
  end if;

  -- RLS limits this read to the token's conversation.
  select * into v_target
  from public.message m
  where m.id = save_assistant_reply.reply_to_message_id;
  if not found then
    raise exception 'message not found' using errcode = '42501';
  end if;

  select * into v_row
  from public.message m
  where m.reply_to_message_id = v_target.id and m.role = 'assistant';
  if found then
    return v_row;
  end if;

  insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
  values (
    v_target.tenant_id,
    v_target.conversation_id,
    'assistant',
    save_assistant_reply.content,
    v_target.id
  )
  on conflict (reply_to_message_id) where role = 'assistant' do nothing
  returning * into v_row;

  if v_row.id is not null then
    insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values (v_row.id, v_row.tenant_id, v_row.conversation_id, save_assistant_reply.turn);
    perform public.charge_reply(v_target.id);
  end if;

  -- A racing second save inserted nothing: return the first one.
  select * into v_row
  from public.message m
  where m.reply_to_message_id = v_target.id and m.role = 'assistant';

  return v_row;
end;
$$;

comment on function public.save_assistant_reply(uuid, text, jsonb) is
  'Saves the one assistant reply to a guest message with its message_turn, charges its reserved reply in the same transaction, and returns it; returns the stored reply on a repeat. Agent token only, security invoker (issue #32, #59, D3, D8).';

-- 8. host_quota_warning ------------------------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in ('host_new_question', 'guest_host_answer', 'host_quota_warning'));

-- Security definer (auth.users), service role only, like outbox_host_question_email.
create function public.outbox_host_quota_email(tenant_id uuid, period_start date)
returns table (
  recipients text[],
  tenant_name text,
  used integer,
  included integer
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
    q.used,
    q.included
  from public.tenant_quota q
  join public.tenant t on t.id = q.tenant_id
  where q.tenant_id = outbox_host_quota_email.tenant_id
    and q.period_start = outbox_host_quota_email.period_start;
$$;

comment on function public.outbox_host_quota_email(uuid, date) is
  'The 80 percent quota email of a tenant and month: every member''s email, the tenant name, used and included. No row when the tenant or the month is gone. Service role only (issue #59).';

revoke all on function public.outbox_host_quota_email(uuid, date) from public, anon, authenticated;
grant execute on function public.outbox_host_quota_email(uuid, date) to service_role;
