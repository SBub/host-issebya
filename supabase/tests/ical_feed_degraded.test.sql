-- A degraded iCal feed (issue #155, D6, D7): ical_feed.degraded_since is set by an apply with
-- unreadable events (first time kept), cleared by a fully readable apply, untouched by a stale apply
-- (the sync_version fence) and by the other health writes. A feed degraded for 24 hours queues the
-- failing-feed email once per feed and UTC day, from an apply or a failure. check_availability
-- reports calendar_degraded and public_calendar_degraded tells anyone, one boolean.
begin;
select plan(36);
select tests.seed_two_tenants();

-- The column ---------------------------------------------------------------------------------
select has_column('public', 'ical_feed', 'degraded_since', 'ical_feed has degraded_since');
select col_type_is('public', 'ical_feed', 'degraded_since', 'timestamp with time zone',
  'degraded_since is a timestamptz');
select col_is_null('public', 'ical_feed', 'degraded_since', 'degraded_since is nullable');
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  null,
  'a new feed is not degraded'
);

-- Set, kept, cleared -------------------------------------------------------------------------
set local role service_role;
select is(
  (select status from public.sync_blocked_dates(
    '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null,
    (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
    '{}', 1)),
  'applied',
  'an apply with an unreadable event is applied'
);
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now(),
  'an apply with an unreadable event sets degraded_since to now'
);

set local role service_role;
select is(
  (select status from public.sync_blocked_dates(
    '00000000-0000-0000-0009-00000000000b', '[]'::jsonb, null, null,
    (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b'),
    '{uid-b}', 0)),
  'applied',
  'an apply with a kept UID is applied'
);
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b'),
  now(),
  'an apply with a kept UID sets degraded_since to now'
);

update public.ical_feed set degraded_since = now() - interval '3 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  '{uid-a}', 0);
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now() - interval '3 hours',
  'a second degraded apply keeps the first time'
);

set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, '"etag"', 'hash',
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  '{}', 0);
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  null,
  'a fully readable apply clears degraded_since'
);

-- The fence ----------------------------------------------------------------------------------
create temporary table fence on commit drop as
  select sync_version as v from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a';
grant select on fence to service_role;

set local role service_role;
select is(
  (select status from public.sync_blocked_dates(
    '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null, (select v from fence),
    '{}', 1)),
  'applied',
  'the first apply of a version, degraded, is applied'
);
select is(
  (select status from public.sync_blocked_dates(
    '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, '"etag"', 'hash', (select v from fence),
    '{}', 0)),
  'stale',
  'a second, clean apply of the same version is stale'
);
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now(),
  'the stale clean apply leaves degraded_since as the first apply wrote it'
);

set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000b', '[]'::jsonb, null, null,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b'),
  '{}', 0);
select is(
  (select status from public.sync_blocked_dates(
    '00000000-0000-0000-0009-00000000000b', '[]'::jsonb, null, null,
    (select sync_version - 1 from public.ical_feed
      where id = '00000000-0000-0000-0009-00000000000b'),
    '{}', 1)),
  'stale',
  'a degraded apply of an old version on a clean feed is stale'
);
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b'),
  null,
  'the stale degraded apply leaves a clean feed clean'
);

-- The other health writes leave it -----------------------------------------------------------
update public.ical_feed set degraded_since = now() - interval '1 hour'
  where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select public.mark_ical_unchanged('00000000-0000-0000-0009-00000000000a',
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'));
select public.record_ical_empty_hold('00000000-0000-0000-0009-00000000000a',
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'));
select public.record_ical_fetch_failure('00000000-0000-0000-0009-00000000000a',
  'The calendar answered with HTTP 500.', 30,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'));
reset role;
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now() - interval '1 hour',
  'mark_ical_unchanged, record_ical_empty_hold and record_ical_fetch_failure leave degraded_since'
);

update public.property set timezone = 'Europe/Berlin'
  where id = '00000000-0000-0000-0001-00000000000a';
select is(
  (select degraded_since from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  now() - interval '1 hour',
  'a property timezone change leaves degraded_since'
);

-- The email from an apply --------------------------------------------------------------------
delete from public.outbox where kind = 'host_ical_feed_failing';
update public.ical_feed set degraded_since = now() - interval '25 hours'
  where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  '{}', 1);
reset role;
select results_eq(
  $$select tenant_id, payload, dedupe_key from public.outbox
    where kind = 'host_ical_feed_failing'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid,
    '{"ical_feed_id": "00000000-0000-0000-0009-00000000000a"}'::jsonb,
    'ical-failing-00000000-0000-0000-0009-00000000000a-'
      || to_char(now() at time zone 'UTC', 'YYYY-MM-DD'))$$,
  'a degraded apply on a feed degraded for 25 hours queues one failing-feed email'
);

set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  '{}', 1);
reset role;
select is(
  (select count(*)::int from public.outbox where kind = 'host_ical_feed_failing'),
  1,
  'a second degraded apply the same UTC day queues nothing new'
);

delete from public.outbox where kind = 'host_ical_feed_failing';
update public.ical_feed set degraded_since = now() - interval '2 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  '{}', 1);
reset role;
select is(
  (select count(*)::int from public.outbox where kind = 'host_ical_feed_failing'),
  0,
  'a feed degraded for 2 hours queues no email'
);

update public.ical_feed set degraded_since = now() - interval '25 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select public.sync_blocked_dates(
  '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, null, null,
  (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  '{}', 0);
reset role;
select is(
  (select count(*)::int from public.outbox where kind = 'host_ical_feed_failing'),
  0,
  'a clean apply on a feed that was degraded for 25 hours queues no email'
);

-- The email from a failure -------------------------------------------------------------------
update public.ical_feed
  set degraded_since = now() - interval '25 hours', last_success_at = now() - interval '1 hour'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(
  public.record_ical_fetch_failure('00000000-0000-0000-0009-00000000000a',
    'The calendar answered with HTTP 500.', 30,
    (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a')),
  true,
  'a failure on a feed degraded for 25 hours with a recent success queues the email'
);
reset role;

delete from public.outbox where kind = 'host_ical_feed_failing';
update public.ical_feed set degraded_since = null
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(
  public.record_ical_fetch_failure('00000000-0000-0000-0009-00000000000a',
    'The calendar answered with HTTP 500.', 30,
    (select sync_version from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a')),
  false,
  'the same failure on a feed that is not degraded queues no email'
);

-- The email context --------------------------------------------------------------------------
reset role;
update public.ical_feed set degraded_since = now() - interval '25 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(
  (select degraded_since
    from public.outbox_ical_feed_failing_email('00000000-0000-0000-0009-00000000000a')),
  now() - interval '25 hours',
  'outbox_ical_feed_failing_email returns degraded_since'
);
reset role;

-- check_availability -------------------------------------------------------------------------
update public.ical_feed set degraded_since = null
  where id = '00000000-0000-0000-0009-00000000000b';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 5, current_date + 6) -> 'calendar_degraded',
  'true'::jsonb,
  'check_availability reports calendar_degraded when a feed of the unit is degraded'
);
select tests.clear_authentication();

update public.ical_feed set degraded_since = null
  where id = '00000000-0000-0000-0009-00000000000a';
update public.ical_feed set degraded_since = now()
  where id = '00000000-0000-0000-0009-00000000000b';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 5, current_date + 6) -> 'calendar_degraded',
  'false'::jsonb,
  'another unit''s degraded feed does not count'
);
select tests.clear_authentication();

-- public_calendar_degraded -------------------------------------------------------------------
select tests.authenticate_as_anon();
select is(
  public.public_calendar_degraded('00000000-0000-0000-0002-00000000000b'),
  true,
  'anon sees that unit B has a degraded calendar'
);
select is(
  public.public_calendar_degraded('00000000-0000-0000-0002-00000000000a'),
  false,
  'anon sees that unit A has no degraded calendar'
);
select is(
  public.public_calendar_degraded('00000000-0000-0000-0002-0000000000ff'),
  false,
  'an unknown unit is not degraded'
);
select tests.clear_authentication();

select ok(
  has_function_privilege('anon', 'public.public_calendar_degraded(uuid)', 'execute'),
  'anon may call public_calendar_degraded'
);
select ok(
  has_function_privilege('authenticated', 'public.public_calendar_degraded(uuid)', 'execute'),
  'authenticated may call public_calendar_degraded'
);
select ok(
  not has_function_privilege('anon', 'private.unit_calendar_degraded(uuid)', 'execute'),
  'anon may not call private.unit_calendar_degraded'
);
select ok(
  not has_function_privilege('authenticated', 'private.unit_calendar_degraded(uuid)', 'execute'),
  'authenticated may not call private.unit_calendar_degraded'
);
select ok(
  not has_function_privilege('anon', 'public.check_availability(uuid, date, date)', 'execute'),
  'anon may not call check_availability'
);

-- Members cannot write it --------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url, degraded_since)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'https://example.com/degraded.ics', now())$$,
  '42501', null,
  'a member cannot set degraded_since on insert'
);
select throws_ok(
  $$update public.ical_feed set degraded_since = null
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  '42501', null,
  'a member cannot update degraded_since'
);
select tests.clear_authentication();

select * from finish();
rollback;
