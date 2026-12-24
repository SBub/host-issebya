-- public.sync_blocked_dates (issue #94, D7): one fetch of one feed applied in one transaction.
-- Idempotent, deletes UIDs missing from the fetch, updates changed dates in place, never touches
-- another feed, resets the feed's health, rolls back entirely on a bad range, refuses an apply
-- whose expected_version is not the feed's sync_version (issue #110), keeps the rows of keep_uids
-- and warns the host (issue #117), and warns the host about events without a readable UID
-- (unreadable_events, issue #128). Service role only.
begin;
select plan(39);
select tests.seed_two_tenants();

update public.ical_feed
  set consecutive_failures = 4, consecutive_empty = 2, last_error = 'Old error'
  where id = '00000000-0000-0000-0009-00000000000a';

create temporary table feed_b_before on commit drop as
  select * from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000b';

-- First apply --------------------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-05-01","end":"2030-05-04"},
        {"uid":"uid-2","start":"2030-06-10","end":"2030-06-12"}]'::jsonb,
      '"etag-1"', 'hash-1', 0)$$,
  $$values ('applied'::text, 2, 1)$$,
  'the first apply inserts two rows and deletes the seeded uid-a missing from the fetch'
);
reset role;

select results_eq(
  $$select ical_uid, start_date, end_date from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a' order by ical_uid$$,
  $$values ('uid-1', '2030-05-01'::date, '2030-05-04'::date),
           ('uid-2', '2030-06-10'::date, '2030-06-12'::date)$$,
  'feed A holds exactly the fetched events'
);
select results_eq(
  $$select etag, content_hash, last_error, consecutive_failures, consecutive_empty,
      last_success_at = now(), last_synced_at = now(),
      next_sync_at = now() + interval '15 minutes'
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('"etag-1"', 'hash-1', null::text, 0, 0, true, true, true)$$,
  'the feed''s etag, hash and health are set, counters reset'
);

create temporary table snapshot on commit drop as
  select id, ical_uid, start_date, end_date, first_seen_at, updated_at
  from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000a';
-- Mark the rows old, so an unchanged re-sync that rewrote them would show.
update public.blocked_date set updated_at = '2001-01-01', first_seen_at = '2001-01-01'
  where ical_feed_id = '00000000-0000-0000-0009-00000000000a';
update snapshot set updated_at = '2001-01-01', first_seen_at = '2001-01-01';

-- The same input again -----------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-05-01","end":"2030-05-04"},
        {"uid":"uid-2","start":"2030-06-10","end":"2030-06-12"}]'::jsonb,
      '"etag-1"', 'hash-1', 1)$$,
  $$values ('applied'::text, 0, 0)$$,
  'the same input again upserts and deletes nothing'
);
reset role;
select results_eq(
  $$select id, ical_uid, start_date, end_date, first_seen_at, updated_at from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a' order by ical_uid$$,
  $$select id, ical_uid, start_date, end_date, first_seen_at, updated_at from snapshot
    order by ical_uid$$,
  'the rows are identical: same ids, dates, first_seen_at and updated_at'
);

-- Changed dates, a missing UID ---------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-05-02","end":"2030-05-05"}]'::jsonb, null, 'hash-2', 2)$$,
  $$values ('applied'::text, 1, 1)$$,
  'a changed event is updated and a missing one deleted'
);
reset role;
select results_eq(
  $$select b.id, b.start_date, b.end_date, b.first_seen_at, b.updated_at = now()
    from public.blocked_date b
    where b.ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  $$select s.id, '2030-05-02'::date, '2030-05-05'::date, s.first_seen_at, true
    from snapshot s where s.ical_uid = 'uid-1'$$,
  'uid-1 is updated in place (same id and first_seen_at, new dates, updated_at moves)'
);
select is(
  (select etag from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  null,
  'a fetch without ETag clears the stored one'
);

-- A bad range rolls back everything ----------------------------------------------------------
update public.ical_feed set consecutive_failures = 2, last_error = 'Kept'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-9","start":"2030-07-01","end":"2030-07-03"},
        {"uid":"uid-bad","start":"2030-07-05","end":"2030-07-05"}]'::jsonb, null, 'hash-3', 3)$$,
  '23514', null,
  'an event whose end is not after its start is refused'
);
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '{"uid":"x"}'::jsonb, null, 'hash-3', 3)$$,
  '22023', null,
  'events that are not a JSON array are refused'
);
reset role;
select results_eq(
  $$select ical_uid from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  array['uid-1'],
  'after the refused apply feed A still holds its previous rows only'
);
select results_eq(
  $$select consecutive_failures, last_error, content_hash from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (2, 'Kept'::text, 'hash-2'::text)$$,
  'after the refused apply the feed''s counters and hash are unchanged'
);

-- Duplicate UIDs, empty apply ----------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"dup","start":"2030-08-01","end":"2030-08-02"},
        {"uid":"dup","start":"2030-08-10","end":"2030-08-12"}]'::jsonb, null, 'hash-4', 3)$$,
  'duplicate UIDs inside one fetch do not raise'
);
reset role;
select results_eq(
  $$select ical_uid, start_date from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('dup', '2030-08-10'::date)$$,
  'the last of the duplicate UIDs wins'
);

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, 'hash-5', 4)$$,
  $$values ('applied'::text, 0, 1)$$,
  'an empty apply deletes every row of feed A'
);
reset role;
select is_empty(
  $$select id from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  'feed A has no blocked date after the empty apply'
);

-- The fence (issue #110): an apply based on an older read of the feed is refused -----------------
set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-new","start":"2030-09-01","end":"2030-09-03"}]'::jsonb,
      '"etag-new"', 'hash-new', 5)$$,
  $$values ('applied'::text, 1, 0)$$,
  'an apply with the current version is applied'
);
reset role;
select is(
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  6::bigint,
  'the apply moves sync_version from 5 to 6'
);

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, '"etag-old"', 'hash-old', 5)$$,
  $$values ('stale'::text, 0, 0)$$,
  'a second apply with the same starting version is refused as stale'
);
reset role;
select results_eq(
  $$select ical_uid from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  array['uid-new'],
  'the stale apply deleted nothing: feed A still holds uid-new'
);
select results_eq(
  $$select etag, content_hash, sync_version from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('"etag-new"'::text, 'hash-new'::text, 6::bigint)$$,
  'after the stale apply the feed keeps the etag, hash and version of the first apply'
);

-- keep_uids (issue #117): the rows of events that could not be read are kept -----------------
set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-10-01","end":"2030-10-04"},
        {"uid":"uid-2","start":"2030-10-10","end":"2030-10-12"}]'::jsonb,
      '"etag-7"', 'hash-7', 6)$$,
  $$values ('applied'::text, 2, 1)$$,
  'uid-1 and uid-2 are applied'
);
reset role;
update public.blocked_date set updated_at = '2001-01-01'
  where ical_feed_id = '00000000-0000-0000-0009-00000000000a';
update public.ical_feed set consecutive_failures = 2
  where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-2","start":"2030-10-11","end":"2030-10-13"}]'::jsonb,
      '"etag-8"', 'hash-8', 7, '{uid-1}')$$,
  $$values ('applied'::text, 1, 0)$$,
  'an apply with uid-1 in keep_uids updates uid-2 and deletes nothing'
);
reset role;
select results_eq(
  $$select ical_uid, start_date, end_date, updated_at = '2001-01-01'::timestamptz
    from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a' order by ical_uid$$,
  $$values ('uid-1', '2030-10-01'::date, '2030-10-04'::date, true),
           ('uid-2', '2030-10-11'::date, '2030-10-13'::date, false)$$,
  'uid-1 keeps its row untouched, uid-2 is updated'
);
select results_eq(
  $$select last_error, consecutive_failures, etag, content_hash, sync_version
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('Some events in this calendar could not be read; their previous dates are kept.'::text,
    0, null::text, null::text, 8::bigint)$$,
  'with kept UIDs the feed warns, is not a failure, stores no etag or hash and moves the version'
);

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-11-01","end":"2030-11-04"},
        {"uid":"uid-2","start":"2030-10-11","end":"2030-10-13"}]'::jsonb,
      null, 'hash-9', 8, '{uid-1}')$$,
  $$values ('applied'::text, 0, 0)$$,
  'a UID in keep_uids that is also in events is not upserted'
);
reset role;
select results_eq(
  $$select start_date, end_date from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a' and ical_uid = 'uid-1'$$,
  $$values ('2030-10-01'::date, '2030-10-04'::date)$$,
  'uid-1 keeps its previous dates'
);

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, 'hash-x', 8, '{uid-1}')$$,
  $$values ('stale'::text, 0, 0)$$,
  'a stale apply with keep_uids is refused'
);
reset role;
select results_eq(
  $$select f.sync_version, (select count(*)::int from public.blocked_date b
      where b.ical_feed_id = f.id)
    from public.ical_feed f where f.id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (9::bigint, 2)$$,
  'the stale apply with keep_uids wrote nothing'
);

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-2","start":"2030-10-11","end":"2030-10-13"}]'::jsonb,
      '"etag-10"', 'hash-10', 9)$$,
  $$values ('applied'::text, 0, 1)$$,
  'an apply without keep_uids deletes uid-1'
);
reset role;
select results_eq(
  $$select f.last_error, f.etag, f.content_hash, array(select b.ical_uid from public.blocked_date b
      where b.ical_feed_id = f.id)
    from public.ical_feed f where f.id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (null::text, '"etag-10"'::text, 'hash-10'::text, array['uid-2'])$$,
  'once the feed is readable the warning is cleared and the etag and hash are stored'
);

-- unreadable_events (issue #128): events without a readable UID cannot keep their rows ------
set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-3","start":"2030-12-01","end":"2030-12-03"}]'::jsonb,
      '"etag-11"', 'hash-11', 10, unreadable_events => 1)$$,
  $$values ('applied'::text, 1, 1)$$,
  'an apply with an unreadable event and no keep_uids deletes the old row missing from the fetch'
);
reset role;
select results_eq(
  $$select f.last_error, f.etag, f.content_hash, array(select b.ical_uid from public.blocked_date b
      where b.ical_feed_id = f.id)
    from public.ical_feed f where f.id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('Some events in this calendar could not be read.'::text, null::text, null::text,
    array['uid-3'])$$,
  'with unreadable events the feed warns and stores no etag or hash'
);

set local role service_role;
select results_eq(
  $$select status, upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-3","start":"2030-12-01","end":"2030-12-03"}]'::jsonb,
      '"etag-12"', 'hash-12', 11, unreadable_events => 0)$$,
  $$values ('applied'::text, 0, 0)$$,
  'an apply with unreadable_events 0 changes nothing'
);
reset role;
select results_eq(
  $$select f.last_error, f.etag, f.content_hash
    from public.ical_feed f where f.id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (null::text, '"etag-12"'::text, 'hash-12'::text)$$,
  'with unreadable_events 0 the health is clean and the etag and hash are stored'
);

select results_eq(
  $$select id, ical_uid, start_date, end_date, first_seen_at, updated_at from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000b'$$,
  $$select id, ical_uid, start_date, end_date, first_seen_at, updated_at from feed_b_before$$,
  'feed B''s rows are untouched throughout'
);

-- A removed feed, grants ---------------------------------------------------------------------
set local role service_role;
select is_empty(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-0000000000ff', '[]'::jsonb, null, null, 0)$$,
  'a removed feed returns no row'
);
reset role;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null, 0)$$,
  '42501', null,
  'owner A cannot execute sync_blocked_dates'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null, 0)$$,
  '42501', null,
  'anon cannot execute sync_blocked_dates'
);

select tests.clear_authentication();
select * from finish();
rollback;
