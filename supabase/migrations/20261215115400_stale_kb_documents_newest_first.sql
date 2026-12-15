-- Issue #48: public.stale_kb_documents lists the newest edit first.
--
-- The kb-embedding-sweeper re-sends at most 100 stale entries per hour. Newest edit first means
-- entries that always fail (they only get older) can never block a fresh save; an older stale
-- entry waits only while 100 newer ones are stale.

create or replace function public.stale_kb_documents(max_rows integer default 100)
returns table (id uuid, tenant_id uuid, content_hash text)
language sql
stable
security invoker
set search_path = ''
as $$
  select k.id, k.tenant_id, k.content_hash
  from public.kb_document k
  where k.content_hash is distinct from k.embedded_hash
  order by k.updated_at desc, k.id
  limit least(greatest(stale_kb_documents.max_rows, 0), 500);
$$;

comment on function public.stale_kb_documents(integer) is
  'Knowledge base entries whose embedding lags their text, newest edit first (updated_at desc), for the service role sweeper that re-sends kb/changed events (issues #40, #48).';

revoke all on function public.stale_kb_documents(integer) from public, anon, authenticated;
grant execute on function public.stale_kb_documents(integer) to service_role;
