-- M4.5 Hold expiry sweeper, late payment and refund as compensation (issue #164,
-- docs/design/multi-tenant.md D2, D4, D5 and D6).
--
-- 1. stripe_event_outcome_check gains released, already_done, reconfirmed, refund_required and
--    already_refunded (payment_after_expiry stays for the rows M4.4 stored); outbox_kind_check
--    gains guest_booking_refunded.
-- 2. payment_open_created_idx: the open payments the sweeper's second claim reads.
-- 3. private.settle_late_payment(booking, payment_id): a paid payment of an expired or cancelled
--    booking is re-confirmed when the nights are still free (booking_no_overlap decides, plus a
--    blocked_date check), otherwise it becomes refund_pending.
-- 4. private.confirm_booking_payment (same signature): locks the unit row first; a late hold over
--    a blocked_date is confirmed with a conflict event; a payment of an expired or cancelled
--    booking goes through private.settle_late_payment (also the rows M4.4 left as
--    payment_after_expiry).
-- 5. private.apply_booking_payment(...): the session, amount and currency match shared by the
--    webhook and the sweeper. A mismatching paid session is refunded and flagged.
-- 6. public.apply_booking_payment_event (same signature) uses it.
-- 7. public.confirm_booking_from_sweeper(...): the sweeper's paid session, no stripe_event row.
-- 8. public.claim_expired_holds(batch_size) and public.claim_unsettled_bookings(batch_size).
-- 9. public.release_booking_hold_system(booking_id, reason, event_id, checkout_session_id).
-- 10. public.pending_booking_refund, public.record_booking_refund,
--     public.record_booking_refund_failure and public.outbox_booking_refund_email.
--
-- Every new function is service role only.
--
-- Lock order: stripe_event row (insert), then property_unit row, then booking row, then payment
-- row. create_booking_hold takes the unit row then booking rows; sync_blocked_dates the feed row
-- then the unit row; release_booking_hold_system and the mismatch branch of
-- private.apply_booking_payment take only the booking row then the payment row (releasing never
-- needs the unit). No function locks a unit row after a booking or payment row, so no cycle exists.
--
-- The sweeper's second claim (claim_unsettled_bookings) needs no booking index: open payments are
-- few (payment_open_created_idx) and a paid payment of an expired or cancelled booking only exists
-- after a late payment. Money is integer cents.

-- 1. Constraint extensions -------------------------------------------------------------------------

alter table public.stripe_event
  drop constraint stripe_event_outcome_check,
  add constraint stripe_event_outcome_check check (
    outcome in (
      'applied', 'stale', 'unknown_customer', 'ignored', 'unknown_account',
      'confirmed', 'already_confirmed', 'payment_after_expiry', 'unknown_booking',
      'released', 'already_done', 'reconfirmed', 'refund_required', 'already_refunded'
    )
  );

comment on table public.stripe_event is
  'Every Stripe event apply_stripe_event (billing), apply_stripe_account_state (Connect account.updated), apply_booking_payment_event (booking checkout.session.completed) or release_booking_hold_system (booking checkout.session.expired) received, once (event_id is UNIQUE, D2), with its outcome. payment_after_expiry is only on rows stored before M4.5. Service role only (issues #60, #161, #163, #164, D4).';

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded'
    ));

comment on column public.payment.status is
  'open (Checkout session opened), paid (M4.4), expired (session ran out), refund_pending (paid but the booking cannot be kept, or the session did not match: a refund is due) and refunded (Stripe accepted the refund) (issues #162, #164).';

-- 2. Index -----------------------------------------------------------------------------------------

create index payment_open_created_idx on public.payment (created_at) where status = 'open';
comment on index public.payment_open_created_idx is
  'The open payments public.claim_unsettled_bookings reads: an expired or cancelled booking whose payment was never settled (issue #164).';

-- 3. private.settle_late_payment -------------------------------------------------------------------

-- The caller holds the unit, booking and payment row locks and has moved the payment to paid.
create function private.settle_late_payment(p_booking public.booking, p_payment_id uuid)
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
  elsif exists (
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
        'currency', v_payment.currency
      )
    );
  end if;
  return 'refund_required';
end;
$$;

comment on function private.settle_late_payment(public.booking, uuid) is
  'Settles a paid payment of an expired or cancelled booking, under the unit, booking and payment row locks of private.confirm_booking_payment: reconfirmed (expired booking moved to confirmed, one paid {late: true} event and the two confirmation outbox rows) when booking_no_overlap accepts it and no blocked_date overlaps ''[)''; otherwise refund_required (payment moved to refund_pending with conflict {reason: booking_cancelled, blocked_date_overlap or nights_taken} and refund_requested events; the booking keeps its status). Internal (issue #164, D5).';

revoke all on function private.settle_late_payment(public.booking, uuid)
  from public, anon, authenticated;
-- Executed as the service role through the security invoker functions below.
grant execute on function private.settle_late_payment(public.booking, uuid) to service_role;

-- 4. private.confirm_booking_payment ---------------------------------------------------------------

create or replace function private.confirm_booking_payment(
  p_booking_id uuid,
  p_payment_intent_id text,
  p_charge_id text
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_unit uuid;
  v_booking public.booking%rowtype;
  v_payment public.payment%rowtype;
begin
  select k.property_unit_id into v_unit from public.booking k where k.id = p_booking_id;
  if not found then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  perform 1 from public.property_unit pu where pu.id = v_unit for update;
  select * into v_booking from public.booking k where k.id = p_booking_id for update;

  select * into v_payment from public.payment p where p.booking_id = v_booking.id for update;
  if found and v_payment.status = 'refund_pending' then
    return 'refund_required';
  end if;
  if found and v_payment.status = 'refunded' then
    return 'already_refunded';
  end if;

  -- A paid session is the truth: an open payment, or one a release expired, becomes paid. A
  -- payment already paid keeps its ids. A payment intent already on another payment raises 23505
  -- payment_stripe_payment_intent_id_key.
  update public.payment p
    set status = 'paid',
      stripe_payment_intent_id = p_payment_intent_id,
      stripe_charge_id = p_charge_id,
      paid_at = now()
    where p.booking_id = v_booking.id and p.status in ('open', 'expired')
    returning * into v_payment;
  if not found then
    select * into v_payment from public.payment p where p.booking_id = v_booking.id;
  end if;

  if v_booking.status = 'hold' then
    -- A hold past hold_expires_at still owns its nights under booking_no_overlap, so it confirms.
    update public.booking k
      set status = 'confirmed', confirmed_at = now(), hold_expires_at = null
      where k.id = v_booking.id and k.status = 'hold';
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      v_booking.tenant_id,
      v_booking.id,
      'paid',
      pg_catalog.jsonb_build_object(
        'payment_intent_id', p_payment_intent_id,
        'amount_cents', v_booking.total_cents,
        'currency', v_booking.currency
      )
    );
    if v_booking.hold_expires_at < now() and exists (
      select 1
      from public.blocked_date b
      where b.property_unit_id = v_booking.property_unit_id
        and b.start_date < v_booking.end_date
        and b.end_date > v_booking.start_date
    ) then
      insert into public.booking_event (tenant_id, booking_id, type, data)
      values (
        v_booking.tenant_id,
        v_booking.id,
        'conflict',
        pg_catalog.jsonb_build_object('reason', 'blocked_date_overlap', 'late_hold', true)
      );
    end if;
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_booking.tenant_id,
      'guest_booking_confirmed',
      pg_catalog.jsonb_build_object('booking_id', v_booking.id),
      'booking-confirmed-' || v_booking.id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_booking.tenant_id,
      'host_new_booking',
      pg_catalog.jsonb_build_object('booking_id', v_booking.id),
      'booking-host-new-' || v_booking.id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
    return 'confirmed';
  end if;

  if v_booking.status = 'confirmed' then
    return 'already_confirmed';
  end if;

  -- expired or cancelled.
  if v_payment.id is null or v_payment.status <> 'paid' then
    raise exception 'payment_not_paid' using errcode = 'P0001';
  end if;
  return private.settle_late_payment(v_booking, v_payment.id);
end;
$$;

comment on function private.confirm_booking_payment(uuid, text, text) is
  'Applies a paid payment to its booking and returns confirmed (hold moved to confirmed with the payment paid, one booking_event paid, a conflict {reason: blocked_date_overlap, late_hold: true} event when the hold was past hold_expires_at and a blocked_date overlaps, and the outbox rows booking-confirmed-<id> and booking-host-new-<id>), already_confirmed (nothing new), reconfirmed or refund_required (expired or cancelled booking: private.settle_late_payment; also settles a payment an earlier call left paid on such a booking), refund_required (payment already refund_pending, nothing changes) or already_refunded (payment refunded, nothing changes). An open or expired payment becomes paid. P0001 payment_not_paid for an expired or cancelled booking without a payment. Lock order: unit row, booking row, payment row. Shared by private.apply_booking_payment (webhook and sweeper). Service role only (issues #163, #164, D5, D6).';

-- 5. private.apply_booking_payment -----------------------------------------------------------------

create function private.apply_booking_payment(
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
      'currency', p_currency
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
  'One paid Checkout session (mode payment) against the payment that has it: unknown_booking when no payment has the session; the result of private.confirm_booking_payment when booking_id, amount and currency match. On a mismatch it logs payment_failed {reason: mismatch} and, for an open or expired payment, moves it to refund_pending with the payment intent, logs conflict {reason: payment_mismatch} (the host is alerted) and refund_requested, expires a hold with expired {reason: payment_mismatch} and returns refund_required; a refund_pending payment returns refund_required, a refunded one already_refunded, any other unknown_booking. Lock order on a mismatch: booking row, then payment row. Internal; shared by apply_booking_payment_event and confirm_booking_from_sweeper (issue #164, D5).';

revoke all on function private.apply_booking_payment(text, uuid, text, text, bigint, text)
  from public, anon, authenticated;
grant execute on function private.apply_booking_payment(text, uuid, text, text, bigint, text)
  to service_role;

-- 6. public.apply_booking_payment_event ------------------------------------------------------------

create or replace function public.apply_booking_payment_event(
  event_id text,
  event_type text,
  event_created timestamptz,
  checkout_session_id text,
  booking_id uuid,
  payment_intent_id text,
  charge_id text,
  amount_total bigint,
  currency text
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_outcome text;
begin
  if apply_booking_payment_event.event_id is null
    or apply_booking_payment_event.event_type is null
    or apply_booking_payment_event.event_created is null
    or apply_booking_payment_event.checkout_session_id is null
    or apply_booking_payment_event.booking_id is null
    or apply_booking_payment_event.payment_intent_id is null
    or apply_booking_payment_event.amount_total is null
    or apply_booking_payment_event.currency is null then
    raise exception 'apply_booking_payment_event needs every argument but charge_id'
      using errcode = '22004';
  end if;

  insert into public.stripe_event (event_id, type, stripe_object_id)
  values (
    apply_booking_payment_event.event_id,
    apply_booking_payment_event.event_type,
    apply_booking_payment_event.checkout_session_id
  )
  on conflict on constraint stripe_event_pkey do nothing;
  if not found then
    return 'duplicate';
  end if;

  v_outcome := private.apply_booking_payment(
    apply_booking_payment_event.checkout_session_id,
    apply_booking_payment_event.booking_id,
    apply_booking_payment_event.payment_intent_id,
    apply_booking_payment_event.charge_id,
    apply_booking_payment_event.amount_total,
    apply_booking_payment_event.currency
  );

  update public.stripe_event e
    set processed_at = now(), outcome = v_outcome
    where e.event_id = apply_booking_payment_event.event_id;
  return v_outcome;
end;
$$;

comment on function public.apply_booking_payment_event(
  text, text, timestamptz, text, uuid, text, text, bigint, text
) is
  'Applies one verified, paid checkout.session.completed (mode payment) in one transaction and returns its outcome: duplicate (event_id seen before, nothing changes, never stored) or the result of private.apply_booking_payment (unknown_booking, confirmed, already_confirmed, reconfirmed, refund_required, already_refunded), stored on the stripe_event row. refund_required means the caller starts the refund (booking/refund.requested). event_created is the Stripe event time; it is validated, not stored. charge_id may be null; any other null argument raises 22004. Lock order: stripe_event row, unit row, booking row, payment row. Service role only (issues #163, #164, D2, D4, D5).';

-- 7. public.confirm_booking_from_sweeper -----------------------------------------------------------

create function public.confirm_booking_from_sweeper(
  booking_id uuid,
  checkout_session_id text,
  payment_intent_id text,
  charge_id text,
  amount_total bigint,
  currency text
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  if confirm_booking_from_sweeper.booking_id is null
    or confirm_booking_from_sweeper.checkout_session_id is null
    or confirm_booking_from_sweeper.payment_intent_id is null
    or confirm_booking_from_sweeper.amount_total is null
    or confirm_booking_from_sweeper.currency is null then
    raise exception 'confirm_booking_from_sweeper needs every argument but charge_id'
      using errcode = '22004';
  end if;

  if not exists (
    select 1
    from public.payment p
    where p.booking_id = confirm_booking_from_sweeper.booking_id
      and p.stripe_checkout_session_id = confirm_booking_from_sweeper.checkout_session_id
  ) then
    return 'unknown_booking';
  end if;

  return private.apply_booking_payment(
    confirm_booking_from_sweeper.checkout_session_id,
    confirm_booking_from_sweeper.booking_id,
    confirm_booking_from_sweeper.payment_intent_id,
    confirm_booking_from_sweeper.charge_id,
    confirm_booking_from_sweeper.amount_total,
    confirm_booking_from_sweeper.currency
  );
end;
$$;

comment on function public.confirm_booking_from_sweeper(uuid, text, text, text, bigint, text) is
  'The hold sweeper''s paid Checkout session (Stripe said complete and paid): unknown_booking unless the booking''s payment has the session, else the result of private.apply_booking_payment (confirmed, already_confirmed, reconfirmed, refund_required, already_refunded, unknown_booking), with the same amount and currency match as the webhook. No stripe_event row. charge_id may be null; any other null argument raises 22004. Service role only (issue #164, D5).';

revoke all on function public.confirm_booking_from_sweeper(uuid, text, text, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.confirm_booking_from_sweeper(uuid, text, text, text, bigint, text)
  to service_role;

-- 8. Claims ----------------------------------------------------------------------------------------

create function public.claim_expired_holds(batch_size integer default 50)
returns table (booking_id uuid, checkout_session_id text)
language sql
volatile
security invoker
set search_path = ''
as $$
  select k.id, p.stripe_checkout_session_id
  from public.booking k
  left join public.payment p on p.booking_id = k.id
  where k.status = 'hold' and k.hold_expires_at < now()
  order by k.hold_expires_at
  limit least(greatest(coalesce(claim_expired_holds.batch_size, 50), 1), 200)
  for update of k skip locked;
$$;

comment on function public.claim_expired_holds(integer) is
  'The holds past hold_expires_at (oldest first, batch_size clamped to 1..200, default 50) with their Checkout session id (null when Checkout was never created). Skips booking rows another transaction holds; changes no row. The sweeper asks Stripe about each before anything is released. Service role only (issue #164, D5).';

revoke all on function public.claim_expired_holds(integer) from public, anon, authenticated;
grant execute on function public.claim_expired_holds(integer) to service_role;

create function public.claim_unsettled_bookings(batch_size integer default 50)
returns table (booking_id uuid, checkout_session_id text, payment_status text)
language sql
volatile
security invoker
set search_path = ''
as $$
  select k.id, p.stripe_checkout_session_id, p.status
  from public.booking k
  join public.payment p on p.booking_id = k.id
  where k.status in ('expired', 'cancelled') and p.status in ('open', 'paid')
  order by k.updated_at
  limit least(greatest(coalesce(claim_unsettled_bookings.batch_size, 50), 1), 200)
  for update of k skip locked;
$$;

comment on function public.claim_unsettled_bookings(integer) is
  'Expired or cancelled bookings whose payment is still open (expired by create_booking_hold without asking Stripe, or a payment job that failed for good) or paid (rows M4.4 left as payment_after_expiry), oldest update first, batch_size clamped to 1..200 (default 50). Skips booking rows another transaction holds; changes no row. Service role only (issue #164, D5).';

revoke all on function public.claim_unsettled_bookings(integer) from public, anon, authenticated;
grant execute on function public.claim_unsettled_bookings(integer) to service_role;

-- 9. public.release_booking_hold_system ------------------------------------------------------------

create function public.release_booking_hold_system(
  booking_id uuid,
  reason text,
  event_id text default null,
  checkout_session_id text default null
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_booking public.booking%rowtype;
  v_status text;
  v_outcome text;
begin
  if release_booking_hold_system.booking_id is null
    or release_booking_hold_system.reason is null then
    raise exception 'release_booking_hold_system needs booking_id and reason'
      using errcode = '22004';
  end if;
  if release_booking_hold_system.reason not in (
    'session_expired', 'sweeper', 'checkout_never_created'
  ) then
    raise exception 'unknown release reason' using errcode = '22023';
  end if;

  if release_booking_hold_system.event_id is not null then
    insert into public.stripe_event (event_id, type, stripe_object_id)
    values (
      release_booking_hold_system.event_id,
      'checkout.session.expired',
      release_booking_hold_system.checkout_session_id
    )
    on conflict on constraint stripe_event_pkey do nothing;
    if not found then
      return 'duplicate';
    end if;
  end if;

  select * into v_booking
    from public.booking k
    where k.id = release_booking_hold_system.booking_id
    for update;

  if not found then
    v_outcome := 'unknown_booking';
  elsif release_booking_hold_system.checkout_session_id is not null and not exists (
    select 1
    from public.payment p
    where p.booking_id = v_booking.id
      and p.stripe_checkout_session_id = release_booking_hold_system.checkout_session_id
  ) then
    v_outcome := 'unknown_booking';
  elsif release_booking_hold_system.reason = 'checkout_never_created'
    and exists (select 1 from public.payment p where p.booking_id = v_booking.id) then
    -- Checkout was recorded since the claim: the next sweep asks Stripe about it.
    v_outcome := 'already_done';
  else
    update public.booking k
      set status = 'expired'
      where k.id = v_booking.id and k.status = 'hold'
      returning k.status into v_status;
    if found then
      insert into public.booking_event (tenant_id, booking_id, type, data)
      values (
        v_booking.tenant_id,
        v_booking.id,
        'expired',
        pg_catalog.jsonb_build_object('reason', release_booking_hold_system.reason)
      );
      v_outcome := 'released';
    else
      v_status := v_booking.status;
      v_outcome := 'already_done';
    end if;
    if v_status in ('expired', 'cancelled') then
      update public.payment p
        set status = 'expired'
        where p.booking_id = v_booking.id and p.status = 'open';
    end if;
  end if;

  if release_booking_hold_system.event_id is not null then
    update public.stripe_event e
      set processed_at = now(), outcome = v_outcome
      where e.event_id = release_booking_hold_system.event_id;
  end if;
  return v_outcome;
end;
$$;

comment on function public.release_booking_hold_system(uuid, text, text, text) is
  'Releases a hold once Stripe said its Checkout session expired (reason session_expired from the webhook, sweeper from the hold sweeper) or Checkout was never created (checkout_never_created, refused with already_done when a payment row exists by now). Returns released (hold moved to expired with one expired {reason} event), already_done (not a hold: nothing changes but an open payment of an expired or cancelled booking becomes expired), unknown_booking (no such booking, or its payment does not have checkout_session_id) or, with event_id, duplicate (event seen before, never stored). With event_id the stripe_event row (type checkout.session.expired) stores the outcome. 22004 without booking_id or reason, 22023 for another reason. Lock order: booking row, then payment row. Only the webhook job and the sweeper call it. Service role only (issue #164, D5).';

revoke all on function public.release_booking_hold_system(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.release_booking_hold_system(uuid, text, text, text)
  to service_role;

-- 10. Refunds --------------------------------------------------------------------------------------

create function public.pending_booking_refund(booking_id uuid)
returns table (payment_id uuid, payment_intent_id text)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.id, p.stripe_payment_intent_id
  from public.payment p
  where p.booking_id = pending_booking_refund.booking_id
    and p.status = 'refund_pending'
    and p.stripe_payment_intent_id is not null;
$$;

comment on function public.pending_booking_refund(uuid) is
  'The booking''s payment to refund (its id and payment intent) when it is refund_pending; no row otherwise. Service role only (issue #164, D5).';

revoke all on function public.pending_booking_refund(uuid) from public, anon, authenticated;
grant execute on function public.pending_booking_refund(uuid) to service_role;

create function public.record_booking_refund(payment_id uuid, refund_id text)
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
      'amount_cents', v_payment.amount_cents,
      'currency', v_payment.currency
    )
  );
  insert into public.outbox (tenant_id, kind, payload, dedupe_key)
  values (
    v_payment.tenant_id,
    'guest_booking_refunded',
    pg_catalog.jsonb_build_object('booking_id', v_payment.booking_id),
    'booking-refunded-' || v_payment.booking_id
  )
  on conflict on constraint outbox_dedupe_key_key do nothing;
  return 'refunded';
end;
$$;

comment on function public.record_booking_refund(uuid, text) is
  'Records the Stripe refund (a re_ id, 22023 otherwise) of a refund_pending payment: refunded (payment moved to refunded with the refund id and refunded_at, one refunded event and the outbox row booking-refunded-<booking_id>) or already_refunded (nothing changes). 22004 on a null argument; a refund id already on another payment raises 23505. Service role only (issue #164, D5, D6).';

revoke all on function public.record_booking_refund(uuid, text) from public, anon, authenticated;
grant execute on function public.record_booking_refund(uuid, text) to service_role;

create function public.record_booking_refund_failure(booking_id uuid)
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
  select * into v_payment
    from public.payment p
    where p.booking_id = record_booking_refund_failure.booking_id
      and p.status = 'refund_pending';
  if not found then
    return false;
  end if;
  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_payment.tenant_id,
    v_payment.booking_id,
    'payment_failed',
    pg_catalog.jsonb_build_object('reason', 'refund_failed')
  );
  return true;
end;
$$;

comment on function public.record_booking_refund_failure(uuid) is
  'Logs payment_failed {reason: refund_failed} when the booking''s refund failed after every retry and its payment is still refund_pending (a manual refund is due), and returns true; false otherwise. Service role only (issue #164, D5).';

revoke all on function public.record_booking_refund_failure(uuid)
  from public, anon, authenticated;
grant execute on function public.record_booking_refund_failure(uuid) to service_role;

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
  stay_path text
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
    pay.amount_cents,
    pay.currency,
    '/stay/' || k.property_unit_id
  from public.booking k
  join public.payment pay on pay.booking_id = k.id
  join public.guest g on g.id = k.guest_id
  left join auth.users u on u.id = g.user_id
  join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
  where k.id = outbox_booking_refund_email.booking_id;
$$;

comment on function public.outbox_booking_refund_email(uuid) is
  'The refund email of one booking: its payment status (so the worker sends only once refunded), the guest''s email and name, unit, dates, the payment''s amount and currency and the unit page path /stay/<unit_id>. Never a Stripe id. No row when the booking or its payment is gone. Service role only (issue #164, D6).';

revoke all on function public.outbox_booking_refund_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_booking_refund_email(uuid) to service_role;
