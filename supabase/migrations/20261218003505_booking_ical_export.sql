-- M4.1 Booking table, busy nights from bookings and the iCal export (issue #160,
-- docs/design/multi-tenant.md D2, D5 and D7).
--
-- 1. public.booking: one stay of a guest in a unit, [start_date, end_date). The exclusion
--    constraint booking_no_overlap refuses two holds or confirmed bookings of one unit that
--    overlap, also under concurrent inserts; back-to-back stays are allowed ('[)'). Dates, price
--    snapshot and client_request_id never change; status moves only along the allowed paths.
-- 2. public.booking_event: the append-only log of a booking (D5, additions after review).
-- 3. RLS and privileges: members and the booking's guest read; nobody but the service role and
--    security definer functions writes. No agent, anon or public policy.
-- 4. private.unit_busy_rows (same signature): blocked dates plus confirmed bookings and holds whose
--    hold_expires_at is still in the future. check_availability, quote_stay's callers,
--    unit_busy_ranges, public_busy_days and the agent's get_quote gate all read through it.
-- 5. public.ical_export(token): the unit's live holds and confirmed bookings for the export
--    calendar, never imported blocked dates (D7, no loops).
-- 6. public.rotate_ical_export_token(unit_id): a member makes a new export link.

-- 1. booking -------------------------------------------------------------------------------------

create table public.booking (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  property_unit_id uuid not null,
  guest_id uuid not null,
  start_date date not null,
  -- Exclusive: the check-out day, free for the next stay.
  end_date date not null,
  guests_count integer not null,
  status text not null,
  hold_expires_at timestamptz null,
  -- A copy of quote_stay's nightly rows [{date, price_cents, period}], one per night.
  nightly jsonb not null,
  total_cents bigint not null,
  platform_fee_cents bigint not null default 0,
  currency text not null,
  client_request_id uuid not null,
  confirmed_at timestamptz null,
  cancelled_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The web app matches this constraint name (23503) to say a unit with bookings cannot be deleted.
  constraint booking_unit_fkey foreign key (tenant_id, property_unit_id)
    references public.property_unit (tenant_id, id) on delete restrict,
  constraint booking_guest_id_fkey foreign key (guest_id)
    references public.guest (id) on delete restrict,
  constraint booking_end_after_start check (end_date > start_date),
  constraint booking_guests_count_check check (guests_count >= 1),
  constraint booking_status_check check (status in ('hold', 'confirmed', 'cancelled', 'expired')),
  constraint booking_hold_expires_check check (status <> 'hold' or hold_expires_at is not null),
  constraint booking_nightly_check check (
    jsonb_typeof(nightly) = 'array' and jsonb_array_length(nightly) = end_date - start_date
  ),
  constraint booking_total_check check (total_cents >= 0),
  constraint booking_platform_fee_check check (
    platform_fee_cents >= 0 and platform_fee_cents <= total_cents
  ),
  constraint booking_currency_check check (currency ~ '^[A-Z]{3}$'),
  -- At most one live booking per night of a unit. '[)' lets a stay end on the day the next starts.
  -- Expired and cancelled bookings never block. The web app matches this constraint name (23P01).
  constraint booking_no_overlap exclude using gist (
    property_unit_id with =,
    daterange(start_date, end_date, '[)') with &&
  ) where (status in ('hold', 'confirmed')),
  -- A double-pressed Pay never creates two bookings.
  constraint booking_guest_id_client_request_id_key unique (guest_id, client_request_id),
  -- Target of review (M5): a review names a booking of that guest in that unit.
  constraint booking_id_guest_id_property_unit_id_key unique (id, guest_id, property_unit_id),
  -- Target of payment and booking_event: their rows stay in the booking's tenant.
  constraint booking_tenant_id_id_key unique (tenant_id, id)
);

create index booking_unit_end_idx on public.booking (property_unit_id, end_date)
  where status in ('hold', 'confirmed');
comment on index public.booking_unit_end_idx is
  'Serves private.unit_busy_rows when read by unit_busy_runs with p_to = infinity: only end_date > p_from filters (issue #154 note, #160).';

create index booking_unit_start_idx on public.booking (property_unit_id, start_date)
  where status in ('hold', 'confirmed');
comment on index public.booking_unit_start_idx is
  'Serves private.unit_busy_rows with a real window (start_date < p_to), as blocked_date_unit_start_idx serves blocked dates (issue #160).';

create index booking_tenant_start_idx on public.booking (tenant_id, start_date);
comment on index public.booking_tenant_start_idx is
  'The host''s booking list by date (later slices of M4, issue #160).';

create index booking_guest_id_idx on public.booking (guest_id);
comment on index public.booking_guest_id_idx is
  'The guest''s booking list and the booking_select_guest policy (issue #160).';

create index booking_hold_expires_idx on public.booking (hold_expires_at) where status = 'hold';
comment on index public.booking_hold_expires_idx is
  'The hold sweeper of M4.5: holds past hold_expires_at (issue #160).';

create trigger booking_set_updated_at
  before update on public.booking
  for each row execute procedure extensions.moddatetime (updated_at);

create trigger booking_tenant_id_immutable
  before update of tenant_id on public.booking
  for each row execute function private.prevent_tenant_id_change();

-- A change of dates or price is a new booking: the old one is cancelled, never rewritten.
create function private.booking_refuse_frozen_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.property_unit_id is distinct from old.property_unit_id
    or new.guest_id is distinct from old.guest_id
    or new.start_date is distinct from old.start_date
    or new.end_date is distinct from old.end_date
    or new.nightly is distinct from old.nightly
    or new.total_cents is distinct from old.total_cents
    or new.platform_fee_cents is distinct from old.platform_fee_cents
    or new.currency is distinct from old.currency
    or new.client_request_id is distinct from old.client_request_id then
    raise exception 'booking dates and price never change; a change of dates is a new booking'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.booking_refuse_frozen_change() from public;

create trigger booking_frozen_columns
  before update on public.booking
  for each row execute function private.booking_refuse_frozen_change();

-- Allowed moves: hold -> confirmed, hold -> expired, hold -> cancelled, expired -> confirmed (a
-- payment after the hold ran out, still guarded by booking_no_overlap), confirmed -> cancelled.
-- Nothing leaves cancelled.
create function private.booking_check_status_move()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;
  if (old.status, new.status) in (
    ('hold', 'confirmed'),
    ('hold', 'expired'),
    ('hold', 'cancelled'),
    ('expired', 'confirmed'),
    ('confirmed', 'cancelled')
  ) then
    return new;
  end if;
  raise exception 'booking status cannot move from % to %', old.status, new.status
    using errcode = '23514';
end;
$$;

revoke all on function private.booking_check_status_move() from public;

create trigger booking_status_move
  before update of status on public.booking
  for each row execute function private.booking_check_status_move();

comment on table public.booking is
  'One stay of a guest in a unit, [start_date, end_date). booking_no_overlap (EXCLUDE USING gist) refuses two holds or confirmed bookings of one unit that overlap; back-to-back stays are allowed, expired and cancelled bookings never block. Dates, price snapshot (nightly, total_cents, platform_fee_cents, currency) and client_request_id never change. Status moves: hold -> confirmed, expired or cancelled; expired -> confirmed; confirmed -> cancelled. Never deleted (D5). Written only by security definer functions or the service role; members and the booking''s guest read (issue #160, D2, D5).';

-- 2. booking_event -------------------------------------------------------------------------------

create table public.booking_event (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  booking_id uuid not null,
  type text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  -- Bookings are never deleted; the cascade only serves tenant offboarding.
  constraint booking_event_booking_fkey foreign key (tenant_id, booking_id)
    references public.booking (tenant_id, id) on delete cascade,
  -- link_sent is not a type: a link sent by the agent has no booking row.
  constraint booking_event_type_check check (
    type in (
      'hold_created', 'checkout_opened', 'paid', 'payment_after_expiry', 'payment_failed',
      'expired', 'cancelled', 'conflict', 'refund_requested', 'refunded', 'transferred'
    )
  ),
  constraint booking_event_data_check check (jsonb_typeof(data) = 'object')
);

-- No UNIQUE: it is a log; idempotency comes from the status update it is written with.
create index booking_event_tenant_booking_idx on public.booking_event (tenant_id, booking_id);
comment on index public.booking_event_tenant_booking_idx is
  'Covers booking_event_booking_fkey and the event list of one booking (issue #160).';

-- LANDMINE: a delete is allowed only when a foreign key cascade fires it (pg_trigger_depth() > 1),
-- which happens only when the tenant is deleted (offboarding). A direct delete, even by the
-- service role or postgres, raises 42501.
create function private.booking_event_refuse_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and pg_catalog.pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception 'booking_event is append-only' using errcode = '42501';
end;
$$;

revoke all on function private.booking_event_refuse_change() from public;

create trigger booking_event_append_only
  before update or delete on public.booking_event
  for each row execute function private.booking_event_refuse_change();

create trigger booking_event_tenant_id_immutable
  before update of tenant_id on public.booking_event
  for each row execute function private.prevent_tenant_id_change();

comment on table public.booking_event is
  'Append-only log of a booking: hold_created, checkout_opened, paid, payment_after_expiry, payment_failed, expired, cancelled, conflict, refund_requested, refunded, transferred. data holds ids and amounts only, never guest text. No update or delete for anyone (a tenant delete cascades). Members read (issue #160, D5).';

-- 3. RLS and privileges --------------------------------------------------------------------------

alter table public.booking enable row level security;
alter table public.booking_event enable row level security;

create policy booking_select_member on public.booking
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

create policy booking_select_guest on public.booking
  for select to authenticated
  using (guest_id in (select private.current_guest_ids()));

create policy booking_event_select_member on public.booking_event
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.booking, public.booking_event from anon, authenticated;
grant select on table public.booking, public.booking_event to authenticated;
-- Nobody updates or deletes an event (the trigger backs it up). The service role keeps insert and
-- select on both tables and update on booking (M4.3 and later).
revoke update, delete, truncate on table public.booking_event from service_role;

-- 4. Busy rows from blocked dates and bookings ---------------------------------------------------

-- Internal only: no access check. The status in (...) term lets the planner use the partial
-- indexes booking_unit_start_idx and booking_unit_end_idx. A hold past hold_expires_at that the
-- sweeper has not expired yet is free for availability; M4.3 expires such holds of the unit in its
-- own transaction before inserting, so booking_no_overlap and this answer agree.
create or replace function private.unit_busy_rows(p_unit_id uuid, p_from date, p_to date)
returns table (start_date date, end_date date)
language sql
stable
security definer
set search_path = ''
as $$
  select b.start_date, b.end_date
  from public.blocked_date b
  where b.property_unit_id = p_unit_id
    and b.start_date < p_to
    and b.end_date > p_from
  union all
  select k.start_date, k.end_date
  from public.booking k
  where k.property_unit_id = p_unit_id
    and k.status in ('hold', 'confirmed')
    and (k.status = 'confirmed' or k.hold_expires_at > now())
    and k.start_date < p_to
    and k.end_date > p_from;
$$;

comment on function private.unit_busy_rows(uuid, date, date) is
  'The single source of busy rows [start_date, end_date) of a unit that overlap [p_from, p_to), unmerged and unclipped: blocked dates, confirmed bookings and holds whose hold_expires_at is in the future. Read by unit_busy_runs and unit_busy_ranges_raw. No access check; internal only (issues #128, #160, D5).';

revoke all on function private.unit_busy_rows(uuid, date, date) from public, anon, authenticated;

-- 5. The iCal export ------------------------------------------------------------------------------

-- One row for a known token (bookings is [] when there is nothing to export), no row for an
-- unknown or null token, so the route can tell 404 from an empty calendar. Never reads
-- blocked_date (no re-export of imported dates, D7) and never returns guest, price or status.
create function public.ical_export(token text)
returns table (unit_name text, bookings jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select pu.name,
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'booking_id', k.id,
          'start_date', k.start_date,
          'end_date', k.end_date,
          'updated_at', k.updated_at
        )
        order by k.start_date, k.id
      ) filter (where k.id is not null),
      '[]'::jsonb
    )
  from public.property_unit pu
  left join public.booking k
    on k.property_unit_id = pu.id
    and k.status in ('hold', 'confirmed')
    and (k.status = 'confirmed' or k.hold_expires_at > now())
    and k.end_date >= private.unit_local_today(pu.id) - 30
  where pu.ical_export_token = ical_export.token
  group by pu.id, pu.name;
$$;

comment on function public.ical_export(text) is
  'The export calendar of the unit whose ical_export_token is token (a bearer secret of 192 random bits): unit_name and bookings [{booking_id, start_date, end_date, updated_at}] of the confirmed bookings and live holds (hold_expires_at in the future) that ended at most 30 days ago in the property''s time zone, in start order. Never imported blocked dates (D7, no loops), never guest, price or status. No row for an unknown token. anon and authenticated (issue #160, D7).';

revoke all on function public.ical_export(text) from public, anon, authenticated;
grant execute on function public.ical_export(text) to anon, authenticated;

-- 6. Rotate the export token ---------------------------------------------------------------------

-- The update moves property_unit.updated_at (moddatetime), so a unit form open in another tab
-- reports a conflict on its next save; the page reloads after a rotation.
create function public.rotate_ical_export_token(unit_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  update public.property_unit pu
    set ical_export_token = pg_catalog.encode(extensions.gen_random_bytes(24), 'hex')
    where pu.id = rotate_ical_export_token.unit_id
      and pu.tenant_id in (select private.member_tenant_ids())
    returning pu.ical_export_token into v_token;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return v_token;
end;
$$;

comment on function public.rotate_ical_export_token(uuid) is
  'Makes a new export link for a unit: a new 48-character hex ical_export_token, returned; the old one stops working at once. Members (owner or staff) of the unit''s tenant; 42501 for anyone else and for an unknown unit. Moves property_unit.updated_at (issue #160, D7).';

revoke all on function public.rotate_ical_export_token(uuid) from public, anon, authenticated;
grant execute on function public.rotate_ical_export_token(uuid) to authenticated;
