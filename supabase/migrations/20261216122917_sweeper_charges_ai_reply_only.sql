-- The sweeper charges only a real AI reply (issue #84, docs/design/multi-tenant.md D8).
--
-- The limit reply and the fallback or holding reply are saved with
-- message_turn.turn_messages.fallback = true; a real AI reply with fallback = false. A rerun of a
-- limit-reached or failed run can re-reserve a released event whose guest message already holds
-- such a reply: save_assistant_reply then returns that reply and charges nothing, so the event
-- stays reserved. public.sweep_stale_reservations used to count any assistant reply as answered
-- and charged it; it now charges only when the reply is not marked fallback, and releases the
-- reservation otherwise. Same signature, every other line unchanged.

create or replace function public.sweep_stale_reservations(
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
  -- the next sweep. A missing or false fallback marker is an AI reply; "is distinct from" never
  -- raises on a non-boolean value.
  for v_event in
    select e.id, e.tenant_id, e.period_start,
      exists (
        select 1
        from public.message r
        join public.message_turn t on t.message_id = r.id
        where r.reply_to_message_id = e.message_id
          and r.role = 'assistant'
          and (t.turn_messages -> 'fallback') is distinct from 'true'::jsonb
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
  'Settles up to max_rows (0 to 500) usage events still reserved after older_than (positive, default 2 hours): charged only when the guest message has an AI reply (not the limit, fallback or holding reply, marked fallback in its message_turn), else released and given back to its month. Returns the counts. Service role only (issues #76, #84, D4, D8). only_tenant is for tests; the hourly reservation-sweeper passes none.';

revoke all on function public.sweep_stale_reservations(interval, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.sweep_stale_reservations(interval, integer, uuid) to service_role;
