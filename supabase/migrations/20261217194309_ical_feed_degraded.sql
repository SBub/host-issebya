-- A degraded iCal feed (issue #155, docs/design/multi-tenant.md D6 and D7).
--
-- 1. ical_feed.degraded_since: set by sync_blocked_dates while a feed applies with unreadable
--    events (kept UIDs or events without a readable UID), cleared by a fully readable apply.
--    private.unit_calendar_degraded(unit_id) tells whether any feed of a unit is degraded.
-- 2. sync_blocked_dates writes it under the sync_version fence and queues host_ical_feed_failing
--    once a feed has been degraded for 24 hours; record_ical_fetch_failure also queues it for a
--    feed degraded for 24 hours. Both use the key ical-failing-<feed_id>-<UTC date>, so at most one
--    email per feed and UTC day.
-- 3. outbox_ical_feed_failing_email also returns degraded_since.
-- 4. check_availability returns calendar_degraded; public.public_calendar_degraded(unit_id) is the
--    one-boolean read for the public unit page. A degraded calendar is unconfirmed like a stale one.

-- 1. degraded_since ------------------------------------------------------------------------------

-- No grant to authenticated: the column-level insert grant and the missing update privilege keep
-- members from writing it; the table-level select lets members read it.
alter table public.ical_feed add column degraded_since timestamptz null;

comment on column public.ical_feed.degraded_since is
  'Since when the feed applies with unreadable events (kept UIDs or events without a readable UID); null when the last apply was fully readable. Written only by sync_blocked_dates (issue #155).';

-- Internal only: no access check.
create function private.unit_calendar_degraded(p_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.ical_feed f
    where f.property_unit_id = p_unit_id
      and f.degraded_since is not null
  );
$$;

comment on function private.unit_calendar_degraded(uuid) is
  'Whether any calendar feed of a unit applied with unreadable events (degraded_since set), so its busy days are not confirmed. No access check; internal only (issue #155, D7).';

revoke all on function private.unit_calendar_degraded(uuid) from public, anon, authenticated;

-- 2. sync_blocked_dates and record_ical_fetch_failure ---------------------------------------------

-- One transaction scoped to one feed: upsert by UID (updated_at moves only when the dates change),
-- delete the UIDs missing from this fetch, reset the feed's health. A bad range raises 23514 and
-- rolls back everything, never a partial apply. No row when the feed is gone. FOR UPDATE re-reads
-- the latest committed row, so a concurrent apply that committed first makes this one stale.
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
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. Rows of keep_uids (events that could not be read) are neither deleted nor rewritten. With keep_uids or unreadable_events > 0 (events without a readable UID, whose old rows cannot be kept) last_error carries a warning, etag/content_hash are stored as null and degraded_since keeps its first time (now when it was null); a fully readable apply clears degraded_since. Once degraded_since is 24 hours old, queues host_ical_feed_failing once per feed and UTC day. Returns status ''stale'' and writes nothing when sync_version differs from expected_version. Never touches another feed. No row when the feed is gone. Service role only (issues #94, #110, #117, #128, #155, D6, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)
  to service_role;

-- A failed fetch or parse: blocked dates untouched, back off, and once the feed has had no success
-- for 24 hours, or has been degraded for 24 hours, queue one owner email per feed and UTC day, in
-- the same transaction (D6). degraded_since is never written here: a failed fetch proves nothing
-- about whether the events can be read.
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
    returning f.id, f.tenant_id, f.last_success_at, f.created_at, f.degraded_since
    into v_feed;
  if not found then
    return null;
  end if;

  if coalesce(v_feed.last_success_at, v_feed.created_at) <= now() - interval '24 hours'
    or v_feed.degraded_since <= now() - interval '24 hours' then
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
  'Records a failed fetch or parse: consecutive_failures + 1, last_error (plain words, never the URL), next try in retry_in_minutes (1 to 360). Queues host_ical_feed_failing once per feed and UTC day after 24 hours without success or 24 hours degraded (degraded_since, never written here). Returns null and writes nothing when the feed is gone or sync_version differs from expected_version; otherwise true when it queued the email, false when not. Service role only (issues #94, #117, #128, #155, D7).';

revoke all on function public.record_ical_fetch_failure(uuid, text, integer, bigint)
  from public, anon, authenticated;
grant execute on function public.record_ical_fetch_failure(uuid, text, integer, bigint)
  to service_role;

-- 3. outbox_ical_feed_failing_email with degraded_since --------------------------------------------

-- The return type changes, so create or replace is not enough.
drop function public.outbox_ical_feed_failing_email(uuid);

-- Security definer (auth.users), service role only. The feed host only, never the URL.
create function public.outbox_ical_feed_failing_email(ical_feed_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  unit_id uuid,
  unit_name text,
  source text,
  feed_host text,
  last_error text,
  failing_since timestamptz,
  consecutive_failures integer,
  degraded_since timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce(
      (
        select array_agg(distinct u.email::text)
        from public.tenant_member tm
        join auth.users u on u.id = tm.user_id
        where tm.tenant_id = f.tenant_id and tm.role = 'owner' and u.email is not null
      ),
      '{}'::text[]
    ),
    t.name,
    pu.id,
    pu.name,
    f.source,
    substring(lower(f.url) from '^[a-z]+://([^/:?#]+)'),
    f.last_error,
    coalesce(f.last_success_at, f.created_at),
    f.consecutive_failures,
    f.degraded_since
  from public.ical_feed f
  join public.tenant t on t.id = f.tenant_id
  join public.property_unit pu on pu.tenant_id = f.tenant_id and pu.id = f.property_unit_id
  where f.id = outbox_ical_feed_failing_email.ical_feed_id;
$$;

comment on function public.outbox_ical_feed_failing_email(uuid) is
  'The failing calendar email of a feed: the tenant owners'' emails, tenant and unit, source, the feed host (never the URL), last error, failing since, the failure count and degraded since. No row when the feed is gone. Service role only (issues #94, #155, D7).';

revoke all on function public.outbox_ical_feed_failing_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_ical_feed_failing_email(uuid) to service_role;

-- 4. Readers -------------------------------------------------------------------------------------

create or replace function public.check_availability(unit_id uuid, check_in date, check_out date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_error text;
  v_overlapping jsonb;
  v_sync record;
begin
  perform private.assert_unit_calendar_access(check_availability.unit_id);

  v_error := private.stay_error(
    check_availability.unit_id, check_availability.check_in, check_availability.check_out
  );
  if v_error is not null then
    return pg_catalog.jsonb_build_object('error', v_error);
  end if;

  select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('start_date', r.start_date, 'end_date', r.end_date)
        order by r.start_date
      ),
      '[]'::jsonb
    )
    into v_overlapping
    from private.unit_busy_runs(
      check_availability.unit_id, check_availability.check_in, check_availability.check_out
    ) r;

  select s.synced_at, s.feed_count
    into v_sync
    from private.unit_calendar_sync(check_availability.unit_id) s;

  return pg_catalog.jsonb_build_object(
    'available', pg_catalog.jsonb_array_length(v_overlapping) = 0,
    'overlapping', v_overlapping,
    'calendar_synced_at', v_sync.synced_at,
    'feed_count', v_sync.feed_count,
    'calendar_degraded', private.unit_calendar_degraded(check_availability.unit_id)
  );
end;
$$;

comment on function public.check_availability(uuid, date, date) is
  'Whether a stay [check_in, check_out) is free: {available, overlapping [{start_date, end_date}] (unclipped merged busy runs whose end_date is the first free day), calendar_synced_at (oldest feed success, null while a feed never succeeded or without feeds), feed_count, calendar_degraded (any feed applied with unreadable events)}, or {error}: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead (dates in the property''s time zone). Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issues #95, #114, #155, D5, D7).';

revoke all on function public.check_availability(uuid, date, date)
  from public, anon, authenticated;
grant execute on function public.check_availability(uuid, date, date) to authenticated;

create function public.public_calendar_degraded(unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.unit_calendar_degraded(public_calendar_degraded.unit_id);
$$;

comment on function public.public_calendar_degraded(uuid) is
  'Whether any imported calendar of a unit applied with unreadable events, so its busy days are not confirmed. One boolean, nothing else. Anyone may call it (issue #155).';

revoke all on function public.public_calendar_degraded(uuid) from public, anon, authenticated;
grant execute on function public.public_calendar_degraded(uuid) to anon, authenticated;
