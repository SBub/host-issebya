-- M2.3 follow-ups (issue #76, docs/design/multi-tenant.md D3, D4, D8).
--
-- 1. public.tenant_quota.overage_percent: frozen with included when a month's row is created, so a
--    plan change mid-month never mixes the month's included with another plan's overage.
-- 2. public.reserve_reply replaced: the month's row takes both values from the plan, the limit reads
--    the frozen overage, and a released event (given back by a failed run) is reserved again when
--    the month has room. Only a real limit answers limit_reached.
-- 3. public.sweep_stale_reservations: settles reservations no run settled (cancelled run, lost
--    onFailure, failed release_reply). public.quota_drift: reports any month whose used differs
--    from its reserved plus charged events. Both service role only (D4 cross-tenant system jobs).
-- 4. public.outbox_host_quota_email returns the month's overage_percent too.

-- 1. tenant_quota.overage_percent ----------------------------------------------------------------
-- The default exists only for the backfill of existing rows and is dropped right after it: every
-- new row must name its overage_percent, and reserve_reply always sets it from the tenant's plan.

alter table public.tenant_quota
  add column overage_percent integer not null default 10
    check (overage_percent between 0 and 100);

update public.tenant_quota q
  set overage_percent = p.overage_percent
  from public.tenant t
  join public.plan p on p.name = t.plan
  where t.id = q.tenant_id;

alter table public.tenant_quota alter column overage_percent drop default;

comment on table public.tenant_quota is
  'AI replies used by a tenant in one calendar month (UTC), against included plus overage_percent of its plan, both fixed when the row is created: a plan change (M2.4) updates both of the current month together. Written only by reserve_reply, release_reply and sweep_stale_reservations (issues #59, #76, D8).';

-- 2. reserve_reply -------------------------------------------------------------------------------
-- Race free: the usage_event row lock serialises a re-reservation of the same message, and the
-- quota row lock serialises every reservation of a tenant's month, so the conditional UPDATE always
-- sees the latest committed used. Lock order is event then quota, as in release_reply and
-- sweep_stale_reservations.

create or replace function public.reserve_reply(message_id uuid)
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

  if v_event_id is null then
    select e.id, e.status, e.period_start into v_event_id, v_event_status, v_event_period
    from public.usage_event e
    where e.message_id = v_message.id
    for update;

    -- A retried step: answer from the stored event, never count again.
    if v_event_status <> 'released' then
      select q.used, q.included into v_used, v_included
      from public.tenant_quota q
      where q.tenant_id = v_message.tenant_id and q.period_start = v_event_period;

      return jsonb_build_object(
        'status', 'reserved',
        'used', coalesce(v_used, 0),
        'included', coalesce(v_included, 0)
      );
    end if;
    -- Released (by a failed run or an earlier limit): counted again in the current month below.
  end if;

  insert into public.tenant_quota (tenant_id, period_start, included, overage_percent)
  select t.id, v_period, p.included_replies, p.overage_percent
  from public.tenant t
  join public.plan p on p.name = t.plan
  where t.id = v_message.tenant_id
  on conflict on constraint tenant_quota_tenant_id_period_start_key do nothing;

  select q.warned_at into v_prev_warned
  from public.tenant_quota q
  where q.tenant_id = v_message.tenant_id and q.period_start = v_period
  for update;

  update public.tenant_quota q
    set used = q.used + 1,
      warned_at = coalesce(
        q.warned_at,
        case when q.included > 0 and (q.used + 1) * 100 >= q.included * 80 then now() end
      ),
      updated_at = now()
    where q.tenant_id = v_message.tenant_id
      and q.period_start = v_period
      and q.used < q.included + ceil(q.included * q.overage_percent / 100.0)
    returning q.used, q.included, q.warned_at into v_used, v_included, v_warned;

  if not found then
    update public.usage_event e
      set status = 'released', updated_at = now()
      where e.id = v_event_id and e.status <> 'released';

    select q.used, q.included into v_used, v_included
    from public.tenant_quota q
    where q.tenant_id = v_message.tenant_id and q.period_start = v_period;

    return jsonb_build_object(
      'status', 'limit_reached',
      'used', coalesce(v_used, 0),
      'included', coalesce(v_included, 0)
    );
  end if;

  -- The current month, so release_reply gives a re-reserved reply back to the month that counted it.
  update public.usage_event e
    set status = 'reserved', period_start = v_period, updated_at = now()
    where e.id = v_event_id;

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
  'Reserves one AI reply of the tenant''s monthly allowance for a guest message before the first model call: {"status": "reserved" | "limit_reached", "used", "included"}. Idempotent per message; a released event is reserved again when the month has room, only a real limit returns limit_reached. The limit uses the month''s frozen included and overage_percent. Race free under the event and quota row locks, queues the 80 percent notice once. Agent conversation token only, security definer (issues #59, #76, D8).';

revoke all on function public.reserve_reply(uuid) from public, anon;
grant execute on function public.reserve_reply(uuid) to authenticated;

-- 3. sweep_stale_reservations, quota_drift -------------------------------------------------------
-- LANDMINE: a run still in flight after older_than that later saves its reply finds its event
-- released, so save_assistant_reply charges nothing and its onFailure release_reply returns false:
-- never a double give-back. That is why older_than must be positive and far above a healthy run.

create function public.sweep_stale_reservations(
  older_than interval default '2 hours',
  max_rows integer default 500,
  only_tenant uuid default null
)
returns table (released integer, charged integer)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_event record;
  v_released integer := 0;
  v_charged integer := 0;
begin
  if sweep_stale_reservations.older_than is null
    or sweep_stale_reservations.older_than <= interval '0'
  then
    raise exception 'sweep_stale_reservations: older_than must be positive' using errcode = '22023';
  end if;

  -- SKIP LOCKED: a reserve_reply, charge_reply or release_reply running on the same row is left for
  -- the next sweep.
  for v_event in
    select e.id, e.tenant_id, e.period_start,
      exists (
        select 1 from public.message r
        where r.reply_to_message_id = e.message_id and r.role = 'assistant'
      ) as answered
    from public.usage_event e
    where e.status = 'reserved'
      and e.updated_at <= now() - sweep_stale_reservations.older_than
      and (sweep_stale_reservations.only_tenant is null
        or e.tenant_id = sweep_stale_reservations.only_tenant)
    order by e.updated_at
    limit least(greatest(sweep_stale_reservations.max_rows, 0), 500)
    for update of e skip locked
  loop
    if v_event.answered then
      update public.usage_event e
        set status = 'charged', updated_at = now()
        where e.id = v_event.id;
      v_charged := v_charged + 1;
    else
      -- The same two writes as release_reply.
      update public.usage_event e
        set status = 'released', updated_at = now()
        where e.id = v_event.id;
      update public.tenant_quota q
        set used = q.used - 1, updated_at = now()
        where q.tenant_id = v_event.tenant_id
          and q.period_start = v_event.period_start
          and q.used > 0;
      v_released := v_released + 1;
    end if;
  end loop;

  return query select v_released, v_charged;
end;
$$;

comment on function public.sweep_stale_reservations(interval, integer, uuid) is
  'Settles up to max_rows (0 to 500) usage events still reserved after older_than (positive, default 2 hours): charged when the guest message has an assistant reply, else released and given back to its month. Returns the counts. Service role only (issue #76, D4, D8). only_tenant is for tests; the hourly reservation-sweeper passes none.';

revoke all on function public.sweep_stale_reservations(interval, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.sweep_stale_reservations(interval, integer, uuid) to service_role;

create function public.quota_drift(only_tenant uuid default null)
returns table (tenant_id uuid, period_start date, used integer, counted integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select q.tenant_id, q.period_start, q.used, coalesce(c.counted, 0)::integer
  from public.tenant_quota q
  left join (
    select e.tenant_id, e.period_start,
      count(*) filter (where e.status in ('reserved', 'charged')) as counted
    from public.usage_event e
    group by e.tenant_id, e.period_start
  ) c on c.tenant_id = q.tenant_id and c.period_start = q.period_start
  where q.used <> coalesce(c.counted, 0)
    and (quota_drift.only_tenant is null or q.tenant_id = quota_drift.only_tenant)
  order by q.tenant_id, q.period_start;
$$;

comment on function public.quota_drift(uuid) is
  'Every tenant month whose used differs from the count of its reserved plus charged usage events; an empty result is the invariant used = reserved + charged. Service role only (issue #76, D8).';

revoke all on function public.quota_drift(uuid) from public, anon, authenticated;
grant execute on function public.quota_drift(uuid) to service_role;

-- 4. outbox_host_quota_email ---------------------------------------------------------------------
-- Dropped, not replaced: its return table gains a column.

drop function public.outbox_host_quota_email(uuid, date);

create function public.outbox_host_quota_email(tenant_id uuid, period_start date)
returns table (
  recipients text[],
  tenant_name text,
  used integer,
  included integer,
  overage_percent integer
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
    q.included,
    q.overage_percent
  from public.tenant_quota q
  join public.tenant t on t.id = q.tenant_id
  where q.tenant_id = outbox_host_quota_email.tenant_id
    and q.period_start = outbox_host_quota_email.period_start;
$$;

comment on function public.outbox_host_quota_email(uuid, date) is
  'The 80 percent quota email of a tenant and month: every member''s email, the tenant name, used, included and the month''s overage_percent. No row when the tenant or the month is gone. Service role only (issues #59, #76).';

revoke all on function public.outbox_host_quota_email(uuid, date) from public, anon, authenticated;
grant execute on function public.outbox_host_quota_email(uuid, date) to service_role;
