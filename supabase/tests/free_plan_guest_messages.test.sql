-- Guest messages on the Free plan (issue #267, D3, D8, D9): to_host is set from the plan per
-- message, a to_host message attaches to the one open Inbox item of its conversation or opens it,
-- one email per item, the agent and its sweeper never get it, and a paid plan stays as it was.
begin;
select plan(34);
select tests.seed_two_tenants();
update public.property_unit set chat_enabled = true
  where id = '00000000-0000-0000-0002-00000000000a';
-- Start without open questions: the seeded one belongs to the agent.
delete from public.unanswered_question where tenant_id = '00000000-0000-0000-0000-00000000000a';
delete from public.outbox where tenant_id = '00000000-0000-0000-0000-00000000000a';

create function pg_temp.send(p_n integer, p_content text) returns public.message
language sql
as $$
  select public.send_guest_message(
    '00000000-0000-0000-0004-00000000000a',
    ('00000000-0000-0000-0008-0000002670' || lpad(p_n::text, 2, '0'))::uuid,
    p_content
  )
$$;
-- Items of conversation A, as '<status>/<direct>'.
create function pg_temp.items() returns text[]
language sql
as $$
  select coalesce(array_agg(status || '/' || direct order by status, direct), '{}')
  from public.unanswered_question
  where conversation_id = '00000000-0000-0000-0004-00000000000a'
$$;
create function pg_temp.emails() returns integer
language sql
as $$
  select count(*)::integer from public.outbox
  where tenant_id = '00000000-0000-0000-0000-00000000000a' and kind = 'host_new_question'
$$;

-- Five messages, one item, one email -----------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is((pg_temp.send(1, 'Secret words 1')).to_host, true, 'a message sent on Free goes to the host');
select results_eq(
  $$insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id, to_host
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Secret words 2', gen_random_uuid(), false) returning to_host$$,
  array[true],
  'a direct insert goes to the host too, whatever to_host the caller sends'
);
select lives_ok($$select pg_temp.send(3, 'Secret words 3')$$, 'third message');
select lives_ok($$select pg_temp.send(4, 'Secret words 4')$$, 'fourth message');
select lives_ok($$select pg_temp.send(5, '   ')$$, 'a message of spaces is valid too');

select tests.clear_authentication();
select is(pg_temp.items(), '{open/true}', 'five messages make one open direct item');
select is(pg_temp.emails(), 1, 'and one email');
select is(
  (select dedupe_key from public.outbox
    where tenant_id = '00000000-0000-0000-0000-00000000000a' and kind = 'host_new_question'),
  (select 'uq-notify-' || id from public.unanswered_question
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  'keyed by the item'
);
select is(
  (select question from public.unanswered_question
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  'New message from the guest',
  'the question is a fixed text'
);
select is(
  (select count(*)::int from public.outbox
    where tenant_id = '00000000-0000-0000-0000-00000000000a' and payload::text like '%Secret%'),
  0,
  'the outbox never carries the guest''s words'
);
select is(
  (select direct from public.outbox_host_question_email(
    (select id from public.unanswered_question
      where conversation_id = '00000000-0000-0000-0004-00000000000a'))),
  true,
  'the email reader marks the item direct'
);

-- Who sees the item ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  (select count(*)::int
    from public.inbox_questions() q, jsonb_array_elements(q.context) c
    where q.conversation_id = '00000000-0000-0000-0004-00000000000a'
      and (c ->> 'content' like 'Secret words%' or c ->> 'content' = '   ')),
  5,
  'the owner sees all five messages, each once'
);
select throws_ok(
  $$update public.unanswered_question set direct = false$$, '42501', null,
  'a member cannot write direct'
);
select throws_ok(
  $$update public.unanswered_question set last_direct_message_at = now()$$, '42501', null,
  'a member cannot write last_direct_message_at'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select id from public.inbox_questions()
    where conversation_id = '00000000-0000-0000-0004-00000000000a'$$,
  'owner B sees nothing of it'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select id from public.inbox_questions()$$, 'the guest sees no inbox');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.inbox_questions()$$, 'the stranger sees no inbox');
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question, direct)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-00000000000a', 'Agent question', true)$$,
  '42501', null,
  'the agent cannot open a direct item'
);

-- The host answers, then dismisses: each time the next message opens a new item ------------------
select tests.clear_authentication();
update public.tenant set eval_consent = true where id = '00000000-0000-0000-0000-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  (select public.answer_unanswered_question(id, 'My answer', gen_random_uuid(), false) ->> 'status'
    from public.unanswered_question
    where conversation_id = '00000000-0000-0000-0004-00000000000a' and status = 'open'),
  'answered',
  'the host answers the item'
);
select tests.clear_authentication();
select is_empty(
  $$select 1 from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'an answered direct item is no eval candidate, even with consent'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok($$select pg_temp.send(6, 'After the answer')$$, 'the guest writes again');
select tests.clear_authentication();
select is(pg_temp.items(), '{answered/true,open/true}', 'a new item is open');
select is(pg_temp.emails(), 2, 'with its own email');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
update public.unanswered_question set status = 'dismissed'
  where conversation_id = '00000000-0000-0000-0004-00000000000a' and status = 'open';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok($$select pg_temp.send(7, 'After the dismiss')$$, 'the guest writes after a dismiss');
select tests.clear_authentication();
select is(
  pg_temp.items(), '{answered/true,dismissed/true,open/true}', 'a dismiss closes the item too'
);

-- No AI ------------------------------------------------------------------------------------------
select is_empty(
  $$select 1 from public.usage_event where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'no usage_event for messages sent on Free'
);
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
select is_empty(
  $$select 1 from public.unanswered_guest_messages(min_age => '0 seconds')
    where conversation_id = '00000000-0000-0000-0004-00000000000a'$$,
  'the sweeper never returns them, also after an upgrade'
);

-- Upgrade: the next message is the agent's, the item stays open ----------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is((pg_temp.send(8, 'Sent on Pro')).to_host, false, 'after an upgrade the agent answers');
select tests.clear_authentication();
select is(
  pg_temp.items(), '{answered/true,dismissed/true,open/true}', 'and no item is made for it'
);

-- Pro: several agent questions of one conversation may be open --------------------------------------
delete from public.unanswered_question
  where conversation_id = '00000000-0000-0000-0004-00000000000a';
select lives_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    select tenant_id, conversation_id, id, 'Agent question'
    from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a' and role = 'guest'
    order by id limit 2$$,
  'two agent questions of one conversation'
);
select is(pg_temp.items(), '{open/false,open/false}', 'are both open');

-- Downgrade with an agent question open: the message attaches to it ---------------------------------
update public.tenant set plan = 'free' where id = '00000000-0000-0000-0000-00000000000a';
delete from public.outbox where tenant_id = '00000000-0000-0000-0000-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is((pg_temp.send(9, 'After a downgrade')).to_host, true, 'after a downgrade the host answers');
select tests.clear_authentication();
select is(
  (select count(last_direct_message_at)::int from public.unanswered_question
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  1,
  'the message attaches to one open agent question'
);
select is(pg_temp.items() || pg_temp.emails()::text, '{open/false,open/false,0}', 'no new item or email');

select * from finish();
rollback;
