-- The iCal sync job's service role functions (issue #94, D7): claim_due_ical_feeds,
-- record_ical_fetch_failure (backoff and the daily failing-feed email), record_ical_empty_hold,
-- mark_ical_unchanged and outbox_ical_feed_failing_email. The three health writes are fenced by
-- sync_version (issue #117). None is open to members or anon.
begin;
select plan(35);
select tests.seed_two_tenants();

-- claim_due_ical_feeds -----------------------------------------------------------------------
update public.ical_feed set next_sync_at = '2020-01-01 10:00:00+00'
  where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select results_eq(
  $$select id, source, slot, sync_version from public.claim_due_ical_feeds(500)$$,
  $$values ('00000000-0000-0000-0009-00000000000a'::uuid, 'airbnb'::text,
    '20200101T100000000000'::text, 0::bigint)$$,
  'the due feed A is claimed once, with the slot of its old next_sync_at and its sync_version'
);
select is_empty(
  $$select * from public.claim_due_ical_feeds(500)$$,
  'a second claim returns nothing'
);
reset role;
select is(
  (select next_sync_at from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now() + interval '15 minutes',
  'the claim moves next_sync_at 15 minutes ahead (the lease)'
);
select is(
  (select next_sync_at from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b'),
  '2100-01-01 00:00:00+00'::timestamptz,
  'feed B, not due, was never claimed'
);

update public.ical_feed set next_sync_at = now() - interval '1 minute';
set local role service_role;
select is(
  (select count(*)::int from public.claim_due_ical_feeds(1)),
  1,
  'batch_size is respected'
);
select is(
  (select count(*)::int from public.claim_due_ical_feeds(1)),
  1,
  'the next claim takes the other due feed'
);
reset role;

-- The 5 minute grace (issue #338): the lease is as long as the scheduler's period, so without it a
-- feed misses every second tick.
update public.ical_feed set next_sync_at = now() + interval '4 minutes'
  where id = '00000000-0000-0000-0009-00000000000a';
update public.ical_feed set next_sync_at = now() + interval '6 minutes'
  where id = '00000000-0000-0000-0009-00000000000b';
select results_eq(
  $$select id, slot from public.claim_due_ical_feeds(500)$$,
  $$values ('00000000-0000-0000-0009-00000000000a'::uuid,
    private.ical_sync_slot(now() + interval '4 minutes'))$$,
  'a feed due in 4 minutes is claimed with the slot of its own next_sync_at, one due in 6 is not'
);
select is(
  (select next_sync_at from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now() + interval '15 minutes',
  'an early claim leases for 15 minutes from now'
);

-- record_ical_fetch_failure ------------------------------------------------------------------
update public.ical_feed set last_success_at = now() - interval '1 hour',
  consecutive_failures = 0, last_error = null
  where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select is(
  public.record_ical_fetch_failure(
    '00000000-0000-0000-0009-00000000000a', 'The calendar answered with HTTP 500.', 30, 0),
  false,
  'a failure with a recent success queues no email'
);
reset role;
select results_eq(
  $$select consecutive_failures, last_error, next_sync_at = now() + interval '30 minutes',
      last_synced_at = now()
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (1, 'The calendar answered with HTTP 500.'::text, true, true)$$,
  'the failure counts, keeps the plain sentence and backs off'
);
select is_empty(
  $$select id from public.outbox where kind = 'host_ical_feed_failing'$$,
  'no failing-feed outbox row while the last success is recent'
);
select results_eq(
  $$select ical_uid from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  array['uid-a'],
  'a failure keeps the blocked dates'
);

update public.ical_feed set last_success_at = now() - interval '25 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(
  public.record_ical_fetch_failure(
    '00000000-0000-0000-0009-00000000000a', 'The calendar could not be reached.', 9999, 0),
  true,
  'a failure 25 hours after the last success queues the email'
);
select is(
  public.record_ical_fetch_failure(
    '00000000-0000-0000-0009-00000000000a', 'The calendar could not be reached.', 0, 0),
  false,
  'a second failure the same day queues nothing more'
);
reset role;
select results_eq(
  $$select dedupe_key, payload, tenant_id from public.outbox where kind = 'host_ical_feed_failing'$$,
  $$values (
    'ical-failing-00000000-0000-0000-0009-00000000000a-'
      || to_char(now() at time zone 'UTC', 'YYYY-MM-DD'),
    '{"ical_feed_id": "00000000-0000-0000-0009-00000000000a"}'::jsonb,
    '00000000-0000-0000-0000-00000000000a'::uuid
  )$$,
  'one host_ical_feed_failing row with the daily dedupe key and the feed id only'
);
select results_eq(
  $$select consecutive_failures, next_sync_at = now() + interval '1 minute'
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (3, true)$$,
  'retry_in_minutes is clamped to at least 1 minute (and at most 6 hours)'
);

update public.ical_feed set created_at = now() - interval '25 hours', last_success_at = null
  where id = '00000000-0000-0000-0009-00000000000b';
set local role service_role;
select is(
  public.record_ical_fetch_failure(
    '00000000-0000-0000-0009-00000000000b', 'The calendar file could not be read.', 15, 0),
  true,
  'a never synced feed created 25 hours ago queues the email'
);
select is(
  public.record_ical_fetch_failure(
    '00000000-0000-0000-0009-0000000000ff', 'Gone', 15, 0),
  null,
  'a removed feed records nothing and returns null'
);
reset role;

-- record_ical_empty_hold ---------------------------------------------------------------------
set local role service_role;
select is(
  public.record_ical_empty_hold('00000000-0000-0000-0009-00000000000a', 0),
  1,
  'an empty hold returns the new consecutive_empty'
);
reset role;
select results_eq(
  $$select consecutive_empty, last_error, consecutive_failures from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (1, 'The calendar came back empty; keeping the previous dates.'::text, 3)$$,
  'the hold sets the exact sentence and is not a failure'
);
select results_eq(
  $$select ical_uid from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  array['uid-a'],
  'the hold keeps the blocked dates'
);

-- mark_ical_unchanged ------------------------------------------------------------------------
update public.ical_feed set etag = '"e"', content_hash = 'h', last_synced_at = null
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(
  public.mark_ical_unchanged('00000000-0000-0000-0009-00000000000a', 0),
  true,
  'mark_ical_unchanged with the current version writes and returns true'
);
reset role;
select results_eq(
  $$select last_synced_at = now(), last_success_at = now(), last_error, consecutive_failures,
      etag, content_hash, consecutive_empty
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (true, true, null::text, 0, '"e"'::text, 'h'::text, 0)$$,
  'unchanged clears the failure state and the empty counter, keeps etag and hash'
);
select results_eq(
  $$select ical_uid from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  array['uid-a'],
  'unchanged keeps the blocked dates'
);

-- The fence (issue #117): a run that read an older sync_version writes nothing ----------------
delete from public.outbox where kind = 'host_ical_feed_failing';
update public.ical_feed
  set consecutive_failures = 2, consecutive_empty = 1, last_error = 'Old error',
    next_sync_at = '2100-01-01 00:00:00+00', last_synced_at = '2001-01-01 00:00:00+00',
    last_success_at = now() - interval '25 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
create temporary table feed_a_before on commit drop as
  select consecutive_failures, consecutive_empty, last_error, next_sync_at, last_synced_at,
    last_success_at, etag, content_hash, sync_version
  from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select is(
  public.record_ical_fetch_failure(
    '00000000-0000-0000-0009-00000000000a', 'The calendar could not be reached.', 15, 99),
  null,
  'a failure with a moved version records nothing and returns null'
);
select is(
  public.record_ical_empty_hold('00000000-0000-0000-0009-00000000000a', 99),
  null,
  'an empty hold with a moved version returns null'
);
select is(
  public.mark_ical_unchanged('00000000-0000-0000-0009-00000000000a', 99),
  false,
  'mark_ical_unchanged with a moved version writes nothing and returns false'
);
reset role;
select results_eq(
  $$select consecutive_failures, consecutive_empty, last_error, next_sync_at, last_synced_at,
      last_success_at, etag, content_hash, sync_version
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$select * from feed_a_before$$,
  'the three fenced calls left feed A''s health untouched'
);
select is_empty(
  $$select id from public.outbox where kind = 'host_ical_feed_failing'$$,
  'the fenced failure queued no email, even 25 hours after the last success'
);

-- outbox_ical_feed_failing_email -------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select recipients, tenant_name, unit_id, unit_name, source, feed_host
    from public.outbox_ical_feed_failing_email('00000000-0000-0000-0009-00000000000a')$$,
  $$values (array['owner-a@test.local']::text[], 'Tenant A'::text,
    '00000000-0000-0000-0002-00000000000a'::uuid, 'Unit A'::text, 'airbnb'::text,
    'www.airbnb.com'::text)$$,
  'the email goes to owner A only and names the feed host'
);
select is_empty(
  $$select * from public.outbox_ical_feed_failing_email('00000000-0000-0000-0009-00000000000a') e
    where e::text like '%secret-a%' or e::text like '%/calendar/%'$$,
  'no column of the email context contains the feed URL path or token'
);
select is_empty(
  $$select * from public.outbox_ical_feed_failing_email('00000000-0000-0000-0009-0000000000ff')$$,
  'a removed feed has no email context'
);
reset role;

-- Grants -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.claim_due_ical_feeds(1)$$,
  '42501', null,
  'owner A cannot claim feeds'
);
select throws_ok(
  $$select public.record_ical_fetch_failure('00000000-0000-0000-0009-00000000000a', 'x', 15, 0)$$,
  '42501', null,
  'owner A cannot record a failure'
);
select is(
  (
    select count(*)::int
    from unnest(array[
      'public.claim_due_ical_feeds(integer)',
      'public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)',
      'public.mark_ical_unchanged(uuid, bigint)',
      'public.record_ical_empty_hold(uuid, bigint)',
      'public.record_ical_fetch_failure(uuid, text, integer, bigint)',
      'public.outbox_ical_feed_failing_email(uuid)'
    ]) as f(signature)
    where has_function_privilege('authenticated', f.signature, 'execute')
      or has_function_privilege('anon', f.signature, 'execute')
  ),
  0,
  'none of the sync job functions is executable by authenticated or anon'
);

select tests.clear_authentication();
select * from finish();
rollback;
