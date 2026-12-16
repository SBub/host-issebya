-- M3.1 iCal import: link external calendars and sync busy dates (issue #94,
-- docs/design/multi-tenant.md D2 and D7).
--
-- 1. private.ical_sync_slot(ts): the single source of the slot text in the Inngest event id
--    ical-<feed_id>-<slot>, shared by the scheduler and Sync now.
-- 2. public.ical_feed: one external calendar of a unit (configuration plus sync health), UNIQUE
--    (property_unit_id, url).
-- 3. public.blocked_date: the busy ranges of the last applied sync, one row per external event,
--    UNIQUE (ical_feed_id, ical_uid). No summary or description is stored.
-- 4. RLS and privileges: members read, add and remove feeds of their tenant; blocked_date is read
--    only for members. Members can never write the sync columns. No agent token policy.
-- 5. public.request_ical_sync(feed_id): Sync now for members; returns the event slot.
-- 6. Service role functions for the sync job: claim_due_ical_feeds, sync_blocked_dates,
--    mark_ical_unchanged, record_ical_empty_hold, record_ical_fetch_failure.
-- 7. Outbox kind host_ical_feed_failing and its email context
--    public.outbox_ical_feed_failing_email(ical_feed_id).

-- 1. Slot --------------------------------------------------------------------------------------

create function private.ical_sync_slot(ts timestamptz)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.to_char(ts at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS');
$$;

comment on function private.ical_sync_slot(timestamptz) is
  'The slot of an iCal sync event id (ical-<feed_id>-<slot>): the UTC time to the microsecond. The scheduler and Sync now both take it from here, so the same due time gives the same event id and Inngest drops the duplicate (issue #94, D7).';

revoke all on function private.ical_sync_slot(timestamptz) from public;

-- 2. ical_feed ---------------------------------------------------------------------------------

create table public.ical_feed (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  property_unit_id uuid not null,
  source text not null check (source in ('airbnb', 'booking', 'vrbo', 'other')),
  url text not null,
  etag text null check (char_length(etag) <= 500),
  content_hash text null check (char_length(content_hash) <= 128),
  -- A random first sync within 15 minutes spreads new feeds over the scheduler's minutes.
  next_sync_at timestamptz not null default now() + random() * interval '15 minutes',
  last_synced_at timestamptz null,
  last_success_at timestamptz null,
  last_error text null check (char_length(last_error) <= 500),
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  consecutive_empty integer not null default 0 check (consecutive_empty >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- https only. The http localhost form exists only to link the development fixture route; the
  -- fetcher refuses it outside development and the dashboard accepts it only in development.
  constraint ical_feed_url_check check (
    char_length(url) <= 2000
    and (
      url ~ '^https://[^/@[:space:]]+'
      or url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]+)?/'
    )
  ),
  -- One link of the same calendar per unit; the web app matches this constraint name.
  constraint ical_feed_property_unit_id_url_key unique (property_unit_id, url),
  constraint ical_feed_tenant_id_id_key unique (tenant_id, id),
  -- Target of blocked_date_feed_fkey: a blocked date always belongs to its feed's unit.
  constraint ical_feed_tenant_id_property_unit_id_id_key unique (tenant_id, property_unit_id, id),
  constraint ical_feed_unit_fkey foreign key (tenant_id, property_unit_id)
    references public.property_unit (tenant_id, id) on delete cascade
);

-- The scheduler's due scan.
create index ical_feed_next_sync_at_idx on public.ical_feed (next_sync_at);
create index ical_feed_tenant_id_idx on public.ical_feed (tenant_id);

create trigger ical_feed_updated_at
  before update on public.ical_feed
  for each row execute procedure extensions.moddatetime (updated_at);

create trigger ical_feed_tenant_id_immutable
  before update of tenant_id on public.ical_feed
  for each row execute function private.prevent_tenant_id_change();

comment on table public.ical_feed is
  'An external calendar (Airbnb, Booking.com, VRBO, other) linked to a unit, with its sync health. UNIQUE (property_unit_id, url). Members read, add and remove; only the service role sync job writes the sync columns (issue #94, D7).';
comment on column public.ical_feed.url is
  'May contain a private token of the other platform: never log it in full, never return it to anyone but members of the tenant.';

-- 3. blocked_date ------------------------------------------------------------------------------

create table public.blocked_date (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  property_unit_id uuid not null,
  ical_feed_id uuid not null,
  ical_uid text not null check (char_length(ical_uid) between 1 and 1000),
  start_date date not null,
  -- Exclusive: the checkout day stays free.
  end_date date not null,
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint blocked_date_end_after_start check (end_date > start_date),
  -- One row per external event of a feed: a re-sync updates it in place, never duplicates it.
  constraint blocked_date_ical_feed_id_ical_uid_key unique (ical_feed_id, ical_uid),
  constraint blocked_date_feed_fkey foreign key (tenant_id, property_unit_id, ical_feed_id)
    references public.ical_feed (tenant_id, property_unit_id, id) on delete cascade,
  constraint blocked_date_unit_fkey foreign key (tenant_id, property_unit_id)
    references public.property_unit (tenant_id, id) on delete cascade
);

create index blocked_date_unit_start_idx on public.blocked_date (property_unit_id, start_date);
create index blocked_date_tenant_id_idx on public.blocked_date (tenant_id);

-- No moddatetime trigger: sync_blocked_dates sets updated_at only when the dates change, so an
-- unchanged re-sync leaves the row identical.
create trigger blocked_date_tenant_id_immutable
  before update of tenant_id on public.blocked_date
  for each row execute function private.prevent_tenant_id_change();

comment on table public.blocked_date is
  'Busy date ranges of a unit imported from one iCal feed, one row per external event (UNIQUE ical_feed_id, ical_uid), [start_date, end_date). Written only by sync_blocked_dates; members read (issue #94, D7).';

-- 4. RLS and privileges ------------------------------------------------------------------------

alter table public.ical_feed enable row level security;
alter table public.blocked_date enable row level security;

create policy ical_feed_select_member on public.ical_feed
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

create policy ical_feed_insert_member on public.ical_feed
  for insert to authenticated
  with check (tenant_id in (select private.member_tenant_ids()));

create policy ical_feed_delete_member on public.ical_feed
  for delete to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

-- No update policy and no update privilege: next_sync_at, etag, counters and last_error belong to
-- the sync job. Members insert only the four configuration columns.
revoke all on table public.ical_feed from anon, authenticated;
grant select, delete on table public.ical_feed to authenticated;
grant insert (tenant_id, property_unit_id, source, url) on public.ical_feed to authenticated;

create policy blocked_date_select_member on public.blocked_date
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.blocked_date from anon, authenticated;
grant select on table public.blocked_date to authenticated;

-- 5. request_ical_sync -------------------------------------------------------------------------
-- Security definer: members have no update privilege on ical_feed. Moves next_sync_at to the
-- current minute at the latest, so two presses in one minute return the same slot, and the
-- scheduler, when it claims the feed, sends the same event id.

create function public.request_ical_sync(feed_id uuid)
returns table (source text, slot text)
language sql
volatile
security definer
set search_path = ''
as $$
  update public.ical_feed f
    set next_sync_at = least(f.next_sync_at, pg_catalog.date_trunc('minute', now()))
    where f.id = request_ical_sync.feed_id
      and f.tenant_id in (select private.member_tenant_ids())
    returning f.source, private.ical_sync_slot(f.next_sync_at);
$$;

comment on function public.request_ical_sync(uuid) is
  'Sync now for a member: makes the feed due this minute and returns its source and event slot. No row when the feed is not of the caller''s tenants (issue #94, D7).';

revoke all on function public.request_ical_sync(uuid) from public, anon, authenticated;
grant execute on function public.request_ical_sync(uuid) to authenticated;

-- 6. Sync job functions (service role only) ----------------------------------------------------

-- The claim moves next_sync_at 15 minutes ahead as a lease: if the per-feed run never happens,
-- the feed is claimed again later with a new slot. The slot is that of the old next_sync_at.
create function public.claim_due_ical_feeds(batch_size integer default 500)
returns table (id uuid, source text, slot text)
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
    returning f.id, f.source, private.ical_sync_slot(due.next_sync_at);
$$;

comment on function public.claim_due_ical_feeds(integer) is
  'The iCal scheduler''s claim (FOR UPDATE SKIP LOCKED): up to batch_size (1 to 1000) due feeds with the slot of their old next_sync_at, each moved 15 minutes ahead. Service role only (issue #94, D7).';

revoke all on function public.claim_due_ical_feeds(integer) from public, anon, authenticated;
grant execute on function public.claim_due_ical_feeds(integer) to service_role;

-- One transaction scoped to one feed: upsert by UID (updated_at moves only when the dates change),
-- delete the UIDs missing from this fetch, reset the feed's health. A bad range raises 23514 and
-- rolls back everything, never a partial apply. No row when the feed is gone.
create function public.sync_blocked_dates(
  feed_id uuid,
  events jsonb,
  etag text,
  content_hash text
)
returns table (upserted integer, deleted integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_feed record;
  v_uids text[];
  v_upserted integer;
  v_deleted integer;
begin
  select f.id, f.tenant_id, f.property_unit_id
    into v_feed
    from public.ical_feed f
    where f.id = sync_blocked_dates.feed_id
    for update;
  if not found then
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
      and b.ical_uid <> all (v_uids);
  get diagnostics v_deleted = row_count;

  update public.ical_feed f
    set etag = sync_blocked_dates.etag,
      content_hash = sync_blocked_dates.content_hash,
      last_synced_at = now(),
      last_success_at = now(),
      last_error = null,
      consecutive_failures = 0,
      consecutive_empty = 0,
      next_sync_at = now() + interval '15 minutes'
    where f.id = v_feed.id;

  upserted := v_upserted;
  deleted := v_deleted;
  return next;
end;
$$;

comment on function public.sync_blocked_dates(uuid, jsonb, text, text) is
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset. Idempotent; never touches another feed. No row when the feed is gone. Service role only (issue #94, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text) to service_role;

-- 304 or the same content hash: a healthy feed, its blocked dates stay as they are.
create function public.mark_ical_unchanged(feed_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.ical_feed f
    set last_synced_at = now(),
      last_success_at = now(),
      last_error = null,
      consecutive_failures = 0,
      next_sync_at = now() + interval '15 minutes'
    where f.id = mark_ical_unchanged.feed_id;
$$;

comment on function public.mark_ical_unchanged(uuid) is
  'Records a successful fetch of unchanged content: clears the failure state, keeps blocked dates, etag, content_hash and consecutive_empty. Service role only (issue #94, D7).';

revoke all on function public.mark_ical_unchanged(uuid) from public, anon, authenticated;
grant execute on function public.mark_ical_unchanged(uuid) to service_role;

-- A suspicious empty fetch of a feed that has dates: keep them, count it. Not a failure.
create function public.record_ical_empty_hold(feed_id uuid)
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  update public.ical_feed f
    set consecutive_empty = f.consecutive_empty + 1,
      last_error = 'The calendar came back empty; keeping the previous dates.',
      last_synced_at = now(),
      next_sync_at = now() + interval '15 minutes'
    where f.id = record_ical_empty_hold.feed_id
    returning f.consecutive_empty;
$$;

comment on function public.record_ical_empty_hold(uuid) is
  'Holds back a suspicious empty fetch: blocked dates kept, consecutive_empty + 1 (returned), the host sees why in last_error. Null when the feed is gone. Service role only (issue #94, D7).';

revoke all on function public.record_ical_empty_hold(uuid) from public, anon, authenticated;
grant execute on function public.record_ical_empty_hold(uuid) to service_role;

-- A failed fetch or parse: blocked dates untouched, back off, and once the feed has had no success
-- for 24 hours queue one owner email per feed and UTC day, in the same transaction (D6).
create function public.record_ical_fetch_failure(
  feed_id uuid,
  error text,
  retry_in_minutes integer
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
    returning f.id, f.tenant_id, f.last_success_at, f.created_at
    into v_feed;
  if not found then
    return false;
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

comment on function public.record_ical_fetch_failure(uuid, text, integer) is
  'Records a failed fetch or parse: consecutive_failures + 1, last_error (plain words, never the URL), next try in retry_in_minutes (1 to 360). Queues host_ical_feed_failing once per feed and UTC day after 24 hours without success; returns true when it did. Service role only (issue #94, D7).';

revoke all on function public.record_ical_fetch_failure(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.record_ical_fetch_failure(uuid, text, integer) to service_role;

-- 7. Outbox kind and email context -------------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing'
    ));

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
  consecutive_failures integer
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
    f.consecutive_failures
  from public.ical_feed f
  join public.tenant t on t.id = f.tenant_id
  join public.property_unit pu on pu.tenant_id = f.tenant_id and pu.id = f.property_unit_id
  where f.id = outbox_ical_feed_failing_email.ical_feed_id;
$$;

comment on function public.outbox_ical_feed_failing_email(uuid) is
  'The failing calendar email of a feed: the tenant owners'' emails, tenant and unit, source, the feed host (never the URL), last error, failing since and the failure count. No row when the feed is gone. Service role only (issue #94, D7).';

revoke all on function public.outbox_ical_feed_failing_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_ical_feed_failing_email(uuid) to service_role;
