-- kb_document.confirmed_at backfill (issue #279): existing entries get their updated_at, which
-- does not move. The column is dropped and the migration's own statements are replayed, from its
-- start up to "set not null", so the test checks the shipped SQL and not a copy of it.
begin;
select plan(6);
select tests.seed_two_tenants();

insert into public.kb_document (id, tenant_id, property_id, title, body, created_at, updated_at)
values
  ('00000000-0000-0000-0006-000000027901', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'Parking', 'Behind the house.',
    '2020-01-01 00:00:00+00', '2021-03-14 10:11:12.123456+00'),
  ('00000000-0000-0000-0006-000000027902', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0001-00000000000b', 'Wi-Fi', 'Ask at the desk.',
    '2020-01-01 00:00:00+00', '2022-05-06 07:08:09+00');

alter table public.kb_document drop column confirmed_at cascade;
select hasnt_column('public', 'kb_document', 'confirmed_at', 'the column is gone before the replay');

create function pg_temp.replay_backfill()
returns integer
language plpgsql
as $$
declare
  v_statements text[];
  v_last integer;
begin
  select statements into strict v_statements
  from supabase_migrations.schema_migrations
  where name = 'kb_document_confirmed_at';

  select min(s.n) into v_last
  from unnest(v_statements) with ordinality as s (statement, n)
  where s.statement like '%alter column confirmed_at set not null%';

  for i in 1 .. v_last loop
    execute v_statements[i];
  end loop;
  return v_last;
end;
$$;
select ok(pg_temp.replay_backfill() > 1, 'the migration''s backfill statements run again');

select results_eq(
  $$select id, confirmed_at from public.kb_document
    where id in ('00000000-0000-0000-0006-000000027901', '00000000-0000-0000-0006-000000027902')
    order by id$$,
  $$values
    ('00000000-0000-0000-0006-000000027901'::uuid, '2021-03-14 10:11:12.123456+00'::timestamptz),
    ('00000000-0000-0000-0006-000000027902'::uuid, '2022-05-06 07:08:09+00'::timestamptz)$$,
  'confirmed_at is backfilled from updated_at'
);
select results_eq(
  $$select id, updated_at from public.kb_document
    where id in ('00000000-0000-0000-0006-000000027901', '00000000-0000-0000-0006-000000027902')
    order by id$$,
  $$values
    ('00000000-0000-0000-0006-000000027901'::uuid, '2021-03-14 10:11:12.123456+00'::timestamptz),
    ('00000000-0000-0000-0006-000000027902'::uuid, '2022-05-06 07:08:09+00'::timestamptz)$$,
  'the backfill keeps updated_at'
);
select col_not_null('public', 'kb_document', 'confirmed_at', 'confirmed_at is not null');
select is(
  (select tgenabled::text from pg_trigger
    where tgrelid = 'public.kb_document'::regclass and tgname = 'kb_document_set_updated_at'),
  'O',
  'kb_document_set_updated_at is enabled again'
);

select * from finish();
rollback;
