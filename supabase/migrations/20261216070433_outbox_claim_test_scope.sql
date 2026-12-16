-- Outbox claim test scope (issue #68, docs/design/multi-tenant.md D6).
--
-- public.claim_outbox gains two test-only parameters so the outbox tests never share rows with a
-- running worker: only_tenant limits the claim to one tenant's rows, and as_of is the clock the
-- claim judges "due", "lease expired" and the new lease by. as_of without only_tenant raises 22023,
-- so a virtual clock can never sweep every tenant's rows early. The worker passes neither.
--
-- LANDMINE: the old claim_outbox(integer) is dropped, not overloaded: a second signature with
-- defaults would make claim_outbox(n) ambiguous.

drop function public.claim_outbox(integer);

-- One statement: the batch ordering and FOR UPDATE SKIP LOCKED cover both the failing and the
-- claiming. Only expired sending rows can be exhausted; the worker never leaves a pending row at
-- attempts >= 5 (it fails it at attempt 5).
create function public.claim_outbox(
  batch_size integer default 20,
  only_tenant uuid default null,
  as_of timestamptz default null
)
returns setof public.outbox
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  clock timestamptz := coalesce(claim_outbox.as_of, now());
begin
  if claim_outbox.as_of is not null and claim_outbox.only_tenant is null then
    raise exception 'claim_outbox: as_of needs only_tenant' using errcode = '22023';
  end if;

  return query
  with due as (
    select o.id, (o.status = 'sending' and o.attempts >= 5) as exhausted
    from public.outbox o
    where ((o.status = 'pending' and o.send_after <= clock)
        or (o.status = 'sending' and o.locked_until < clock))
      and (claim_outbox.only_tenant is null or o.tenant_id = claim_outbox.only_tenant)
    order by o.send_after, o.created_at
    limit least(greatest(claim_outbox.batch_size, 1), 100)
    for update skip locked
  ),
  updated as (
    update public.outbox o
      set status = case when due.exhausted then 'failed' else 'sending' end,
        locked_until = case when due.exhausted then null else clock + interval '5 minutes' end,
        attempts = case when due.exhausted then o.attempts else o.attempts + 1 end,
        last_error = case when due.exhausted then 'lease expired too often' else o.last_error end
      from due
      where o.id = due.id
      returning o.*
  )
  select u.* from updated u where u.status = 'sending';
end;
$$;

comment on function public.claim_outbox(integer, uuid, timestamptz) is
  'Claims up to batch_size (1 to 100) due outbox rows for the worker: pending and due, or sending with an expired lease. An expired sending row with attempts >= 5 is marked failed (lease expired too often) and not returned. Service role only (issues #52, #62, D6). only_tenant and as_of are for tests: only that tenant''s rows, judged at as_of (as_of requires only_tenant). The worker passes neither (issue #68).';

revoke all on function public.claim_outbox(integer, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_outbox(integer, uuid, timestamptz) to service_role;
