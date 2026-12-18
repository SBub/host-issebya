-- public.conversation_guest_stays() (issue #215, D5): the agent token of a conversation reads only
-- the confirmed stays of that conversation's guest on that conversation's unit; holds, cancelled
-- and expired bookings, other guests, other units and other tenants are never returned. Members,
-- guests, anon and a tenant token without a conversation get 42501.
begin;
select plan(10);
select tests.seed_two_tenants();

create function tests.guest_stay_row(
  p_unit uuid,
  p_guest uuid,
  p_start date,
  p_end date,
  p_status text
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'id', gen_random_uuid(),
    'tenant_id', pu.tenant_id,
    'property_unit_id', p_unit,
    'guest_id', p_guest,
    'start_date', p_start,
    'end_date', p_end,
    'guests_count', 2,
    'status', p_status,
    'hold_expires_at', case when p_status = 'hold' then now() + interval '30 minutes' end,
    'nightly', (select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('date', d::date, 'price_cents', 10000, 'period', null)
        order by d)
      from pg_catalog.generate_series(p_start, p_end - 1, interval '1 day') d),
    'total_cents', 10000 * (p_end - p_start),
    'platform_fee_cents', 0,
    'currency', 'EUR',
    'client_request_id', gen_random_uuid(),
    'created_at', now(),
    'updated_at', now(),
    'transfer_status', 'none',
    'transfer_failures', 0
  )
  from public.property_unit pu
  where pu.id = p_unit;
$$;

create function tests.insert_guest_stay(p_row jsonb)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.booking
    select * from pg_catalog.jsonb_populate_record(null::public.booking, p_row);
$$;

-- Unit A3: another unit of tenant A. Conversation B gets unit B, so agent B has a stay to read.
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A3', 2, 5000, 'EUR');
update public.conversation set property_unit_id = '00000000-0000-0000-0002-00000000000b'
  where id = '00000000-0000-0000-0004-00000000000b';

-- Guest X (conversation A, unit A): confirmed, hold, cancelled and expired on unit A, confirmed
-- on unit A3. Guest Y: confirmed on unit A and on unit B (conversation B).
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d1', '2030-03-10', '2030-03-13', 'confirmed'));
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d1', '2030-04-01', '2030-04-03', 'hold'));
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d1', '2030-05-01', '2030-05-04', 'cancelled'));
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d1', '2030-05-10', '2030-05-12', 'expired'));
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-0000000000a3',
  '00000000-0000-0000-0003-0000000000d1', '2030-07-01', '2030-07-03', 'confirmed'));
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d2', '2030-06-01', '2030-06-04', 'confirmed'));
select tests.insert_guest_stay(tests.guest_stay_row('00000000-0000-0000-0002-00000000000b',
  '00000000-0000-0000-0003-0000000000d2', '2030-08-01', '2030-08-05', 'confirmed'));

select has_function('public', 'conversation_guest_stays', array[]::text[]);
select ok(
  not pg_catalog.has_function_privilege('anon', 'public.conversation_guest_stays()', 'execute'),
  'anon has no execute privilege'
);

-- Agent tokens -------------------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select check_in, check_out from public.conversation_guest_stays()$$,
  $$values ('2030-03-10'::date, '2030-03-13'::date)$$,
  'agent A reads only the confirmed stay of its guest on its unit'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select results_eq(
  $$select check_in, check_out from public.conversation_guest_stays()$$,
  $$values ('2030-08-01'::date, '2030-08-05'::date)$$,
  'agent B reads only its own guest''s stay, never tenant A''s rows'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000a'
);
select is_empty(
  $$select * from public.conversation_guest_stays()$$,
  'a token of tenant B naming conversation A reads nothing'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000b'
);
select is_empty(
  $$select * from public.conversation_guest_stays()$$,
  'a token of tenant A naming conversation B reads nothing'
);

-- Everyone else ------------------------------------------------------------------------------
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select * from public.conversation_guest_stays()$$,
  '42501', null,
  'the tenant token without a conversation is refused'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.conversation_guest_stays()$$,
  '42501', null,
  'owner A is refused'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.conversation_guest_stays()$$,
  '42501', null,
  'guest X is refused'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.conversation_guest_stays()$$,
  '42501', null,
  'anon is refused'
);

select * from finish();
rollback;
