-- public.mark_messages_read (issue #52, D9): a guest marks the assistant and host messages of
-- their own conversation read, once; nobody else marks anything, and read_at is the only column a
-- guest may update, only from null to now().
begin;
select plan(17);
select tests.seed_two_tenants();

insert into public.message (id, tenant_id, conversation_id, role, content)
values
  ('00000000-0000-0000-0005-000000000a91', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'host', 'Hello from the host'),
  ('00000000-0000-0000-0005-000000000b91', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0004-00000000000b', 'host', 'Hello from host B');

-- Not the guest ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.mark_messages_read('00000000-0000-0000-0004-00000000000a'), 0,
  'owner A marks nothing in conversation A'
);
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$select public.mark_messages_read('00000000-0000-0000-0004-00000000000a')$$,
  '42501', 'mark_messages_read requires a logged-in user',
  'the agent token cannot mark messages read'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.mark_messages_read('00000000-0000-0000-0004-00000000000a')$$,
  '42501', null,
  'anon cannot mark messages read'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.mark_messages_read('00000000-0000-0000-0004-00000000000b'), 0,
  'guest X marks nothing in guest Y''s conversation'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where conversation_id in (
      '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0004-00000000000b')
      and read_at is not null),
  0,
  'no message is read yet'
);

-- The guest ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.mark_messages_read('00000000-0000-0000-0004-00000000000a'), 2,
  'guest X marks the assistant reply and the host message of conversation A'
);
select is(
  public.mark_messages_read('00000000-0000-0000-0004-00000000000a'), 0,
  'a second call marks nothing'
);
select tests.clear_authentication();
select results_eq(
  $$select id, read_at from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a' order by id$$,
  $$values
    ('00000000-0000-0000-0005-00000000000a'::uuid, null::timestamptz),
    ('00000000-0000-0000-0005-0000000000aa'::uuid, now()),
    ('00000000-0000-0000-0005-000000000a91'::uuid, now())$$,
  'the non-guest messages are read now, the guest''s own message is not'
);

-- Direct updates as the guest ----------------------------------------------------------------
insert into public.message (id, tenant_id, conversation_id, role, content)
values ('00000000-0000-0000-0005-000000000a92', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'host', 'One more thing');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$update public.message set content = 'Edited'
    where id = '00000000-0000-0000-0005-000000000a91'$$,
  '42501', null,
  'a guest cannot edit message content'
);
select throws_ok(
  $$update public.message set read_at = null
    where id = '00000000-0000-0000-0005-000000000a91'$$,
  '42501', 'read_at is set once',
  'a guest cannot un-read a message'
);
select throws_ok(
  $$update public.message set read_at = now()
    where id = '00000000-0000-0000-0005-000000000a91'$$,
  '42501', 'read_at is set once',
  'a guest cannot re-read a message'
);
select lives_ok(
  $$update public.message set read_at = '2000-01-01'
    where id = '00000000-0000-0000-0005-000000000a92'$$,
  'a guest sets read_at on an unread host message'
);
select is_empty(
  $$update public.message set read_at = now()
    where id = '00000000-0000-0000-0005-00000000000a' returning id$$,
  'a guest cannot mark their own message read'
);
select tests.clear_authentication();
select is(
  (select read_at from public.message where id = '00000000-0000-0000-0005-000000000a92'),
  now(),
  'read_at is stored as now(), never the given time'
);
select is(
  (select read_at from public.message where id = '00000000-0000-0000-0005-000000000b91'),
  null,
  'guest Y''s host message stays unread'
);

-- Invariants ---------------------------------------------------------------------------------
select ok(
  not has_table_privilege('authenticated', 'public.message', 'delete'),
  'authenticated still cannot delete messages'
);
select ok(
  not has_column_privilege('authenticated', 'public.message', 'content', 'update'),
  'authenticated still cannot update message content'
);

select * from finish();
rollback;
