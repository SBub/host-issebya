-- Isolation of unit_busy_ranges, check_availability and quote_stay (issue #95, D5): the agent
-- token reads only its own conversation's unit, members only their tenant's units; a tenant token
-- without a conversation, a guest, a stranger and anon read nothing, and an unknown unit gets the
-- same 42501 as another tenant's unit (no existence leak).
begin;
select plan(36);
select tests.seed_two_tenants();

-- The agent token of conversation A (unit A) ------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select lives_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-00000000000a',
    '2030-01-01', '2030-02-01')$$,
  'agent A reads the busy ranges of its conversation''s unit'
);
select lives_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  'agent A checks the availability of its conversation''s unit'
);
select lives_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33, 2)$$,
  'agent A quotes its conversation''s unit'
);
select throws_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-00000000000b',
    '2030-01-01', '2030-02-01')$$,
  '42501', null,
  'agent A cannot read the busy ranges of unit B'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'agent A cannot check unit B'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'agent A cannot quote unit B'
);

-- Another unit of tenant A is not the conversation's unit either.
select tests.clear_authentication();
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A3', 2, 5000, 'EUR');
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-0000000000a3',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'agent A cannot quote another unit of its own tenant'
);

-- Tokens that do not match ------------------------------------------------------------------
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-00000000000a',
    '2030-01-01', '2030-02-01')$$,
  '42501', null,
  'the tenant token without a conversation cannot read busy ranges'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'the tenant token without a conversation cannot check availability'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'the tenant token without a conversation cannot quote'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'a token of tenant B naming conversation A cannot check unit A'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'agent B, whose conversation has no unit, cannot check unit B'
);

-- Members ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  'owner A checks unit A'
);
select lives_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-0000000000a3',
    current_date + 30, current_date + 33, 2)$$,
  'owner A quotes any unit of tenant A'
);
select throws_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-00000000000b',
    '2030-01-01', '2030-02-01')$$,
  '42501', null,
  'owner A cannot read the busy ranges of unit B'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'owner A cannot check unit B'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'owner A cannot quote unit B'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-0000000000ff',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'an unknown unit gets the same 42501 as another tenant''s unit'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-0000000000ff',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'an unknown unit gets 42501 from check_availability'
);
select throws_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-0000000000ff',
    '2030-01-01', '2030-02-01')$$,
  '42501', null,
  'an unknown unit gets 42501 from unit_busy_ranges'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-00000000000a',
    '2030-01-01', '2030-02-01')$$,
  'staff A reads the busy ranges of unit A'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'staff A cannot quote unit B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'owner B cannot quote unit A'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'owner B cannot check unit A'
);
select lives_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000b',
    current_date + 30, current_date + 33, 2)$$,
  'owner B quotes unit B'
);

-- Everyone else ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'a stranger cannot check unit A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'guest X cannot quote unit A, even with a conversation on it'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.unit_busy_ranges('00000000-0000-0000-0002-00000000000a',
    '2030-01-01', '2030-02-01')$$,
  '42501', null,
  'anon cannot read busy ranges'
);
select throws_ok(
  $$select public.check_availability('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33)$$,
  '42501', null,
  'anon cannot check availability'
);
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000a',
    current_date + 30, current_date + 33, 2)$$,
  '42501', null,
  'anon cannot quote'
);

-- Privileges ---------------------------------------------------------------------------------
select tests.clear_authentication();
select ok(
  not pg_catalog.has_function_privilege(
    'anon', 'public.check_availability(uuid, date, date)', 'execute'),
  'anon has no execute on check_availability'
);
select ok(
  not pg_catalog.has_function_privilege(
    'anon', 'public.quote_stay(uuid, date, date, integer)', 'execute'),
  'anon has no execute on quote_stay'
);
select ok(
  pg_catalog.has_function_privilege(
    'authenticated', 'public.quote_stay(uuid, date, date, integer)', 'execute'),
  'authenticated may execute quote_stay'
);
select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.unit_busy_ranges_raw(uuid, date, date)', 'execute'),
  'authenticated cannot call the unchecked private.unit_busy_ranges_raw'
);
select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.can_read_unit_calendar(uuid)', 'execute'),
  'authenticated cannot call private.can_read_unit_calendar'
);
select ok(
  pg_catalog.has_function_privilege(
    'anon', 'public.public_busy_days(uuid, date, date)', 'execute'),
  'anon may execute public_busy_days'
);

select * from finish();
rollback;
