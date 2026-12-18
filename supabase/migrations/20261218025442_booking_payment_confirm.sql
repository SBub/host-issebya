-- M4.4 Payment webhook: confirm the booking, emails, host and guest lists (issue #163,
-- docs/design/multi-tenant.md D2, D4, D5 and D6).
--
-- 1. stripe_event_outcome_check gains confirmed, already_confirmed, payment_after_expiry and
--    unknown_booking; outbox_kind_check gains guest_booking_confirmed and host_new_booking.
-- 2. Usage on schema private for the service role, so its security invoker functions can call
--    private.confirm_booking_payment.
-- 3. private.confirm_booking_payment(booking_id, payment_intent_id, charge_id): moves a paid
--    booking to confirmed with its payment, booking log and two outbox rows. Shared by
--    public.apply_booking_payment_event and the M4.5 sweeper.
-- 4. public.apply_booking_payment_event(...): one verified, paid checkout.session.completed
--    (mode payment), once per Stripe event id. Service role only.
-- 5. public.outbox_booking_email(booking_id): what the two confirmation emails need. Service role
--    only.
-- 6. public.booking_guest_names(booking_ids): guest names of the caller's tenants' bookings.
-- 7. public.guest_trips(): the caller's own bookings with their unit names.
--
-- Lock order of the confirmation: stripe_event row (insert), then booking row, then payment row.
-- create_booking_hold locks the unit row and then booking rows and never a payment row; no other
-- function locks a payment row before a booking row, so no cycle exists. Money is integer cents.

-- 1. Constraint extensions -------------------------------------------------------------------------

alter table public.stripe_event
  drop constraint stripe_event_outcome_check,
  add constraint stripe_event_outcome_check check (
    outcome in (
      'applied', 'stale', 'unknown_customer', 'ignored', 'unknown_account',
      'confirmed', 'already_confirmed', 'payment_after_expiry', 'unknown_booking'
    )
  );

comment on table public.stripe_event is
  'Every Stripe event apply_stripe_event (billing), apply_stripe_account_state (Connect account.updated) or apply_booking_payment_event (booking checkout.session.completed) received, once (event_id is UNIQUE, D2), with its outcome. Service role only (issues #60, #161, #163, D4).';

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking'
    ));

-- 2. Service role usage on the private schema ------------------------------------------------------
-- Usage only lets the role name the schema; every private function still needs its own execute
-- grant. Before this migration the only private function the service role may execute is
-- private.tenant_can_take_bookings (granted in 20261218011712_stripe_connect_account.sql); with
-- private.confirm_booking_payment below they are the only two. Every other private function had
-- execute revoked from public. The service role already bypasses RLS and owns every write these
-- two make, so the grant widens nothing (the authenticated role has had usage since
-- 20261210140108_tenant_core_rls.sql).
grant usage on schema private to service_role;

-- 3. private.confirm_booking_payment ---------------------------------------------------------------

create function private.confirm_booking_payment(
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
  v_booking public.booking%rowtype;
  v_paid uuid;
begin
  select * into v_booking from public.booking k where k.id = p_booking_id for update;
  if not found then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;

  -- Null when the payment was not open (paid by an earlier event or the sweeper). A payment intent
  -- already on another payment raises 23505 payment_stripe_payment_intent_id_key.
  update public.payment p
    set status = 'paid',
      stripe_payment_intent_id = p_payment_intent_id,
      stripe_charge_id = p_charge_id,
      paid_at = now()
    where p.booking_id = v_booking.id and p.status = 'open'
    returning p.id into v_paid;

  if v_booking.status = 'hold' then
    -- A hold past hold_expires_at still owns its nights under booking_no_overlap, so it confirms.
    update public.booking k
      set status = 'confirmed', confirmed_at = now(), hold_expires_at = null
      where k.id = v_booking.id and k.status = 'hold';
    if found then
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
    return 'already_confirmed';
  end if;

  if v_booking.status = 'confirmed' then
    return 'already_confirmed';
  end if;

  -- expired or cancelled: logged once (only when this call moved the payment to paid). The status
  -- never changes here; re-confirming or refunding is M4.5.
  if v_paid is not null then
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      v_booking.tenant_id,
      v_booking.id,
      'payment_after_expiry',
      pg_catalog.jsonb_build_object('payment_intent_id', p_payment_intent_id)
    );
  end if;
  return 'payment_after_expiry';
end;
$$;

comment on function private.confirm_booking_payment(uuid, text, text) is
  'Applies a paid payment to its booking and returns confirmed (hold moved to confirmed with the payment paid, one booking_event paid and the outbox rows booking-confirmed-<id> and booking-host-new-<id>), already_confirmed (nothing new) or payment_after_expiry (expired or cancelled booking: the open payment becomes paid and one payment_after_expiry event is logged; the status never changes). Lock order: booking row, then payment row. Shared by apply_booking_payment_event and the M4.5 sweeper. Service role only (issue #163, D5, D6).';

revoke all on function private.confirm_booking_payment(uuid, text, text)
  from public, anon, authenticated;
grant execute on function private.confirm_booking_payment(uuid, text, text) to service_role;

-- 4. public.apply_booking_payment_event ------------------------------------------------------------

create function public.apply_booking_payment_event(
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
  v_payment public.payment%rowtype;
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

  select * into v_payment
  from public.payment p
  where p.stripe_checkout_session_id = apply_booking_payment_event.checkout_session_id;

  if not found then
    v_outcome := 'unknown_booking';
  elsif v_payment.booking_id <> apply_booking_payment_event.booking_id
    or v_payment.amount_cents <> apply_booking_payment_event.amount_total
    or v_payment.currency <> apply_booking_payment_event.currency then
    v_outcome := 'unknown_booking';
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      v_payment.tenant_id,
      v_payment.booking_id,
      'payment_failed',
      pg_catalog.jsonb_build_object(
        'reason', 'mismatch',
        'checkout_session_id', apply_booking_payment_event.checkout_session_id
      )
    );
  else
    v_outcome := private.confirm_booking_payment(
      v_payment.booking_id,
      apply_booking_payment_event.payment_intent_id,
      apply_booking_payment_event.charge_id
    );
  end if;

  update public.stripe_event e
    set processed_at = now(), outcome = v_outcome
    where e.event_id = apply_booking_payment_event.event_id;
  return v_outcome;
end;
$$;

comment on function public.apply_booking_payment_event(
  text, text, timestamptz, text, uuid, text, text, bigint, text
) is
  'Applies one verified, paid checkout.session.completed (mode payment) in one transaction and returns its outcome: duplicate (event_id seen before, nothing changes, never stored), unknown_booking (no payment has the session, or its booking_id, amount or currency differ: a payment_failed {reason: mismatch} event is logged on the payment''s booking and nothing is confirmed), or the result of private.confirm_booking_payment (confirmed, already_confirmed, payment_after_expiry). event_created is the Stripe event time; it is validated, not stored (a paid session only moves forward). charge_id may be null; any other null argument raises 22004. Lock order: stripe_event row, booking row, payment row. Service role only (issue #163, D2, D4, D5).';

revoke all on function public.apply_booking_payment_event(
  text, text, timestamptz, text, uuid, text, text, bigint, text
) from public, anon, authenticated;
grant execute on function public.apply_booking_payment_event(
  text, text, timestamptz, text, uuid, text, text, bigint, text
) to service_role;

-- 5. public.outbox_booking_email -------------------------------------------------------------------

-- Security definer (auth.users), service role only. No Stripe id and no message text.
create function public.outbox_booking_email(booking_id uuid)
returns table (
  booking_status text,
  guest_email text,
  guest_name text,
  host_recipients text[],
  tenant_name text,
  unit_name text,
  property_address text,
  start_date date,
  end_date date,
  check_in_time time,
  check_out_time time,
  guests_count integer,
  total_cents bigint,
  currency text,
  booking_path text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    k.status,
    u.email::text,
    g.name,
    coalesce(
      (
        select array_agg(distinct mu.email::text)
        from public.tenant_member tm
        join auth.users mu on mu.id = tm.user_id
        where tm.tenant_id = k.tenant_id and mu.email is not null
      ),
      '{}'::text[]
    ),
    t.name,
    pu.name,
    p.address,
    k.start_date,
    k.end_date,
    pu.check_in_time,
    pu.check_out_time,
    k.guests_count,
    k.total_cents,
    k.currency,
    '/trips/' || k.id
  from public.booking k
  join public.guest g on g.id = k.guest_id
  left join auth.users u on u.id = g.user_id
  join public.tenant t on t.id = k.tenant_id
  join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  where k.id = outbox_booking_email.booking_id;
$$;

comment on function public.outbox_booking_email(uuid) is
  'The booking confirmation emails of one booking: its status (so the worker skips a booking that is no longer confirmed), the guest''s email and name, the emails of every member of the booking''s tenant, tenant, unit, property address, dates, check-in and check-out times, guests, total, currency and the trip path /trips/<id>. Never a Stripe id. No row when the booking is gone. Service role only (issue #163, D6).';

revoke all on function public.outbox_booking_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_booking_email(uuid) to service_role;

-- 6. public.booking_guest_names --------------------------------------------------------------------

create function public.booking_guest_names(booking_ids uuid[])
returns table (booking_id uuid, guest_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, g.name
  from public.booking k
  join public.guest g on g.id = k.guest_id
  where k.id = any(booking_guest_names.booking_ids)
    and k.tenant_id in (select private.member_tenant_ids());
$$;

comment on function public.booking_guest_names(uuid[]) is
  'The guest name of each given booking of the caller''s tenants (members only), for the host booking list. Names only, never an email. No row for another tenant''s booking or an unknown id (issue #163).';

revoke all on function public.booking_guest_names(uuid[]) from public, anon;
grant execute on function public.booking_guest_names(uuid[]) to authenticated;

-- 7. public.guest_trips ----------------------------------------------------------------------------

-- Guests cannot read property_unit through RLS, so the unit name comes from this definer function
-- (same rules as guest_booking).
create function public.guest_trips()
returns table (
  booking_id uuid,
  unit_name text,
  status text,
  start_date date,
  end_date date,
  nights integer,
  guests_count integer,
  total_cents bigint,
  currency text,
  hold_expires_at timestamptz,
  payment_status text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, pu.name, k.status, k.start_date, k.end_date, k.end_date - k.start_date,
    k.guests_count, k.total_cents, k.currency, k.hold_expires_at, pay.status, k.created_at
  from public.booking k
  join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
  left join public.payment pay on pay.booking_id = k.id
  where k.guest_id = private.current_guest_id()
  order by k.start_date desc, k.created_at desc
  limit 200;
$$;

comment on function public.guest_trips() is
  'The caller''s own bookings (newest stay first, at most 200) with unit name, status, dates, nights, guests, total, currency, hold_expires_at and payment_status. Never a Stripe id. No rows for a caller without a guest row (issue #163, D5).';

revoke all on function public.guest_trips() from public, anon;
grant execute on function public.guest_trips() to authenticated;
