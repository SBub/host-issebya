-- Outbox claim lease limit (issue #62, docs/design/multi-tenant.md D6).
--
-- public.claim_outbox: a sending row whose lease expired with attempts >= 5 (mirrors MAX_ATTEMPTS
-- in apps/guest-communication-agent/src/outbox/backoff.ts) is marked failed with
-- last_error = 'lease expired too often' and is not returned, so a row that kills the worker every
-- time stops after 5 claims instead of being reclaimed forever.

-- One statement: the batch ordering and FOR UPDATE SKIP LOCKED cover both the failing and the
-- claiming. Only expired sending rows can be exhausted; the worker never leaves a pending row at
-- attempts >= 5 (it fails it at attempt 5).
create or replace function public.claim_outbox(batch_size integer default 20)
returns setof public.outbox
language sql
volatile
security invoker
set search_path = ''
as $$
  with due as (
    select o.id, (o.status = 'sending' and o.attempts >= 5) as exhausted
    from public.outbox o
    where (o.status = 'pending' and o.send_after <= now())
      or (o.status = 'sending' and o.locked_until < now())
    order by o.send_after, o.created_at
    limit least(greatest(claim_outbox.batch_size, 1), 100)
    for update skip locked
  ),
  updated as (
    update public.outbox o
      set status = case when due.exhausted then 'failed' else 'sending' end,
        locked_until = case when due.exhausted then null else now() + interval '5 minutes' end,
        attempts = case when due.exhausted then o.attempts else o.attempts + 1 end,
        last_error = case when due.exhausted then 'lease expired too often' else o.last_error end
      from due
      where o.id = due.id
      returning o.*
  )
  select u.* from updated u where u.status = 'sending';
$$;

comment on function public.claim_outbox(integer) is
  'Claims up to batch_size (1 to 100) due outbox rows for the worker: pending and due, or sending with an expired lease. An expired sending row with attempts >= 5 is marked failed (lease expired too often) and not returned. Service role only (issues #52, #62, D6).';

revoke all on function public.claim_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_outbox(integer) to service_role;
