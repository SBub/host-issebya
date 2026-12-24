-- Tenant isolation for public.ical_feed (issue #94, D7): members (owners and staff) read, add and
-- remove their tenant's feeds; nobody but the sync job writes the sync columns; UNIQUE
-- (property_unit_id, url); https only; Sync now (request_ical_sync) is member scoped and returns
-- the same slot twice in one minute.
begin;
select plan(32);
select tests.seed_two_tenants();

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.ical_feed$$,
  array['00000000-0000-0000-0009-00000000000a'::uuid],
  'owner A sees only feed A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.ical_feed$$,
  array['00000000-0000-0000-0009-00000000000a'::uuid],
  'staff A sees only feed A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select id from public.ical_feed$$,
  array['00000000-0000-0000-0009-00000000000b'::uuid],
  'owner B sees only feed B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.ical_feed$$, 'a stranger sees no feed');

select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.ical_feed$$,
  '42501', null,
  'anon has no privilege on ical_feed'
);

-- Inserts ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'vrbo', 'https://www.vrbo.com/icalendar/staff.ics')$$,
  'staff A adds a feed to unit A'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0002-00000000000b',
      'vrbo', 'https://www.vrbo.com/icalendar/sneaky.ics')$$,
  '42501', null,
  'staff A cannot add a feed to tenant B'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000b',
      'vrbo', 'https://www.vrbo.com/icalendar/crossed.ics')$$,
  '23503', null,
  'staff A cannot add a feed of tenant A on unit B (composite foreign key)'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'https://www.airbnb.com/calendar/ical/a.ics?s=secret-a')$$,
  '23505', 'duplicate key value violates unique constraint "ical_feed_property_unit_id_url_key"',
  'the same URL twice on one unit is refused by ical_feed_property_unit_id_url_key'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url, next_sync_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'https://example.com/a.ics', now())$$,
  '42501', null,
  'a member cannot set next_sync_at on insert'
);

-- Updates ------------------------------------------------------------------------------------
select throws_ok(
  $$update public.ical_feed set next_sync_at = now()
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  '42501', null,
  'a member cannot update next_sync_at'
);
select throws_ok(
  $$update public.ical_feed set last_error = null
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  '42501', null,
  'a member cannot update last_error'
);
select throws_ok(
  $$update public.ical_feed set url = 'https://example.com/x.ics'
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  '42501', null,
  'a member cannot update url'
);

-- Constraints, as postgres -------------------------------------------------------------------
select tests.clear_authentication();
select lives_ok(
  $$insert into public.property_unit (
      id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
    ) values ('00000000-0000-0000-0002-0000000000aa', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 100, 'EUR');
    insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000aa',
      'airbnb', 'https://www.airbnb.com/calendar/ical/a.ics?s=secret-a')$$,
  'the same URL on another unit is allowed'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'ftp://example.com/a.ics')$$,
  '23514', null,
  'an ftp URL is refused'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'http://example.com/a.ics')$$,
  '23514', null,
  'an http URL of a public host is refused'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'other', 'https://example.com/' || repeat('a', 1981))$$,
  '23514', null,
  'a 2001 character URL is refused'
);
select throws_ok(
  $$insert into public.ical_feed (tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'expedia', 'https://example.com/source.ics')$$,
  '23514', null,
  'an unknown source is refused'
);
select lives_ok(
  $$insert into public.ical_feed (id, tenant_id, property_unit_id, source, url)
    values ('00000000-0000-0000-0009-0000000000ac', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'other', 'http://localhost:3011/dev/ical/a.ics')$$,
  'the development fixture URL on localhost is accepted'
);
select ok(
  (select next_sync_at between now() and now() + interval '15 minutes'
    from public.ical_feed where id = '00000000-0000-0000-0009-0000000000ac'),
  'a new feed is first due within 15 minutes'
);
select throws_ok(
  $$update public.ical_feed set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of a feed cannot change'
);

-- request_ical_sync --------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
create temporary table first_sync on commit drop as
  select * from public.request_ical_sync('00000000-0000-0000-0009-00000000000a');
grant select on first_sync to authenticated;
select results_eq(
  $$select source, sync_version from first_sync$$,
  $$values ('airbnb'::text, 0::bigint)$$,
  'staff A asks for a sync of feed A and gets one row with its source and sync_version'
);
select results_eq(
  $$select slot from public.request_ical_sync('00000000-0000-0000-0009-00000000000a')$$,
  $$select slot from first_sync$$,
  'a second press in the same minute returns the same slot'
);
select is(
  (select slot from first_sync),
  to_char(date_trunc('minute', now()) at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'),
  'the slot is the current minute in UTC'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select * from public.request_ical_sync('00000000-0000-0000-0009-00000000000a')$$,
  'owner B asking for a sync of feed A gets no row'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.request_ical_sync('00000000-0000-0000-0009-00000000000a')$$,
  '42501', null,
  'anon cannot execute request_ical_sync'
);

select tests.clear_authentication();
select ok(
  (select next_sync_at <= now() from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'),
  'feed A is due after Sync now'
);
select is(
  (select next_sync_at from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b'),
  '2100-01-01 00:00:00+00'::timestamptz,
  'feed B is unchanged by owner B''s and owner A''s requests'
);

-- Deletes ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is_empty(
  $$delete from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b' returning id$$,
  'owner A deleting feed B removes no row'
);
select results_eq(
  $$delete from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a' returning id$$,
  array['00000000-0000-0000-0009-00000000000a'::uuid],
  'owner A deletes feed A'
);

select tests.clear_authentication();
select is_empty(
  $$select id from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000a'$$,
  'the blocked dates of feed A are gone with it'
);
select isnt_empty(
  $$select id from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000b'$$,
  'the blocked dates of feed B stay'
);

select * from finish();
rollback;
