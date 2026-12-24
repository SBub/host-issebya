-- A property timezone change clears the etag and content_hash of its units' iCal feeds (issue
-- #110), so the next sync fetches without If-None-Match and re-parses with the new timezone. It
-- also moves sync_version, so a run in flight cannot apply its old-zone dates, and makes the feeds
-- due now (issue #117). A unit check_in_time change does the same for that unit's feeds. Only
-- those feeds; blocked dates are untouched.
begin;
select plan(11);
select tests.seed_two_tenants();

update public.ical_feed
  set etag = '"etag-a"', content_hash = 'hash-a', sync_version = 4,
    next_sync_at = now() + interval '6 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
update public.ical_feed set etag = '"etag-b"', content_hash = 'hash-b'
  where id = '00000000-0000-0000-0009-00000000000b';
create temporary table feed_b_before on commit drop as
  select etag, content_hash, sync_version, next_sync_at
  from public.ical_feed where id = '00000000-0000-0000-0009-00000000000b';

create temporary table blocked_a_before on commit drop as
  select * from public.blocked_date where ical_feed_id = '00000000-0000-0000-0009-00000000000a';

-- The same timezone again --------------------------------------------------------------------
update public.property set timezone = 'Europe/Lisbon'
  where id = '00000000-0000-0000-0001-00000000000a';
select results_eq(
  $$select etag, content_hash, sync_version, next_sync_at = now() + interval '6 hours'
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('"etag-a"'::text, 'hash-a'::text, 4::bigint, true)$$,
  'setting the same timezone keeps feed A''s etag, content_hash, version and next_sync_at'
);

-- Another timezone ---------------------------------------------------------------------------
update public.property set timezone = 'Europe/Berlin'
  where id = '00000000-0000-0000-0001-00000000000a';
select results_eq(
  $$select etag, content_hash, sync_version, next_sync_at = now()
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (null::text, null::text, 5::bigint, true)$$,
  'a timezone change clears feed A''s etag and content_hash, moves its version, makes it due now'
);
select results_eq(
  $$select etag, content_hash, sync_version, next_sync_at from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000b'$$,
  $$select * from feed_b_before$$,
  'feed B of tenant B is untouched'
);

-- The run in flight that read version 4 before the change -------------------------------------
set local role service_role;
select results_eq(
  $$select status from public.sync_blocked_dates(
      '00000000-0000-0000-0009-00000000000a', '[]'::jsonb, '"etag-old"', 'hash-old', 4)$$,
  $$values ('stale'::text)$$,
  'an apply based on the read before the timezone change is stale'
);
reset role;
select results_eq(
  $$select etag, content_hash, sync_version from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (null::text, null::text, 5::bigint)$$,
  'the stale apply stored no etag or content_hash'
);
select results_eq(
  $$select id, ical_uid, start_date, end_date, first_seen_at, updated_at from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a' order by id$$,
  $$select id, ical_uid, start_date, end_date, first_seen_at, updated_at from blocked_a_before
    order by id$$,
  'feed A''s blocked dates are untouched'
);

-- check_in_time of unit A -------------------------------------------------------------------
update public.ical_feed
  set etag = '"etag-a2"', content_hash = 'hash-a2', next_sync_at = now() + interval '6 hours'
  where id = '00000000-0000-0000-0009-00000000000a';
update public.property_unit set check_in_time = '16:00'
  where id = '00000000-0000-0000-0002-00000000000a';
select results_eq(
  $$select etag, content_hash, sync_version, next_sync_at = now()
    from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values (null::text, null::text, 6::bigint, true)$$,
  'a check_in_time change clears feed A''s etag and content_hash, moves its version, makes it due'
);

update public.ical_feed set etag = '"etag-a3"', content_hash = 'hash-a3'
  where id = '00000000-0000-0000-0009-00000000000a';
update public.property_unit set check_in_time = '16:00'
  where id = '00000000-0000-0000-0002-00000000000a';
select results_eq(
  $$select etag, content_hash, sync_version from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'$$,
  $$values ('"etag-a3"'::text, 'hash-a3'::text, 6::bigint)$$,
  'setting the same check_in_time changes nothing'
);
select results_eq(
  $$select etag, content_hash, sync_version, next_sync_at from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000b'$$,
  $$select * from feed_b_before$$,
  'feed B is untouched by unit A''s check_in_time change'
);
select is(
  has_function_privilege('authenticated', 'private.reset_unit_ical_feed_cache()', 'execute')
    or has_function_privilege('anon', 'private.reset_unit_ical_feed_cache()', 'execute'),
  false,
  'the check_in_time trigger function is not executable by authenticated or anon'
);

select is(
  has_function_privilege('authenticated', 'private.reset_ical_feed_cache()', 'execute')
    or has_function_privilege('anon', 'private.reset_ical_feed_cache()', 'execute'),
  false,
  'the trigger function is not executable by authenticated or anon'
);

select * from finish();
rollback;
