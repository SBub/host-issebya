-- M4.7 iCal conflict alert and host cancel with a full refund (issue #166,
-- docs/design/multi-tenant.md D2, D5, D6 and D7).
--
-- 1. public.booking_conflict: one imported block of one feed (ical_feed_id, ical_uid) that overlaps
--    one confirmed booking, once (UNIQUE booking_id, ical_feed_id, ical_uid). Resolutions:
--    cancelled_and_refunded, kept, block_removed; a resolution is final. Members read; nobody but
--    security definer functions writes.
-- 2. outbox_kind_check gains host_booking_conflict and guest_booking_cancelled;
--    payment_refund_pending_updated_idx serves the refund re-send claim.
-- 3. private.record_booking_conflicts(feed_id): the conflict step of one applied feed: open
--    conflicts whose block is gone or moved become block_removed, new overlaps (echoes of our own
--    export excepted) get a booking_conflict, a booking_event conflict and one
--    host_booking_conflict outbox row.
-- 4. public.sync_blocked_dates (same arguments, two more result columns conflicts and echoes):
--    never imports our own export's UIDs (suffix @host-issebya) and runs the conflict step.
-- 5. private.booking_event_conflict_alert: the payment conflict events of M4.5 (they carry a
--    reason) queue a host_booking_conflict outbox row.
-- 6. public.cancel_booking_by_host(booking_id, reason): a member cancels a confirmed, not
--    transferred booking with a full refund (payment refund_pending in the same transaction).
-- 7. public.keep_booking_despite_conflict(conflict_id): a member keeps the booking.
-- 8. public.record_booking_refund (same signature) queues guest_booking_cancelled for a host
--    cancellation; public.claim_stale_refunds(batch_size) lists refunds to re-send;
--    public.outbox_booking_conflict_email(...) is what the conflict email needs.
--
-- Lock order: sync_blocked_dates takes the feed row, then the unit row, then blocked_date rows,
-- then booking_conflict rows and booking rows only as the foreign key's key-share lock of the
-- conflict insert. cancel_booking_by_host takes the unit row, then the booking row, then the
-- payment row (the M4.5 order), then booking_conflict rows; it never locks a feed row, so a sync
-- and a cancel of one unit run one after the other. keep_booking_despite_conflict locks one
-- booking_conflict row only. The payment conflict trigger never locks a feed row (it fires under
-- the unit, booking and payment locks of the confirm path). No cycle exists.

-- 1. booking_conflict ------------------------------------------------------------------------------

create table public.booking_conflict (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  booking_id uuid not null,
  ical_feed_id uuid not null,
  ical_uid text not null,
  start_date date not null,
  -- Exclusive, like blocked_date.end_date.
  end_date date not null,
  detected_at timestamptz not null default now(),
  resolved_at timestamptz null,
  resolution text null,
  -- Bookings are never deleted; the cascade only serves tenant offboarding (like booking_event).
  constraint booking_conflict_booking_fkey foreign key (tenant_id, booking_id)
    references public.booking (tenant_id, id) on delete cascade,
  constraint booking_conflict_ical_feed_fkey foreign key (tenant_id, ical_feed_id)
    references public.ical_feed (tenant_id, id) on delete cascade,
  constraint booking_conflict_end_after_start check (end_date > start_date),
  constraint booking_conflict_resolution_check check (
    resolution in ('cancelled_and_refunded', 'kept', 'block_removed')
  ),
  constraint booking_conflict_resolved_check check ((resolved_at is null) = (resolution is null)),
  -- One alert per booking and imported event. A resolved conflict is never re-opened: a block
  -- removed and re-added with the same UID does not alert twice.
  constraint booking_conflict_booking_id_ical_feed_id_ical_uid_key
    unique (booking_id, ical_feed_id, ical_uid)
);

create index booking_conflict_open_feed_idx on public.booking_conflict (ical_feed_id, ical_uid)
  where resolved_at is null;
comment on index public.booking_conflict_open_feed_idx is
  'The open conflicts of one feed: the block_removed step of private.record_booking_conflicts (issue #166).';

create index booking_conflict_tenant_booking_idx on public.booking_conflict (tenant_id, booking_id);
comment on index public.booking_conflict_tenant_booking_idx is
  'Covers booking_conflict_booking_fkey and the conflicts of one booking on the host''s booking page (issue #166).';

create trigger booking_conflict_tenant_id_immutable
  before update of tenant_id on public.booking_conflict
  for each row execute function private.prevent_tenant_id_change();

-- What was detected never changes, and a resolution is final.
create function private.booking_conflict_resolve_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.booking_id is distinct from old.booking_id
    or new.ical_feed_id is distinct from old.ical_feed_id
    or new.ical_uid is distinct from old.ical_uid
    or new.start_date is distinct from old.start_date
    or new.end_date is distinct from old.end_date
    or new.detected_at is distinct from old.detected_at then
    raise exception 'a detected booking conflict never changes' using errcode = '23514';
  end if;
  if old.resolved_at is not null
    and (new.resolution, new.resolved_at) is distinct from (old.resolution, old.resolved_at) then
    raise exception 'a booking conflict resolution is final' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.booking_conflict_resolve_once() from public;

create trigger booking_conflict_resolve_once
  before update on public.booking_conflict
  for each row execute function private.booking_conflict_resolve_once();

alter table public.booking_conflict enable row level security;

create policy booking_conflict_select_member on public.booking_conflict
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.booking_conflict from anon, authenticated;
grant select on table public.booking_conflict to authenticated;
-- Conflicts are history: nobody deletes one (a tenant delete cascades).
revoke delete, truncate on table public.booking_conflict from service_role;

comment on table public.booking_conflict is
  'One imported block (ical_feed_id, ical_uid) that overlaps one confirmed booking of the same unit, recorded by the conflict step of sync_blocked_dates (private.record_booking_conflicts). UNIQUE (booking_id, ical_feed_id, ical_uid): one alert per booking and imported event; a resolved conflict is never re-opened. Resolutions: cancelled_and_refunded (cancel_booking_by_host), kept (keep_booking_despite_conflict), block_removed (the block is gone or no longer overlaps at a later sync). What was detected never changes and a resolution is final. Members read; written only by security definer functions (issue #166, D7).';
comment on column public.booking_conflict.start_date is
  'The block''s first night when the conflict was detected (issue #166).';
comment on column public.booking_conflict.resolution is
  'null while open; cancelled_and_refunded, kept or block_removed once resolved (issue #166).';

-- 2. Outbox kinds and the refund re-send index ------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded',
      'host_payout_blocked', 'host_booking_conflict', 'guest_booking_cancelled'
    ));

create index payment_refund_pending_updated_idx on public.payment (updated_at)
  where status = 'refund_pending';
comment on index public.payment_refund_pending_updated_idx is
  'The payments waiting for a refund, oldest first: what public.claim_stale_refunds reads (issue #166).';

-- 3. private.record_booking_conflicts ----------------------------------------------------------------

-- Runs as the owner inside sync_blocked_dates (security definer), under its feed and unit locks.
create function private.record_booking_conflicts(p_feed_id uuid)
returns table (conflicts integer, echoes integer)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_source text;
begin
  select f.source into v_source from public.ical_feed f where f.id = p_feed_id;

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

  -- An echo: a block with exactly the dates of a confirmed booking or live hold of the unit, first
  -- seen after that booking was created (another platform imported our export).
  select count(*)::integer into echoes
    from public.blocked_date b
    where b.ical_feed_id = p_feed_id
      and exists (
        select 1
        from public.booking e
        where e.property_unit_id = b.property_unit_id
          and e.start_date = b.start_date
          and e.end_date = b.end_date
          and (e.status = 'confirmed' or (e.status = 'hold' and e.hold_expires_at > now()))
          and b.first_seen_at >= e.created_at
      );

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
    where b.ical_feed_id = p_feed_id
      and not exists (
        select 1
        from public.booking e
        where e.property_unit_id = b.property_unit_id
          and e.start_date = b.start_date
          and e.end_date = b.end_date
          and (e.status = 'confirmed' or (e.status = 'hold' and e.hold_expires_at > now()))
          and b.first_seen_at >= e.created_at
      )
    on conflict on constraint booking_conflict_booking_id_ical_feed_id_ical_uid_key do nothing
    returning id, tenant_id, booking_id, ical_feed_id, ical_uid
  ),
  logged as (
    insert into public.booking_event (tenant_id, booking_id, type, data)
    select f.tenant_id, f.booking_id, 'conflict',
      pg_catalog.jsonb_build_object(
        'ical_feed_id', f.ical_feed_id,
        'source', v_source,
        'first_seen_at', b.first_seen_at,
        'booking_conflict_id', f.id
      )
    from found f
    join public.blocked_date b on b.ical_feed_id = f.ical_feed_id and b.ical_uid = f.ical_uid
  ),
  queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select f.tenant_id, 'host_booking_conflict',
      pg_catalog.jsonb_build_object('booking_id', f.booking_id, 'booking_conflict_id', f.id),
      'booking-conflict-' || f.id
    from found f
    on conflict on constraint outbox_dedupe_key_key do nothing
  )
  select count(*)::integer into conflicts from found;

  return next;
end;
$$;

comment on function private.record_booking_conflicts(uuid) is
  'The conflict step of one applied feed, inside sync_blocked_dates: open conflicts of the feed whose block is gone or no longer overlaps become block_removed; every block of the feed that overlaps (''[)'') a confirmed booking of the unit gets one booking_conflict (UNIQUE booking_id, ical_feed_id, ical_uid, so a re-sync or a re-added UID never alerts twice), one booking_event conflict {ical_feed_id, source, first_seen_at, booking_conflict_id} and one host_booking_conflict outbox row (dedupe key booking-conflict-<id>). Holds are never conflicts. A block with exactly the dates of a confirmed booking or live hold of the unit, first seen after that booking was created, is an echo of our export: no conflict, counted in echoes. Returns the new conflicts and the echo count. Internal (issue #166, D7).';

revoke all on function private.record_booking_conflicts(uuid) from public, anon, authenticated;

-- 4. sync_blocked_dates with the conflict step -------------------------------------------------------

drop function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer);

create function public.sync_blocked_dates(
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
  -- The UID suffix of our own export (apps/web/src/lib/ical-export.ts): never imported.
  c_own_suffix constant text := '@host-issebya';
  v_feed record;
  v_uids text[];
  v_keep text[] := coalesce(sync_blocked_dates.keep_uids, '{}');
  v_warn boolean := cardinality(v_keep) > 0
    or coalesce(sync_blocked_dates.unreadable_events, 0) > 0;
  v_upserted integer;
  v_deleted integer;
  v_degraded_since timestamptz;
  v_found record;
begin
  select f.id, f.tenant_id, f.property_unit_id, f.sync_version
    into v_feed
    from public.ical_feed f
    where f.id = sync_blocked_dates.feed_id
    for update;
  if not found then
    return;
  end if;

  -- Lock order: feed row, then unit row, then blocked_date rows; create_booking_hold and
  -- cancel_booking_by_host take the unit row then booking rows and never a feed row, so an import
  -- and a hold or cancel for one unit run one after the other.
  perform 1 from public.property_unit pu where pu.id = v_feed.property_unit_id for update;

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

  -- Own-export UIDs are left out here too, so a row of one stored before is deleted below.
  v_uids := array(
    select e.value ->> 'uid'
    from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) e
    where pg_catalog.right(e.value ->> 'uid', pg_catalog.length(c_own_suffix)) <> c_own_suffix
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
    and pg_catalog.right(e.value ->> 'uid', pg_catalog.length(c_own_suffix)) <> c_own_suffix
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
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. Events whose UID ends in @host-issebya (our own export linked back) are never imported, and a stored row of one is deleted. Rows of keep_uids (events that could not be read) are neither deleted nor rewritten. With keep_uids or unreadable_events > 0 (events without a readable UID, whose old rows cannot be kept) last_error carries a warning, etag/content_hash are stored as null and degraded_since keeps its first time (now when it was null); a fully readable apply clears degraded_since. Once degraded_since is 24 hours old, queues host_ical_feed_failing once per feed and UTC day. Then runs the conflict step (private.record_booking_conflicts) and returns its counts: conflicts (new booking_conflict rows) and echoes (blocks of the feed that echo our export). Returns status ''stale'' with zero counts and writes nothing when sync_version differs from expected_version. Never touches another feed. Locks the feed row, then the unit row, so an import and a booking hold or host cancel of one unit run one after the other. No row when the feed is gone. Service role only (issues #94, #110, #117, #128, #155, #162, #166, D6, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  to service_role;

-- 5. Payment conflict alerts ----------------------------------------------------------------------------

-- LANDMINE: this trigger must never lock a feed row. It fires under the unit, booking and payment
-- locks of the confirm path, and sync_blocked_dates locks the feed before the unit. That is why a
-- late hold over a block is alerted here from its event, and its booking_conflict rows appear only
-- at the feed's next applied sync.
create function private.booking_event_conflict_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- iCal conflict events carry no reason and queued their own alert.
  if new.type = 'conflict' and new.data ? 'reason' then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      new.tenant_id,
      'host_booking_conflict',
      pg_catalog.jsonb_build_object('booking_id', new.booking_id, 'booking_event_id', new.id),
      'booking-conflict-event-' || new.id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
  end if;
  return new;
end;
$$;

revoke all on function private.booking_event_conflict_alert() from public, anon, authenticated;

create trigger booking_event_conflict_alert
  after insert on public.booking_event
  for each row
  when (new.type = 'conflict')
  execute function private.booking_event_conflict_alert();

comment on function private.booking_event_conflict_alert() is
  'After insert of a booking_event conflict with a reason (the payment conflicts of M4.5: payment_mismatch, booking_cancelled, nights_taken, blocked_date_overlap with or without late_hold) queues one host_booking_conflict outbox row {booking_id, booking_event_id} (dedupe key booking-conflict-event-<id>). Never locks a feed row (issue #166, D5, D7).';

-- 6. cancel_booking_by_host -----------------------------------------------------------------------------

create function public.cancel_booking_by_host(booking_id uuid, reason text default null)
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
        'by', 'host'
      )
    );
  end if;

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
  'A member (owner or staff) of the booking''s tenant cancels a confirmed booking with a full refund: booking cancelled with cancelled_at, one booking_event cancelled {by: host, user_id, reason}, a paid payment moved to refund_pending with one refund_requested {payment_intent_id, amount_cents, currency, by: host} event, open booking_conflict rows resolved as cancelled_and_refunded, all in one transaction. The nights are free at once (a cancelled booking is neither busy nor exported). Returns the booking id and the id of its payment waiting for or past its refund (null without one); the caller then sends booking/refund.requested. Idempotent: a cancelled booking returns the same row and changes nothing. reason is optional free text (trimmed, first 500 characters). 22004 without booking_id; 42501 for an unknown booking or one of another tenant; P0001 booking_not_confirmed for a hold or expired booking; P0001 booking_transferred when the payout was claimed or sent (transfer_status pending or transferred). Lock order: unit row, booking row, payment row, then booking_conflict rows; never a feed row (issue #166, D5, D7).';

revoke all on function public.cancel_booking_by_host(uuid, text) from public, anon;
grant execute on function public.cancel_booking_by_host(uuid, text) to authenticated;

-- 7. keep_booking_despite_conflict -----------------------------------------------------------------------

create function public.keep_booking_despite_conflict(conflict_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_conflict public.booking_conflict%rowtype;
begin
  if keep_booking_despite_conflict.conflict_id is null then
    raise exception 'keep_booking_despite_conflict needs conflict_id' using errcode = '22004';
  end if;

  select * into v_conflict
    from public.booking_conflict c
    where c.id = keep_booking_despite_conflict.conflict_id
      and c.tenant_id in (select private.member_tenant_ids())
    for update;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_conflict.resolved_at is not null then
    return false;
  end if;

  update public.booking_conflict c
    set resolution = 'kept', resolved_at = now()
    where c.id = v_conflict.id;
  return true;
end;
$$;

comment on function public.keep_booking_despite_conflict(uuid) is
  'A member keeps the booking despite an open conflict (the host cancels on the other platform): the conflict becomes kept and true is returned; false when it was already resolved (nothing changes). The booking and its event log do not change. 22004 on null; 42501 for an unknown conflict or one of another tenant. Locks the conflict row only (issue #166, D7).';

revoke all on function public.keep_booking_despite_conflict(uuid) from public, anon;
grant execute on function public.keep_booking_despite_conflict(uuid) to authenticated;

-- 8. Refund email choice, re-send claim, conflict email ---------------------------------------------------

create or replace function public.record_booking_refund(payment_id uuid, refund_id text)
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

comment on function public.record_booking_refund(uuid, text) is
  'Records the Stripe refund (a re_ id, 22023 otherwise) of a refund_pending payment: refunded (payment moved to refunded with the refund id and refunded_at, one refunded event and one guest email: guest_booking_cancelled with dedupe key booking-cancelled-<booking_id> when the host cancelled the booking (a cancelled {by: host} event), else guest_booking_refunded with booking-refunded-<booking_id>) or already_refunded (nothing changes). 22004 on a null argument; a refund id already on another payment raises 23505. Service role only (issues #164, #166, D5, D6).';

create function public.claim_stale_refunds(batch_size integer default 50)
returns table (booking_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.booking_id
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
  limit least(greatest(coalesce(claim_stale_refunds.batch_size, 50), 1), 200);
$$;

comment on function public.claim_stale_refunds(integer) is
  'The bookings whose payment has waited in refund_pending for more than 10 minutes (the refund event was lost, for example a failed send after a host cancel), oldest first, batch_size clamped to 1..200 (default 50), so the sweeper sends booking/refund.requested again. Leaves out refunds that failed for good (payment_failed {reason: refund_failed}: a manual refund is due). Reads only, locks nothing. Service role only (issue #166, D5).';

revoke all on function public.claim_stale_refunds(integer) from public, anon, authenticated;
grant execute on function public.claim_stale_refunds(integer) to service_role;

-- Security definer, service role only. Never a feed URL, a UID or a Stripe id.
create function public.outbox_booking_conflict_email(
  booking_id uuid,
  booking_conflict_id uuid default null,
  booking_event_id bigint default null
)
returns table (
  booking_status text,
  conflict_open boolean,
  source text,
  block_start date,
  block_end date,
  reason text,
  late_hold boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    k.status,
    case
      when c.id is not null then c.resolved_at is null
      -- A late hold over a block asks the host to act, until the booking is cancelled; the
      -- other payment conflicts tell of a refund and stay worth sending.
      when e.id is not null then not (
        coalesce((e.data ->> 'late_hold')::boolean, false) and k.status = 'cancelled'
      )
      else false
    end,
    f.source,
    c.start_date,
    c.end_date,
    e.data ->> 'reason',
    coalesce((e.data ->> 'late_hold')::boolean, false)
  from public.booking k
  left join public.booking_conflict c
    on c.id = outbox_booking_conflict_email.booking_conflict_id and c.booking_id = k.id
  left join public.ical_feed f on f.tenant_id = c.tenant_id and f.id = c.ical_feed_id
  left join public.booking_event e
    on e.id = outbox_booking_conflict_email.booking_event_id
    and e.booking_id = k.id
    and e.type = 'conflict'
  where k.id = outbox_booking_conflict_email.booking_id;
$$;

comment on function public.outbox_booking_conflict_email(uuid, uuid, bigint) is
  'The host_booking_conflict email of one booking, with booking_conflict_id (iCal conflict) or booking_event_id (payment conflict event): the booking status, conflict_open (the conflict is unresolved; for an event, true unless it is a late hold over a block whose booking was cancelled since), the feed''s source and the block''s dates (iCal), the event''s reason and late_hold (payment). The worker reads recipients, guest, unit and dates from outbox_booking_email. Never a feed URL, a UID or a Stripe id. No row when the booking is gone. Service role only (issue #166, D6, D7).';

revoke all on function public.outbox_booking_conflict_email(uuid, uuid, bigint)
  from public, anon, authenticated;
grant execute on function public.outbox_booking_conflict_email(uuid, uuid, bigint) to service_role;
