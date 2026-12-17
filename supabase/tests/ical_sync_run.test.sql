-- The iCal run version (issue #154): ical_feed.sync_run_id and sync_run_version, written by
-- record_ical_sync_run and read by ical_sync_run_version. Service role only; they never move
-- sync_version, next_sync_at or the health columns; a later run replaces the row.
begin;
select plan(24);
select tests.seed_two_tenants();

-- Schema -------------------------------------------------------------------------------------
select has_column('public', 'ical_feed', 'sync_run_id', 'ical_feed has sync_run_id');
select has_column('public', 'ical_feed', 'sync_run_version', 'ical_feed has sync_run_version');
select is(
  (select row(sync_run_id, sync_run_version)::text from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'),
  row(null::text, null::bigint)::text,
  'a new feed has no run recorded'
);
select has_function('public', 'record_ical_sync_run', array['uuid', 'text', 'bigint'],
  'record_ical_sync_run(uuid, text, bigint) exists');
select has_function('public', 'ical_sync_run_version', array['uuid', 'text'],
  'ical_sync_run_version(uuid, text) exists');
select is_definer('public', 'record_ical_sync_run', array['uuid', 'text', 'bigint'],
  'record_ical_sync_run is security definer');
select is_definer('public', 'ical_sync_run_version', array['uuid', 'text'],
  'ical_sync_run_version is security definer');

-- Write and read, as the service role ----------------------------------------------------------
update public.ical_feed set sync_version = 5, next_sync_at = '2100-01-01 00:00:00+00',
  last_error = 'The calendar answered with HTTP 500.', consecutive_failures = 2
  where id = '00000000-0000-0000-0009-00000000000a';

set local role service_role;
select is(
  public.record_ical_sync_run('00000000-0000-0000-0009-00000000000a', 'run-a', 5),
  true,
  'recording a run on feed A returns true'
);
reset role;
select is(
  (select row(sync_version, next_sync_at, last_error, consecutive_failures)::text
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  row(5::bigint, '2100-01-01 00:00:00+00'::timestamptz,
    'The calendar answered with HTTP 500.'::text, 2)::text,
  'recording a run leaves sync_version, next_sync_at and the health columns unchanged'
);

set local role service_role;
select is(
  public.ical_sync_run_version('00000000-0000-0000-0009-00000000000a', 'run-a'),
  5::bigint,
  'run-a reads back the version it recorded'
);
select is(
  public.ical_sync_run_version('00000000-0000-0000-0009-00000000000a', 'run-b'),
  null::bigint,
  'another run id has no recorded version'
);
select is(
  public.record_ical_sync_run('00000000-0000-0000-0009-00000000000a', 'run-b', 6),
  true,
  'a later run records its own version'
);
select is(
  public.ical_sync_run_version('00000000-0000-0000-0009-00000000000a', 'run-a'),
  null::bigint,
  'the earlier run no longer matches once a later run replaced it'
);
select is(
  public.ical_sync_run_version('00000000-0000-0000-0009-00000000000a', 'run-b'),
  6::bigint,
  'the later run reads back its version'
);
select is(
  public.record_ical_sync_run('00000000-0000-0000-0009-0000000000ff', 'run-a', 1),
  false,
  'an unknown feed records nothing'
);
select is(
  public.ical_sync_run_version('00000000-0000-0000-0009-0000000000ff', 'run-a'),
  null::bigint,
  'an unknown feed has no recorded version'
);
select throws_ok(
  $$select public.record_ical_sync_run('00000000-0000-0000-0009-00000000000a', '', 1)$$,
  '22023', null,
  'an empty run id is refused'
);
select throws_ok(
  $$select public.record_ical_sync_run('00000000-0000-0000-0009-00000000000a', 'run-c', -1)$$,
  '22023', null,
  'a negative version is refused'
);
reset role;

-- Grants -------------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.record_ical_sync_run('00000000-0000-0000-0009-00000000000a', 'x', 1)$$,
  '42501', null,
  'anon cannot record a run'
);
select throws_ok(
  $$select public.ical_sync_run_version('00000000-0000-0000-0009-00000000000a', 'x')$$,
  '42501', null,
  'anon cannot read a run version'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.record_ical_sync_run('00000000-0000-0000-0009-00000000000a', 'x', 1)$$,
  '42501', null,
  'owner A cannot record a run on its own feed'
);
select throws_ok(
  $$select public.ical_sync_run_version('00000000-0000-0000-0009-00000000000a', 'x')$$,
  '42501', null,
  'owner A cannot read a run version through the function'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url, sync_run_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'https://example.com/run.ics', 'x')$$,
  '42501', null,
  'a member cannot set sync_run_id on insert'
);
select throws_ok(
  $$update public.ical_feed set sync_run_id = 'x', sync_run_version = 0
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  '42501', null,
  'a member cannot update sync_run_id or sync_run_version'
);

select tests.clear_authentication();
select * from finish();
rollback;
