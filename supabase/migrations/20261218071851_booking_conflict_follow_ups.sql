-- M4.7 follow-ups: conflicts on confirm, echo needs an export fetch, reopenable conflicts, cancel
-- email at cancel time, own UIDs per unit, stale refund re-send ids (issue #210,
-- docs/design/multi-tenant.md D5 and D7).
--
-- 1. property_unit.ical_export_last_fetched_at: stamped by public.ical_export (now volatile) on
--    every known token. property_unit_set_updated_at no longer fires when only that stamp moves,
--    so a calendar platform's fetch never moves updated_at (the unit form's optimistic lock).
-- 2. blocked_date.export_fetched_at: the unit's stamp when sync_blocked_dates first stored the row.
-- 3. private.blocked_date_is_echo(...): the one echo rule. A block is an echo of our export only
--    when a confirmed booking or live hold of the unit has exactly its dates and the unit's export
--    was fetched after that booking was created and before the block was first seen.
-- 4. private.is_own_unit_export_uid(unit, uid): a UID booking-<uuid>@host-issebya of a booking of
--    this unit. sync_blocked_dates skips only those; another unit's export is imported.
-- 5. booking_conflict: the UNIQUE (booking_id, ical_feed_id, ical_uid) becomes the partial unique
--    index booking_conflict_open_or_kept_key (resolution null or kept), so a block_removed
--    conflict lets a returning block alert again.
-- 6. private.open_booking_conflicts(feed_id, booking_id): the one insert path of iCal conflicts
--    (booking_conflict, booking_event conflict, host_booking_conflict outbox row).
--    private.record_booking_conflicts calls it per feed; private.confirm_booking_payment (hold to
--    confirmed, on time or late) and private.settle_late_payment (reconfirm) per booking. The
--    late-hold conflict {blocked_date_overlap, late_hold} event is gone.
-- 7. public.sync_blocked_dates (same arguments and result): the feed row is locked for no key
--    update, the unit's export stamp is stored on new blocked_date rows, own UIDs per unit.
-- 8. public.cancel_booking_by_host queues guest_booking_cancelled in the cancel transaction and
--    tags its refund_requested event reason host_cancelled; public.record_booking_refund always
--    queues guest_booking_refunded.
-- 9. payment.refund_resends and public.claim_stale_refunds (re-created, volatile): each claim
--    counts one re-send and moves updated_at, so the sweeper re-sends at most every 10 minutes
--    with a new event id booking-refund-<booking_id>-resend-<n>.
--
-- Lock order:
-- - sync_blocked_dates: feed row (for no key update), then unit row, then blocked_date rows, then
--   booking_conflict rows (key share on the feed and booking rows through the foreign keys).
-- - confirm (confirm_booking_payment, settle_late_payment): unit row, booking row, payment row,
--   then booking_conflict rows with a key share lock on the feed and booking rows. A key share
--   does not conflict with the sync's no key update on the feed, so a sync and a confirm of one
--   unit never wait on each other in a cycle.
-- - cancel_booking_by_host: unit row, booking row, payment row, then booking_conflict rows.
-- - ical_export: the unit row only.

-- 1. Export fetch evidence --------------------------------------------------------------------------

alter table public.property_unit add column ical_export_last_fetched_at timestamptz null;

comment on column public.property_unit.ical_export_last_fetched_at is
  'When a calendar platform last fetched this unit''s export (public.ical_export with a known token). Null: never fetched. Evidence for the echo rule (private.blocked_date_is_echo); never moves updated_at (issue #210, D7).';

drop trigger property_unit_set_updated_at on public.property_unit;

create trigger property_unit_set_updated_at
  before update on public.property_unit
  for each row
  when (old.ical_export_last_fetched_at is not distinct from new.ical_export_last_fetched_at)
  execute procedure extensions.moddatetime (updated_at);

-- 2. blocked_date.export_fetched_at --------------------------------------------------------------

alter table public.blocked_date add column export_fetched_at timestamptz null;

comment on column public.blocked_date.export_fetched_at is
  'The unit''s ical_export_last_fetched_at when this row was first stored by sync_blocked_dates; null: no export fetch before it was first seen. Never changes afterwards (issue #210, D7).';

-- public.ical_export stamps the fetch -------------------------------------------------------------

drop function public.ical_export(text);

-- One row for a known token (bookings is [] when there is nothing to export), no row for an
-- unknown or null token, so the route can tell 404 from an empty calendar. Never reads
-- blocked_date (no re-export of imported dates, D7) and never returns guest, price or status.
create function public.ical_export(token text)
returns table (unit_name text, bookings jsonb)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if ical_export.token is null then
    return;
  end if;

  update public.property_unit pu
    set ical_export_last_fetched_at = now()
    where pu.ical_export_token = ical_export.token;

  return query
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
end;
$$;

comment on function public.ical_export(text) is
  'The export calendar of the unit whose ical_export_token is token (a bearer secret of 192 random bits): unit_name and bookings [{booking_id, start_date, end_date, updated_at}] of the confirmed bookings and live holds (hold_expires_at in the future) that ended at most 30 days ago in the property''s time zone, in start order. Never imported blocked dates (D7, no loops), never guest, price or status. No row for an unknown or null token. A known token stamps property_unit.ical_export_last_fetched_at (the echo rule''s evidence) without moving updated_at; the token itself is never stored or logged. anon and authenticated (issues #160, #210, D7).';

revoke all on function public.ical_export(text) from public, anon, authenticated;
grant execute on function public.ical_export(text) to anon, authenticated;

-- 3. and 4. Echo rule and own-UID helpers --------------------------------------------------------

create function private.blocked_date_is_echo(
  p_unit_id uuid,
  p_start date,
  p_end date,
  p_export_fetched_at timestamptz
)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.booking e
    where e.property_unit_id = p_unit_id
      and e.start_date = p_start
      and e.end_date = p_end
      and (e.status = 'confirmed' or (e.status = 'hold' and e.hold_expires_at > now()))
      and p_export_fetched_at > e.created_at
  );
$$;

comment on function private.blocked_date_is_echo(uuid, date, date, timestamptz) is
  'The echo rule: true when a confirmed booking or live hold of the unit has exactly these dates and the unit''s export was fetched (p_export_fetched_at, blocked_date.export_fetched_at) after that booking was created, so the other platform can have imported it. Null p_export_fetched_at (no fetch before the block was first seen) is never an echo. Internal (issue #210, D7).';

revoke all on function private.blocked_date_is_echo(uuid, date, date, timestamptz)
  from public, anon, authenticated;
-- Executed as the service role through the confirm path.
grant execute on function private.blocked_date_is_echo(uuid, date, date, timestamptz)
  to service_role;

create function private.is_own_unit_export_uid(p_unit_id uuid, p_uid text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  -- The case guards the uuid cast.
  select case
    when p_uid ~ '^booking-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@host-issebya$'
      then exists (
        select 1
        from public.booking k
        where k.id = substring(p_uid from 9 for 36)::uuid
          and k.property_unit_id = p_unit_id
      )
    else false
  end;
$$;

comment on function private.is_own_unit_export_uid(uuid, text) is
  'True when p_uid is booking-<uuid>@host-issebya (the UID format of apps/web/src/lib/ical-export.ts) of a booking of this unit: the unit''s own export linked back, never imported. Another unit''s export (a room and its whole house) is imported like any calendar. Internal (issue #210, D7).';

revoke all on function private.is_own_unit_export_uid(uuid, text) from public, anon, authenticated;
grant execute on function private.is_own_unit_export_uid(uuid, text) to service_role;

-- 5. Reopenable conflicts ---------------------------------------------------------------------------

alter table public.booking_conflict
  drop constraint booking_conflict_booking_id_ical_feed_id_ical_uid_key;

create unique index booking_conflict_open_or_kept_key
  on public.booking_conflict (booking_id, ical_feed_id, ical_uid)
  where resolution is null or resolution = 'kept';

comment on index public.booking_conflict_open_or_kept_key is
  'One open or kept conflict per booking and imported event; a block_removed (or cancelled_and_refunded) conflict lets a returning block open a new one (issue #210, D7).';

comment on table public.booking_conflict is
  'One imported block (ical_feed_id, ical_uid) that overlaps one confirmed booking of the same unit, recorded by private.open_booking_conflicts (the conflict step of sync_blocked_dates and every move of a booking to confirmed). Partial unique index booking_conflict_open_or_kept_key: one open or kept conflict per booking and imported event; once a conflict is block_removed, the same block coming back opens a new one. Resolutions: cancelled_and_refunded (cancel_booking_by_host), kept (keep_booking_despite_conflict), block_removed (the block is gone or no longer overlaps at a later sync). What was detected never changes and a resolution is final. Members read; written only by security definer functions and the service role''s confirm path (issues #166, #210, D7).';

-- 6. One conflict insert ----------------------------------------------------------------------------

-- The caller holds the unit row lock (sync: feed and unit; confirm: unit, booking, payment).
create function private.open_booking_conflicts(p_feed_id uuid, p_booking_id uuid)
returns integer
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  with found as (
    insert into public.booking_conflict (
      tenant_id, booking_id, ical_feed_id, ical_uid, start_date, end_date
    )
    select k.tenant_id, k.id, b.ical_feed_id, b.ical_uid, b.start_date, b.end_date
    from public.blocked_date b
    join public.booking k
      on k.property_unit_id = b.property_unit_id
      and k.status = 'confirmed'
      and b.start_date < k.end_date
      and b.end_date > k.start_date
    where (p_feed_id is null or b.ical_feed_id = p_feed_id)
      and (p_booking_id is null or k.id = p_booking_id)
      and not private.blocked_date_is_echo(
        b.property_unit_id, b.start_date, b.end_date, b.export_fetched_at
      )
    on conflict (booking_id, ical_feed_id, ical_uid)
      where resolution is null or resolution = 'kept'
      do nothing
    returning id, tenant_id, booking_id, ical_feed_id, ical_uid
  ),
  logged as (
    insert into public.booking_event (tenant_id, booking_id, type, data)
    select f.tenant_id, f.booking_id, 'conflict',
      pg_catalog.jsonb_build_object(
        'ical_feed_id', f.ical_feed_id,
        'source', fd.source,
        'first_seen_at', b.first_seen_at,
        'booking_conflict_id', f.id
      )
    from found f
    join public.blocked_date b on b.ical_feed_id = f.ical_feed_id and b.ical_uid = f.ical_uid
    join public.ical_feed fd on fd.id = f.ical_feed_id
  ),
  queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select f.tenant_id, 'host_booking_conflict',
      pg_catalog.jsonb_build_object('booking_id', f.booking_id, 'booking_conflict_id', f.id),
      'booking-conflict-' || f.id
    from found f
    on conflict on constraint outbox_dedupe_key_key do nothing
  )
  select count(*)::integer into v_count from found;

  return v_count;
end;
$$;

comment on function private.open_booking_conflicts(uuid, uuid) is
  'The one insert path of iCal conflicts: every blocked_date that overlaps (''[)'') a confirmed booking of its unit and is not an echo (private.blocked_date_is_echo) gets one booking_conflict (on conflict with booking_conflict_open_or_kept_key: nothing), one booking_event conflict {ical_feed_id, source, first_seen_at, booking_conflict_id} and one host_booking_conflict outbox row (dedupe key booking-conflict-<id>). Filtered to the feed when p_feed_id is given and to the booking when p_booking_id is given. Holds are never conflicts. Returns the new conflicts. The caller holds the unit row lock. Internal (issues #166, #210, D7).';

revoke all on function private.open_booking_conflicts(uuid, uuid) from public, anon, authenticated;
-- Executed as the service role through the confirm path.
grant execute on function private.open_booking_conflicts(uuid, uuid) to service_role;

create or replace function private.record_booking_conflicts(p_feed_id uuid)
returns table (conflicts integer, echoes integer)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  -- A deleted block or one moved off the booking's nights. Rows of kept (unreadable) UIDs are not
  -- deleted by the sync, so their conflicts stay open.
  update public.booking_conflict c
    set resolved_at = now(), resolution = 'block_removed'
    where c.ical_feed_id = p_feed_id
      and c.resolved_at is null
      and not exists (
        select 1
        from public.blocked_date b
        join public.booking k on k.id = c.booking_id
        where b.ical_feed_id = p_feed_id
          and b.ical_uid = c.ical_uid
          and b.start_date < k.end_date
          and b.end_date > k.start_date
      );

  select count(*)::integer into echoes
    from public.blocked_date b
    where b.ical_feed_id = p_feed_id
      and private.blocked_date_is_echo(
        b.property_unit_id, b.start_date, b.end_date, b.export_fetched_at
      );

  conflicts := private.open_booking_conflicts(p_feed_id, null);
  return next;
end;
$$;

comment on function private.record_booking_conflicts(uuid) is
  'The conflict step of one applied feed, inside sync_blocked_dates: open conflicts of the feed whose block is gone or no longer overlaps become block_removed; then private.open_booking_conflicts(feed, null) opens one conflict per non-echo block of the feed over a confirmed booking (one open or kept conflict per booking and imported event; a block_removed one can reopen). Returns the new conflicts and the count of the feed''s blocks that are echoes of our export (private.blocked_date_is_echo). Internal (issues #166, #210, D7).';

-- 7. sync_blocked_dates -----------------------------------------------------------------------------

create or replace function public.sync_blocked_dates(
  feed_id uuid,
  events jsonb,
  etag text,
  content_hash text,
  expected_version bigint,
  keep_uids text[] default '{}',
  unreadable_events integer default 0
)
returns table (
  status text,
  upserted integer,
  deleted integer,
  conflicts integer,
  echoes integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_feed record;
  v_fetched timestamptz;
  v_uids text[];
  v_keep text[] := coalesce(sync_blocked_dates.keep_uids, '{}');
  v_warn boolean := cardinality(v_keep) > 0
    or coalesce(sync_blocked_dates.unreadable_events, 0) > 0;
  v_upserted integer;
  v_deleted integer;
  v_degraded_since timestamptz;
  v_found record;
begin
  -- LANDMINE: for no key update, never for update. A confirm inserts booking_conflict under the
  -- unit lock and so key-shares this feed row; for update here would deadlock with it.
  select f.id, f.tenant_id, f.property_unit_id, f.sync_version
    into v_feed
    from public.ical_feed f
    where f.id = sync_blocked_dates.feed_id
    for no key update;
  if not found then
    return;
  end if;

  -- Lock order: feed row, then unit row, then blocked_date rows; create_booking_hold,
  -- cancel_booking_by_host and the confirm path take the unit row then booking rows and never
  -- lock a feed row beyond a key share. Under the unit lock no export fetch can move the stamp, so
  -- it is the last fetch before the new rows are first seen.
  select pu.ical_export_last_fetched_at into v_fetched
    from public.property_unit pu
    where pu.id = v_feed.property_unit_id
    for update;

  if v_feed.sync_version is distinct from sync_blocked_dates.expected_version then
    status := 'stale';
    upserted := 0;
    deleted := 0;
    conflicts := 0;
    echoes := 0;
    return next;
    return;
  end if;

  if sync_blocked_dates.events is null
    or pg_catalog.jsonb_typeof(sync_blocked_dates.events) <> 'array' then
    raise exception 'events must be a JSON array' using errcode = '22023';
  end if;

  -- This unit's own-export UIDs are left out here too, so a row of one stored before is deleted
  -- below. Another unit's export is imported.
  v_uids := array(
    select e.value ->> 'uid'
    from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) e
    where e.value ->> 'uid' is not null
      and not private.is_own_unit_export_uid(v_feed.property_unit_id, e.value ->> 'uid')
  );

  insert into public.blocked_date (
    tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date, export_fetched_at
  )
  select distinct on (e.value ->> 'uid')
    v_feed.tenant_id,
    v_feed.property_unit_id,
    v_feed.id,
    e.value ->> 'uid',
    (e.value ->> 'start')::date,
    (e.value ->> 'end')::date,
    v_fetched
  from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) with ordinality as e (value, n)
  where not (e.value ->> 'uid' = any (v_keep))
    and e.value ->> 'uid' is not null
    and not private.is_own_unit_export_uid(v_feed.property_unit_id, e.value ->> 'uid')
  -- Duplicate UIDs in one fetch: the last one wins.
  order by e.value ->> 'uid', e.n desc
  -- export_fetched_at is set on insert only: it is the evidence at first sight.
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

  select r.conflicts, r.echoes into v_found
    from private.record_booking_conflicts(v_feed.id) r;

  status := 'applied';
  upserted := v_upserted;
  deleted := v_deleted;
  conflicts := v_found.conflicts;
  echoes := v_found.echoes;
  return next;
end;
$$;

comment on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer) is
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. A new row stores the unit''s ical_export_last_fetched_at as export_fetched_at (the echo rule''s evidence). Events whose UID is booking-<uuid>@host-issebya of a booking of this feed''s unit (our own export linked back, private.is_own_unit_export_uid) are never imported, and a stored row of one is deleted; another unit''s export is imported. Rows of keep_uids (events that could not be read) are neither deleted nor rewritten. With keep_uids or unreadable_events > 0 (events without a readable UID, whose old rows cannot be kept) last_error carries a warning, etag/content_hash are stored as null and degraded_since keeps its first time (now when it was null); a fully readable apply clears degraded_since. Once degraded_since is 24 hours old, queues host_ical_feed_failing once per feed and UTC day. Then runs the conflict step (private.record_booking_conflicts) and returns its counts: conflicts (new booking_conflict rows) and echoes (blocks of the feed that echo our export). Returns status ''stale'' with zero counts and writes nothing when sync_version differs from expected_version. Never touches another feed. Locks the feed row for no key update, then the unit row, so an import and a booking hold, confirm or host cancel of one unit run one after the other. No row when the feed is gone. Service role only (issues #94, #110, #117, #128, #155, #162, #166, #210, D6, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  to service_role;

-- 8. Confirm paths ------------------------------------------------------------------------------------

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
    -- Blocks imported while this was a hold were not conflicts then; they are now.
    perform private.open_booking_conflicts(null, v_booking.id);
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
  'Applies a paid payment to its booking and returns confirmed (hold moved to confirmed with the payment paid, one booking_event paid, the iCal conflicts of the booking recorded by private.open_booking_conflicts (on time or past hold_expires_at alike), and the outbox rows booking-confirmed-<id> and booking-host-new-<id>), already_confirmed (nothing new), reconfirmed or refund_required (expired or cancelled booking: private.settle_late_payment; also settles a payment an earlier call left paid on such a booking), refund_required (payment already refund_pending, nothing changes) or already_refunded (payment refunded, nothing changes). An open or expired payment becomes paid. P0001 payment_not_paid for an expired or cancelled booking without a payment. Lock order: unit row, booking row, payment row, then booking_conflict rows (key share on feed rows). Shared by private.apply_booking_payment (webhook and sweeper). Service role only (issues #163, #164, #210, D5, D6, D7).';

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
    -- Every move to confirmed checks iCal conflicts (none today: a block refunds above).
    perform private.open_booking_conflicts(null, p_booking.id);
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
  'Settles a paid payment of an expired or cancelled booking, under the unit, booking and payment row locks of private.confirm_booking_payment. Refund reasons, in order: booking_cancelled, check_in_passed (the start date is before today in the property''s time zone), bookings_off (private.tenant_can_take_bookings is false); otherwise the unit''s stale holds are expired first (private.expire_stale_unit_holds, one expired event each), then blocked_date_overlap (a blocked_date overlaps ''[)'') and nights_taken (booking_no_overlap refuses the reconfirm). reconfirmed: expired booking moved to confirmed, its iCal conflicts recorded (private.open_booking_conflicts), one paid {late: true} event and the two confirmation outbox rows. refund_required: payment moved to refund_pending with conflict {reason} and refund_requested {payment_intent_id, amount_cents, currency, reason} events; the booking keeps its status. Lock order: unit, booking, payment, then other booking rows of the unit, then booking_conflict rows. Internal (issues #164, #205, #210, D5).';

-- LANDMINE: this trigger must never lock a feed row: it fires under the unit, booking and payment
-- locks of the confirm path. The iCal conflicts of a confirm are recorded by
-- private.open_booking_conflicts, whose events carry no reason and queue their own alert.
comment on function private.booking_event_conflict_alert() is
  'After insert of a booking_event conflict with a reason (the payment conflicts: payment_mismatch, booking_cancelled, check_in_passed, bookings_off, nights_taken, blocked_date_overlap) queues one host_booking_conflict outbox row {booking_id, booking_event_id} (dedupe key booking-conflict-event-<id>). iCal conflict events (no reason, private.open_booking_conflicts) queue their own alert. Never locks a feed row (issues #166, #205, #210, D5, D7).';

-- 9. Cancel email at cancel time ----------------------------------------------------------------------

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
  'A member (owner or staff) of the booking''s tenant cancels a confirmed booking with a full refund: booking cancelled with cancelled_at, one booking_event cancelled {by: host, user_id, reason}, a paid payment moved to refund_pending with one refund_requested {payment_intent_id, amount_cents, currency, by: host, reason: host_cancelled} event, one guest_booking_cancelled outbox row (dedupe key booking-cancelled-<booking_id>, sent at once, not after the refund), open booking_conflict rows resolved as cancelled_and_refunded, all in one transaction. The nights are free at once (a cancelled booking is neither busy nor exported). Returns the booking id and the id of its payment waiting for or past its refund (null without one); the caller then sends booking/refund.requested. Idempotent: a cancelled booking returns the same row and changes or queues nothing. reason is optional free text (trimmed, first 500 characters). 22004 without booking_id; 42501 for an unknown booking or one of another tenant; P0001 booking_not_confirmed for a hold or expired booking; P0001 booking_transferred when the payout was claimed or sent (transfer_status pending or transferred). Lock order: unit row, booking row, payment row, then booking_conflict rows; never a feed row (issues #166, #210, D5, D7).';

revoke all on function public.cancel_booking_by_host(uuid, text) from public, anon;
grant execute on function public.cancel_booking_by_host(uuid, text) to authenticated;

create or replace function public.record_booking_refund(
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

comment on function public.record_booking_refund(uuid, text, bigint, text) is
  'Records the Stripe refund (a re_ id, 22023 otherwise) of a refund_pending payment: refunded (payment moved to refunded with the refund id and refunded_at, one refunded event {refund_id, amount_cents, currency} with the amount and currency Stripe refunded (the payment''s when null; currency uppercased), and one guest_booking_refunded outbox row with dedupe key booking-refunded-<booking_id>, also after a host cancel, whose cancel email cancel_booking_by_host queued already) or already_refunded (nothing changes). 22004 without payment_id or refund_id; 22023 for a negative amount or a currency that is not three letters; a refund id already on another payment raises 23505. Service role only (issues #164, #166, #205, #210, D5, D6).';

revoke all on function public.record_booking_refund(uuid, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_booking_refund(uuid, text, bigint, text) to service_role;

-- 10. Stale refund re-send ------------------------------------------------------------------------

alter table public.payment
  add column refund_resends integer not null default 0 check (refund_resends >= 0);

comment on column public.payment.refund_resends is
  'How many times public.claim_stale_refunds handed this refund to the sweeper again; the re-send''s event id is booking-refund-<booking_id>-resend-<n> (issue #210, D5).';

drop function public.claim_stale_refunds(integer);

create function public.claim_stale_refunds(batch_size integer default 50)
returns table (booking_id uuid, resends integer)
language sql
volatile
security invoker
set search_path = ''
as $$
  with picked as (
    select p.id
    from public.payment p
    where p.status = 'refund_pending'
      and p.updated_at < now() - interval '10 minutes'
      and p.stripe_payment_intent_id is not null
      and not exists (
        select 1
        from public.booking_event e
        where e.booking_id = p.booking_id
          and e.type = 'payment_failed'
          and e.data ->> 'reason' = 'refund_failed'
      )
    order by p.updated_at
    limit least(greatest(coalesce(claim_stale_refunds.batch_size, 50), 1), 200)
    for update skip locked
  )
  update public.payment p
    set refund_resends = p.refund_resends + 1
    from picked
    where p.id = picked.id
    returning p.booking_id, p.refund_resends;
$$;

comment on function public.claim_stale_refunds(integer) is
  'Claims the payments that have waited in refund_pending for more than 10 minutes (the refund event was lost, for example a failed send after a host cancel), oldest first, batch_size clamped to 1..200 (default 50), so the sweeper sends booking/refund.requested again. Leaves out refunds that failed for good (payment_failed {reason: refund_failed}: a manual refund is due). Each claimed payment gets refund_resends + 1, which moves its updated_at, so one booking is re-sent at most every 10 minutes; returns (booking_id, resends) and the sweeper sends the event id booking-refund-<booking_id>-resend-<resends>, new for every re-send. Skips payment rows another transaction holds. Service role only (issues #166, #210, D5).';

revoke all on function public.claim_stale_refunds(integer) from public, anon, authenticated;
grant execute on function public.claim_stale_refunds(integer) to service_role;
