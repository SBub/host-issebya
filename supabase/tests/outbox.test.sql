-- public.outbox (issue #52, D4, D6, D9): rows written by triggers in the same transaction as their
-- cause, one per dedupe_key; nobody but the service role reads or writes the table; claim_outbox
-- hands each due row to one worker; the email context readers are for the service role only.
begin;
select plan(76);
select tests.seed_two_tenants();

update public.tenant set plan = 'pro';
update public.property_unit set chat_enabled = true;

-- Schema -------------------------------------------------------------------------------------
select has_table('public', 'outbox', 'table outbox exists');
select col_not_null('public', 'outbox', 'tenant_id', 'tenant_id is not null');
select col_not_null('public', 'outbox', 'kind', 'kind is not null');
select col_not_null('public', 'outbox', 'payload', 'payload is not null');
select col_not_null('public', 'outbox', 'dedupe_key', 'dedupe_key is not null');
select col_not_null('public', 'outbox', 'status', 'status is not null');
select col_not_null('public', 'outbox', 'attempts', 'attempts is not null');
select col_not_null('public', 'outbox', 'send_after', 'send_after is not null');
select has_index(
  'public', 'outbox', 'outbox_status_send_after_idx', array['status', 'send_after'],
  'outbox is indexed on (status, send_after)'
);
select col_is_unique('public', 'outbox', 'dedupe_key', 'dedupe_key is unique');
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.outbox'::regclass),
  'outbox has RLS enabled'
);
select is(
  (select count(*)::int from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = 'outbox'),
  0,
  'outbox has no policies'
);

-- The fixture's questions ----------------------------------------------------------------------
select results_eq(
  $$select tenant_id, kind, status, attempts, payload from public.outbox
    where dedupe_key = 'uq-notify-00000000-0000-0000-0008-00000000000a'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, 'host_new_question'::text,
    'pending'::text, 0, jsonb_build_object(
      'unanswered_question_id', '00000000-0000-0000-0008-00000000000a',
      'conversation_id', '00000000-0000-0000-0004-00000000000a'))$$,
  'question A wrote one pending host_new_question row of tenant A with ids only'
);
select results_eq(
  $$select tenant_id, kind from public.outbox
    where dedupe_key = 'uq-notify-00000000-0000-0000-0008-00000000000b'$$,
  $$values ('00000000-0000-0000-0000-00000000000b'::uuid, 'host_new_question'::text)$$,
  'question B wrote one host_new_question row of tenant B'
);

-- The agent records a question ---------------------------------------------------------------
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a81', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a pool?',
  '00000000-0000-0000-0007-000000000a81'
);
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
create temp table recorded on commit drop as
  select id from public.record_unanswered_question(
    '00000000-0000-0000-0005-000000000a81', 'Is there a pool?'
  );
select public.record_unanswered_question('00000000-0000-0000-0005-000000000a81', 'A pool?');
select tests.clear_authentication();
select is(
  (select count(*)::int from public.outbox
    where dedupe_key = 'uq-notify-' || (select id from recorded)),
  1,
  'recording a question twice writes one outbox row'
);
select is(
  (select payload ->> 'unanswered_question_id' from public.outbox
    where dedupe_key = 'uq-notify-' || (select id from recorded)),
  (select id::text from recorded),
  'the row points at the recorded question'
);

-- Conflict on the dedupe key -----------------------------------------------------------------
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a82', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a gym?',
  '00000000-0000-0000-0007-000000000a82'
);
insert into public.outbox (tenant_id, kind, dedupe_key)
values (
  '00000000-0000-0000-0000-00000000000a', 'host_new_question',
  'uq-notify-00000000-0000-0000-0008-000000000a82'
);
select lives_ok(
  $$insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0008-000000000a82', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a82',
      'Is there a gym?')$$,
  'a question whose dedupe key is taken is still inserted'
);
select is(
  (select count(*)::int from public.outbox
    where dedupe_key = 'uq-notify-00000000-0000-0000-0008-000000000a82'),
  1,
  'the taken dedupe key still has one row'
);

-- Rollback -----------------------------------------------------------------------------------
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a83', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a spa?',
  '00000000-0000-0000-0007-000000000a83'
);
savepoint before_question;
insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values ('00000000-0000-0000-0008-000000000a83', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a83',
  'Is there a spa?');
rollback to savepoint before_question;
select is_empty(
  $$select id from public.outbox
    where dedupe_key = 'uq-notify-00000000-0000-0000-0008-000000000a83'$$,
  'a rolled back question leaves no outbox row'
);

-- Host answer --------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
create temp table answered on commit drop as
  select (public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Yes, there is a crib.',
    '00000000-0000-0000-0009-000000000a81', false
  ) ->> 'message_id')::uuid as message_id;
select tests.clear_authentication();
grant select on answered to service_role;
select results_eq(
  $$select kind, status, send_after, payload from public.outbox
    where dedupe_key = 'guest-notify-' || (select message_id from answered)$$,
  $$select 'guest_host_answer'::text, 'pending'::text, now() + interval '5 minutes',
    jsonb_build_object('message_id', message_id,
      'conversation_id', '00000000-0000-0000-0004-00000000000a'::uuid)
    from answered$$,
  'a host answer writes one guest_host_answer row due in 5 minutes with ids only'
);
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a84', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'Thanks',
  '00000000-0000-0000-0007-000000000a84'
);
insert into public.message (id, tenant_id, conversation_id, role, content, reply_to_message_id)
values (
  '00000000-0000-0000-0005-000000000a85', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'assistant', 'You are welcome',
  '00000000-0000-0000-0005-000000000a84'
);
select is_empty(
  $$select id from public.outbox where dedupe_key in (
    'guest-notify-00000000-0000-0000-0005-000000000a84',
    'guest-notify-00000000-0000-0000-0005-000000000a85')$$,
  'guest and assistant messages write no outbox row'
);

-- Isolation ----------------------------------------------------------------------------------
create function pg_temp.outbox_denied(p_who text)
returns setof text
language plpgsql
as $$
begin
  return next throws_ok(
    'select count(*) from public.outbox', '42501', null, p_who || ' cannot read outbox'
  );
  return next throws_ok(
    $q$insert into public.outbox (tenant_id, kind, dedupe_key)
      values ('00000000-0000-0000-0000-00000000000a', 'host_new_question', 'forged')$q$,
    '42501', null, p_who || ' cannot insert into outbox'
  );
  return next throws_ok(
    $q$update public.outbox set status = 'sent', sent_at = now()$q$,
    '42501', null, p_who || ' cannot update outbox'
  );
  return next throws_ok(
    'delete from public.outbox', '42501', null, p_who || ' cannot delete from outbox'
  );
end;
$$;
grant execute on function pg_temp.outbox_denied(text) to anon, authenticated;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select pg_temp.outbox_denied('guest X');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select pg_temp.outbox_denied('owner A');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select pg_temp.outbox_denied('staff A');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select pg_temp.outbox_denied('owner B');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select pg_temp.outbox_denied('the stranger');
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select pg_temp.outbox_denied('the agent tenant token');
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select pg_temp.outbox_denied('the agent conversation token');
select tests.authenticate_as_anon();
select pg_temp.outbox_denied('anon');
select tests.clear_authentication();

-- Worker functions are for the service role only -----------------------------------------------
create function pg_temp.worker_functions_denied(p_who text)
returns setof text
language plpgsql
as $$
begin
  return next throws_ok(
    'select * from public.claim_outbox(10)', '42501', null, p_who || ' cannot claim'
  );
  return next throws_ok(
    $q$select * from public.outbox_host_question_email('00000000-0000-0000-0008-00000000000a')$q$,
    '42501', null, p_who || ' cannot read the host email context'
  );
  return next throws_ok(
    $q$select * from public.outbox_guest_answer_email('00000000-0000-0000-0005-0000000000aa')$q$,
    '42501', null, p_who || ' cannot read the guest email context'
  );
end;
$$;
grant execute on function pg_temp.worker_functions_denied(text) to anon, authenticated;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select pg_temp.worker_functions_denied('owner A');
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select pg_temp.worker_functions_denied('the agent');
select tests.authenticate_as_anon();
select pg_temp.worker_functions_denied('anon');
select tests.clear_authentication();

-- Context readers ----------------------------------------------------------------------------
insert into public.message (id, tenant_id, conversation_id, role, content)
values (
  '00000000-0000-0000-0005-000000000b81', '00000000-0000-0000-0000-00000000000b',
  '00000000-0000-0000-0004-00000000000b', 'host', 'Yes, bikes are fine.'
);

select set_config('role', 'service_role', true);
select results_eq(
  $$select recipients, tenant_name, question, unit_name, question_status, direct
    from public.outbox_host_question_email('00000000-0000-0000-0008-00000000000a')$$,
  $$values (array['owner-a@test.local', 'staff-a@test.local'], 'Tenant A'::text,
    'Is there a crib?'::text, 'Unit A'::text, 'answered'::text, false)$$,
  'the host email of question A goes to owner A and staff A only'
);
select results_eq(
  $$select recipients, tenant_name, unit_name, question_status
    from public.outbox_host_question_email('00000000-0000-0000-0008-00000000000b')$$,
  $$values (array['owner-b@test.local'], 'Tenant B'::text, null::text, 'open'::text)$$,
  'the host email of question B goes to owner B, no unit'
);
select is_empty(
  $$select * from public.outbox_host_question_email('00000000-0000-0000-0008-0000000000ff')$$,
  'a missing question has no host email'
);
select results_eq(
  $$select recipient, host_name, conversation_id, unit_id, unit_name, read_at
    from public.outbox_guest_answer_email((select message_id from answered))$$,
  $$values ('guest-x@test.local'::text, 'Tenant A'::text,
    '00000000-0000-0000-0004-00000000000a'::uuid, '00000000-0000-0000-0002-00000000000a'::uuid,
    'Unit A'::text, null::timestamptz)$$,
  'the guest email of the answer goes to guest X with unit A, unread'
);
select results_eq(
  $$select recipient, unit_id, unit_name
    from public.outbox_guest_answer_email('00000000-0000-0000-0005-000000000b81')$$,
  $$values ('guest-y@test.local'::text, null::uuid, null::text)$$,
  'a conversation without a unit has a null unit'
);
select is_empty(
  $$select * from public.outbox_guest_answer_email('00000000-0000-0000-0005-0000000000aa')$$,
  'a non-host message has no guest email'
);
reset role;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select public.mark_messages_read('00000000-0000-0000-0004-00000000000a');
select tests.clear_authentication();
select isnt(
  (select read_at from public.outbox_guest_answer_email((select message_id from answered))),
  null,
  'after the guest read the chat, the answer is read'
);

-- Claim --------------------------------------------------------------------------------------
-- Every existing row out of the way, then one row per case (ids ...000c-<n>).
update public.outbox set send_after = now() + interval '1 hour' where status = 'pending';
insert into public.outbox (
  id, tenant_id, kind, dedupe_key, status, attempts, send_after, locked_until, sent_at
)
select ('00000000-0000-0000-000c-00000000000' || v.n)::uuid,
  '00000000-0000-0000-0000-00000000000a', 'host_new_question', 'claim-test-' || v.n, v.status,
  v.attempts, now() + v.due, now() + v.lease, case when v.status = 'sent' then now() end
from (values
  -- 1 to 3: pending and due.
  (1, 'pending', 0, interval '-3 minutes', null::interval),
  (2, 'pending', 0, interval '-2 minutes', null),
  (3, 'pending', 0, interval '-1 minute', null),
  -- 4: pending, not due yet.
  (4, 'pending', 0, interval '1 minute', null),
  -- 5 to 7: done.
  (5, 'sent', 1, interval '-10 minutes', null),
  (6, 'skipped', 1, interval '-10 minutes', null),
  (7, 'failed', 5, interval '-10 minutes', null),
  -- 8: a worker died, its lease expired.
  (8, 'sending', 2, interval '-10 minutes', interval '-1 second'),
  -- 9: a worker holds it.
  (9, 'sending', 1, interval '-10 minutes', interval '1 minute')
) as v (n, status, attempts, due, lease);

select ok(
  pg_catalog.pg_get_functiondef('public.claim_outbox(integer, uuid, timestamptz)'::regprocedure)
    ilike '%for update skip locked%',
  'claim_outbox locks with FOR UPDATE SKIP LOCKED'
);

select set_config('role', 'service_role', true);
select set_eq(
  $$select id from public.claim_outbox(2)$$,
  array['00000000-0000-0000-000c-000000000008'::uuid, '00000000-0000-0000-000c-000000000001'::uuid],
  'claim_outbox(2) returns 2 rows: the expired lease, then the oldest due row'
);
select set_eq(
  $$select id from public.claim_outbox(10)$$,
  array['00000000-0000-0000-000c-000000000002'::uuid, '00000000-0000-0000-000c-000000000003'::uuid],
  'the next claim returns the remaining due rows only'
);
select is_empty(
  $$select id from public.claim_outbox(10)$$,
  'a third claim returns nothing: claimed rows are never handed out twice'
);
reset role;

select results_eq(
  $$select id, status, attempts, locked_until from public.outbox
    where id in ('00000000-0000-0000-000c-000000000001', '00000000-0000-0000-000c-000000000008')
    order by id$$,
  $$values
    ('00000000-0000-0000-000c-000000000001'::uuid, 'sending'::text, 1,
      now() + interval '5 minutes'),
    ('00000000-0000-0000-000c-000000000008'::uuid, 'sending'::text, 3,
      now() + interval '5 minutes')$$,
  'claimed rows are sending with attempts + 1 and a 5 minute lease'
);
select results_eq(
  $$select id, status, attempts from public.outbox
    where id in (
      '00000000-0000-0000-000c-000000000004', '00000000-0000-0000-000c-000000000005',
      '00000000-0000-0000-000c-000000000006', '00000000-0000-0000-000c-000000000007',
      '00000000-0000-0000-000c-000000000009')
    order by id$$,
  $$values
    ('00000000-0000-0000-000c-000000000004'::uuid, 'pending'::text, 0),
    ('00000000-0000-0000-000c-000000000005'::uuid, 'sent'::text, 1),
    ('00000000-0000-0000-000c-000000000006'::uuid, 'skipped'::text, 1),
    ('00000000-0000-0000-000c-000000000007'::uuid, 'failed'::text, 5),
    ('00000000-0000-0000-000c-000000000009'::uuid, 'sending'::text, 1)$$,
  'future, sent, skipped, failed and leased rows are never claimed'
);

-- Batch size is clamped to at least 1.
update public.outbox set status = 'pending', send_after = now() - interval '1 minute'
  where id in ('00000000-0000-0000-000c-000000000002', '00000000-0000-0000-000c-000000000003');
select is(
  (select count(*)::int from public.claim_outbox(0)),
  1,
  'a batch size of 0 claims one row'
);

select * from finish();
rollback;
