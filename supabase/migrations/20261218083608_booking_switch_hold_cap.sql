-- M4.3 follow-ups: the database switch for bookings, the per-guest hold cap, the guest's own hold
-- on the booking page, the Checkout snapshot and the booking horizon (issue #197,
-- docs/design/multi-tenant.md D5).
--
-- 1. public.platform_setting: one platform-wide row; bookings_enabled (default false) is the
--    database switch every booking RPC obeys. Only the service role reads and updates it.
--    private.bookings_enabled() reads it (false without the row).
-- 2. private.booking_last_check_out(unit_id): the single 90-day horizon rule (the unit's local
--    today + 90), for the refusal and public.unit_booking_horizon.
-- 3. private.booking_refusal (same signature and result): bookings_disabled first, then
--    bookings_off_for_unit, the quote error, too_far_ahead_for_booking, too_many_holds (the
--    caller's guest already has 2 live holds, across all units), calendar_not_confirmed.
-- 4. public.booking_checkout_snapshot and private.booking_checkout_item_name: the Checkout line
--    item name and the customer email, written once by the hold, so Pay now replays the exact same
--    Checkout parameters (Stripe idempotency). Backfilled for every booking still on hold.
-- 5. public.create_booking_hold (same signature and result): also locks the caller's guest row, so
--    two concurrent holds of one guest cannot both pass the cap, and writes the snapshot.
-- 6. public.guest_booking: recreated with checkout_item_name and checkout_customer_email.
-- 7. public.booking_page (same signature): adds own_hold_id, the caller's own live hold of the
--    unit overlapping the stay.
-- 8. public.unit_bookable: also false while the switch is off.
-- 9. public.unit_booking_horizon(unit_id): the last check-out date a booking accepts, for the
--    agent's booking link.
--
-- Lock order of create_booking_hold: the unit row, then the caller's guest row, then booking rows;
-- never a feed row. No other function locks a guest row and then a unit row, so no cycle exists.

-- 1. platform_setting ----------------------------------------------------------------------------

create table public.platform_setting (
  id boolean primary key default true,
  bookings_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  -- One row only: the primary key can only be true.
  constraint platform_setting_one_row_check check (id)
);

create trigger platform_setting_set_updated_at
  before update on public.platform_setting
  for each row execute procedure extensions.moddatetime (updated_at);

insert into public.platform_setting default values;

comment on table public.platform_setting is
  'Platform-wide settings, exactly one row (id is always true). Not tenant data, so no tenant_id. No access for anon or authenticated; the service role may only select and update it (no insert, delete or truncate), so the row always exists (issue #197).';
comment on column public.platform_setting.bookings_enabled is
  'The database switch for guest bookings, default off. While false, create_booking_hold and booking_page refuse with bookings_disabled and unit_bookable is false, whatever the apps'' BOOKINGS_ENABLED says. Flip it locally with psql postgresql://postgres:postgres@127.0.0.1:54532/postgres -c "update public.platform_setting set bookings_enabled = true" (or the Studio SQL editor on 54533); never from this repository on a hosted project (issue #197, D5).';

alter table public.platform_setting enable row level security;

revoke all on table public.platform_setting from anon, authenticated, service_role;
grant select on table public.platform_setting to service_role;
grant update (bookings_enabled) on table public.platform_setting to service_role;

create function private.bookings_enabled()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.bookings_enabled from public.platform_setting s where s.id), false);
$$;

comment on function private.bookings_enabled() is
  'platform_setting.bookings_enabled, false when the row is missing. Internal only (issue #197).';

revoke all on function private.bookings_enabled() from public, anon, authenticated;

-- 2. The booking horizon -------------------------------------------------------------------------

create function private.booking_last_check_out(p_unit_id uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select private.unit_local_today(p_unit_id) + 90;
$$;

comment on function private.booking_last_check_out(uuid) is
  'The last check-out date a booking of the unit accepts: today in the property''s time zone + 90. The single horizon rule of private.booking_refusal and public.unit_booking_horizon. Internal only (issue #197, D5).';

revoke all on function private.booking_last_check_out(uuid) from public, anon, authenticated;

-- 3. booking_refusal -----------------------------------------------------------------------------

-- Internal only: no access check. The ordered checks shared by booking_page and
-- create_booking_hold, so the page and the hold never disagree. own_unit and unavailable are
-- checked by the callers (they need the caller and, for the hold, the unit lock). quote is the
-- quote_stay_raw result whenever it has no error, null otherwise.
create or replace function private.booking_refusal(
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
  v_guest uuid := private.current_guest_id();
begin
  select pu.tenant_id into v_tenant from public.property_unit pu where pu.id = p_unit_id;
  quote := private.quote_stay_raw(p_unit_id, p_check_in, p_check_out, p_guests);
  if quote ? 'error' then
    reason := quote ->> 'error';
    quote := null;
  end if;

  if not private.bookings_enabled() then
    reason := 'bookings_disabled';
  elsif not private.tenant_can_take_bookings(v_tenant) then
    reason := 'bookings_off_for_unit';
  elsif reason is not null then
    null;
  elsif p_check_out > private.booking_last_check_out(p_unit_id) then
    reason := 'too_far_ahead_for_booking';
  elsif v_guest is not null and (
    select count(*)
    from public.booking k
    where k.guest_id = v_guest
      and k.status = 'hold'
      and k.hold_expires_at > now()
  ) >= 2 then
    reason := 'too_many_holds';
  elsif not private.unit_calendar_fresh_for_booking(p_unit_id) then
    reason := 'calendar_not_confirmed';
  end if;
  return next;
end;
$$;

comment on function private.booking_refusal(uuid, date, date, integer) is
  'Why a stay cannot be booked, in order: bookings_disabled (platform_setting.bookings_enabled is off), bookings_off_for_unit (the tenant cannot take bookings), the quote_stay_raw error code, too_far_ahead_for_booking (check-out after private.booking_last_check_out), too_many_holds (the caller''s guest already has 2 live holds, across all units), calendar_not_confirmed (a stale or degraded feed); null reason otherwise. quote is the quote when it has no error. own_unit and unavailable are the callers'' checks. Internal only (issues #162, #197, D5).';

revoke all on function private.booking_refusal(uuid, date, date, integer)
  from public, anon, authenticated;

-- 4. booking_checkout_snapshot -------------------------------------------------------------------

create function private.booking_checkout_item_name(p_unit_name text, p_start date, p_end date)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_unit_name || ', '
    || case when p_end - p_start = 1 then '1 night' else (p_end - p_start) || ' nights' end
    || ', ' || pg_catalog.to_char(p_start, 'YYYY-MM-DD')
    || ' to ' || pg_catalog.to_char(p_end, 'YYYY-MM-DD');
$$;

comment on function private.booking_checkout_item_name(text, date, date) is
  'The Checkout line item name of a stay: "<unit name>, <N night|N nights>, <YYYY-MM-DD> to <YYYY-MM-DD>". Internal only (issue #197).';

revoke all on function private.booking_checkout_item_name(text, date, date)
  from public, anon, authenticated;

-- Not a booking column and not hold_created event data: members read booking and booking_event,
-- and a host never sees a guest's email (booking_guest_names: names only).
create table public.booking_checkout_snapshot (
  booking_id uuid primary key,
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  item_name text not null,
  customer_email text null,
  created_at timestamptz not null default now(),
  -- Bookings are never deleted; the cascade only serves tenant offboarding (like payment).
  constraint booking_checkout_snapshot_booking_fkey foreign key (tenant_id, booking_id)
    references public.booking (tenant_id, id) on delete cascade
);

create index booking_checkout_snapshot_tenant_idx on public.booking_checkout_snapshot (tenant_id);
comment on index public.booking_checkout_snapshot_tenant_idx is
  'Covers the tenant foreign key of booking_checkout_snapshot (issue #197).';

create trigger booking_checkout_snapshot_tenant_id_immutable
  before update of tenant_id on public.booking_checkout_snapshot
  for each row execute function private.prevent_tenant_id_change();

comment on table public.booking_checkout_snapshot is
  'What the Checkout session of a booking is built from, written once by create_booking_hold: the line item name and the guest''s login email at hold time. A rename of the unit or an email change never alters a replayed Checkout request (Stripe refuses another set of parameters under the same idempotency key). Not a booking column: members read booking and booking_event and never see a guest''s email. No access for anon or authenticated; the guest reads it through guest_booking (issue #197, D5).';
comment on column public.booking_checkout_snapshot.customer_email is
  'The guest''s auth email when the hold was created; null without one (Checkout then asks for it).';

alter table public.booking_checkout_snapshot enable row level security;

revoke all on table public.booking_checkout_snapshot from anon, authenticated;

-- A hold that spans this migration can still Pay now: its snapshot is the current unit name and
-- the guest's current email.
insert into public.booking_checkout_snapshot (booking_id, tenant_id, item_name, customer_email)
select k.id, k.tenant_id,
  private.booking_checkout_item_name(pu.name, k.start_date, k.end_date), u.email::text
from public.booking k
join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
left join public.guest g on g.id = k.guest_id
left join auth.users u on u.id = g.user_id
where k.status = 'hold';

-- 5. create_booking_hold -------------------------------------------------------------------------

-- Lock order: the unit row, then the caller's guest row, then booking rows; never a feed row
-- (sync_blocked_dates takes the feed row, then the unit row). A concurrent overlapping hold of
-- another guest waits on the unit lock and then fails on booking_no_overlap (23P01), which is
-- never caught here. Two concurrent holds of one guest on different units wait on the guest lock,
-- so the second one counts the first against the cap.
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
    perform 1 from public.guest g where g.id = v_guest for update;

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
  'Holds a stay for the caller''s guest row for 36 minutes, in one transaction with the unit row and the guest row locked: returns the stored booking (created false) for a known (guest, client_request_id), otherwise refuses with P0001 and the code as the message (own_unit, the private.booking_refusal codes: bookings_disabled, bookings_off_for_unit, the quote error, too_far_ahead_for_booking, too_many_holds, calendar_not_confirmed; unavailable for a blocked date), expires the unit''s stale holds (one expired event each), inserts a hold priced by private.quote_stay_raw with the platform fee snapshot, writes hold_created and the booking_checkout_snapshot (line item name, the caller''s email). An overlapping live hold or booking raises 23P01 booking_no_overlap. 42501 without a guest row and for an unknown unit; 22004 without client_request_id. Lock order: unit row, guest row, then booking rows, never a feed row (issues #162, #197, D5).';

revoke all on function public.create_booking_hold(uuid, date, date, integer, uuid)
  from public, anon;
grant execute on function public.create_booking_hold(uuid, date, date, integer, uuid)
  to authenticated;

-- 6. guest_booking -------------------------------------------------------------------------------

-- The result type changes, so the function is dropped and recreated.
drop function public.guest_booking(uuid);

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
  payment_status text,
  checkout_item_name text,
  checkout_customer_email text
)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.tenant_id, k.property_unit_id, pu.name, p.timezone, k.status, k.start_date,
    k.end_date, k.end_date - k.start_date, k.guests_count, k.total_cents, k.currency,
    k.created_at, k.hold_expires_at, pay.status, s.item_name, s.customer_email
  from public.booking k
  join public.property_unit pu on pu.tenant_id = k.tenant_id and pu.id = k.property_unit_id
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  left join public.payment pay on pay.booking_id = k.id
  left join public.booking_checkout_snapshot s on s.booking_id = k.id
  where k.id = guest_booking.booking_id
    and k.guest_id = private.current_guest_id();
$$;

comment on function public.guest_booking(uuid) is
  'The trip page of one booking for its guest: one row with the unit name, the property''s time zone, status, dates, nights, guests, total, currency, created_at, hold_expires_at, payment_status (null without a payment, else open, paid, expired, refund_pending or refunded) and the Checkout snapshot (checkout_item_name, checkout_customer_email; null for a booking without one). Never a Stripe id. No row for anyone but the booking''s guest (issues #162, #197, D5).';

revoke all on function public.guest_booking(uuid) from public, anon;
grant execute on function public.guest_booking(uuid) to authenticated;

-- 7. booking_page --------------------------------------------------------------------------------

create or replace function public.booking_page(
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
declare
  v_unit record;
  v_reason text;
  v_quote jsonb;
  v_own_hold uuid;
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

  -- The caller's own live hold of these nights: the page links to its trip instead of saying the
  -- nights are taken.
  select k.id into v_own_hold
    from public.booking k
    where k.property_unit_id = booking_page.unit_id
      and k.guest_id = private.current_guest_id()
      and k.status = 'hold'
      and k.hold_expires_at > now()
      and k.start_date < booking_page.check_out
      and k.end_date > booking_page.check_in
    order by k.created_at desc
    limit 1;

  return pg_catalog.jsonb_build_object(
    'bookable', v_reason is null,
    'reason', v_reason,
    'quote', v_quote,
    'calendar_fresh', private.unit_calendar_fresh_for_booking(booking_page.unit_id),
    'hold_minutes', 36,
    'own_hold_id', v_own_hold,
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
  'What the booking page shows for a stay: {bookable, reason, quote, calendar_fresh, hold_minutes, own_hold_id, unit {id, name, property_name, timezone, cancellation_policy_text, max_guests}}. reason, in order: own_unit (the caller is a member of the unit''s tenant), the private.booking_refusal codes (bookings_disabled first, too_many_holds among them), unavailable (a blocked date, a confirmed booking or a live hold overlaps). own_hold_id is the caller''s own live hold of the unit overlapping the stay, else null. Any logged-in user; 42501 without a user and for an unknown unit. Writes nothing (issues #162, #197, D5).';

revoke all on function public.booking_page(uuid, date, date, integer) from public, anon;
grant execute on function public.booking_page(uuid, date, date, integer) to authenticated;

-- 8. unit_bookable -------------------------------------------------------------------------------

create or replace function public.unit_bookable(unit_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_unit_calendar_access(unit_bookable.unit_id);
  return private.bookings_enabled() and private.tenant_can_take_bookings(
    (select pu.tenant_id from public.property_unit pu where pu.id = unit_bookable.unit_id)
  );
end;
$$;

comment on function public.unit_bookable(uuid) is
  'Whether a guest can book the unit: the database switch (platform_setting.bookings_enabled) is on and the unit''s tenant can take bookings (private.tenant_can_take_bookings), so the agent adds a booking link to a quote only when the page would accept it. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issues #162, #197).';

revoke all on function public.unit_bookable(uuid) from public, anon, authenticated;
grant execute on function public.unit_bookable(uuid) to authenticated;

-- 9. unit_booking_horizon ------------------------------------------------------------------------

create function public.unit_booking_horizon(unit_id uuid)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_unit_calendar_access(unit_booking_horizon.unit_id);
  return private.booking_last_check_out(unit_booking_horizon.unit_id);
end;
$$;

comment on function public.unit_booking_horizon(uuid) is
  'The last check-out date a booking of the unit accepts (today in the property''s time zone + 90, private.booking_last_check_out), so the agent links only stays the booking page accepts. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issue #197, D5).';

revoke all on function public.unit_booking_horizon(uuid) from public, anon, authenticated;
grant execute on function public.unit_booking_horizon(uuid) to authenticated;
