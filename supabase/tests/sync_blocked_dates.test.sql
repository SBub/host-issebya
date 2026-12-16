-- public.sync_blocked_dates (issue #94, D7): one fetch of one feed applied in one transaction.
-- Idempotent, deletes UIDs missing from the fetch, updates changed dates in place, never touches
-- another feed, resets the feed's health, rolls back entirely on a bad range. Service role only.
begin;
select plan(20);
select tests.seed_two_tenants();

update public.ical_feed
  set consecutive_failures = 4, consecutive_empty = 2, last_error = 'Old error'
  where id = '00000000-0000-0000-0009-00000000000a';

create temporary table feed_b_before on commit drop as
  select * from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000b';

-- First apply --------------------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-05-01","end":"2030-05-04"},
        {"uid":"uid-2","start":"2030-06-10","end":"2030-06-12"}]'::jsonb,
      '"etag-1"', 'hash-1')$$,
  $$values (2, 1)$$,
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
  $$select upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-05-01","end":"2030-05-04"},
        {"uid":"uid-2","start":"2030-06-10","end":"2030-06-12"}]'::jsonb,
      '"etag-1"', 'hash-1')$$,
  $$values (0, 0)$$,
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
  $$select upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a',
      '[{"uid":"uid-1","start":"2030-05-02","end":"2030-05-05"}]'::jsonb, null, 'hash-2')$$,
  $$values (1, 1)$$,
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
        {"uid":"uid-bad","start":"2030-07-05","end":"2030-07-05"}]'::jsonb, null, 'hash-3')$$,
  '23514', null,
  'an event whose end is not after its start is refused'
);
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '{"uid":"x"}'::jsonb, null, 'hash-3')$$,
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
        {"uid":"dup","start":"2030-08-10","end":"2030-08-12"}]'::jsonb, null, 'hash-4')$$,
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
  $$select upserted, deleted from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, 'hash-5')$$,
  $$values (0, 1)$$,
  'an empty apply deletes every row of feed A'
);
reset role;
select is_empty(
  $$select id from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  'feed A has no blocked date after the empty apply'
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
      '00000000-0000-0000-0009-0000000000ff', '[]'::jsonb, null, null)$$,
  'a removed feed returns no row'
);
reset role;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null)$$,
  '42501', null,
  'owner A cannot execute sync_blocked_dates'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null)$$,
  '42501', null,
  'anon cannot execute sync_blocked_dates'
);

select tests.clear_authentication();
select * from finish();
rollback;
