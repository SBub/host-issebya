-- M3 follow-ups (issue #128, docs/design/multi-tenant.md D5 and D7).
--
-- 1. private.unit_busy_rows: the single source of a unit's busy rows. private.unit_busy_runs
--    (public.check_availability, the agent's get_quote gate) and private.unit_busy_ranges_raw
--    (public.unit_busy_ranges, public.public_busy_days) both read only from it.
-- 2. private.unit_busy_runs reads through it with p_to = 'infinity', so only end_date > p_from
--    filters: a chain past the stay's end still merges, rows that ended before it are skipped.
-- 3. private.unit_busy_ranges_raw reads through it with its real window.
-- 4. record_ical_fetch_failure returns null when it wrote nothing (true / false: email queued or
--    not), mark_ical_unchanged returns whether it wrote, so the sync job logs a fenced write.
-- 5. sync_blocked_dates gains unreadable_events: events whose UID cannot be read leave a warning
--    and etag/content_hash are not stored.
-- 6. claim_due_ical_feeds and request_ical_sync also return sync_version, the fence for the
--    run's onFailure.

-- 1. The single source of busy rows ------------------------------------------------------------

-- Internal only: no access check. Every busy read goes through this function. M4 adds the booking
-- rows with status hold or confirmed here with a union all and the same predicate on the plain
-- columns (start_date < p_to and end_date > p_from), so its (property_unit_id, start_date) btree
-- serves it, as blocked_date_unit_start_idx serves this select.
create function private.unit_busy_rows(p_unit_id uuid, p_from date, p_to date)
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
    and b.end_date > p_from;
$$;

comment on function private.unit_busy_rows(uuid, date, date) is
  'The single source of busy rows [start_date, end_date) of a unit that overlap [p_from, p_to), unmerged and unclipped (today blocked_date; M4 adds bookings on hold or confirmed here). Read by unit_busy_runs and unit_busy_ranges_raw. No access check; internal only (issue #128, D5).';

revoke all on function private.unit_busy_rows(uuid, date, date) from public, anon, authenticated;

-- 2. Busy runs through the single source --------------------------------------------------------

-- Internal only: no access check. Reads the unit's busy rows with p_to = 'infinity', so only the
-- lower side filters (end_date > p_from): a chain of adjacent rows that continues past the stay is
-- one run. A chain that ends exactly on p_from before a row starting on p_from is no longer merged
-- into the run's start; that changes neither available nor the run's end_date (the first free
-- day). Keeps the runs overlapping [p_from, p_to), unclipped.
create or replace function private.unit_busy_runs(p_unit_id uuid, p_from date, p_to date)
returns table (start_date date, end_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with merged as (
    select pg_catalog.unnest(
      pg_catalog.range_agg(pg_catalog.daterange(b.start_date, b.end_date, '[)'))
    ) as r
    from private.unit_busy_rows(p_unit_id, p_from, 'infinity'::date) b
  )
  select pg_catalog.lower(m.r), pg_catalog.upper(m.r)
  from merged m
  where m.r && pg_catalog.daterange(p_from, p_to, '[)')
  order by pg_catalog.lower(m.r);
$$;

comment on function private.unit_busy_runs(uuid, date, date) is
  'The merged busy runs [start_date, end_date) of a unit that overlap [p_from, p_to), unclipped: end_date is the first free day. Reads private.unit_busy_rows from p_from on with no upper bound, so adjacent rows past the window form one run. No access check; internal only (issues #114, #128).';

revoke all on function private.unit_busy_runs(uuid, date, date) from public, anon, authenticated;

-- 3. Clipped busy ranges through the single source ----------------------------------------------

-- Internal only: no access check. Overlapping and adjacent ranges merge (range_agg merges
-- adjacent '[)' ranges); each merged range is clipped to the window.
create or replace function private.unit_busy_ranges_raw(p_unit_id uuid, p_from date, p_to date)
returns table (start_date date, end_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with merged as (
    select pg_catalog.unnest(
      pg_catalog.range_agg(pg_catalog.daterange(b.start_date, b.end_date, '[)'))
    ) as r
    from private.unit_busy_rows(p_unit_id, p_from, p_to) b
  ),
  clipped as (
    select m.r * pg_catalog.daterange(p_from, p_to, '[)') as r
    from merged m
  )
  select pg_catalog.lower(c.r), pg_catalog.upper(c.r)
  from clipped c
  where not pg_catalog.isempty(c.r)
  order by pg_catalog.lower(c.r);
$$;

revoke all on function private.unit_busy_ranges_raw(uuid, date, date)
  from public, anon, authenticated;

-- 4. Health writes that tell whether they wrote -------------------------------------------------

-- A failed fetch or parse: blocked dates untouched, back off, and once the feed has had no success
-- for 24 hours queue one owner email per feed and UTC day, in the same transaction (D6).
create or replace function public.record_ical_fetch_failure(
  feed_id uuid,
  error text,
  retry_in_minutes integer,
  expected_version bigint
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_feed record;
  v_queued integer := 0;
begin
  update public.ical_feed f
    set consecutive_failures = f.consecutive_failures + 1,
      last_error = left(record_ical_fetch_failure.error, 500),
      last_synced_at = now(),
      next_sync_at = now() + pg_catalog.make_interval(
        mins => greatest(1, least(coalesce(record_ical_fetch_failure.retry_in_minutes, 15), 360))
      )
    where f.id = record_ical_fetch_failure.feed_id
      and f.sync_version = record_ical_fetch_failure.expected_version
    returning f.id, f.tenant_id, f.last_success_at, f.created_at
    into v_feed;
  if not found then
    return null;
  end if;

  if coalesce(v_feed.last_success_at, v_feed.created_at) <= now() - interval '24 hours' then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_feed.tenant_id,
      'host_ical_feed_failing',
      pg_catalog.jsonb_build_object('ical_feed_id', v_feed.id),
      'ical-failing-' || v_feed.id || '-'
        || pg_catalog.to_char(now() at time zone 'UTC', 'YYYY-MM-DD')
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
    get diagnostics v_queued = row_count;
  end if;

  return v_queued > 0;
end;
$$;

comment on function public.record_ical_fetch_failure(uuid, text, integer, bigint) is
  'Records a failed fetch or parse: consecutive_failures + 1, last_error (plain words, never the URL), next try in retry_in_minutes (1 to 360). Queues host_ical_feed_failing once per feed and UTC day after 24 hours without success. Returns null and writes nothing when the feed is gone or sync_version differs from expected_version; otherwise true when it queued the email, false when not. Service role only (issues #94, #117, #128, D7).';

revoke all on function public.record_ical_fetch_failure(uuid, text, integer, bigint)
  from public, anon, authenticated;
grant execute on function public.record_ical_fetch_failure(uuid, text, integer, bigint)
  to service_role;

-- The return type changes, so create or replace is not enough.
drop function public.mark_ical_unchanged(uuid, bigint);

create function public.mark_ical_unchanged(feed_id uuid, expected_version bigint)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  with u as (
    update public.ical_feed f
      set last_synced_at = now(),
        last_success_at = now(),
        last_error = null,
        consecutive_failures = 0,
        consecutive_empty = 0,
        next_sync_at = now() + interval '15 minutes'
      where f.id = mark_ical_unchanged.feed_id
        and f.sync_version = mark_ical_unchanged.expected_version
      returning 1
  )
  select exists (select 1 from u);
$$;

comment on function public.mark_ical_unchanged(uuid, bigint) is
  'Records a successful fetch of unchanged content: clears the failure state and resets consecutive_empty (an unchanged fetch breaks a run of empty fetches), keeps blocked dates, etag and content_hash. Returns true when written; false and nothing written when the feed is gone or sync_version differs from expected_version. Service role only (issues #94, #110, #117, #128, D7).';

revoke all on function public.mark_ical_unchanged(uuid, bigint) from public, anon, authenticated;
grant execute on function public.mark_ical_unchanged(uuid, bigint) to service_role;

-- 5. sync_blocked_dates with unreadable_events. The signature changes, so the old one is dropped.
drop function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[]);

-- One transaction scoped to one feed: upsert by UID (updated_at moves only when the dates change),
-- delete the UIDs missing from this fetch, reset the feed's health. A bad range raises 23514 and
-- rolls back everything, never a partial apply. No row when the feed is gone. FOR UPDATE re-reads
-- the latest committed row, so a concurrent apply that committed first makes this one stale.
create function public.sync_blocked_dates(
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
begin
  select f.id, f.tenant_id, f.property_unit_id, f.sync_version
    into v_feed
    from public.ical_feed f
    where f.id = sync_blocked_dates.feed_id
    for update;
  if not found then
    return;
  end if;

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
  -- next fetch is re-parsed and re-applied; storing them would let mark_ical_unchanged clear the
  -- warning while the feed is still unreadable.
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
      consecutive_failures = 0,
      consecutive_empty = 0,
      next_sync_at = now() + interval '15 minutes'
    where f.id = v_feed.id;

  status := 'applied';
  upserted := v_upserted;
  deleted := v_deleted;
  return next;
end;
$$;

comment on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer) is
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. Rows of keep_uids (events that could not be read) are neither deleted nor rewritten. With keep_uids or unreadable_events > 0 (events without a readable UID, whose old rows cannot be kept) last_error carries a warning and etag/content_hash are stored as null. Returns status ''stale'' and writes nothing when sync_version differs from expected_version. Never touches another feed. No row when the feed is gone. Service role only (issues #94, #110, #117, #128, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  to service_role;

-- 6. The claim and Sync now return sync_version -------------------------------------------------

-- The claim moves next_sync_at 15 minutes ahead as a lease: if the per-feed run never happens,
-- the feed is claimed again later with a new slot. The slot is that of the old next_sync_at.
drop function public.claim_due_ical_feeds(integer);

create function public.claim_due_ical_feeds(batch_size integer default 500)
returns table (id uuid, source text, slot text, sync_version bigint)
language sql
volatile
security definer
set search_path = ''
as $$
  with due as (
    select f.id, f.next_sync_at
    from public.ical_feed f
    where f.next_sync_at <= now()
    order by f.next_sync_at
    limit least(greatest(claim_due_ical_feeds.batch_size, 1), 1000)
    for update skip locked
  )
  update public.ical_feed f
    set next_sync_at = now() + interval '15 minutes'
    from due
    where f.id = due.id
    returning f.id, f.source, private.ical_sync_slot(due.next_sync_at), f.sync_version;
$$;

comment on function public.claim_due_ical_feeds(integer) is
  'The iCal scheduler''s claim (FOR UPDATE SKIP LOCKED): up to batch_size (1 to 1000) due feeds with the slot of their old next_sync_at and their sync_version (the fence for the run''s onFailure), each moved 15 minutes ahead. Service role only (issues #94, #128, D7).';

revoke all on function public.claim_due_ical_feeds(integer) from public, anon, authenticated;
grant execute on function public.claim_due_ical_feeds(integer) to service_role;

-- Security definer: members have no update privilege on ical_feed. Moves next_sync_at to the
-- current minute at the latest, so two presses in one minute return the same slot, and the
-- scheduler, when it claims the feed, sends the same event id.
drop function public.request_ical_sync(uuid);

create function public.request_ical_sync(feed_id uuid)
returns table (source text, slot text, sync_version bigint)
language sql
volatile
security definer
set search_path = ''
as $$
  update public.ical_feed f
    set next_sync_at = least(f.next_sync_at, pg_catalog.date_trunc('minute', now()))
    where f.id = request_ical_sync.feed_id
      and f.tenant_id in (select private.member_tenant_ids())
    returning f.source, private.ical_sync_slot(f.next_sync_at), f.sync_version;
$$;

comment on function public.request_ical_sync(uuid) is
  'Sync now for a member: makes the feed due this minute and returns its source, event slot and sync_version (the fence for the run''s onFailure). No row when the feed is not of the caller''s tenants (issues #94, #128, D7).';

revoke all on function public.request_ical_sync(uuid) from public, anon, authenticated;
grant execute on function public.request_ical_sync(uuid) to authenticated;
