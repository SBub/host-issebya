-- M4.5 money fixes (issue #205, folds in #202 and #203; docs/design/multi-tenant.md D2, D4, D5
-- and D6).
--
-- 1. public.booking_sweeper_failure: the hold sweeper's failure count per booking (service role
--    only, RLS on, no policy). A separate table, not booking columns: every booking update rewrites
--    booking.updated_at (the order of claim_unsettled_bookings) and fires the booking triggers.
-- 2. public.record_sweeper_failure(booking_id, error_type) and public.clear_sweeper_failure
--    (booking_id): after 5 failures in a row the booking is skipped for 1 hour.
-- 3. public.claim_expired_holds and public.claim_unsettled_bookings (re-created, one more result
--    column sweeper_failures): skip a booking whose retry_at is in the future and order by
--    retry_at nulls first, then their old order, so one failing booking never blocks the others.
-- 4. private.expire_stale_unit_holds(unit_id): the stale hold expiry of create_booking_hold.
-- 5. private.settle_late_payment (same signature): refunds when check-in has passed
--    (check_in_passed) or the tenant cannot take bookings (bookings_off), expires the unit's stale
--    holds before the reconfirm, and writes the reason on refund_requested.
-- 6. private.apply_booking_payment (same signature): the mismatch refund_requested carries
--    reason payment_mismatch.
-- 7. public.booking_of_checkout_session(checkout_session_id): the booking that owns the payment of
--    a session, so the refund event names it (#203).
-- 8. public.record_booking_refund(payment_id, refund_id, amount_cents, currency) (re-created): the
--    refunded event stores the amount and currency Stripe refunded.
-- 9. public.outbox_booking_refund_email (re-created): Stripe's refunded amount and the reason of
--    the refund.
--
-- Every new function is service role only.
--
-- Lock order: unchanged. private.settle_late_payment runs under the unit, booking and payment row
-- locks of private.confirm_booking_payment and then updates other booking rows of the same unit
-- (stale holds), as create_booking_hold does under the unit lock. record_sweeper_failure and
-- clear_sweeper_failure lock only their booking_sweeper_failure row (and key-share the booking row
-- through the foreign key); the claims lock booking rows with skip locked.

-- 1. booking_sweeper_failure -----------------------------------------------------------------------

create table public.booking_sweeper_failure (
  booking_id uuid primary key,
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  failures integer not null default 0 check (failures >= 0),
  retry_at timestamptz null,
  last_error_type text null,
  updated_at timestamptz not null default now(),
  -- Bookings are never deleted; the cascade only serves tenant offboarding (like booking_event).
  constraint booking_sweeper_failure_booking_fkey foreign key (tenant_id, booking_id)
    references public.booking (tenant_id, id) on delete cascade
);

create index booking_sweeper_failure_tenant_idx on public.booking_sweeper_failure (tenant_id);
comment on index public.booking_sweeper_failure_tenant_idx is
  'Covers the tenant foreign key of booking_sweeper_failure (issue #205).';

create trigger booking_sweeper_failure_tenant_id_immutable
  before update of tenant_id on public.booking_sweeper_failure
  for each row execute function private.prevent_tenant_id_change();

alter table public.booking_sweeper_failure enable row level security;
-- No policy: only the service role (the hold sweeper) reads or writes it.
revoke all on table public.booking_sweeper_failure from anon, authenticated;

comment on table public.booking_sweeper_failure is
  'The hold sweeper''s consecutive failures per booking: written by public.record_sweeper_failure, deleted by public.clear_sweeper_failure once a check succeeds. After 5 failures in a row the claims skip the booking until retry_at (1 hour). Never touches the booking row. Service role only, RLS on without policy (issue #205, D5).';
comment on column public.booking_sweeper_failure.failures is
  'Consecutive failed sweeper checks of the booking.';
comment on column public.booking_sweeper_failure.retry_at is
  'Set to 1 hour after a failure once failures >= 5: the claims skip the booking until then. Null below 5 failures.';
comment on column public.booking_sweeper_failure.last_error_type is
  'The type of the last error (a Stripe error type or an error name, at most 100 characters). Never an error message.';

-- 2. record_sweeper_failure, clear_sweeper_failure -------------------------------------------------

create function public.record_sweeper_failure(booking_id uuid, error_type text)
returns integer
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_failures integer;
begin
  if record_sweeper_failure.booking_id is null then
    raise exception 'record_sweeper_failure needs booking_id' using errcode = '22004';
  end if;

  insert into public.booking_sweeper_failure as f (
    booking_id, tenant_id, failures, retry_at, last_error_type, updated_at
  )
  select k.id, k.tenant_id, 1, null, left(record_sweeper_failure.error_type, 100), now()
  from public.booking k
  where k.id = record_sweeper_failure.booking_id
  on conflict on constraint booking_sweeper_failure_pkey do update
    set failures = f.failures + 1,
      last_error_type = excluded.last_error_type,
      updated_at = now(),
      retry_at = case when f.failures + 1 >= 5 then now() + interval '1 hour' else null end
  returning f.failures into v_failures;

  return coalesce(v_failures, 0);
end;
$$;

comment on function public.record_sweeper_failure(uuid, text) is
  'Counts one failed hold sweeper check of the booking and returns the new count of failures in a row; from 5 on, retry_at is set 1 hour ahead and the claims skip the booking until then. error_type is stored cut to 100 characters (a Stripe error type or an error name, never a message). 0 and no row for an unknown booking; 22004 without booking_id. Service role only (issue #205, D5).';

revoke all on function public.record_sweeper_failure(uuid, text) from public, anon, authenticated;
grant execute on function public.record_sweeper_failure(uuid, text) to service_role;

create function public.clear_sweeper_failure(booking_id uuid)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  delete from public.booking_sweeper_failure f
  where f.booking_id = clear_sweeper_failure.booking_id;
$$;

comment on function public.clear_sweeper_failure(uuid) is
  'Forgets the booking''s failed hold sweeper checks once a check succeeded. Service role only (issue #205, D5).';

revoke all on function public.clear_sweeper_failure(uuid) from public, anon, authenticated;
grant execute on function public.clear_sweeper_failure(uuid) to service_role;

-- 3. Claims ----------------------------------------------------------------------------------------

drop function public.claim_expired_holds(integer);

create function public.claim_expired_holds(batch_size integer default 50)
returns table (booking_id uuid, checkout_session_id text, sweeper_failures integer)
language sql
volatile
security invoker
set search_path = ''
as $$
  select k.id, p.stripe_checkout_session_id, coalesce(f.failures, 0)
  from public.booking k
  left join public.payment p on p.booking_id = k.id
  left join public.booking_sweeper_failure f on f.booking_id = k.id
  where k.status = 'hold' and k.hold_expires_at < now()
    and (f.retry_at is null or f.retry_at <= now())
  order by f.retry_at nulls first, k.hold_expires_at
  limit least(greatest(coalesce(claim_expired_holds.batch_size, 50), 1), 200)
  for update of k skip locked;
$$;

comment on function public.claim_expired_holds(integer) is
  'The holds past hold_expires_at with their Checkout session id (null when Checkout was never created) and their count of failed sweeper checks in a row, batch_size clamped to 1..200 (default 50). Skips a hold whose booking_sweeper_failure.retry_at is in the future; holds without a retry_at come first, then oldest hold_expires_at first. Skips booking rows another transaction holds; changes no row. The sweeper asks Stripe about each before anything is released. Service role only (issues #164, #205, D5).';

revoke all on function public.claim_expired_holds(integer) from public, anon, authenticated;
grant execute on function public.claim_expired_holds(integer) to service_role;

drop function public.claim_unsettled_bookings(integer);

create function public.claim_unsettled_bookings(batch_size integer default 50)
returns table (
  booking_id uuid,
  checkout_session_id text,
  payment_status text,
  sweeper_failures integer
)
language sql
volatile
security invoker
set search_path = ''
as $$
  select k.id, p.stripe_checkout_session_id, p.status, coalesce(f.failures, 0)
  from public.booking k
  join public.payment p on p.booking_id = k.id
  left join public.booking_sweeper_failure f on f.booking_id = k.id
  where k.status in ('expired', 'cancelled') and p.status in ('open', 'paid')
    and (f.retry_at is null or f.retry_at <= now())
  order by f.retry_at nulls first, k.updated_at
  limit least(greatest(coalesce(claim_unsettled_bookings.batch_size, 50), 1), 200)
  for update of k skip locked;
$$;

comment on function public.claim_unsettled_bookings(integer) is
  'Expired or cancelled bookings whose payment is still open (expired by create_booking_hold without asking Stripe, or a payment job that failed for good) or paid (rows M4.4 left as payment_after_expiry), with their count of failed sweeper checks in a row, batch_size clamped to 1..200 (default 50). Skips a booking whose booking_sweeper_failure.retry_at is in the future; bookings without a retry_at come first, then oldest update first. Skips booking rows another transaction holds; changes no row. Service role only (issues #164, #205, D5).';

revoke all on function public.claim_unsettled_bookings(integer) from public, anon, authenticated;
grant execute on function public.claim_unsettled_bookings(integer) to service_role;

-- 4. private.expire_stale_unit_holds ---------------------------------------------------------------

-- The caller holds the unit row lock.
create function private.expire_stale_unit_holds(p_unit_id uuid)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with expired as (
    update public.booking k
      set status = 'expired'
      where k.property_unit_id = p_unit_id
        and k.status = 'hold'
        and k.hold_expires_at < now()
      returning k.id, k.tenant_id
  ),
  logged as (
    insert into public.booking_event (tenant_id, booking_id, type, data)
      select e.tenant_id, e.id, 'expired', pg_catalog.jsonb_build_object('reason', 'hold_expired')
      from expired e
      returning 1
  )
  select count(*)::integer from logged;
$$;

comment on function private.expire_stale_unit_holds(uuid) is
  'Moves the unit''s holds past hold_expires_at to expired, one expired {reason: hold_expired} event each (as create_booking_hold does), and returns how many. Their open payments stay open for the sweeper. The caller holds the unit row lock. Internal (issue #205, D5).';

revoke all on function private.expire_stale_unit_holds(uuid) from public, anon, authenticated;
-- Executed as the service role through private.settle_late_payment.
grant execute on function private.expire_stale_unit_holds(uuid) to service_role;

-- 5. private.settle_late_payment -------------------------------------------------------------------

-- The caller holds the unit, booking and payment row locks and has moved the payment to paid.
create or replace function private.settle_late_payment(p_booking public.booking, p_payment_id uuid)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_payment public.payment%rowtype;
  v_reason text;
begin
  select * into v_payment from public.payment p where p.id = p_payment_id;

  if p_booking.status = 'cancelled' then
    v_reason := 'booking_cancelled';
  elsif p_booking.start_date < private.unit_local_today(p_booking.property_unit_id) then
    v_reason := 'check_in_passed';
  elsif not private.tenant_can_take_bookings(p_booking.tenant_id) then
    v_reason := 'bookings_off';
  else
    -- A stale hold still owns its nights under booking_no_overlap until it is expired.
    perform private.expire_stale_unit_holds(p_booking.property_unit_id);
    if exists (
      select 1
      from public.blocked_date b
      where b.property_unit_id = p_booking.property_unit_id
        and b.start_date < p_booking.end_date
        and b.end_date > p_booking.start_date
    ) then
      v_reason := 'blocked_date_overlap';
    else
      -- No pre-check query: booking_no_overlap decides whether the nights are still free.
      begin
        update public.booking k
          set status = 'confirmed', confirmed_at = now(), hold_expires_at = null
          where k.id = p_booking.id and k.status = 'expired';
      exception when exclusion_violation then
        v_reason := 'nights_taken';
      end;
    end if;
  end if;

  if v_reason is null then
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      p_booking.tenant_id,
      p_booking.id,
      'paid',
      pg_catalog.jsonb_build_object(
        'payment_intent_id', v_payment.stripe_payment_intent_id,
        'amount_cents', p_booking.total_cents,
        'currency', p_booking.currency,
        'late', true
      )
    );
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      p_booking.tenant_id,
      'guest_booking_confirmed',
      pg_catalog.jsonb_build_object('booking_id', p_booking.id),
      'booking-confirmed-' || p_booking.id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      p_booking.tenant_id,
      'host_new_booking',
      pg_catalog.jsonb_build_object('booking_id', p_booking.id),
      'booking-host-new-' || p_booking.id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
    return 'reconfirmed';
  end if;

  update public.payment p
    set status = 'refund_pending'
    where p.id = p_payment_id and p.status = 'paid';
  if found then
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      p_booking.tenant_id,
      p_booking.id,
      'conflict',
      pg_catalog.jsonb_build_object('reason', v_reason)
    );
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      p_booking.tenant_id,
      p_booking.id,
      'refund_requested',
      pg_catalog.jsonb_build_object(
        'payment_intent_id', v_payment.stripe_payment_intent_id,
        'amount_cents', v_payment.amount_cents,
        'currency', v_payment.currency,
        'reason', v_reason
      )
    );
  end if;
  return 'refund_required';
end;
$$;

comment on function private.settle_late_payment(public.booking, uuid) is
  'Settles a paid payment of an expired or cancelled booking, under the unit, booking and payment row locks of private.confirm_booking_payment. Refund reasons, in order: booking_cancelled, check_in_passed (the start date is before today in the property''s time zone), bookings_off (private.tenant_can_take_bookings is false); otherwise the unit''s stale holds are expired first (private.expire_stale_unit_holds, one expired event each), then blocked_date_overlap (a blocked_date overlaps ''[)'') and nights_taken (booking_no_overlap refuses the reconfirm). reconfirmed: expired booking moved to confirmed, one paid {late: true} event and the two confirmation outbox rows. refund_required: payment moved to refund_pending with conflict {reason} and refund_requested {payment_intent_id, amount_cents, currency, reason} events; the booking keeps its status. Lock order: unit, booking, payment, then other booking rows of the unit. Internal (issues #164, #205, D5).';

-- 6. private.apply_booking_payment -----------------------------------------------------------------

create or replace function private.apply_booking_payment(
  p_checkout_session_id text,
  p_booking_id uuid,
  p_payment_intent_id text,
  p_charge_id text,
  p_amount_total bigint,
  p_currency text
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_payment public.payment%rowtype;
  v_booking public.booking%rowtype;
begin
  select * into v_payment
  from public.payment p
  where p.stripe_checkout_session_id = p_checkout_session_id;
  if not found then
    return 'unknown_booking';
  end if;

  if v_payment.booking_id = p_booking_id
    and v_payment.amount_cents = p_amount_total
    and v_payment.currency = p_currency then
    return private.confirm_booking_payment(v_payment.booking_id, p_payment_intent_id, p_charge_id);
  end if;

  -- Mismatch: our session was paid, but not for this booking, amount or currency.
  select * into v_booking from public.booking k where k.id = v_payment.booking_id for update;
  select * into v_payment from public.payment p where p.id = v_payment.id for update;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_payment.tenant_id,
    v_payment.booking_id,
    'payment_failed',
    pg_catalog.jsonb_build_object(
      'reason', 'mismatch',
      'checkout_session_id', p_checkout_session_id
    )
  );

  if v_payment.status = 'refund_pending' then
    return 'refund_required';
  end if;
  if v_payment.status = 'refunded' then
    return 'already_refunded';
  end if;
  if v_payment.status not in ('open', 'expired') then
    return 'unknown_booking';
  end if;

  update public.payment p
    set status = 'refund_pending',
      stripe_payment_intent_id = p_payment_intent_id,
      stripe_charge_id = p_charge_id
    where p.id = v_payment.id;
  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_payment.tenant_id,
    v_payment.booking_id,
    'conflict',
    pg_catalog.jsonb_build_object('reason', 'payment_mismatch')
  );
  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_payment.tenant_id,
    v_payment.booking_id,
    'refund_requested',
    pg_catalog.jsonb_build_object(
      'payment_intent_id', p_payment_intent_id,
      'amount_cents', p_amount_total,
      'currency', p_currency,
      'reason', 'payment_mismatch'
    )
  );
  if v_booking.status = 'hold' then
    update public.booking k set status = 'expired' where k.id = v_booking.id;
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      v_booking.tenant_id,
      v_booking.id,
      'expired',
      pg_catalog.jsonb_build_object('reason', 'payment_mismatch')
    );
  end if;
  return 'refund_required';
end;
$$;

comment on function private.apply_booking_payment(text, uuid, text, text, bigint, text) is
  'One paid Checkout session (mode payment) against the payment that has it: unknown_booking when no payment has the session; the result of private.confirm_booking_payment when booking_id, amount and currency match. On a mismatch it logs payment_failed {reason: mismatch} and, for an open or expired payment, moves it to refund_pending with the payment intent, logs conflict {reason: payment_mismatch} (the host is alerted) and refund_requested {..., reason: payment_mismatch}, expires a hold with expired {reason: payment_mismatch} and returns refund_required; a refund_pending payment returns refund_required, a refunded one already_refunded, any other unknown_booking. The refund belongs to the booking of the payment (public.booking_of_checkout_session), which can differ from p_booking_id. Lock order on a mismatch: booking row, then payment row. Internal; shared by apply_booking_payment_event and confirm_booking_from_sweeper (issues #164, #205, D5).';

comment on function private.booking_event_conflict_alert() is
  'After insert of a booking_event conflict with a reason (the payment conflicts: payment_mismatch, booking_cancelled, check_in_passed, bookings_off, nights_taken, blocked_date_overlap with or without late_hold) queues one host_booking_conflict outbox row {booking_id, booking_event_id} (dedupe key booking-conflict-event-<id>). Never locks a feed row (issues #166, #205, D5, D7).';

-- 7. public.booking_of_checkout_session ------------------------------------------------------------

create function public.booking_of_checkout_session(checkout_session_id text)
returns uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select p.booking_id
  from public.payment p
  where p.stripe_checkout_session_id = booking_of_checkout_session.checkout_session_id;
$$;

comment on function public.booking_of_checkout_session(text) is
  'The booking whose payment has this Checkout session id, null when none has it. The webhook job sends the refund event of a refund_required session to this booking, not to the session''s metadata booking. Service role only (issue #205, D5).';

revoke all on function public.booking_of_checkout_session(text) from public, anon, authenticated;
grant execute on function public.booking_of_checkout_session(text) to service_role;

-- 8. public.record_booking_refund ------------------------------------------------------------------

drop function public.record_booking_refund(uuid, text);

create function public.record_booking_refund(
  payment_id uuid,
  refund_id text,
  amount_cents bigint default null,
  currency text default null
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_payment public.payment%rowtype;
begin
  if record_booking_refund.payment_id is null or record_booking_refund.refund_id is null then
    raise exception 'record_booking_refund needs payment_id and refund_id' using errcode = '22004';
  end if;
  if record_booking_refund.refund_id !~ '^re_' then
    raise exception 'refund_id must be a Stripe refund id' using errcode = '22023';
  end if;
  if record_booking_refund.amount_cents < 0 then
    raise exception 'amount_cents must not be negative' using errcode = '22023';
  end if;
  if record_booking_refund.currency !~ '^[A-Za-z]{3}$' then
    raise exception 'currency must be a three-letter code' using errcode = '22023';
  end if;

  -- A refund id already on another payment raises 23505 payment_stripe_refund_id_key.
  update public.payment p
    set status = 'refunded',
      stripe_refund_id = record_booking_refund.refund_id,
      refunded_at = now()
    where p.id = record_booking_refund.payment_id and p.status = 'refund_pending'
    returning * into v_payment;
  if not found then
    return 'already_refunded';
  end if;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_payment.tenant_id,
    v_payment.booking_id,
    'refunded',
    pg_catalog.jsonb_build_object(
      'refund_id', record_booking_refund.refund_id,
      'amount_cents', coalesce(record_booking_refund.amount_cents, v_payment.amount_cents),
      'currency', upper(coalesce(record_booking_refund.currency, v_payment.currency))
    )
  );
  if exists (
    select 1
    from public.booking_event e
    where e.booking_id = v_payment.booking_id
      and e.type = 'cancelled'
      and e.data ->> 'by' = 'host'
  ) then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_payment.tenant_id,
      'guest_booking_cancelled',
      pg_catalog.jsonb_build_object('booking_id', v_payment.booking_id),
      'booking-cancelled-' || v_payment.booking_id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
  else
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_payment.tenant_id,
      'guest_booking_refunded',
      pg_catalog.jsonb_build_object('booking_id', v_payment.booking_id),
      'booking-refunded-' || v_payment.booking_id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
  end if;
  return 'refunded';
end;
$$;

comment on function public.record_booking_refund(uuid, text, bigint, text) is
  'Records the Stripe refund (a re_ id, 22023 otherwise) of a refund_pending payment: refunded (payment moved to refunded with the refund id and refunded_at, one refunded event {refund_id, amount_cents, currency} with the amount and currency Stripe refunded (the payment''s when null; currency uppercased), and one guest email: guest_booking_cancelled with dedupe key booking-cancelled-<booking_id> when the host cancelled the booking (a cancelled {by: host} event), else guest_booking_refunded with booking-refunded-<booking_id>) or already_refunded (nothing changes). 22004 without payment_id or refund_id; 22023 for a negative amount or a currency that is not three letters; a refund id already on another payment raises 23505. Service role only (issues #164, #166, #205, D5, D6).';

revoke all on function public.record_booking_refund(uuid, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_booking_refund(uuid, text, bigint, text) to service_role;

-- 9. public.outbox_booking_refund_email ------------------------------------------------------------

drop function public.outbox_booking_refund_email(uuid);

-- Security definer (auth.users), service role only. No Stripe id.
create function public.outbox_booking_refund_email(booking_id uuid)
returns table (
  payment_status text,
  guest_email text,
  guest_name text,
  unit_name text,
  start_date date,
  end_date date,
  amount_cents bigint,
  currency text,
  stay_path text,
  reason text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    pay.status,
    u.email::text,
    g.name,
    pu.name,
    k.start_date,
    k.end_date,
    coalesce((refunded.data ->> 'amount_cents')::bigint, pay.amount_cents),
    coalesce(refunded.data ->> 'currency', pay.currency),
    '/stay/' || k.property_unit_id,
    coalesce(
      (
        select e.data ->> 'reason'
        from public.booking_event e
        where e.booking_id = k.id and e.type = 'refund_requested'
        order by e.id desc
        limit 1
      ),
      (
        select e.data ->> 'reason'
        from public.booking_event e
        where e.booking_id = k.id and e.type = 'conflict' and e.data ? 'reason'
        order by e.id desc
        limit 1
      )
    )
  from public.booking k
  join public.payment pay on pay.booking_id = k.id
  join public.guest g on g.id = k.guest_id
  left join auth.users u on u.id = g.user_id
  join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
  left join lateral (
    select e.data
    from public.booking_event e
    where e.booking_id = k.id and e.type = 'refunded'
    order by e.id desc
    limit 1
  ) refunded on true
  where k.id = outbox_booking_refund_email.booking_id;
$$;

comment on function public.outbox_booking_refund_email(uuid) is
  'The refund email of one booking: its payment status (so the worker sends only once refunded), the guest''s email and name, unit, dates, the amount and currency Stripe refunded (the latest refunded event, else the payment''s), the unit page path /stay/<unit_id> and the reason of the refund (the latest refund_requested event''s reason, else the latest conflict event''s reason, else null). Never a Stripe id. No row when the booking or its payment is gone. Service role only (issues #164, #205, D6).';

revoke all on function public.outbox_booking_refund_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_booking_refund_email(uuid) to service_role;
