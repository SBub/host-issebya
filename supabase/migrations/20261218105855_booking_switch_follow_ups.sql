-- Booking switch follow-ups (issue #217, from the review of #197 and the owner's items).
--
-- 1. public.create_booking_hold (same signature, result and body): the caller's guest row is
--    locked for no key update instead of for update. Lock order: the unit row, then the guest row
--    for no key update, then booking rows. ensure_conversation takes a key share lock on the guest
--    (the conversation foreign key check) before it waits on the unit; no key update does not
--    conflict with key share, so a first chat message and a hold can no longer deadlock (40P01).
--    Two holds of one guest still serialize on the guest row, so the per-guest cap holds.
-- 2. public.request_booking_calendar_refresh (same signature and result): returns no rows and
--    changes nothing while the switch is off, and lets at most one refresh per unit per minute
--    through, whoever the caller is (the new ical_feed.booking_refresh_requested_at stamp).
-- 3. public.property_unit: INSERT for authenticated is granted on the UPDATE column list only, so
--    a member can never insert a unit with ical_export_token or ical_export_last_fetched_at set.
-- 4. public.cancel_booking_by_host (same signature and body): refuses a booking whose payout was
--    skipped because the charge was refunded or disputed in Stripe (P0001 refunded_outside_app).

-- 1. create_booking_hold -------------------------------------------------------------------------

-- Lock order: the unit row, then the caller's guest row (for no key update), then booking rows;
-- never a feed row (sync_blocked_dates takes the feed row, then the unit row). A concurrent
-- overlapping hold of another guest waits on the unit lock and then fails on booking_no_overlap
-- (23P01), which is never caught here. Two concurrent holds of one guest on different units wait
-- on the guest lock, so the second one counts the first against the cap.
create or replace function public.create_booking_hold(
  unit_id uuid,
  check_in date,
  check_out date,
  guests integer,
  client_request_id uuid
)
returns table (
  booking_id uuid,
  status text,
  hold_expires_at timestamptz,
  total_cents bigint,
  currency text,
  created boolean,
  created_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_guest uuid := private.current_guest_id();
  v_tenant uuid;
  v_unit_name text;
  v_existing public.booking;
  v_reason text;
  v_quote jsonb;
  v_total bigint;
  v_new public.booking;
begin
  if v_guest is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select pu.tenant_id into v_tenant
    from public.property_unit pu
    where pu.id = create_booking_hold.unit_id;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_tenant in (select private.member_tenant_ids()) then
    raise exception 'own_unit' using errcode = 'P0001';
  end if;
  if create_booking_hold.client_request_id is null then
    raise exception 'client_request_id is required' using errcode = '22004';
  end if;

  -- A double press: the stored booking of this request id, whatever unit or dates it names.
  select * into v_existing
    from public.booking k
    where k.guest_id = v_guest
      and k.client_request_id = create_booking_hold.client_request_id;
  if not found then
    perform 1 from public.property_unit pu where pu.id = create_booking_hold.unit_id for update;
    -- The cap (private.booking_refusal) counts this guest's live holds after this lock.
    -- for no key update: never conflicts with the key share lock of a foreign key check.
    perform 1 from public.guest g where g.id = v_guest for no key update;

    -- READ COMMITTED: a double press that waited on the lock now sees the committed booking.
    select * into v_existing
      from public.booking k
      where k.guest_id = v_guest
        and k.client_request_id = create_booking_hold.client_request_id;
  end if;
  if v_existing.id is not null then
    booking_id := v_existing.id;
    status := v_existing.status;
    hold_expires_at := v_existing.hold_expires_at;
    total_cents := v_existing.total_cents;
    currency := v_existing.currency;
    created := false;
    created_at := v_existing.created_at;
    return next;
    return;
  end if;

  select r.reason, r.quote
    into v_reason, v_quote
    from private.booking_refusal(
      create_booking_hold.unit_id,
      create_booking_hold.check_in,
      create_booking_hold.check_out,
      create_booking_hold.guests
    ) r;
  if v_reason is not null then
    raise exception '%', v_reason using errcode = 'P0001';
  end if;

  -- Stale holds of this unit stop blocking here, each with its expired event.
  with expired as (
    update public.booking k
      set status = 'expired'
      where k.property_unit_id = create_booking_hold.unit_id
        and k.status = 'hold'
        and k.hold_expires_at < now()
      returning k.id, k.tenant_id
  )
  insert into public.booking_event (tenant_id, booking_id, type, data)
    select e.tenant_id, e.id, 'expired', pg_catalog.jsonb_build_object('reason', 'hold_expired')
    from expired e;

  if exists (
    select 1
    from public.blocked_date b
    where b.property_unit_id = create_booking_hold.unit_id
      and b.start_date < create_booking_hold.check_out
      and b.end_date > create_booking_hold.check_in
  ) then
    raise exception 'unavailable' using errcode = 'P0001';
  end if;

  v_total := (v_quote ->> 'total_cents')::bigint;
  insert into public.booking (
    tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, platform_fee_cents, currency, client_request_id
  ) values (
    v_tenant,
    create_booking_hold.unit_id,
    v_guest,
    create_booking_hold.check_in,
    create_booking_hold.check_out,
    create_booking_hold.guests,
    'hold',
    now() + interval '36 minutes',
    v_quote -> 'nightly',
    v_total,
    (v_total * private.platform_fee_bps()) / 10000,
    v_quote ->> 'currency',
    create_booking_hold.client_request_id
  )
  returning * into v_new;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_new.tenant_id,
    v_new.id,
    'hold_created',
    pg_catalog.jsonb_build_object('total_cents', v_new.total_cents, 'currency', v_new.currency)
  );

  select pu.name into v_unit_name
    from public.property_unit pu
    where pu.tenant_id = v_new.tenant_id and pu.id = v_new.property_unit_id;
  insert into public.booking_checkout_snapshot (booking_id, tenant_id, item_name, customer_email)
  values (
    v_new.id,
    v_new.tenant_id,
    private.booking_checkout_item_name(v_unit_name, v_new.start_date, v_new.end_date),
    (select u.email::text from auth.users u where u.id = (select auth.uid()))
  );

  booking_id := v_new.id;
  status := v_new.status;
  hold_expires_at := v_new.hold_expires_at;
  total_cents := v_new.total_cents;
  currency := v_new.currency;
  created := true;
  created_at := v_new.created_at;
  return next;
end;
$$;

comment on function public.create_booking_hold(uuid, date, date, integer, uuid) is
  'Holds a stay for the caller''s guest row for 36 minutes, in one transaction with the unit row and the guest row locked: returns the stored booking (created false) for a known (guest, client_request_id), otherwise refuses with P0001 and the code as the message (own_unit, the private.booking_refusal codes: bookings_disabled, bookings_off_for_unit, the quote error, too_far_ahead_for_booking, too_many_holds, calendar_not_confirmed; unavailable for a blocked date), expires the unit''s stale holds (one expired event each), inserts a hold priced by private.quote_stay_raw with the platform fee snapshot, writes hold_created and the booking_checkout_snapshot (line item name, the caller''s email). An overlapping live hold or booking raises 23P01 booking_no_overlap. 42501 without a guest row and for an unknown unit; 22004 without client_request_id. Lock order: unit row, guest row (for no key update: never conflicts with the key share lock of a foreign key check, so a first chat message cannot deadlock with a hold), then booking rows, never a feed row (issues #162, #197, #217, D5).';

revoke all on function public.create_booking_hold(uuid, date, date, integer, uuid)
  from public, anon;
grant execute on function public.create_booking_hold(uuid, date, date, integer, uuid)
  to authenticated;

-- 2. request_booking_calendar_refresh ------------------------------------------------------------

alter table public.ical_feed add column booking_refresh_requested_at timestamptz null;

comment on column public.ical_feed.booking_refresh_requested_at is
  'When the booking page last made this feed due (public.request_booking_calendar_refresh); at most once per unit per minute (issue #217).';

-- Returns nothing while the switch is off. At most one refresh per unit per minute, whoever the
-- caller is: a second call in the same minute returns no rows and changes nothing; a concurrent
-- one waits on the feed rows, re-checks the stamp under READ COMMITTED and returns none. Never
-- returns the feed URL. Locks feed rows only, never the unit row.
create or replace function public.request_booking_calendar_refresh(unit_id uuid)
returns table (feed_id uuid, source text, slot text, sync_version bigint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.property_unit pu where pu.id = request_booking_calendar_refresh.unit_id
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not private.bookings_enabled() then
    return;
  end if;

  return query
    update public.ical_feed f
      set next_sync_at = least(f.next_sync_at, pg_catalog.date_trunc('minute', now())),
        booking_refresh_requested_at = now()
      where f.property_unit_id = request_booking_calendar_refresh.unit_id
        and (f.booking_refresh_requested_at is null
          or f.booking_refresh_requested_at < pg_catalog.date_trunc('minute', now()))
      returning f.id, f.source, private.ical_sync_slot(f.next_sync_at), f.sync_version;
end;
$$;

comment on function public.request_booking_calendar_refresh(uuid) is
  'The booking page''s refresh on open: makes every iCal feed of the unit due this minute at the latest, stamps booking_refresh_requested_at and returns feed_id, source, event slot and sync_version per feed (never the URL), for the ical sync events. No rows while bookings are off (private.bookings_enabled). At most one refresh per unit per minute, whoever the caller is: a second call in the same minute returns no rows and changes nothing. Any logged-in user; 42501 without a user and for an unknown unit. Locks feed rows only, never the unit row (issues #162, #217, D5, D7).';

revoke all on function public.request_booking_calendar_refresh(uuid) from public, anon;
grant execute on function public.request_booking_calendar_refresh(uuid) to authenticated;

-- 3. property_unit INSERT ------------------------------------------------------------------------

-- The same column list as the UPDATE grant of 20261218083610. id, ical_export_token,
-- ical_export_last_fetched_at, created_at and updated_at take their defaults. The policy
-- property_unit_insert_owner still decides which rows.
revoke insert on table public.property_unit from authenticated;

grant insert (
  name,
  type,
  description,
  max_guests,
  nightly_price_cents,
  currency,
  check_in_time,
  check_out_time,
  amenities,
  house_rules,
  chat_enabled,
  cancellation_policy_type,
  cancellation_policy_text,
  tenant_id,
  property_id
) on table public.property_unit to authenticated;

-- 4. cancel_booking_by_host ----------------------------------------------------------------------

create or replace function public.cancel_booking_by_host(booking_id uuid, reason text default null)
returns table (cancelled_booking_id uuid, payment_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_unit uuid;
  v_tenant uuid;
  v_booking public.booking%rowtype;
  v_payment public.payment%rowtype;
  v_reason text := nullif(
    pg_catalog.left(pg_catalog.btrim(cancel_booking_by_host.reason), 500), ''
  );
begin
  if cancel_booking_by_host.booking_id is null then
    raise exception 'cancel_booking_by_host needs booking_id' using errcode = '22004';
  end if;

  select k.property_unit_id, k.tenant_id into v_unit, v_tenant
    from public.booking k
    where k.id = cancel_booking_by_host.booking_id;
  -- An unknown booking and another tenant's booking look the same.
  if not found or v_tenant not in (select private.member_tenant_ids()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Lock order: unit row, booking row, payment row (as the confirm path of M4.5).
  perform 1 from public.property_unit pu where pu.id = v_unit for update;
  select * into v_booking
    from public.booking k
    where k.id = cancel_booking_by_host.booking_id
    for update;
  perform 1 from public.payment p where p.booking_id = v_booking.id for update;

  if v_booking.status = 'cancelled' then
    cancelled_booking_id := v_booking.id;
    select p.id into payment_id
      from public.payment p
      where p.booking_id = v_booking.id and p.status in ('refund_pending', 'refunded');
    return next;
    return;
  end if;
  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_confirmed' using errcode = 'P0001';
  end if;
  -- Claimed or paid out: a refund after a transfer needs a reversal (out of scope).
  if v_booking.transfer_status not in ('none', 'skipped') then
    raise exception 'booking_transferred' using errcode = 'P0001';
  end if;
  -- The charge was refunded or disputed in Stripe (skip_transfer): a second refund is never asked.
  if v_booking.transfer_status = 'skipped'
    and v_booking.transfer_last_error in ('refunded_outside_app', 'disputed') then
    raise exception 'refunded_outside_app' using errcode = 'P0001';
  end if;

  update public.booking k
    set status = 'cancelled', cancelled_at = now()
    where k.id = v_booking.id;
  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_booking.tenant_id,
    v_booking.id,
    'cancelled',
    pg_catalog.jsonb_build_object('by', 'host', 'user_id', auth.uid(), 'reason', v_reason)
  );

  -- refund_pending keeps claim_unsettled_bookings (which reads paid) from refunding it too.
  update public.payment p
    set status = 'refund_pending'
    where p.booking_id = v_booking.id and p.status = 'paid'
    returning * into v_payment;
  if found then
    insert into public.booking_event (tenant_id, booking_id, type, data)
    values (
      v_booking.tenant_id,
      v_booking.id,
      'refund_requested',
      pg_catalog.jsonb_build_object(
        'payment_intent_id', v_payment.stripe_payment_intent_id,
        'amount_cents', v_payment.amount_cents,
        'currency', v_payment.currency,
        'by', 'host',
        'reason', 'host_cancelled'
      )
    );
  end if;

  -- The guest learns of the cancel now, whatever Stripe does with the refund.
  insert into public.outbox (tenant_id, kind, payload, dedupe_key)
  values (
    v_booking.tenant_id,
    'guest_booking_cancelled',
    pg_catalog.jsonb_build_object('booking_id', v_booking.id),
    'booking-cancelled-' || v_booking.id
  )
  on conflict on constraint outbox_dedupe_key_key do nothing;

  update public.booking_conflict c
    set resolved_at = now(), resolution = 'cancelled_and_refunded'
    where c.booking_id = v_booking.id and c.resolved_at is null;

  cancelled_booking_id := v_booking.id;
  select p.id into payment_id
    from public.payment p
    where p.booking_id = v_booking.id and p.status in ('refund_pending', 'refunded');
  return next;
end;
$$;

comment on function public.cancel_booking_by_host(uuid, text) is
  'A member (owner or staff) of the booking''s tenant cancels a confirmed booking with a full refund: booking cancelled with cancelled_at, one booking_event cancelled {by: host, user_id, reason}, a paid payment moved to refund_pending with one refund_requested {payment_intent_id, amount_cents, currency, by: host, reason: host_cancelled} event, one guest_booking_cancelled outbox row (dedupe key booking-cancelled-<booking_id>, sent at once, not after the refund), open booking_conflict rows resolved as cancelled_and_refunded, all in one transaction. The nights are free at once (a cancelled booking is neither busy nor exported). Returns the booking id and the id of its payment waiting for or past its refund (null without one); the caller then sends booking/refund.requested. Idempotent: a cancelled booking returns the same row and changes or queues nothing. reason is optional free text (trimmed, first 500 characters). 22004 without booking_id; 42501 for an unknown booking or one of another tenant; P0001 booking_not_confirmed for a hold or expired booking; P0001 booking_transferred when the payout was claimed or sent (transfer_status pending or transferred); P0001 refunded_outside_app when the payout was skipped because the charge was refunded or disputed in Stripe (issue #217). Lock order: unit row, booking row, payment row, then booking_conflict rows; never a feed row (issues #166, #210, #217, D5, D7).';

revoke all on function public.cancel_booking_by_host(uuid, text) from public, anon;
grant execute on function public.cancel_booking_by_host(uuid, text) to authenticated;
