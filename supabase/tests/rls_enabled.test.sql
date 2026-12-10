-- Catalog checks: every table in public has RLS, and no policy is open to anon or public.
-- Catches any future table created without RLS.
begin;
select plan(6);

select has_table('public', 'tenant', 'table tenant exists');
select has_table('public', 'tenant_member', 'table tenant_member exists');
select has_table('public', 'property', 'table property exists');
select has_table('public', 'property_unit', 'table property_unit exists');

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

select * from finish();
rollback;
