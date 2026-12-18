-- M4.3 Booking page, the hold and Stripe Checkout (issue #162, docs/design/multi-tenant.md D2, D4
-- and D5).
--
-- 1. public.payment: the Stripe Checkout session of a booking and, later (M4.4, M4.5), its payment
--    and refund ids. Every Stripe id is UNIQUE (D2), one payment per booking. Members read; nobody
--    but the service role and security definer functions writes.
-- 2. private.quote_stay_raw: the body of public.quote_stay without the access check, so the agent's
--    quote and the hold price a stay with the same SQL. public.quote_stay keeps its signature,
--    result, access rule and grants.
-- 3. Helpers: private.platform_fee_bps (the fee snapshot, 0 until decided),
--    private.unit_calendar_fresh_for_booking (the 30 minute freshness rule),
--    private.booking_refusal (the ordered refusal checks shared by the page and the hold) and
--    private.current_guest_id.
-- 4. public.unit_bookable(unit_id): whether the unit's tenant can take bookings, for members and
--    the agent token of a conversation on the unit.
-- 5. public.booking_page(unit_id, check_in, check_out, guests): what the booking page shows.
-- 6. public.request_booking_calendar_refresh(unit_id): the page-open refresh of the unit's feeds.
-- 7. public.create_booking_hold(...): the hold, one transaction with the unit row locked.
-- 8. public.record_booking_checkout(booking_id, checkout_session_id): records the Checkout session.
-- 9. public.release_booking_hold(booking_id): cancels a hold whose Checkout never started.
-- 10. public.guest_booking(booking_id): the trip page of the booking's guest.
-- 11. public.sync_blocked_dates (same signature): also locks the unit row, right after the feed
--     row, so an iCal import and a hold of one unit run one after the other.
--
-- Lock order everywhere: ical_feed row (iCal import only), then property_unit row, then booking
-- and blocked_date rows. create_booking_hold never locks a feed row and
-- request_booking_calendar_refresh never locks a unit row, so no cycle exists. Money is integer
-- cents; dates are half-open '[)'; "today" is private.unit_local_today.

-- 1. payment -------------------------------------------------------------------------------------

create table public.payment (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  booking_id uuid not null,
  stripe_checkout_session_id text not null,
  stripe_payment_intent_id text null,
  stripe_charge_id text null,
  stripe_refund_id text null,
  amount_cents bigint not null,
  currency text not null,
  status text not null default 'open',
  paid_at timestamptz null,
  refunded_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Bookings are never deleted; the cascade only serves tenant offboarding (like booking_event).
  constraint payment_booking_fkey foreign key (tenant_id, booking_id)
    references public.booking (tenant_id, id) on delete cascade,
  constraint payment_amount_check check (amount_cents >= 0),
  constraint payment_currency_check check (currency ~ '^[A-Z]{3}$'),
  constraint payment_status_check check (
    status in ('open', 'paid', 'expired', 'refund_pending', 'refunded')
  ),
  constraint payment_stripe_checkout_session_id_key unique (stripe_checkout_session_id),
  -- One payment per booking: a second Checkout session of one booking is refused.
  constraint payment_booking_id_key unique (booking_id),
  -- Nulls are distinct: many payments without an intent or a refund yet.
  constraint payment_stripe_payment_intent_id_key unique (stripe_payment_intent_id),
  constraint payment_stripe_refund_id_key unique (stripe_refund_id),
  constraint payment_tenant_id_id_key unique (tenant_id, id)
);

create trigger payment_set_updated_at
  before update on public.payment
  for each row execute procedure extensions.moddatetime (updated_at);

create trigger payment_tenant_id_immutable
  before update of tenant_id on public.payment
  for each row execute function private.prevent_tenant_id_change();

comment on table public.payment is
  'The Stripe Checkout session of one booking (one payment per booking) and, from M4.4 and M4.5, its payment intent, charge and refund. Every Stripe id is UNIQUE (D2). amount_cents and currency are copied from the booking. Members read; written only by security definer functions and the service role (issue #162, D2, D5).';
comment on column public.payment.status is
  'open (Checkout session opened), paid (M4.4), expired (session ran out), refund_pending and refunded (M4.5) (issue #162).';
comment on column public.payment.stripe_checkout_session_id is
  'The cs_ id of the booking''s Checkout session. Never its URL (issue #162).';

alter table public.payment enable row level security;

create policy payment_select_member on public.payment
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.payment from anon, authenticated;
grant select on table public.payment to authenticated;

-- 2. quote_stay_raw and quote_stay --------------------------------------------------------------

-- Internal only: no access check. Callers check access or the unit's existence first; for a unit
-- that does not exist the result is meaningless.
create function private.quote_stay_raw(
  p_unit_id uuid,
  p_check_in date,
  p_check_out date,
  p_guests integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_error text;
  v_unit record;
  v_nightly jsonb;
  v_nights integer;
  v_total bigint;
begin
  v_error := private.stay_error(p_unit_id, p_check_in, p_check_out);
  if v_error is not null then
    return pg_catalog.jsonb_build_object('error', v_error);
  end if;

  select pu.max_guests, pu.nightly_price_cents, pu.currency
    into v_unit
    from public.property_unit pu
    where pu.id = p_unit_id;

  if p_guests is null or p_guests < 1 then
    return pg_catalog.jsonb_build_object('error', 'invalid_guests');
  end if;
  if p_guests > v_unit.max_guests then
    return pg_catalog.jsonb_build_object('error', 'too_many_guests');
  end if;

  select
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'date', n.day,
          'price_cents', coalesce(pp.nightly_price_cents, v_unit.nightly_price_cents),
          'period', pp.name
        )
        order by n.day
      ),
      count(*)::integer,
      sum(coalesce(pp.nightly_price_cents, v_unit.nightly_price_cents)::bigint)::bigint
    into v_nightly, v_nights, v_total
    from pg_catalog.generate_series(0, p_check_out - p_check_in - 1) as g (i)
    cross join lateral (select p_check_in + g.i as day) as n
    left join public.price_period pp
      on pp.property_unit_id = p_unit_id
     and pp.start_date <= n.day
     and pp.end_date > n.day;

  return pg_catalog.jsonb_build_object(
    'nights', v_nights,
    'nightly', v_nightly,
    'total_cents', v_total,
    'currency', v_unit.currency
  );
end;
$$;

comment on function private.quote_stay_raw(uuid, date, date, integer) is
  'The body of public.quote_stay without its access check: {nights, nightly [{date, price_cents, period}], total_cents, currency} or {error}. public.quote_stay and create_booking_hold both price through it, so a quote and a hold never disagree. Internal only; callers check access or the unit''s existence first (issue #162).';

revoke all on function private.quote_stay_raw(uuid, date, date, integer)
  from public, anon, authenticated;

create or replace function public.quote_stay(
  unit_id uuid,
  check_in date,
  check_out date,
  guests integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_unit_calendar_access(quote_stay.unit_id);
  return private.quote_stay_raw(
    quote_stay.unit_id, quote_stay.check_in, quote_stay.check_out, quote_stay.guests
  );
end;
$$;

comment on function public.quote_stay(uuid, date, date, integer) is
  'The price of a stay [check_in, check_out) in integer cents: {nights, nightly [{date, price_cents, period}], total_cents, currency}, or {error}: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead, then invalid_guests (below 1) and too_many_guests (above max_guests). Each night is priced by the price_period containing it (period is its name), otherwise at the unit''s nightly price (period null). A quote is not a booking. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit. The body is private.quote_stay_raw, which the hold prices with (issues #95, #96, #162, D5).';

revoke all on function public.quote_stay(uuid, date, date, integer)
  from public, anon, authenticated;
grant execute on function public.quote_stay(uuid, date, date, integer) to authenticated;

-- 3. Helpers -------------------------------------------------------------------------------------

-- The platform fee in basis points, snapshotted into booking.platform_fee_cents by the hold. 0
-- until the fee is decided (README open question); a later migration replaces this function and
-- existing bookings keep their snapshot.
create function private.platform_fee_bps()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 0;
$$;

comment on function private.platform_fee_bps() is
  'The platform fee in basis points that create_booking_hold snapshots into booking.platform_fee_cents (integer division, truncated). 0 until the fee is decided (README open question, issue #162).';

revoke all on function private.platform_fee_bps() from public, anon, authenticated;

-- A unit without feeds is fresh. A feed that never succeeded, last succeeded 30 minutes ago or
-- earlier, or is degraded makes the unit's calendar unconfirmed for a booking.
create function private.unit_calendar_fresh_for_booking(p_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1
    from public.ical_feed f
    where f.property_unit_id = p_unit_id
      and (
        f.last_success_at is null
        or f.last_success_at <= now() - interval '30 minutes'
        or f.degraded_since is not null
      )
  );
$$;

comment on function private.unit_calendar_fresh_for_booking(uuid) is
  'True when every iCal feed of the unit succeeded less than 30 minutes ago and is not degraded (true for a unit without feeds). A booking is refused with calendar_not_confirmed otherwise (issue #162, D5).';

revoke all on function private.unit_calendar_fresh_for_booking(uuid)
  from public, anon, authenticated;

-- The guest row of the caller (one auth user has at most one guest row), null without one.
create function private.current_guest_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select g from private.current_guest_ids() g limit 1;
$$;

comment on function private.current_guest_id() is
  'The caller''s guest id, null when the caller has no guest row (issue #162).';

revoke all on function private.current_guest_id() from public, anon, authenticated;

-- Internal only: no access check. The ordered checks shared by booking_page and
-- create_booking_hold, so the page and the hold never disagree. own_unit and unavailable are
-- checked by the callers (they need the caller and, for the hold, the unit lock). quote is the
-- quote_stay_raw result whenever it has no error, null otherwise.
create function private.booking_refusal(
  p_unit_id uuid,
  p_check_in date,
  p_check_out date,
  p_guests integer
)
returns table (reason text, quote jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select pu.tenant_id into v_tenant from public.property_unit pu where pu.id = p_unit_id;
  quote := private.quote_stay_raw(p_unit_id, p_check_in, p_check_out, p_guests);
  if quote ? 'error' then
    reason := quote ->> 'error';
    quote := null;
  end if;

  if not private.tenant_can_take_bookings(v_tenant) then
    reason := 'bookings_off_for_unit';
  elsif reason is not null then
    null;
  elsif p_check_out > private.unit_local_today(p_unit_id) + 90 then
    reason := 'too_far_ahead_for_booking';
  elsif not private.unit_calendar_fresh_for_booking(p_unit_id) then
    reason := 'calendar_not_confirmed';
  end if;
  return next;
end;
$$;

comment on function private.booking_refusal(uuid, date, date, integer) is
  'Why a stay cannot be booked, in order: bookings_off_for_unit (the tenant cannot take bookings), the quote_stay_raw error code, too_far_ahead_for_booking (check-out more than 90 days after today in the property''s time zone), calendar_not_confirmed (a stale or degraded feed); null reason otherwise. quote is the quote when it has no error. own_unit and unavailable are the callers'' checks. Internal only (issue #162, D5).';

revoke all on function private.booking_refusal(uuid, date, date, integer)
  from public, anon, authenticated;

-- 4. unit_bookable -------------------------------------------------------------------------------

create function public.unit_bookable(unit_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_unit_calendar_access(unit_bookable.unit_id);
  return private.tenant_can_take_bookings(
    (select pu.tenant_id from public.property_unit pu where pu.id = unit_bookable.unit_id)
  );
end;
$$;

comment on function public.unit_bookable(uuid) is
  'Whether the unit''s tenant can take bookings (private.tenant_can_take_bookings), so the agent adds a booking link to a quote. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issue #162).';

revoke all on function public.unit_bookable(uuid) from public, anon, authenticated;
grant execute on function public.unit_bookable(uuid) to authenticated;

-- 5. booking_page --------------------------------------------------------------------------------

create function public.booking_page(unit_id uuid, check_in date, check_out date, guests integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_unit record;
  v_reason text;
  v_quote jsonb;
begin
  select pu.id, pu.tenant_id, pu.name, pu.max_guests, pu.cancellation_policy_text,
      p.name as property_name, p.timezone
    into v_unit
    from public.property_unit pu
    join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
    where pu.id = booking_page.unit_id;
  if not found or (select auth.uid()) is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select r.reason, r.quote
    into v_reason, v_quote
    from private.booking_refusal(
      booking_page.unit_id, booking_page.check_in, booking_page.check_out, booking_page.guests
    ) r;

  if v_unit.tenant_id in (select private.member_tenant_ids()) then
    v_reason := 'own_unit';
  elsif v_reason is null and exists (
    select 1
    from private.unit_busy_rows(booking_page.unit_id, booking_page.check_in, booking_page.check_out)
  ) then
    v_reason := 'unavailable';
  end if;

  return pg_catalog.jsonb_build_object(
    'bookable', v_reason is null,
    'reason', v_reason,
    'quote', v_quote,
    'calendar_fresh', private.unit_calendar_fresh_for_booking(booking_page.unit_id),
    'hold_minutes', 36,
    'unit', pg_catalog.jsonb_build_object(
      'id', v_unit.id,
      'name', v_unit.name,
      'property_name', v_unit.property_name,
      'timezone', v_unit.timezone,
      'cancellation_policy_text', v_unit.cancellation_policy_text,
      'max_guests', v_unit.max_guests
    )
  );
end;
$$;

comment on function public.booking_page(uuid, date, date, integer) is
  'What the booking page shows for a stay: {bookable, reason, quote, calendar_fresh, hold_minutes, unit {id, name, property_name, timezone, cancellation_policy_text, max_guests}}. reason, in order: own_unit (the caller is a member of the unit''s tenant), the private.booking_refusal codes, unavailable (a blocked date, a confirmed booking or a live hold overlaps). Any logged-in user; 42501 without a user and for an unknown unit. Writes nothing (issue #162, D5).';

revoke all on function public.booking_page(uuid, date, date, integer) from public, anon;
grant execute on function public.booking_page(uuid, date, date, integer) to authenticated;

-- 6. request_booking_calendar_refresh -----------------------------------------------------------

-- Like request_ical_sync, for every feed of the unit and without a membership check: moves
-- next_sync_at to the current minute at the latest, so two calls in one minute return the same
-- slots (the same event ids) and a guest causes at most one sync per feed per minute. Never
-- returns the feed URL. Locks feed rows only, never the unit row.
create function public.request_booking_calendar_refresh(unit_id uuid)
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

  return query
    update public.ical_feed f
      set next_sync_at = least(f.next_sync_at, pg_catalog.date_trunc('minute', now()))
      where f.property_unit_id = request_booking_calendar_refresh.unit_id
      returning f.id, f.source, private.ical_sync_slot(f.next_sync_at), f.sync_version;
end;
$$;

comment on function public.request_booking_calendar_refresh(uuid) is
  'The booking page''s refresh on open: makes every iCal feed of the unit due this minute at the latest and returns feed_id, source, event slot and sync_version per feed (never the URL), for the ical sync events. Two calls in one minute return the same slots. Any logged-in user; 42501 without a user and for an unknown unit. Never locks the unit row (issue #162, D5, D7).';

revoke all on function public.request_booking_calendar_refresh(uuid) from public, anon;
grant execute on function public.request_booking_calendar_refresh(uuid) to authenticated;

-- 7. create_booking_hold -------------------------------------------------------------------------

-- Lock order: the unit row, then booking rows; never a feed row (sync_blocked_dates takes the feed
-- row, then the unit row). A concurrent overlapping hold of another guest waits on the unit lock
-- and then fails on booking_no_overlap (23P01), which is never caught here.
create function public.create_booking_hold(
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
  'Holds a stay for the caller''s guest row for 36 minutes, in one transaction with the unit row locked: returns the stored booking (created false) for a known (guest, client_request_id), otherwise refuses with P0001 and the code as the message (own_unit, the private.booking_refusal codes, unavailable for a blocked date), expires the unit''s stale holds (one expired event each), inserts a hold priced by private.quote_stay_raw with the platform fee snapshot, and writes hold_created. An overlapping live hold or booking raises 23P01 booking_no_overlap. 42501 without a guest row and for an unknown unit; 22004 without client_request_id. Lock order: unit row, then booking rows, never a feed row (issue #162, D5).';

revoke all on function public.create_booking_hold(uuid, date, date, integer, uuid)
  from public, anon;
grant execute on function public.create_booking_hold(uuid, date, date, integer, uuid)
  to authenticated;

-- 8. record_booking_checkout ---------------------------------------------------------------------

create function public.record_booking_checkout(booking_id uuid, checkout_session_id text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_booking public.booking;
  v_session text;
  v_inserted uuid;
begin
  select * into v_booking
    from public.booking k
    where k.id = record_booking_checkout.booking_id
      and k.guest_id = private.current_guest_id()
    for update;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if record_booking_checkout.checkout_session_id is null
    or record_booking_checkout.checkout_session_id !~ '^cs_' then
    raise exception 'checkout_session_id must be a Checkout session id' using errcode = '22023';
  end if;

  select p.stripe_checkout_session_id into v_session
    from public.payment p
    where p.booking_id = v_booking.id;
  if found then
    if v_session = record_booking_checkout.checkout_session_id then
      return false;
    end if;
    raise exception 'duplicate key value violates unique constraint "payment_booking_id_key"'
      using errcode = '23505';
  end if;

  if v_booking.status <> 'hold' then
    raise exception 'booking_not_on_hold' using errcode = 'P0001';
  end if;

  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency
  ) values (
    v_booking.tenant_id,
    v_booking.id,
    record_booking_checkout.checkout_session_id,
    v_booking.total_cents,
    v_booking.currency
  )
  on conflict on constraint payment_booking_id_key do nothing
  returning id into v_inserted;

  if v_inserted is null then
    return false;
  end if;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_booking.tenant_id,
    v_booking.id,
    'checkout_opened',
    pg_catalog.jsonb_build_object(
      'checkout_session_id', record_booking_checkout.checkout_session_id
    )
  );
  return true;
end;
$$;

comment on function public.record_booking_checkout(uuid, text) is
  'Records the Checkout session (a cs_ id, 22023 otherwise) of the caller''s booking as an open payment with the booking''s total and currency, and writes checkout_opened; true when recorded. The same session again returns false and writes nothing; another session for the booking raises 23505 (payment_booking_id_key). A booking that is not on hold raises P0001 booking_not_on_hold. 42501 for another guest''s booking and an unknown id (issue #162, D5).';

revoke all on function public.record_booking_checkout(uuid, text) from public, anon;
grant execute on function public.record_booking_checkout(uuid, text) to authenticated;

-- 9. release_booking_hold ------------------------------------------------------------------------

create function public.release_booking_hold(booking_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_booking public.booking;
begin
  select * into v_booking
    from public.booking k
    where k.id = release_booking_hold.booking_id
      and k.guest_id = private.current_guest_id()
    for update;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if v_booking.status <> 'hold'
    or exists (select 1 from public.payment p where p.booking_id = v_booking.id) then
    return false;
  end if;

  update public.booking k
    set status = 'cancelled', cancelled_at = now()
    where k.id = v_booking.id;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_booking.tenant_id,
    v_booking.id,
    'cancelled',
    pg_catalog.jsonb_build_object('reason', 'checkout_not_started')
  );
  return true;
end;
$$;

comment on function public.release_booking_hold(uuid) is
  'Cancels the caller''s hold whose Checkout never started (no payment row) and writes cancelled {reason: checkout_not_started}; true when released, false (nothing changed) when the booking is not on hold or has a payment. 42501 for another guest''s booking and an unknown id (issue #162, D5).';

revoke all on function public.release_booking_hold(uuid) from public, anon;
grant execute on function public.release_booking_hold(uuid) to authenticated;

-- 10. guest_booking ------------------------------------------------------------------------------

create function public.guest_booking(booking_id uuid)
returns table (
  booking_id uuid,
  tenant_id uuid,
  property_unit_id uuid,
  unit_name text,
  timezone text,
  status text,
  start_date date,
  end_date date,
  nights integer,
  guests_count integer,
  total_cents bigint,
  currency text,
  created_at timestamptz,
  hold_expires_at timestamptz,
  payment_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.tenant_id, k.property_unit_id, pu.name, p.timezone, k.status, k.start_date,
    k.end_date, k.end_date - k.start_date, k.guests_count, k.total_cents, k.currency,
    k.created_at, k.hold_expires_at, pay.status
  from public.booking k
  join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  left join public.payment pay on pay.booking_id = k.id
  where k.id = guest_booking.booking_id
    and k.guest_id = private.current_guest_id();
$$;

comment on function public.guest_booking(uuid) is
  'The trip page of one booking for its guest: one row with the unit name, the property''s time zone, status, dates, nights, guests, total, currency, created_at, hold_expires_at and payment_status (null without a payment, else open, paid, expired, refund_pending or refunded). Never a Stripe id. No row for anyone but the booking''s guest (issue #162, D5).';

revoke all on function public.guest_booking(uuid) from public, anon;
grant execute on function public.guest_booking(uuid) to authenticated;

-- 11. sync_blocked_dates with the unit lock ------------------------------------------------------

create or replace function public.sync_blocked_dates(
  feed_id uuid,
  events jsonb,
  etag text,
  content_hash text,
  expected_version bigint,
  keep_uids text[] default '{}',
  unreadable_events integer default 0
)
returns table (status text, upserted integer, deleted integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_feed record;
  v_uids text[];
  v_keep text[] := coalesce(sync_blocked_dates.keep_uids, '{}');
  v_warn boolean := cardinality(v_keep) > 0
    or coalesce(sync_blocked_dates.unreadable_events, 0) > 0;
  v_upserted integer;
  v_deleted integer;
  v_degraded_since timestamptz;
begin
  select f.id, f.tenant_id, f.property_unit_id, f.sync_version
    into v_feed
    from public.ical_feed f
    where f.id = sync_blocked_dates.feed_id
    for update;
  if not found then
    return;
  end if;

  -- Lock order: feed row, then unit row, then blocked_date rows; create_booking_hold takes the
  -- unit row then booking rows and never a feed row, so an import and a hold for one unit run one
  -- after the other.
  perform 1 from public.property_unit pu where pu.id = v_feed.property_unit_id for update;

  if v_feed.sync_version is distinct from sync_blocked_dates.expected_version then
    status := 'stale';
    upserted := 0;
    deleted := 0;
    return next;
    return;
  end if;

  if sync_blocked_dates.events is null
    or pg_catalog.jsonb_typeof(sync_blocked_dates.events) <> 'array' then
    raise exception 'events must be a JSON array' using errcode = '22023';
  end if;

  v_uids := array(
    select e.value ->> 'uid' from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) e
  );

  insert into public.blocked_date (
    tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
  )
  select distinct on (e.value ->> 'uid')
    v_feed.tenant_id,
    v_feed.property_unit_id,
    v_feed.id,
    e.value ->> 'uid',
    (e.value ->> 'start')::date,
    (e.value ->> 'end')::date
  from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) with ordinality as e (value, n)
  where not (e.value ->> 'uid' = any (v_keep))
  -- Duplicate UIDs in one fetch: the last one wins.
  order by e.value ->> 'uid', e.n desc
  on conflict on constraint blocked_date_ical_feed_id_ical_uid_key do update
    set start_date = excluded.start_date,
      end_date = excluded.end_date,
      updated_at = now()
    where (blocked_date.start_date, blocked_date.end_date)
      is distinct from (excluded.start_date, excluded.end_date);
  get diagnostics v_upserted = row_count;

  delete from public.blocked_date b
    where b.ical_feed_id = v_feed.id
      and b.ical_uid <> all (v_uids)
      and b.ical_uid <> all (v_keep);
  get diagnostics v_deleted = row_count;

  -- LANDMINE: with kept UIDs or unreadable events the etag and content hash are not stored, so the
  -- next fetch is re-parsed and re-applied; storing them would let mark_ical_unchanged keep the
  -- feed looking healthy while it is still unreadable, and degraded_since would never clear.
  update public.ical_feed f
    set etag = case when v_warn then null else sync_blocked_dates.etag end,
      content_hash = case when v_warn then null else sync_blocked_dates.content_hash end,
      sync_version = f.sync_version + 1,
      last_synced_at = now(),
      last_success_at = now(),
      last_error = case
        when cardinality(v_keep) > 0
          then 'Some events in this calendar could not be read; their previous dates are kept.'
        when coalesce(sync_blocked_dates.unreadable_events, 0) > 0
          then 'Some events in this calendar could not be read.'
        else null
      end,
      degraded_since = case when v_warn then coalesce(f.degraded_since, now()) end,
      consecutive_failures = 0,
      consecutive_empty = 0,
      next_sync_at = now() + interval '15 minutes'
    where f.id = v_feed.id
    returning f.degraded_since into v_degraded_since;

  if v_degraded_since <= now() - interval '24 hours' then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_feed.tenant_id,
      'host_ical_feed_failing',
      pg_catalog.jsonb_build_object('ical_feed_id', v_feed.id),
      'ical-failing-' || v_feed.id || '-'
        || pg_catalog.to_char(now() at time zone 'UTC', 'YYYY-MM-DD')
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
  end if;

  status := 'applied';
  upserted := v_upserted;
  deleted := v_deleted;
  return next;
end;
$$;

comment on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer) is
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. Rows of keep_uids (events that could not be read) are neither deleted nor rewritten. With keep_uids or unreadable_events > 0 (events without a readable UID, whose old rows cannot be kept) last_error carries a warning, etag/content_hash are stored as null and degraded_since keeps its first time (now when it was null); a fully readable apply clears degraded_since. Once degraded_since is 24 hours old, queues host_ical_feed_failing once per feed and UTC day. Returns status ''stale'' and writes nothing when sync_version differs from expected_version. Never touches another feed. Locks the feed row, then the unit row, so an import and a booking hold of one unit (create_booking_hold) run one after the other. No row when the feed is gone. Service role only (issues #94, #110, #117, #128, #155, #162, D6, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  to service_role;
