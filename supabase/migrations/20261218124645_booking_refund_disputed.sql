-- A refund the booking-refund job cannot make because the charge is disputed in Stripe (issue #225,
-- docs/design/multi-tenant.md D5, D6).
--
-- 1. outbox_kind_check gains host_refund_disputed.
-- 2. public.record_booking_refund_disputed logs payment_failed {reason: refund_failed, cause:
--    disputed} on a refund_pending payment (once) and queues one host_refund_disputed email
--    (dedupe key refund-disputed-<booking_id>). reason stays refund_failed, so
--    public.claim_stale_refunds no longer re-sends the refund.
-- 3. public.outbox_refund_disputed_email renders that email.
--
-- Every new function is service role only.
--
-- Lock order: record_booking_refund_disputed locks one payment row, then inserts into
-- booking_event and outbox. It locks no unit or booking row, so it fits the order of issue #164
-- (unit, then booking, then payment) and no new cycle exists.

-- 1. Outbox kind ----------------------------------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded',
      'host_payout_blocked', 'host_booking_conflict', 'guest_booking_cancelled',
      'host_payment_check_stuck', 'host_refund_disputed'
    ));

-- 2. Disputed refund record -----------------------------------------------------------------------

create function public.record_booking_refund_disputed(booking_id uuid)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_payment public.payment%rowtype;
begin
  if record_booking_refund_disputed.booking_id is null then
    raise exception 'record_booking_refund_disputed needs booking_id' using errcode = '22004';
  end if;

  select * into v_payment
    from public.payment p
    where p.booking_id = record_booking_refund_disputed.booking_id
      and p.status = 'refund_pending'
    for update;
  if not found then
    return false;
  end if;

  if not exists (
    select 1
    from public.booking_event e
    where e.booking_id = v_payment.booking_id
      and e.type = 'payment_failed'
      and e.data ->> 'reason' = 'refund_failed'
  ) then
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      v_payment.tenant_id,
      v_payment.booking_id,
      'payment_failed',
      pg_catalog.jsonb_build_object('reason', 'refund_failed', 'cause', 'disputed')
    );
  end if;

  insert into public.outbox (tenant_id, kind, payload, dedupe_key)
  values (
    v_payment.tenant_id,
    'host_refund_disputed',
    pg_catalog.jsonb_build_object(
      'tenant_id', v_payment.tenant_id,
      'booking_id', v_payment.booking_id
    ),
    'refund-disputed-' || v_payment.booking_id
  )
  on conflict on constraint outbox_dedupe_key_key do nothing;

  return true;
end;
$$;

comment on function public.record_booking_refund_disputed(uuid) is
  'The booking''s refund was not made because its charge is disputed in Stripe. When its payment is refund_pending: logs payment_failed {reason: refund_failed, cause: disputed} unless a payment_failed refund_failed event exists (so public.claim_stale_refunds no longer re-sends the refund), queues one host_refund_disputed email to the tenant''s owners (dedupe key refund-disputed-<booking_id>) and returns true; false otherwise. The payment stays refund_pending. 22004 without booking_id. Locks the payment row only. Service role only (issue #225, D5, D6).';

revoke all on function public.record_booking_refund_disputed(uuid)
  from public, anon, authenticated;
grant execute on function public.record_booking_refund_disputed(uuid) to service_role;

-- 3. Email context --------------------------------------------------------------------------------

-- Security definer (auth.users), service role only. No Stripe id.
create function public.outbox_refund_disputed_email(booking_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  unit_name text,
  start_date date,
  end_date date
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
        where tm.tenant_id = t.id and tm.role = 'owner' and u.email is not null
      ),
      '{}'::text[]
    ),
    t.name,
    pu.name,
    k.start_date,
    k.end_date
  from public.booking k
  join public.tenant t on t.id = k.tenant_id
  join public.property_unit pu on pu.id = k.property_unit_id
  where k.id = outbox_refund_disputed_email.booking_id;
$$;

comment on function public.outbox_refund_disputed_email(uuid) is
  'The "payment is disputed in Stripe" email of a booking whose refund was not made: the owners'' emails, the tenant name, the unit name and the stay dates. Never a Stripe id. No row for an unknown booking. Service role only (issue #225, D6).';

revoke all on function public.outbox_refund_disputed_email(uuid)
  from public, anon, authenticated;
grant execute on function public.outbox_refund_disputed_email(uuid) to service_role;
