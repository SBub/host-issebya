-- Knowledge base review (issue #279, D2, D4, D6): what sets confirmed_at and what does not, who may
-- confirm, the 6 month rule, the monthly host_kb_review row, its email context and the grants.
--
-- now() is constant in this transaction, so rows start with fixed old timestamps. Outbox
-- assertions are scoped to tenants A and B, because the seed.sql tenants have entries too.
begin;
select plan(59);
select tests.seed_two_tenants();

-- Helpers -------------------------------------------------------------------------------------

create function pg_temp.a() returns uuid language sql
as $$ select '00000000-0000-0000-0000-00000000000a'::uuid $$;
create function pg_temp.b() returns uuid language sql
as $$ select '00000000-0000-0000-0000-00000000000b'::uuid $$;
create function pg_temp.entry_id() returns uuid language sql
as $$ select '00000000-0000-0000-0006-000000027900'::uuid $$;
grant execute on function pg_temp.entry_id() to anon, authenticated;

create function pg_temp.vec(p_index integer)
returns extensions.vector
language sql
immutable
as $$
  select (
    array_fill(0::real, array[p_index - 1]) || array[1::real]
    || array_fill(0::real, array[1536 - p_index])
  )::extensions.vector(1536);
$$;
grant execute on function pg_temp.vec(integer) to authenticated;

-- The entry of tenant A under test, last edited and confirmed in 2020, embedded from its text, the
-- FAQ of tenant A's seeded question.
create function pg_temp.reset_entry()
returns void
language sql
as $$
  delete from public.kb_document where id = pg_temp.entry_id();
  insert into public.kb_document (
    id, tenant_id, property_id, kind, title, body, source_unanswered_question_id, embedding,
    embedded_hash, created_at, updated_at, confirmed_at
  )
  values (
    pg_temp.entry_id(), pg_temp.a(), '00000000-0000-0000-0001-00000000000a', 'faq', 'Parking',
    'Behind the house.', '00000000-0000-0000-0008-00000000000a', pg_temp.vec(1),
    private.kb_document_content_hash('Parking', 'Behind the house.'),
    '2020-01-01 00:00:00+00', '2020-01-02 03:04:05.678901+00', '2020-02-03 00:00:00+00'
  );
$$;

-- 'kept' or 'now' for updated_at and confirmed_at of the entry.
create function pg_temp.moved()
returns text
language sql
as $$
  select
    case k.updated_at when '2020-01-02 03:04:05.678901+00' then 'kept' when now() then 'now'
      else k.updated_at::text end
    || '/' ||
    case k.confirmed_at when '2020-02-03 00:00:00+00' then 'kept' when now() then 'now'
      else k.confirmed_at::text end
  from public.kb_document k where k.id = pg_temp.entry_id();
$$;

create function pg_temp.review_keys(p_tenant_id uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(o.dedupe_key order by o.dedupe_key), '{}')
  from public.outbox o where o.kind = 'host_kb_review' and o.tenant_id = p_tenant_id;
$$;

create function pg_temp.reset_outbox()
returns void
language sql
as $$
  delete from public.outbox where kind = 'host_kb_review';
$$;

-- Column --------------------------------------------------------------------------------------
select col_type_is('public', 'kb_document', 'confirmed_at', 'timestamp with time zone',
  'confirmed_at is a timestamptz');
select col_not_null('public', 'kb_document', 'confirmed_at', 'confirmed_at is not null');
select is(
  (select confirmed_at from public.kb_document where id = '00000000-0000-0000-0006-00000000000a'),
  now(), 'a new entry is confirmed now'
);
select ok(
  not has_column_privilege('authenticated', 'public.kb_document', 'confirmed_at', 'insert'),
  'a member cannot choose confirmed_at on insert'
);

-- Still true ----------------------------------------------------------------------------------
select pg_temp.reset_entry();
select is(pg_temp.moved(), 'kept/kept', 'the entry starts with its old timestamps');
create temporary table before_confirm as
  select content_hash, embedded_hash, embedding::text as embedding
  from public.kb_document where id = pg_temp.entry_id();

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.confirm_kb_entry(pg_temp.entry_id()), '00000000-0000-0000-0001-00000000000a'::uuid,
  'staff A confirms the entry and gets its property id'
);
select tests.clear_authentication();
select is(pg_temp.moved(), 'kept/now', 'Still true moves confirmed_at only');
select results_eq(
  $$select content_hash, embedded_hash, embedding::text from public.kb_document
    where id = pg_temp.entry_id()$$,
  $$select * from before_confirm$$,
  'Still true keeps the hashes and the embedding'
);
select ok(
  pg_temp.entry_id() not in (select id from public.stale_kb_documents(500)),
  'a confirmed entry is not embedded again'
);

select pg_temp.reset_entry();
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
update public.kb_document set confirmed_at = '2100-01-01 00:00:00+00'
  where id = pg_temp.entry_id();
select tests.clear_authentication();
select is(pg_temp.moved(), 'kept/now', 'a time chosen by the client is replaced by now()');

-- Edits ---------------------------------------------------------------------------------------
select pg_temp.reset_entry();
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
update public.kb_document set body = 'In front of the house.' where id = pg_temp.entry_id();
select tests.clear_authentication();
select is(pg_temp.moved(), 'now/now', 'an edit sets updated_at and confirmed_at');

select pg_temp.reset_entry();
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
update public.kb_document
  set title = 'Parking', body = 'Behind the house.', property_unit_id = null, secret = false
  where id = pg_temp.entry_id();
select tests.clear_authentication();
select is(pg_temp.moved(), 'now/now', 'a save without changes confirms too');

select pg_temp.reset_entry();
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
update public.kb_document set title = 'Car park', confirmed_at = '2100-01-01 00:00:00+00'
  where id = pg_temp.entry_id();
select tests.clear_authentication();
select is(
  pg_temp.moved(), 'now/now', 'an edit that also names confirmed_at still moves updated_at'
);

-- Not a confirmation --------------------------------------------------------------------------
select pg_temp.reset_entry();
select tests.authenticate_as_agent(pg_temp.a());
update public.kb_document set embedding = pg_temp.vec(2), embedded_hash = content_hash
  where id = pg_temp.entry_id();
select tests.clear_authentication();
select is(
  (select embedding::text from public.kb_document where id = pg_temp.entry_id()),
  pg_temp.vec(2)::text, 'the tenant token''s embedding save landed'
);
select is(pg_temp.moved(), 'kept/kept', 'an embedding save changes neither column');

select pg_temp.reset_entry();
delete from public.unanswered_question where id = '00000000-0000-0000-0008-00000000000a';
select is(
  (select source_unanswered_question_id from public.kb_document where id = pg_temp.entry_id()),
  null, 'deleting the source question clears the link'
);
select is(
  (select confirmed_at from public.kb_document where id = pg_temp.entry_id()),
  '2020-02-03 00:00:00+00'::timestamptz, 'and does not confirm the entry'
);

-- Isolation -----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(public.confirm_kb_entry(pg_temp.entry_id()), null, 'owner B confirms nothing of A');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(public.confirm_kb_entry(pg_temp.entry_id()), null, 'a guest confirms nothing');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(public.confirm_kb_entry(pg_temp.entry_id()), null, 'a stranger confirms nothing');
select tests.authenticate_as_agent(pg_temp.a(), '00000000-0000-0000-0004-00000000000a');
select is(
  public.confirm_kb_entry(pg_temp.entry_id()), null, 'the conversation token confirms nothing'
);
select tests.authenticate_as_agent(pg_temp.b());
select is(public.confirm_kb_entry(pg_temp.entry_id()), null, 'the tenant token of B sees no entry');
select tests.authenticate_as_agent(pg_temp.a());
select throws_ok(
  $$select public.confirm_kb_entry(pg_temp.entry_id())$$, '42501',
  'the tenant token may change only embedding and embedded_hash',
  'the tenant token of A cannot confirm'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.confirm_kb_entry(pg_temp.entry_id())$$, '42501', null, 'anon cannot confirm'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.confirm_kb_entry('00000000-0000-0000-0006-0000000000ff'), null,
  'a missing entry gives null'
);
select tests.clear_authentication();
select is(
  (select confirmed_at from public.kb_document where id = pg_temp.entry_id()),
  '2020-02-03 00:00:00+00'::timestamptz, 'none of them changed the entry'
);

-- Rule ----------------------------------------------------------------------------------------
select ok(private.kb_review_due(now() - interval '6 months'), 'due at exactly 6 months');
select ok(
  not private.kb_review_due(now() - interval '6 months' + interval '1 second'),
  'not due one second earlier'
);
select ok(
  private.kb_review_due('2026-01-15 00:00:00+00', '2026-07-15 00:00:00+00')
    and not private.kb_review_due('2026-01-15 00:00:00+00', '2026-07-14 23:59:59+00'),
  'as_of moves the rule'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select k.id, k.kb_review_due from public.kb_document k order by k.kb_review_due desc, k.title$$,
  $$values (pg_temp.entry_id(), true), ('00000000-0000-0000-0006-00000000000a'::uuid, false)$$,
  'the computed field agrees with the rule and sorts due entries first'
);
select tests.clear_authentication();

-- Job -----------------------------------------------------------------------------------------
update public.kb_document set confirmed_at = now() where tenant_id in (pg_temp.a(), pg_temp.b());
select private.queue_kb_review_emails();
select is(pg_temp.review_keys(pg_temp.a()), '{}', 'nothing due: no email for tenant A');

update public.kb_document set confirmed_at = '2020-01-01 00:00:00+00'
  where tenant_id = pg_temp.b();
select private.queue_kb_review_emails();
select is(pg_temp.review_keys(pg_temp.a()), '{}', 'old entries of tenant B give tenant A no email');
select is(cardinality(pg_temp.review_keys(pg_temp.b())), 1, 'tenant B gets its own email');

select pg_temp.reset_outbox();
update public.kb_document set confirmed_at = '2020-01-01 00:00:00+00'
  where tenant_id = pg_temp.a();
select private.queue_kb_review_emails('2031-03-01 00:00:00+00');
select results_eq(
  $$select kind, status, payload, dedupe_key from public.outbox
    where tenant_id = pg_temp.a() and kind = 'host_kb_review'$$,
  $$values ('host_kb_review'::text, 'pending'::text,
    '{"tenant_id": "00000000-0000-0000-0000-00000000000a"}'::jsonb,
    'kb-review-00000000-0000-0000-0000-00000000000a-2031-03')$$,
  'two due entries: one row with the documented key and only the tenant id in its payload'
);
select is(
  private.queue_kb_review_emails('2031-03-01 00:00:00+00'), 0, 'a rerun on the same day queues nothing'
);
select is(
  private.queue_kb_review_emails('2031-03-31 23:59:59+00'), 0,
  'the last day of the month queues nothing more'
);
select ok(
  private.queue_kb_review_emails('2031-04-01 00:00:00+00') >= 2, 'the next month queues again'
);
select is(
  pg_temp.review_keys(pg_temp.a()),
  array[
    'kb-review-00000000-0000-0000-0000-00000000000a-2031-03',
    'kb-review-00000000-0000-0000-0000-00000000000a-2031-04'
  ],
  'one row per month'
);

select pg_temp.reset_outbox();
set local timezone = 'Pacific/Auckland';
select private.queue_kb_review_emails('2031-01-31 23:30:00+00');
select is(
  pg_temp.review_keys(pg_temp.a()),
  array['kb-review-00000000-0000-0000-0000-00000000000a-2031-01'],
  'the month is the UTC month, whatever the session time zone'
);
set local timezone = 'UTC';

-- Email context -------------------------------------------------------------------------------
delete from public.kb_document where tenant_id = pg_temp.a();
insert into public.kb_document (id, tenant_id, property_id, title, body, confirmed_at)
select
  ('00000000-0000-0000-0006-0000002790' || lpad((50 - n)::text, 2, '0'))::uuid, pg_temp.a(),
  '00000000-0000-0000-0001-00000000000a', 'Entry ' || n, 'Door code 1234.',
  '2020-01-01 00:00:00+00'::timestamptz + n * interval '1 day'
from generate_series(1, 12) as n;
insert into public.kb_document (tenant_id, property_id, title, body) values
  (pg_temp.a(), '00000000-0000-0000-0001-00000000000a', 'Fresh', 'Fresh.');

select set_config('role', 'service_role', true);
select results_eq(
  $$select recipients, due_count, jsonb_array_length(entries)
    from public.outbox_kb_review_email('00000000-0000-0000-0000-00000000000a')$$,
  $$values (array['owner-a@test.local', 'staff-a@test.local'], 12, 10)$$,
  'the members of A only; every due entry counted, 10 listed'
);
select is(
  (select entries from public.outbox_kb_review_email('00000000-0000-0000-0000-00000000000a')),
  (select jsonb_agg(jsonb_build_object('title', 'Entry ' || n, 'property_name', 'Property A')
    order by n) from generate_series(1, 10) as n),
  'oldest confirmation first, title and property name only'
);
select is_empty(
  $$select * from public.outbox_kb_review_email('00000000-0000-0000-0000-0000000000ff')$$,
  'an unknown tenant has no email'
);
reset role;
update public.kb_document set confirmed_at = now() where tenant_id = pg_temp.a();
select results_eq(
  $$select due_count, entries from public.outbox_kb_review_email(pg_temp.a())$$,
  $$values (0, '[]'::jsonb)$$,
  'nothing due any more: 0 and an empty list'
);

-- Grants --------------------------------------------------------------------------------------
select ok(
  not has_function_privilege(r.role, f.signature, 'execute'),
  r.role || ' cannot execute ' || f.signature
)
from (values ('anon'), ('authenticated')) as r (role)
cross join (values
  ('private.queue_kb_review_emails(timestamptz)'),
  ('public.queue_kb_review_emails()'),
  ('public.outbox_kb_review_email(uuid)')
) as f (signature);
select ok(
  has_function_privilege('service_role', f.signature, 'execute'),
  'service_role can execute ' || f.signature
)
from (values
  ('private.queue_kb_review_emails(timestamptz)'),
  ('public.queue_kb_review_emails()'),
  ('public.outbox_kb_review_email(uuid)')
) as f (signature);
select ok(
  not has_function_privilege('anon', f.signature, 'execute'), 'anon cannot execute ' || f.signature
)
from (values
  ('private.kb_review_due(timestamptz, timestamptz)'),
  ('public.kb_review_due(public.kb_document)'),
  ('public.confirm_kb_entry(uuid)')
) as f (signature);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  'select public.queue_kb_review_emails()', '42501', null, 'owner A cannot queue the emails'
);
select throws_ok(
  $$select * from public.outbox_kb_review_email('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'owner A cannot read the email context'
);
select tests.clear_authentication();

select pg_temp.reset_outbox();
update public.kb_document set confirmed_at = '2020-01-01 00:00:00+00'
  where tenant_id = pg_temp.a();
select set_config('role', 'service_role', true);
select lives_ok(
  'select public.queue_kb_review_emails()', 'the service role can run the job''s function'
);
reset role;
select is(
  pg_temp.review_keys(pg_temp.a()),
  array['kb-review-00000000-0000-0000-0000-00000000000a-'
    || to_char(now() at time zone 'UTC', 'YYYY-MM')],
  'the public wrapper runs the decision at now()'
);

select * from finish();
rollback;
