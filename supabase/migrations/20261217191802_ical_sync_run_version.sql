-- iCal review follow-ups (issue #154):
-- 1. ical_feed.sync_run_id and sync_run_version: the Inngest run id of the latest per-feed sync run
--    and the sync_version it read, the fence its onFailure uses.
--    public.record_ical_sync_run(feed_id, run_id, sync_version) and
--    public.ical_sync_run_version(feed_id, run_id), service role only.
-- 2. blocked_date_unit_end_idx on blocked_date (property_unit_id, end_date).

-- 1. Run version ---------------------------------------------------------------------------------

-- No grant to authenticated: the column-level insert grant and the missing update privilege keep
-- members from writing them; the table-level select lets members read them (no secret).
alter table public.ical_feed
  add column sync_run_id text null,
  add column sync_run_version bigint null,
  add constraint ical_feed_sync_run_id_length
    check (sync_run_id is null or char_length(sync_run_id) between 1 and 200),
  add constraint ical_feed_sync_run_version_check
    check (sync_run_version is null or sync_run_version >= 0);

comment on column public.ical_feed.sync_run_id is
  'The Inngest run id of the latest per-feed sync run that loaded this feed. Written only by record_ical_sync_run (issue #154).';
comment on column public.ical_feed.sync_run_version is
  'The sync_version the run in sync_run_id read: the fence its onFailure uses to record the run failure (issue #154).';

create function public.record_ical_sync_run(feed_id uuid, run_id text, sync_version bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if record_ical_sync_run.run_id is null or record_ical_sync_run.run_id = '' then
    raise exception 'run_id is required' using errcode = '22023';
  end if;
  if record_ical_sync_run.sync_version is null or record_ical_sync_run.sync_version < 0 then
    raise exception 'sync_version must be a non-negative number' using errcode = '22023';
  end if;
  update public.ical_feed f
  set sync_run_id = record_ical_sync_run.run_id,
    sync_run_version = record_ical_sync_run.sync_version
  where f.id = record_ical_sync_run.feed_id;
  return found;
end;
$$;

comment on function public.record_ical_sync_run(uuid, text, bigint) is
  'Records the sync_version a per-feed sync run read under its Inngest run id, so its onFailure can fence the run failure with it. Never touches sync_version, next_sync_at or the health columns. false when the feed is gone. Service role only (issue #154, D7).';

revoke all on function public.record_ical_sync_run(uuid, text, bigint)
  from public, anon, authenticated;
grant execute on function public.record_ical_sync_run(uuid, text, bigint) to service_role;

create function public.ical_sync_run_version(feed_id uuid, run_id text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select f.sync_run_version
  from public.ical_feed f
  where f.id = ical_sync_run_version.feed_id
    and f.sync_run_id = ical_sync_run_version.run_id;
$$;

comment on function public.ical_sync_run_version(uuid, text) is
  'The sync_version the run run_id recorded on the feed; null when the feed is gone or a later run replaced the row. Read by onFailure of ical-feed-sync. Service role only (issue #154, D7).';

revoke all on function public.ical_sync_run_version(uuid, text)
  from public, anon, authenticated;
grant execute on function public.ical_sync_run_version(uuid, text) to service_role;

-- 2. blocked_date end index ----------------------------------------------------------------------

create index blocked_date_unit_end_idx on public.blocked_date (property_unit_id, end_date);

comment on index public.blocked_date_unit_end_idx is
  'Serves private.unit_busy_runs, which reads private.unit_busy_rows with an ''infinity'' upper bound so only end_date > p_from narrows (issue #154).';
