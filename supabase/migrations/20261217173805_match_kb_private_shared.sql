-- Private shared entries (issue #149): a ticked whole-property knowledge base entry
-- (secret = true, property_unit_id is null) is never returned to the agent. The agent learns only
-- its id and rank, so it can escalate the guest's question instead of guessing. Unit codes live in
-- unit-scoped entries, which match_kb returns only to that unit's guests.
--
-- 1. public.match_kb gains exclude_private_shared (default true): when true, ticked
--    whole-property rows are never returned. Same body, return columns and grants otherwise.
-- 2. public.match_kb_private_shared: id and rank of the ticked whole-property entries that would
--    rank inside the unfiltered top match_count, never title or body.

-- 1. match_kb ----------------------------------------------------------------------------------
-- No vector index: see 20261215094411_kb_embeddings_match_kb.sql (decision 8).

drop function public.match_kb(extensions.vector, uuid, uuid, integer, double precision);

create function public.match_kb(
  query_embedding extensions.vector(1536),
  property_id uuid,
  property_unit_id uuid,
  match_count integer default 5,
  min_similarity double precision default 0.3,
  exclude_private_shared boolean default true
)
returns table (
  id uuid,
  title text,
  body text,
  property_unit_id uuid,
  similarity double precision
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    k.id,
    k.title,
    k.body,
    k.property_unit_id,
    1 - (k.embedding operator(extensions.<=>) match_kb.query_embedding) as similarity
  from public.kb_document k
  where k.property_id = match_kb.property_id
    and (k.property_unit_id is null or k.property_unit_id = match_kb.property_unit_id)
    and k.embedding is not null
    and 1 - (k.embedding operator(extensions.<=>) match_kb.query_embedding)
      >= match_kb.min_similarity
    and not (match_kb.exclude_private_shared and k.secret and k.property_unit_id is null)
  order by k.embedding operator(extensions.<=>) match_kb.query_embedding, k.id
  limit least(greatest(match_kb.match_count, 1), 20);
$$;

comment on function public.match_kb(extensions.vector, uuid, uuid, integer, double precision, boolean) is
  'Top match_count knowledge base entries of one property that apply to the whole property or to the given unit, by cosine similarity. No tenant filter: RLS limits it to the caller''s tenant. min_similarity 0.3 is the cosine floor for text-embedding-3-small, where unrelated short texts score about 0.1 to 0.2 and a matching question and entry about 0.35 to 0.7 (the floor of the legacy match_documents); tune it against the evals, not by guessing (issue #40). exclude_private_shared (default true) leaves out ticked whole-property entries (secret and no unit), which never reach the agent (issue #149).';

revoke all on function public.match_kb(extensions.vector, uuid, uuid, integer, double precision, boolean)
  from public, anon;
grant execute on function public.match_kb(extensions.vector, uuid, uuid, integer, double precision, boolean)
  to authenticated;

-- 2. match_kb_private_shared -------------------------------------------------------------------

create function public.match_kb_private_shared(
  query_embedding extensions.vector(1536),
  property_id uuid,
  property_unit_id uuid,
  match_count integer default 5,
  min_similarity double precision default 0.3
)
returns table (
  id uuid,
  rank integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select ranked.id, ranked.rank
  from (
    select
      k.id,
      k.secret,
      k.property_unit_id,
      (pg_catalog.row_number() over (
        order by k.embedding operator(extensions.<=>) match_kb_private_shared.query_embedding, k.id
      ))::integer as rank
    from public.kb_document k
    where k.property_id = match_kb_private_shared.property_id
      and (
        k.property_unit_id is null
        or k.property_unit_id = match_kb_private_shared.property_unit_id
      )
      and k.embedding is not null
      and 1 - (k.embedding operator(extensions.<=>) match_kb_private_shared.query_embedding)
        >= match_kb_private_shared.min_similarity
    order by k.embedding operator(extensions.<=>) match_kb_private_shared.query_embedding, k.id
    limit least(greatest(match_kb_private_shared.match_count, 1), 20)
  ) ranked
  where ranked.secret and ranked.property_unit_id is null
  order by ranked.rank;
$$;

comment on function public.match_kb_private_shared(extensions.vector, uuid, uuid, integer, double precision) is
  'Id and rank of the ticked whole-property knowledge base entries (secret and no unit) that would rank inside the top match_count of match_kb with exclude_private_shared false. Never title or body: the agent learns only that such an entry matched and escalates the guest''s question. RLS limits it to the caller''s tenant (issue #149).';

revoke all on function public.match_kb_private_shared(extensions.vector, uuid, uuid, integer, double precision)
  from public, anon;
grant execute on function public.match_kb_private_shared(extensions.vector, uuid, uuid, integer, double precision)
  to authenticated;
