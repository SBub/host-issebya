#!/usr/bin/env bash
# Prints the grants of the LOCAL database as SQL: schemas public and private with their tables, columns,
# sequences and functions, for anon, authenticated, service_role and PUBLIC. For a hosted project that
# was created without Supabase's default grants, see docs/staging.md, "Default grants".
#
# Reads only, and only this project's own Docker container: it takes no URL and no argument.
set -euo pipefail

docker exec -i supabase_db_host-issebya \
  psql -U postgres -X -q -At -v ON_ERROR_STOP=1 <<'SQL'
set search_path = '';
select 'begin;';
with acl as (
  select 1 as rank, format('schema %I', n.nspname) as object, a.grantee, a.privilege_type as privilege
  from pg_catalog.pg_namespace n, pg_catalog.aclexplode(n.nspacl) a
  where n.nspname in ('public', 'private')
  union all
  select case c.relkind when 'S' then 3 else 2 end,
    format('%s %I.%I', case c.relkind when 'S' then 'sequence' else 'table' end, n.nspname, c.relname),
    a.grantee, a.privilege_type
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
    pg_catalog.aclexplode(c.relacl) a
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  union all
  select 4, format('table %I.%I', n.nspname, c.relname), a.grantee,
    format('%s (%I)', a.privilege_type, t.attname)
  from pg_catalog.pg_attribute t
  join pg_catalog.pg_class c on c.oid = t.attrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
    pg_catalog.aclexplode(t.attacl) a
  where n.nspname in ('public', 'private') and not t.attisdropped
  union all
  select 5, format('routine %s', p.oid::regprocedure), a.grantee, a.privilege_type
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace,
    pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
  where n.nspname in ('public', 'private')
),
named as (
  select acl.*, case when grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(grantee)::text end as role
  from acl
)
select format('grant %s on %s to %s;', string_agg(privilege, ', ' order by privilege), object, role)
from named
where role in ('PUBLIC', 'anon', 'authenticated', 'service_role')
group by rank, object, role
order by rank, object, role;
select 'commit;';
SQL
