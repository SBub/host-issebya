-- match_kb (issue #40, D4): top entries of one property for the whole property or one unit, by
-- cosine similarity, and never another tenant's rows. Every entry below has the same embedding as
-- the query, so similarity alone would return tenant A's gate code to anyone; only RLS keeps it
-- out.
begin;
select plan(17);
select tests.seed_two_tenants();

-- A unit vector with weight on the given dimensions.
create function tests.kb_vec(p_first integer, p_second integer default null)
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

-- f1 tenant A; f2 to f7 tenant B: whole property, unit B, unit B2, no embedding, orthogonal, and
-- similar (about 0.71).
insert into public.kb_document (id, tenant_id, property_id, property_unit_id, title, body, embedding)
values
  ('00000000-0000-0000-0006-0000000000f1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', null, 'Gate code', 'The gate code is 4471.',
    tests.kb_vec(1)),
  ('00000000-0000-0000-0006-0000000000f2', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Parking B', 'Park in the yard.',
    tests.kb_vec(1)),
  ('00000000-0000-0000-0006-0000000000f3', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b',
    'Unit B door', 'The blue door.', tests.kb_vec(1)),
  ('00000000-0000-0000-0006-0000000000f4', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-0000000000b2',
    'Unit B2 door', 'The red door.', tests.kb_vec(1)),
  ('00000000-0000-0000-0006-0000000000f5', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Not embedded', 'No embedding yet.', null),
  ('00000000-0000-0000-0006-0000000000f6', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Unrelated', 'Orthogonal.', tests.kb_vec(2)),
  ('00000000-0000-0000-0006-0000000000f7', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', null, 'Related', 'Half similar.', tests.kb_vec(1, 2));

-- Tenant B's conversation token -------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select is_empty(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  'the conversation token of B gets nothing from property A'
);
select results_eq(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')$$,
  array[
    '00000000-0000-0000-0006-0000000000f2'::uuid,
    '00000000-0000-0000-0006-0000000000f3'::uuid,
    '00000000-0000-0000-0006-0000000000f7'::uuid
  ],
  'unit B gets the whole-property and unit B entries by similarity, not unit B2''s'
);
select is_empty(
  $$select 1 from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
      '00000000-0000-0000-0002-00000000000a') where body like '%4471%'
    union all
    select 1 from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
      '00000000-0000-0000-0002-00000000000b') where body like '%4471%'$$,
  'the gate code of A never reaches the conversation token of B'
);
select is_empty(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')
    where id in ('00000000-0000-0000-0006-0000000000f5', '00000000-0000-0000-0006-0000000000f6')$$,
  'an entry without an embedding or below min_similarity is not returned'
);
select results_eq(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b', 1)$$,
  array['00000000-0000-0000-0006-0000000000f2'::uuid],
  'match_count limits the result'
);
select results_eq(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b', 5, 0.9)$$,
  array[
    '00000000-0000-0000-0006-0000000000f2'::uuid,
    '00000000-0000-0000-0006-0000000000f3'::uuid
  ],
  'min_similarity drops the less similar entry'
);
select ok(
  (select abs(similarity - 1) < 1e-6 from public.match_kb(tests.kb_vec(1),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b', 1)),
  'an identical vector has similarity 1'
);
select ok(
  (select abs(similarity - 0.7071) < 1e-3 from public.match_kb(tests.kb_vec(1),
    '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b')
    where id = '00000000-0000-0000-0006-0000000000f7'),
  'similarity is the cosine similarity'
);
select results_eq(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-0000000000b2')$$,
  array[
    '00000000-0000-0000-0006-0000000000f2'::uuid,
    '00000000-0000-0000-0006-0000000000f4'::uuid,
    '00000000-0000-0000-0006-0000000000f7'::uuid
  ],
  'unit B2 gets its own entry and the whole-property ones, not unit B''s'
);

-- Tenant B's tenant token -----------------------------------------------------------------------
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000b');
select is_empty(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  'the tenant token of B gets nothing from property A'
);
select results_eq(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')$$,
  array[
    '00000000-0000-0000-0006-0000000000f2'::uuid,
    '00000000-0000-0000-0006-0000000000f3'::uuid,
    '00000000-0000-0000-0006-0000000000f7'::uuid
  ],
  'the tenant token of B gets the same entries as its conversation token'
);

-- Members of B ---------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  'owner B gets nothing from property A'
);

-- Tenant A: the function works, so the empty results above are isolation --------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select body from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  array['The gate code is 4471.'],
  'the conversation token of A finds the gate code of A'
);
select is_empty(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000b',
    '00000000-0000-0000-0002-00000000000b')$$,
  'the conversation token of A gets nothing from property B'
);

-- Guests and anon ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  'guest X (with a conversation in tenant A) gets nothing'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.match_kb(tests.kb_vec(1), '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a')$$,
  '42501', null,
  'anon cannot run match_kb'
);

select tests.clear_authentication();
select ok(
  not has_function_privilege('anon',
    'public.match_kb(extensions.vector, uuid, uuid, integer, double precision, boolean)', 'execute'),
  'anon has no execute on match_kb'
);

select * from finish();
rollback;
