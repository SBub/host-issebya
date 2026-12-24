-- Isolation for public.kb_document: members read, insert and update their tenant's knowledge base,
-- only owners delete, the agent never edits its text, and guests never see it (it holds door codes).
begin;
select plan(32);
select tests.seed_two_tenants();

-- An entry of tenant A with fixed old timestamps, to see updated_at advance.
insert into public.kb_document (id, tenant_id, property_id, title, body, created_at, updated_at)
values (
  '00000000-0000-0000-0006-0000000000aa', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'Wifi A', 'Password is guest123.',
  '2000-01-01 00:00:00+00', '2000-01-01 00:00:00+00'
);

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.kb_document order by id$$,
  array['00000000-0000-0000-0006-00000000000a'::uuid, '00000000-0000-0000-0006-0000000000aa'::uuid],
  'owner A sees only the knowledge base of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.kb_document order by id$$,
  array['00000000-0000-0000-0006-00000000000a'::uuid, '00000000-0000-0000-0006-0000000000aa'::uuid],
  'staff A sees only the knowledge base of tenant A'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select results_eq(
  $$select id from public.kb_document order by id$$,
  array['00000000-0000-0000-0006-00000000000a'::uuid, '00000000-0000-0000-0006-0000000000aa'::uuid],
  'agent A sees only the knowledge base of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$select id from public.kb_document$$,
  'guest X (with a conversation in tenant A) sees no knowledge base entry'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty($$select id from public.kb_document$$, 'guest Y sees no knowledge base entry');

select tests.authenticate_as_anon();
select is_empty($$select id from public.kb_document$$, 'anon sees no knowledge base entry');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.kb_document$$, 'a stranger sees no knowledge base entry');

-- Member writes ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$insert into public.kb_document (tenant_id, property_id, kind, title, body)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'faq', 'Pets?', 'Small dogs are welcome.')$$,
  'staff A adds an FAQ for property A'
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'Sneaky', 'Sneaky')$$,
  '42501', null,
  'staff A cannot insert into tenant B'
);
select isnt_empty(
  $$update public.kb_document set body = 'Password is changed.'
    where id = '00000000-0000-0000-0006-0000000000aa' returning id$$,
  'staff A updates a knowledge base entry of tenant A'
);
select is_empty(
  $$update public.kb_document set body = 'Hacked'
    where id = '00000000-0000-0000-0006-00000000000b' returning id$$,
  'staff A updating kb B affects no row'
);
select throws_ok(
  $$update public.kb_document
    set tenant_id = '00000000-0000-0000-0000-00000000000b',
        property_id = '00000000-0000-0000-0001-00000000000b'
    where id = '00000000-0000-0000-0006-00000000000a'$$,
  '42501', null,
  'staff A cannot move a knowledge base entry into tenant B'
);
select is_empty(
  $$delete from public.kb_document
    where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  'staff A cannot delete a knowledge base entry (owner only)'
);

-- Agent and guest writes ---------------------------------------------------------------------
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'Agent note', 'Agent note')$$,
  '42501', null,
  'agent A cannot insert a knowledge base entry (read only)'
);
select throws_ok(
  $$update public.kb_document set body = 'Agent edit'
    where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  '42501', null,
  'the tenant token of A cannot change the body of kb A (only embedding columns)'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'Guest note', 'Guest note')$$,
  '42501', null,
  'guest X cannot insert a knowledge base entry'
);

select tests.clear_authentication();
select is(
  (select body from public.kb_document where id = '00000000-0000-0000-0006-00000000000b'),
  'Park in the yard.',
  'kb B is unchanged'
);
select is(
  (select body from public.kb_document where id = '00000000-0000-0000-0006-00000000000a'),
  'The code is 1111.',
  'kb A is unchanged after the agent tried to edit it'
);
select ok(
  (select updated_at > '2000-01-01 00:00:00+00' from public.kb_document
    where id = '00000000-0000-0000-0006-0000000000aa'),
  'updated_at advances on update'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$delete from public.kb_document
    where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  'owner A deletes a knowledge base entry of tenant A'
);

-- Constraints, as postgres -------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000b',
      'Crossed', 'Crossed')$$,
  '23503', null,
  'an entry of tenant A cannot point at a property of tenant B'
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, property_unit_id, title, body)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      '00000000-0000-0000-0002-00000000000b', 'Crossed', 'Crossed')$$,
  '23503', null,
  'an entry of property A cannot point at a unit of tenant B'
);
select throws_ok(
  $$update public.kb_document set kind = 'note'
    where id = '00000000-0000-0000-0006-00000000000b'$$,
  '23514', null,
  'an unknown kind is refused'
);
select throws_ok(
  $$update public.kb_document set title = '  '
    where id = '00000000-0000-0000-0006-00000000000b'$$,
  '23514', null,
  'a blank title is refused'
);
select throws_ok(
  $$update public.kb_document set body = '  '
    where id = '00000000-0000-0000-0006-00000000000b'$$,
  '23514', null,
  'a blank body is refused'
);

insert into public.kb_document (tenant_id, property_id, kind, title, body, source_unanswered_question_id)
values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
  'faq', 'Late check-in?', 'Yes, until midnight.', '00000000-0000-0000-0008-00000000000b');

select throws_ok(
  $$insert into public.kb_document
      (tenant_id, property_id, kind, title, body, source_unanswered_question_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'faq', 'Late check-in?', 'Yes.', '00000000-0000-0000-0008-00000000000b')$$,
  '23505', null,
  'one FAQ per answered question'
);
select lives_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'No source 1', 'Body'),
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'No source 2', 'Body')$$,
  'entries without a source question do not collide'
);
select throws_ok(
  $$update public.kb_document set tenant_id = '00000000-0000-0000-0000-00000000000a'
    where id = '00000000-0000-0000-0006-00000000000b'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of a knowledge base entry is immutable'
);
select is(
  (select created_at from public.kb_document where id = '00000000-0000-0000-0006-0000000000aa'),
  '2000-01-01 00:00:00+00'::timestamptz,
  'created_at does not change on update'
);
select col_is_unique(
  'public', 'kb_document', array['source_unanswered_question_id'],
  'kb_document.source_unanswered_question_id is unique'
);
select col_is_unique(
  'public', 'property_unit', array['tenant_id', 'property_id', 'id'],
  'property_unit (tenant_id, property_id, id) is unique, target of the unit foreign keys'
);

-- A unit's knowledge base entries go with the unit (unlike its conversations).
delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000b';
select is_empty(
  $$select id from public.kb_document where id = '00000000-0000-0000-0006-00000000000b'$$,
  'deleting unit B removes its knowledge base entry'
);

select * from finish();
rollback;
