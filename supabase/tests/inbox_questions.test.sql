-- public.inbox_questions and public.conversation_host_name (issue #51, D9): the inbox lists only
-- the caller's tenants' open questions, newest first, with context; the host name reaches only
-- the guest of the thread and the tenant's members.
begin;
select plan(17);
select tests.seed_two_tenants();
-- The agent's questions belong to a paid plan: on Free a guest message opens its own Inbox item.
update public.tenant set plan = 'pro' where id in (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b'
);

-- Older fixed timestamps for the seeded messages; the new question is newer than the seeded one.
update public.message set created_at = '2026-12-01 10:00:00+00'
  where id = '00000000-0000-0000-0005-00000000000a';
update public.message set created_at = '2026-12-01 10:00:05+00'
  where id = '00000000-0000-0000-0005-0000000000aa';

insert into public.message (
  id, tenant_id, conversation_id, role, content, client_message_id, created_at
) values
  ('00000000-0000-0000-0005-000000000a81', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Any sauna nearby?',
    '00000000-0000-0000-0007-000000000a81', '2026-12-02 09:00:00+00'),
  ('00000000-0000-0000-0005-000000000a82', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Later message',
    '00000000-0000-0000-0007-000000000a82', '2026-12-02 10:00:00+00');
insert into public.unanswered_question (
  id, tenant_id, conversation_id, message_id, question, created_at
) values (
  '00000000-0000-0000-0008-000000000a81', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a81',
  'Is there a sauna nearby?', now() + interval '1 hour'
);

-- Owner A ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.inbox_questions()$$,
  array['00000000-0000-0000-0008-000000000a81'::uuid, '00000000-0000-0000-0008-00000000000a'::uuid],
  'owner A sees the open questions of tenant A, newest first'
);
select results_eq(
  $$select tenant_name, unit_name, guest_message, question, property_unit_id
    from public.inbox_questions() where id = '00000000-0000-0000-0008-00000000000a'$$,
  $$values ('Tenant A'::text, 'Unit A'::text, 'Hello A'::text, 'Is there a crib?'::text,
    '00000000-0000-0000-0002-00000000000a'::uuid)$$,
  'a question carries the tenant name, unit name, guest message and agent question'
);
select is(
  (select context -> -1 ->> 'content' from public.inbox_questions()
    where id = '00000000-0000-0000-0008-000000000a81'),
  'Any sauna nearby?',
  'the context ends with the guest message'
);
select is(
  (select jsonb_path_query_array(context, '$[*].role') from public.inbox_questions()
    where id = '00000000-0000-0000-0008-000000000a81'),
  '["guest", "assistant", "guest"]'::jsonb,
  'the context holds the earlier messages, oldest first, and nothing after the guest message'
);
select is(
  (select jsonb_array_length(context) from public.inbox_questions()
    where id = '00000000-0000-0000-0008-00000000000a'),
  1,
  'the context of the first message is that message alone'
);
select results_eq(
  $$select id from public.inbox_questions(1)$$,
  array['00000000-0000-0000-0008-000000000a81'::uuid],
  'max_rows is honoured'
);

update public.unanswered_question set status = 'dismissed'
  where id = '00000000-0000-0000-0008-000000000a81';
select results_eq(
  $$select id from public.inbox_questions()$$,
  array['00000000-0000-0000-0008-00000000000a'::uuid],
  'a dismissed question leaves the inbox'
);
select public.answer_unanswered_question(
  '00000000-0000-0000-0008-00000000000a', 'Yes.', '00000000-0000-0000-0009-000000000a81', false
);
select is_empty($$select id from public.inbox_questions()$$, 'an answered question leaves the inbox');

-- Others -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select id from public.inbox_questions()$$,
  array['00000000-0000-0000-0008-00000000000b'::uuid],
  'owner B sees only the question of tenant B'
);
select is(
  (select unit_name from public.inbox_questions()), null,
  'a conversation without a unit has no unit name'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select id from public.inbox_questions()$$, 'guest X sees no question');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.inbox_questions()$$, 'the stranger sees no question');

-- conversation_host_name ---------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.conversation_host_name('00000000-0000-0000-0004-00000000000a'), 'Tenant A',
  'guest X gets the host name of their own conversation'
);
select is(
  public.conversation_host_name('00000000-0000-0000-0004-00000000000b'), null,
  'guest X gets no name for another guest''s conversation'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.conversation_host_name('00000000-0000-0000-0004-00000000000a'), 'Tenant A',
  'staff A gets the name of their tenant'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(
  public.conversation_host_name('00000000-0000-0000-0004-00000000000a'), null,
  'the stranger gets no name'
);

select tests.clear_authentication();
select results_eq(
  $$select p.prosecdef, array_to_string(p.proconfig, ',') collate "default"
    from pg_catalog.pg_proc p
    where p.oid = 'public.conversation_host_name(uuid)'::regprocedure$$,
  $$values (true, 'search_path=""'::text)$$,
  'conversation_host_name is security definer with an empty search_path'
);

select * from finish();
rollback;
