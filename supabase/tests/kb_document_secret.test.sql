-- kb_document.secret (issue #130): a boolean, not null, default false. Members of the tenant
-- (owner and staff) may set it; a member of another tenant may not; the tenant token may change
-- only embedding and embedded_hash, never secret; the conversation token reads it for its own
-- tenant only; anon reads nothing.
begin;
select plan(17);
select tests.seed_two_tenants();

-- A one-hot vector, for the tenant token's embedding save.
create function tests.kb_secret_vec(p_index integer)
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

insert into public.kb_document (id, tenant_id, property_id, title, body)
values ('00000000-0000-0000-0006-0000000000f1', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'Key boxes', 'Unit A: 5813.');

-- Column ---------------------------------------------------------------------------------------
select has_column('public', 'kb_document', 'secret', 'kb_document has a secret column');
select col_type_is('public', 'kb_document', 'secret', 'boolean', 'secret is a boolean');
select col_not_null('public', 'kb_document', 'secret', 'secret is not null');
select col_default_is('public', 'kb_document', 'secret', 'false', 'secret defaults to false');
select is(
  (select secret from public.kb_document where id = '00000000-0000-0000-0006-0000000000f1'),
  false,
  'an entry inserted without secret reads false'
);

-- Members of tenant A --------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$insert into public.kb_document (id, tenant_id, property_id, title, body, secret)
    values ('00000000-0000-0000-0006-0000000000f2', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0001-00000000000a', 'Wi-Fi', 'Password olive-grove-1B63.', true)$$,
  'owner A can insert an entry with secret = true'
);
select is(
  (select secret from public.kb_document where id = '00000000-0000-0000-0006-0000000000f2'),
  true,
  'the inserted entry reads secret = true'
);

update public.kb_document set secret = false
  where id = '00000000-0000-0000-0006-0000000000f2';
select is(
  (select secret from public.kb_document where id = '00000000-0000-0000-0006-0000000000f2'),
  false,
  'owner A can set secret to false'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
update public.kb_document set secret = true
  where id = '00000000-0000-0000-0006-0000000000f2';
select is(
  (select secret from public.kb_document where id = '00000000-0000-0000-0006-0000000000f2'),
  true,
  'staff A can set secret back to true'
);

-- A member of another tenant -------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$update public.kb_document set secret = false
    where id = '00000000-0000-0000-0006-0000000000f2'
    returning id$$,
  'owner B changes no row of tenant A'
);

select tests.clear_authentication();
select is(
  (select secret from public.kb_document where id = '00000000-0000-0000-0006-0000000000f2'),
  true,
  'tenant A''s secret is unchanged after owner B''s update'
);

-- Tenant token ---------------------------------------------------------------------------------
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$update public.kb_document set secret = false
    where id = '00000000-0000-0000-0006-0000000000f2'$$,
  '42501', null,
  'the tenant token cannot change secret'
);
select lives_ok(
  $$update public.kb_document
    set embedding = tests.kb_secret_vec(1), embedded_hash = content_hash
    where id = '00000000-0000-0000-0006-0000000000f2'$$,
  'the tenant token can still save embedding and embedded_hash'
);

select tests.clear_authentication();
select is(
  (select embedded_hash = content_hash and secret
    from public.kb_document where id = '00000000-0000-0000-0006-0000000000f2'),
  true,
  'the embedding save landed and secret is unchanged'
);

-- Conversation token ---------------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select id, secret from public.kb_document where secret order by id$$,
  $$values ('00000000-0000-0000-0006-0000000000f2'::uuid, true)$$,
  'the conversation token of tenant A reads secret of its tenant''s entries'
);
select is_empty(
  $$select id from public.kb_document where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  'the conversation token of tenant A sees no entry of tenant B'
);

-- anon -----------------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select is_empty(
  $$select secret from public.kb_document$$,
  'anon reads no secret flag'
);

select * from finish();
rollback;
