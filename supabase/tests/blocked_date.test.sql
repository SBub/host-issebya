-- Tenant isolation for public.blocked_date (issue #94, D7): members read their tenant's blocked
-- dates and never write them (only sync_blocked_dates does); UNIQUE (ical_feed_id, ical_uid);
-- end after start; a blocked date always belongs to its feed's unit; deleting a unit cascades.
begin;
select plan(16);
select tests.seed_two_tenants();

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.blocked_date$$,
  array['00000000-0000-0000-000a-00000000000a'::uuid],
  'owner A sees only blocked date A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.blocked_date$$,
  array['00000000-0000-0000-000a-00000000000a'::uuid],
  'staff A sees only blocked date A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select id from public.blocked_date$$,
  array['00000000-0000-0000-000a-00000000000b'::uuid],
  'owner B sees only blocked date B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.blocked_date$$, 'a stranger sees no blocked date');

select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.blocked_date$$,
  '42501', null,
  'anon has no privilege on blocked_date'
);

-- Members cannot write -----------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.blocked_date
      (tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0009-00000000000a', 'owner-made', '2030-02-01', '2030-02-02')$$,
  '42501', null,
  'owner A cannot insert a blocked date'
);
select throws_ok(
  $$update public.blocked_date set end_date = '2030-01-20'
    where id = '00000000-0000-0000-000a-00000000000a'$$,
  '42501', null,
  'owner A cannot update a blocked date'
);
select throws_ok(
  $$delete from public.blocked_date where id = '00000000-0000-0000-000a-00000000000a'$$,
  '42501', null,
  'owner A cannot delete a blocked date'
);

-- Constraints, as postgres -------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$insert into public.blocked_date
      (tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0009-00000000000a', 'uid-a', '2030-03-01', '2030-03-02')$$,
  '23505', null,
  'a UID appears once per feed'
);
select throws_ok(
  $$insert into public.blocked_date
      (tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0009-00000000000a', 'zero-nights', '2030-03-01', '2030-03-01')$$,
  '23514', null,
  'end_date must be after start_date'
);

insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000aa', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 100, 'EUR');

select throws_ok(
  $$insert into public.blocked_date
      (tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000aa',
      '00000000-0000-0000-0009-00000000000a', 'other-unit', '2030-03-01', '2030-03-02')$$,
  '23503', null,
  'a blocked date cannot sit on another unit than its feed''s'
);
select throws_ok(
  $$insert into public.blocked_date
      (tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000b',
      '00000000-0000-0000-0009-00000000000b', 'crossed', '2030-03-01', '2030-03-02')$$,
  '23503', null,
  'a blocked date of tenant A cannot point at a feed of tenant B'
);
select throws_ok(
  $$update public.blocked_date set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-000a-00000000000a'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of a blocked date cannot change'
);

-- Cascade ------------------------------------------------------------------------------------
delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a';
select is_empty(
  $$select id from public.ical_feed where property_unit_id = '00000000-0000-0000-0002-00000000000a'
    union all
    select id from public.blocked_date
    where property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  'deleting unit A deletes its feeds and blocked dates'
);
select isnt_empty(
  $$select id from public.blocked_date where id = '00000000-0000-0000-000a-00000000000b'$$,
  'blocked date B stays'
);

select has_index(
  'public', 'blocked_date', 'blocked_date_unit_end_idx', array['property_unit_id', 'end_date'],
  'blocked_date_unit_end_idx serves the end_date > from filter of unit_busy_runs'
);

select * from finish();
rollback;
