-- Private shared entries (issue #149): a ticked whole-property entry (secret, no unit) never
-- comes back from match_kb with the default or exclude_private_shared => true;
-- match_kb_private_shared returns only its id and rank, within the caller's tenant.
begin;
select plan(16);
select tests.seed_two_tenants();

-- A unit vector with weight on the given dimensions.
create function tests.kbps_vec(p_first integer, p_second integer default null)
returns extensions.vector
language sql
immutable
set search_path = ''
as $$
  select (
    select pg_catalog.array_agg(
      case
        when i = p_first or i = p_second then 1::real
        else 0::real
      end order by i
    )
    from pg_catalog.generate_series(1, 1536) as i
  )::extensions.vector(1536);
$$;

insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values (
  '00000000-0000-0000-0002-0000000000b2', '00000000-0000-0000-0000-00000000000b',
  '00000000-0000-0000-0001-00000000000b', 'apartment', 'Unit B2', 2, 10000, 'EUR'
);

-- Tenant B: g1 unticked whole property, g2 ticked whole property (closest to vec(1)), g3 ticked
-- unit B, g4 ticked unit B2, g5 ticked whole property orthogonal to vec(1). Tenant A: g6 ticked
-- whole property.
insert into public.kb_document (
  id, tenant_id, property_id, property_unit_id, title, body, secret, embedding
) values
  ('00000000-0000-0000-0006-0000000000a1', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Building door', 'Front door 1111.', false,
    tests.kbps_vec(1, 2)),
  ('00000000-0000-0000-0006-0000000000a2', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Key boxes', 'B 5813, B2 6047.', true,
    tests.kbps_vec(1)),
  ('00000000-0000-0000-0006-0000000000a3', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b',
    'Key box', 'Code 5813.', true, tests.kbps_vec(1, 3)),
  ('00000000-0000-0000-0006-0000000000a4', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-0000000000b2',
    'Key box', 'Code 6047.', true, tests.kbps_vec(1)),
  ('00000000-0000-0000-0006-0000000000a5', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Safe', 'Safe 9090.', true,
    tests.kbps_vec(2)),
  ('00000000-0000-0000-0006-0000000000a6', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', null, 'Key boxes A', 'A 4471.', true,
    tests.kbps_vec(1));

-- Tenant B's conversation token -------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);

select is_empty(
  $$select id from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')
    where id = '00000000-0000-0000-0006-0000000000a2'$$,
  'match_kb with the default never returns a ticked whole-property entry'
);
select results_eq(
  $$select id from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')$$,
  array[
    '00000000-0000-0000-0006-0000000000a1'::uuid,
    '00000000-0000-0000-0006-0000000000a3'::uuid
  ],
  'match_kb with the default still returns the unticked whole-property entry and unit B''s ticked entry'
);
select is_empty(
  $$select id from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b', exclude_private_shared => true)
    where id = '00000000-0000-0000-0006-0000000000a2'$$,
  'match_kb with exclude_private_shared => true never returns it'
);
select is_empty(
  $$select 1 from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b') where body like '%6047%'$$,
  'unit B never gets unit B2''s code, from its entry or the shared one'
);
select results_eq(
  $$select id from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b', exclude_private_shared => false)
    where id = '00000000-0000-0000-0006-0000000000a2'$$,
  array['00000000-0000-0000-0006-0000000000a2'::uuid],
  'match_kb with exclude_private_shared => false returns it, so the parameter excludes it'
);
select is_empty(
  $$select id from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')
    where id = '00000000-0000-0000-0006-0000000000a4'$$,
  'match_kb for unit B never returns unit B2''s ticked entry'
);

select results_eq(
  $$select id, rank from public.match_kb_private_shared(tests.kbps_vec(1),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b')$$,
  $$values ('00000000-0000-0000-0006-0000000000a2'::uuid, 1)$$,
  'match_kb_private_shared returns only the ticked whole-property id, ranked first'
);
select results_eq(
  $$select id, rank from public.match_kb_private_shared(tests.kbps_vec(1, 2),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b')$$,
  $$values ('00000000-0000-0000-0006-0000000000a2'::uuid, 2),
    ('00000000-0000-0000-0006-0000000000a5'::uuid, 3)$$,
  'the rank counts the unticked and unit entries ranked above it'
);
select is_empty(
  $$select id from public.match_kb_private_shared(tests.kbps_vec(1, 2),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b', 1)$$,
  'no rows when the private entry ranks outside match_count'
);
select is_empty(
  $$select id from public.match_kb_private_shared(tests.kbps_vec(3),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b')$$,
  'no rows when the private entry is below min_similarity'
);
select results_eq(
  $$select id from public.match_kb_private_shared(tests.kbps_vec(1, 2),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b', 100, 0)$$,
  array[
    '00000000-0000-0000-0006-0000000000a2'::uuid,
    '00000000-0000-0000-0006-0000000000a5'::uuid
  ],
  'match_count above 20 is clamped like match_kb'
);
select is_empty(
  $$select id from public.match_kb_private_shared(tests.kbps_vec(1),
    '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  'the conversation token of B never gets tenant A''s private shared entry'
);

-- Tenant A: the function works there, so the empty result above is isolation ----------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select id from public.match_kb_private_shared(tests.kbps_vec(1),
    '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  array['00000000-0000-0000-0006-0000000000a6'::uuid],
  'the conversation token of A finds its own private shared entry'
);
select is_empty(
  $$select id from public.match_kb(tests.kbps_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  'match_kb never returns tenant A''s private shared entry to A either'
);

-- anon -----------------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.match_kb_private_shared(tests.kbps_vec(1),
    '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  '42501', null,
  'anon cannot run match_kb_private_shared'
);

select tests.clear_authentication();
select ok(
  not has_function_privilege('anon',
    'public.match_kb_private_shared(extensions.vector, uuid, uuid, integer, double precision)',
    'execute'),
  'anon has no execute on match_kb_private_shared'
);

select * from finish();
rollback;
