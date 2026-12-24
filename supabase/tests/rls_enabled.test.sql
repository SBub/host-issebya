-- Catalog checks: every table in public has RLS, no policy is open to anon or public, and every
-- table with a tenant_id column has its tenant_id immutability trigger. Catches any future table
-- created without them.
begin;
select plan(33);

select has_table('public', 'tenant', 'table tenant exists');
select has_table('public', 'tenant_member', 'table tenant_member exists');
select has_table('public', 'property', 'table property exists');
select has_table('public', 'property_unit', 'table property_unit exists');
select has_table('public', 'guest', 'table guest exists');
select has_table('public', 'guest_memory', 'table guest_memory exists');
select has_table('public', 'conversation', 'table conversation exists');
select has_table('public', 'message', 'table message exists');
select has_table('public', 'message_turn', 'table message_turn exists');
select has_table('public', 'kb_document', 'table kb_document exists');
select has_table('public', 'unanswered_question', 'table unanswered_question exists');
select has_table('public', 'outbox', 'table outbox exists');
select has_table('public', 'plan', 'table plan exists');
select has_table('public', 'tenant_quota', 'table tenant_quota exists');
select has_table('public', 'usage_event', 'table usage_event exists');
select has_table('public', 'llm_call', 'table llm_call exists');
select has_table('public', 'tenant_subscription', 'table tenant_subscription exists');
select has_table('public', 'stripe_event', 'table stripe_event exists');
select has_table('public', 'eval_score', 'table eval_score exists');
select has_table('public', 'eval_candidate', 'table eval_candidate exists');
select has_table('public', 'ical_feed', 'table ical_feed exists');
select has_table('public', 'blocked_date', 'table blocked_date exists');
select has_table('public', 'price_period', 'table price_period exists');
select has_table('public', 'booking', 'table booking exists');
select has_table('public', 'booking_event', 'table booking_event exists');
select has_table('public', 'payment', 'table payment exists');
select has_table('public', 'booking_conflict', 'table booking_conflict exists');
select has_table('public', 'booking_sweeper_failure', 'table booking_sweeper_failure exists');
select has_table('public', 'unit_photo', 'table unit_photo exists');
select has_table('public', 'user_profile', 'table user_profile exists');

select is_empty(
  $$
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
  $$,
  'every table in public has RLS enabled'
);

select is_empty(
  $$
    select tablename from pg_catalog.pg_policies
    where schemaname = 'public' and ('anon' = any (roles) or 'public' = any (roles))
  $$,
  'no policy grants anything to anon or public'
);

select is_empty(
  $$
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and a.attname = 'tenant_id' and not a.attisdropped
      and not exists (
        select 1 from pg_catalog.pg_trigger t
        where t.tgrelid = c.oid and t.tgname = c.relname || '_tenant_id_immutable'
      )
  $$,
  'every table with a tenant_id column has its tenant_id immutability trigger'
);

select * from finish();
rollback;
