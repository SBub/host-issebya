-- kb_document embeddings (issue #40, D2, D4): the database computes content_hash, only the tenant
-- token (tenant_id, no conversation_id, no sub) writes embedding and embedded_hash, and only
-- those columns, with compare-and-set on the hash and without bumping updated_at. Members never
-- write embeddings or content_hash. The sweeper's id functions are service role only, and
-- stale_kb_documents lists the newest edit first.
begin;
select plan(32);
select tests.seed_two_tenants();

-- A one-hot vector, for writes that need any valid embedding.
create function tests.kb_vec(p_index integer)
returns extensions.vector
language sql
immutable
set search_path = ''
as $$
  select (
    pg_catalog.array_fill(0::real, array[p_index - 1])
    || array[1::real]
    || pg_catalog.array_fill(0::real, array[1536 - p_index])
  )::extensions.vector(1536);
$$;

-- e1: the row the embedding tests save to. e2: the row whose hash is edited.
insert into public.kb_document (id, tenant_id, property_id, title, body, created_at, updated_at)
values
  ('00000000-0000-0000-0006-0000000000e1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'Parking', 'Behind the house.',
    '2000-01-01 00:00:00+00', '2000-01-01 00:00:00+00'),
  ('00000000-0000-0000-0006-0000000000e2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'Wifi', 'Password is guest123.',
    '2000-01-01 00:00:00+00', '2000-01-01 00:00:00+00');

-- content_hash -------------------------------------------------------------------------------
select is(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1'),
  private.kb_document_content_hash('Parking', 'Behind the house.'),
  'content_hash is the hash of title and body after insert'
);
select isnt(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1'),
  null,
  'content_hash is set on insert'
);
select isnt(
  private.kb_document_content_hash('a|b', 'c'),
  private.kb_document_content_hash('a', 'b|c'),
  'the hash keeps title and body apart'
);

insert into public.kb_document (id, tenant_id, property_id, title, body, content_hash)
values ('00000000-0000-0000-0006-0000000000e3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'Forged', 'Forged body', 'forged');
select is(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e3'),
  private.kb_document_content_hash('Forged', 'Forged body'),
  'a forged content_hash is replaced by the computed one'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body, content_hash)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'Forged', 'Forged', 'forged')$$,
  '42501', null,
  'owner A cannot name content_hash on insert'
);

update public.kb_document set title = 'Wifi network'
  where id = '00000000-0000-0000-0006-0000000000e2';
select is(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e2'),
  private.kb_document_content_hash('Wifi network', 'Password is guest123.'),
  'a title update changes content_hash'
);
update public.kb_document set body = 'Password is changed.'
  where id = '00000000-0000-0000-0006-0000000000e2';
select is(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e2'),
  private.kb_document_content_hash('Wifi network', 'Password is changed.'),
  'a body update changes content_hash'
);
update public.kb_document set kind = 'faq'
  where id = '00000000-0000-0000-0006-0000000000e2';
select is(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e2'),
  private.kb_document_content_hash('Wifi network', 'Password is changed.'),
  'a kind update leaves content_hash unchanged'
);
update public.kb_document set property_unit_id = '00000000-0000-0000-0002-00000000000a'
  where id = '00000000-0000-0000-0006-0000000000e2';
select is(
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e2'),
  private.kb_document_content_hash('Wifi network', 'Password is changed.'),
  'a property_unit_id update leaves content_hash unchanged'
);

-- Compare-and-set as the tenant token ----------------------------------------------------------
-- The text changes after the job read it: the save with the old hash must not land.
select tests.clear_authentication();
update public.kb_document set title = 'Parking spot'
  where id = '00000000-0000-0000-0006-0000000000e1';
create table tests.kb_before as
  select updated_at from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1';

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select is_empty(
  $$update public.kb_document
    set embedding = tests.kb_vec(1),
        embedded_hash = private.kb_document_content_hash('Parking', 'Behind the house.')
    where id = '00000000-0000-0000-0006-0000000000e1'
      and content_hash = private.kb_document_content_hash('Parking', 'Behind the house.')
    returning id$$,
  'a save with the old hash updates no row'
);
select results_eq(
  $$update public.kb_document
    set embedding = tests.kb_vec(1),
        embedded_hash = private.kb_document_content_hash('Parking spot', 'Behind the house.')
    where id = '00000000-0000-0000-0006-0000000000e1'
      and content_hash = private.kb_document_content_hash('Parking spot', 'Behind the house.')
    returning id$$,
  array['00000000-0000-0000-0006-0000000000e1'::uuid],
  'a save with the current hash updates the row'
);
select throws_ok(
  $$update public.kb_document set title = 'Agent title'
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'the tenant token cannot change the title of its own entry'
);
select throws_ok(
  $$update public.kb_document set body = 'Agent body', embedded_hash = 'x'
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'the tenant token cannot change the body of its own entry, even with an embedding'
);

select tests.clear_authentication();
select is(
  (select embedded_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1'),
  (select content_hash from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1'),
  'the saved embedding is marked as computed from the current text'
);
select is(
  (select updated_at from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1'),
  (select updated_at from tests.kb_before),
  'an embedding save keeps updated_at'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000b');
select is_empty(
  $$update public.kb_document set embedding = tests.kb_vec(2), embedded_hash = 'x'
    where id = '00000000-0000-0000-0006-0000000000e1' returning id$$,
  'the tenant token of B updating an entry of A affects no row'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is_empty(
  $$update public.kb_document set embedding = tests.kb_vec(2), embedded_hash = 'x'
    where id = '00000000-0000-0000-0006-0000000000e1' returning id$$,
  'the conversation token of A cannot write an embedding'
);

-- Members never write embeddings or content_hash -----------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.kb_document set embedding = tests.kb_vec(2)
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'owner A cannot write an embedding'
);
select throws_ok(
  $$update public.kb_document set embedded_hash = 'x'
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'owner A cannot write embedded_hash'
);
select throws_ok(
  $$update public.kb_document set content_hash = 'x'
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'owner A cannot write content_hash'
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body, embedding)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'Embedded', 'Embedded', tests.kb_vec(2))$$,
  '42501', null,
  'owner A cannot insert an embedding'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$update public.kb_document set embedding = tests.kb_vec(2)
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'staff A cannot write an embedding'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$update public.kb_document set embedded_hash = 'x'
    where id = '00000000-0000-0000-0006-0000000000e1'$$,
  '42501', null,
  'anon cannot update a knowledge base entry'
);

select tests.clear_authentication();
select is(
  (select embedding::text from public.kb_document where id = '00000000-0000-0000-0006-0000000000e1'),
  tests.kb_vec(1)::text,
  'the embedding is the one the tenant token saved'
);

-- Service role reads ---------------------------------------------------------------------------
-- e4 and e5: never embedded, e5 edited later. An insert keeps the given updated_at.
insert into public.kb_document (id, tenant_id, property_id, title, body, created_at, updated_at)
values
  ('00000000-0000-0000-0006-0000000000e4', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'Older', 'Older edit.',
    '2001-01-01 00:00:00+00', '2001-01-01 00:00:00+00'),
  ('00000000-0000-0000-0006-0000000000e5', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'Newer', 'Newer edit.',
    '2002-01-01 00:00:00+00', '2002-01-01 00:00:00+00');
select results_eq(
  $$select s.id
    from public.stale_kb_documents() with ordinality as s(id, tenant_id, content_hash, n)
    where s.id in ('00000000-0000-0000-0006-0000000000e4', '00000000-0000-0000-0006-0000000000e5')
    order by s.n$$,
  $$values ('00000000-0000-0000-0006-0000000000e5'::uuid), ('00000000-0000-0000-0006-0000000000e4'::uuid)$$,
  'stale_kb_documents lists the newest edit first'
);
select ok(
  '00000000-0000-0000-0006-0000000000e2'::uuid in (select id from public.stale_kb_documents()),
  'stale_kb_documents lists an entry that was never embedded'
);
select ok(
  '00000000-0000-0000-0006-0000000000e1'::uuid not in (select id from public.stale_kb_documents()),
  'stale_kb_documents skips an entry embedded from its current text'
);
select is(
  public.kb_document_tenant('00000000-0000-0000-0006-0000000000e1'),
  '00000000-0000-0000-0000-00000000000a'::uuid,
  'kb_document_tenant returns the tenant of an entry'
);
select is(
  public.kb_document_tenant('00000000-0000-0000-0006-0000000000ff'),
  null,
  'kb_document_tenant returns null for a missing entry'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.stale_kb_documents()$$,
  '42501', null,
  'owner A cannot run stale_kb_documents'
);
select throws_ok(
  $$select public.kb_document_tenant('00000000-0000-0000-0006-0000000000e1')$$,
  '42501', null,
  'owner A cannot run kb_document_tenant'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select * from public.stale_kb_documents()$$,
  '42501', null,
  'the tenant token cannot run stale_kb_documents'
);

select * from finish();
rollback;
