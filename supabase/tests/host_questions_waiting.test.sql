-- host_questions_waiting (issue #264, D4, D6, D9): when a tenant with open questions gets a reminder
-- row, the anchor and its restart, tenant isolation, the digest context reader and the grants.
--
-- now() is constant in this transaction: questions are placed and the job is run at offsets from it.
-- Every assertion is scoped to tenant A or B, because seed.sql tenants may have open questions too.
begin;
select plan(44);
select tests.seed_two_tenants();
-- The agent's questions belong to a paid plan: on Free a guest message opens its own Inbox item.
update public.tenant set plan = 'pro' where id in (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b'
);

-- Helpers -------------------------------------------------------------------------------------

-- No question and no reminder left of tenants A and B: the start of each scenario.
create function pg_temp.reset()
returns void
language sql
as $$
  delete from public.unanswered_question where tenant_id in (
    '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b'
  );
  delete from public.outbox where kind = 'host_questions_waiting' and tenant_id in (
    '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b'
  );
$$;

create function pg_temp.question_id(p_n integer)
returns uuid
language sql
as $$ select ('00000000-0000-0000-0008-0000000264' || lpad(p_n::text, 2, '0'))::uuid $$;

-- An open question of the conversation's tenant, asked at now() + p_at.
create function pg_temp.ask(p_n integer, p_conversation_id uuid, p_at interval)
returns void
language plpgsql
as $$
declare
  v_tenant_id uuid;
  v_message_id uuid := gen_random_uuid();
begin
  select tenant_id into v_tenant_id from public.conversation where id = p_conversation_id;
  insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
  values (v_message_id, v_tenant_id, p_conversation_id, 'guest', 'Message ' || p_n,
    gen_random_uuid());
  insert into public.unanswered_question (
    id, tenant_id, conversation_id, message_id, question, created_at
  )
  values (pg_temp.question_id(p_n), v_tenant_id, p_conversation_id, v_message_id,
    'Question ' || p_n, now() + p_at);
end;
$$;

-- Answers or dismisses a question at now() + p_at (the trigger writes now(), so set it after).
create function pg_temp.close_question(p_n integer, p_status text, p_at interval)
returns void
language sql
as $$
  update public.unanswered_question set status = p_status where id = pg_temp.question_id(p_n);
  update public.unanswered_question set answered_at = now() + p_at
    where id = pg_temp.question_id(p_n);
$$;

create function pg_temp.run_at(p_at interval)
returns void
language sql
as $$ select private.queue_waiting_question_reminders(now() + p_at) $$;

-- The job's own cadence, every 15 minutes from p_from to p_to.
create function pg_temp.run_between(p_from interval, p_to interval)
returns void
language sql
as $$
  select count(private.queue_waiting_question_reminders(t))
  from generate_series(now() + p_from, now() + p_to, interval '15 minutes') as t
$$;

-- The tenant's reminders as '<anchor in hours after now()>h/<step>'.
create function pg_temp.reminders(p_tenant_id uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(r.anchor_hours || 'h/' || r.step order by r.anchor_hours, r.step), '{}')
  from (
    select
      (split_part(k.suffix, '-', 1)::bigint - floor(extract(epoch from now()))::bigint) / 3600
        as anchor_hours,
      split_part(k.suffix, '-', 2)::integer as step
    from public.outbox o
    cross join lateral (
      select substr(o.dedupe_key, char_length('host-waiting-' || p_tenant_id || '-') + 1) as suffix
    ) k
    where o.kind = 'host_questions_waiting' and o.tenant_id = p_tenant_id
  ) r
$$;

create function pg_temp.a() returns uuid language sql
as $$ select '00000000-0000-0000-0000-00000000000a'::uuid $$;
create function pg_temp.b() returns uuid language sql
as $$ select '00000000-0000-0000-0000-00000000000b'::uuid $$;
create function pg_temp.conversation_a() returns uuid language sql
as $$ select '00000000-0000-0000-0004-00000000000a'::uuid $$;
create function pg_temp.conversation_b() returns uuid language sql
as $$ select '00000000-0000-0000-0004-00000000000b'::uuid $$;

-- Steps ---------------------------------------------------------------------------------------
select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');

select pg_temp.run_at('1 hour 59 minutes');
select is(pg_temp.reminders(pg_temp.a()), '{}', 'no reminder at 1 hour 59 minutes');
select pg_temp.run_at('2 hours');
select is(pg_temp.reminders(pg_temp.a()), '{0h/1}', 'step 1 at 2 hours');
select results_eq(
  $$select kind, status, payload, dedupe_key from public.outbox
    where tenant_id = pg_temp.a() and kind = 'host_questions_waiting'$$,
  $$values ('host_questions_waiting'::text, 'pending'::text,
    '{"tenant_id": "00000000-0000-0000-0000-00000000000a"}'::jsonb,
    'host-waiting-00000000-0000-0000-0000-00000000000a-'
      || floor(extract(epoch from now()))::bigint || '-1')$$,
  'the row has the documented key and only the tenant id in its payload'
);
select pg_temp.run_at('2 hours');
select pg_temp.run_at('2 hours');
select pg_temp.run_at('11 hours 59 minutes');
select is(pg_temp.reminders(pg_temp.a()), '{0h/1}', 'still one row after reruns up to 11:59');
select pg_temp.run_at('12 hours');
select is(pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2}', 'step 2 at 12 hours');
select pg_temp.run_at('35 hours 59 minutes');
select is(pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2}', 'nothing new at 35 hours 59 minutes');
select pg_temp.run_at('36 hours');
select is(pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2,0h/3}', 'step 3 at 36 hours');

select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.run_between('0', '10 days');
select is(
  pg_temp.reminders(pg_temp.a()),
  '{0h/1,0h/2,0h/3,0h/4,0h/5,0h/6,0h/7,0h/8}',
  'every 15 minutes for 10 days: steps 1 to 8, once each'
);

-- Late first runs -----------------------------------------------------------------------------
select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.run_at('3 days');
select is(pg_temp.reminders(pg_temp.a()), '{0h/4}', 'a first run at 3 days queues one row');

select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.run_at('7 days 1 second');
select is(pg_temp.reminders(pg_temp.a()), '{}', 'a first run after 7 days queues nothing');

-- Anchor --------------------------------------------------------------------------------------
select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.ask(2, pg_temp.conversation_a(), '1 hour');
select pg_temp.run_between('0', '4 hours');
select is(
  pg_temp.reminders(pg_temp.a()), '{0h/1}', 'two open questions: one row, from the older one'
);

select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.ask(2, pg_temp.conversation_a(), '1 hour');
select pg_temp.run_between('0', '12 hours 45 minutes');
select pg_temp.close_question(2, 'answered', '13 hours');
select pg_temp.run_between('13 hours', '14 hours 45 minutes');
select is(
  pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2}', 'after an answer at 13 hours: nothing until 15'
);
select pg_temp.run_at('15 hours');
select is(
  pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2,13h/1}', 'step 1 again 2 hours after the answer'
);
select pg_temp.run_at('24 hours 59 minutes');
select is(
  pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2,13h/1}', 'no step 2 before 12 hours after the answer'
);
select pg_temp.run_at('25 hours');
select is(
  pg_temp.reminders(pg_temp.a()), '{0h/1,0h/2,13h/1,13h/2}', 'step 2 12 hours after the answer'
);

select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.close_question(1, 'answered', '1 hour');
select pg_temp.ask(2, pg_temp.conversation_a(), '5 hours');
select pg_temp.run_between('0', '6 hours 45 minutes');
select is(
  pg_temp.reminders(pg_temp.a()), '{}', 'a question newer than the last answer waits its own 2 hours'
);
select pg_temp.run_at('7 hours');
select is(pg_temp.reminders(pg_temp.a()), '{5h/1}', 'and is its own anchor');

select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.ask(2, pg_temp.conversation_a(), '1 hour');
select pg_temp.close_question(1, 'dismissed', '13 hours');
select pg_temp.run_between('13 hours', '14 hours 45 minutes');
select is(pg_temp.reminders(pg_temp.a()), '{}', 'after a dismissal at 13 hours: nothing until 15');
select pg_temp.run_at('15 hours');
select is(pg_temp.reminders(pg_temp.a()), '{13h/1}', 'a dismissal restarts at step 1');

-- Nothing open --------------------------------------------------------------------------------
select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.ask(2, pg_temp.conversation_a(), '0');
select pg_temp.close_question(1, 'answered', '1 hour');
select pg_temp.close_question(2, 'dismissed', '1 hour');
select pg_temp.run_between('0', '8 days');
select is(
  pg_temp.reminders(pg_temp.a()), '{}', 'all questions answered or dismissed: never a reminder'
);

-- Tenant isolation ----------------------------------------------------------------------------
select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.ask(2, pg_temp.conversation_b(), '0');
select pg_temp.close_question(2, 'answered', '1 hour');
select pg_temp.run_at('2 hours');
select is(
  pg_temp.reminders(pg_temp.a()), '{0h/1}', 'an answer of tenant B does not move tenant A''s anchor'
);
select pg_temp.run_at('3 hours');
select is(pg_temp.reminders(pg_temp.b()), '{}', 'tenant B with nothing open gets no reminder');

select pg_temp.reset();
select pg_temp.ask(1, pg_temp.conversation_a(), '0');
select pg_temp.ask(2, pg_temp.conversation_b(), '-12 hours');
select pg_temp.run_at('1 hour');
select is(
  pg_temp.reminders(pg_temp.a()), '{}', 'an older question of tenant B gives tenant A no step'
);
select is(pg_temp.reminders(pg_temp.b()), '{-12h/2}', 'tenant B gets its own step');

-- Email context -------------------------------------------------------------------------------
select pg_temp.reset();
insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values
  ('00000000-0000-0000-0004-000000026401', pg_temp.a(), '00000000-0000-0000-0003-0000000000d2',
    '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a');
select pg_temp.ask(2, pg_temp.conversation_a(), '-2 hours');
select pg_temp.ask(1, pg_temp.conversation_a(), '-3 hours');
select pg_temp.ask(4, pg_temp.conversation_a(), '-5 hours');
select pg_temp.close_question(4, 'answered', '0');
select pg_temp.ask(5, pg_temp.conversation_a(), '-6 hours');
select pg_temp.close_question(5, 'dismissed', '0');
select pg_temp.ask(6, pg_temp.conversation_b(), '-7 hours');

select set_config('role', 'service_role', true);
select results_eq(
  $$select recipients, guest_count from public.outbox_questions_waiting_email(
    '00000000-0000-0000-0000-00000000000a')$$,
  $$values (array['owner-a@test.local', 'staff-a@test.local'], 1)$$,
  'owner and staff of tenant A; two questions of one guest count one guest'
);
select results_eq(
  $$select q.value ->> 'question', q.value ->> 'unit_name', (q.value ->> 'created_at')::timestamptz
    from public.outbox_questions_waiting_email('00000000-0000-0000-0000-00000000000a') e
    cross join lateral jsonb_array_elements(e.questions) with ordinality q
    order by q.ordinality$$,
  $$values ('Question 1'::text, 'Unit A'::text, now() - interval '3 hours'),
    ('Question 2'::text, 'Unit A'::text, now() - interval '2 hours')$$,
  'only tenant A''s open questions, oldest first'
);
select is_empty(
  $$select * from public.outbox_questions_waiting_email('00000000-0000-0000-0000-0000000000ff')$$,
  'an unknown tenant has no digest'
);
reset role;

select pg_temp.ask(3, '00000000-0000-0000-0004-000000026401', '-1 hour');
select is(
  (select guest_count from public.outbox_questions_waiting_email(pg_temp.a())),
  2,
  'a question of a second guest counts a second guest'
);
delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a';
select is(
  (select questions -> 0 from public.outbox_questions_waiting_email(pg_temp.a())),
  jsonb_build_object(
    'question', 'Question 1', 'unit_name', null, 'created_at', now() - interval '3 hours',
    'conversation_id', pg_temp.conversation_a(), 'guest_message', null
  ),
  'a deleted unit gives a null unit name'
);
select pg_temp.reset();
select results_eq(
  $$select guest_count, questions from public.outbox_questions_waiting_email(pg_temp.a())$$,
  $$values (0, '[]'::jsonb)$$,
  'nothing open: 0 guests and an empty list'
);

-- Grants --------------------------------------------------------------------------------------
select ok(
  not has_function_privilege(r.role, f.signature, 'execute'),
  r.role || ' cannot execute ' || f.signature
)
from (values ('anon'), ('authenticated')) as r (role)
cross join (values
  ('private.queue_waiting_question_reminders(timestamptz)'),
  ('public.queue_waiting_question_reminders()'),
  ('public.outbox_questions_waiting_email(uuid)')
) as f (signature);

create function pg_temp.reminder_functions_denied(p_who text)
returns setof text
language plpgsql
as $$
begin
  return next throws_ok(
    'select public.queue_waiting_question_reminders()', '42501', null,
    p_who || ' cannot queue reminders'
  );
  return next throws_ok(
    $q$select * from public.outbox_questions_waiting_email(
      '00000000-0000-0000-0000-00000000000a')$q$,
    '42501', null, p_who || ' cannot read the digest'
  );
end;
$$;
grant execute on function pg_temp.reminder_functions_denied(text) to anon, authenticated;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select pg_temp.reminder_functions_denied('owner A');
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select pg_temp.reminder_functions_denied('the agent');
select tests.authenticate_as_anon();
select pg_temp.reminder_functions_denied('anon');
select tests.clear_authentication();

select pg_temp.ask(1, pg_temp.conversation_a(), '-3 hours');
select set_config('role', 'service_role', true);
select lives_ok(
  'select public.queue_waiting_question_reminders()', 'the service role can run the job''s function'
);
reset role;
select is(
  pg_temp.reminders(pg_temp.a()), '{-3h/1}', 'the public wrapper runs the decision at now()'
);

select * from finish();
rollback;
