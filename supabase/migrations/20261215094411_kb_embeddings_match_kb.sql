-- M1.4 Knowledge base embeddings and search (issue #40, docs/design/multi-tenant.md D2, D4).
--
-- 1. property_unit loses content_hash, embedded_hash and embedding: unit facts go into the prompt
--    in full, only kb_document is embedded.
-- 2. kb_document.content_hash is computed by the database (sha256 of title and body) on every
--    insert and update; existing rows are backfilled without touching updated_at.
-- 3. kb_document_write_guard: only the tenant token (an agent token with tenant_id and no
--    conversation_id) may change embedding and embedded_hash, and nothing else; members and the
--    conversation token may not change them. An embedding save keeps updated_at, so it never looks
--    like a host edit to the dashboard's optimistic locking.
-- 4. Column grants: no client names content_hash; members never insert an embedding.
-- 5. kb_document_update_tenant_token: the tenant token's update policy (its own tenant's rows).
-- 6. public.match_kb: top entries of one property for the whole property or one unit by cosine
--    similarity, security invoker so RLS limits it to the caller's tenant.
-- 7. public.stale_kb_documents and public.kb_document_tenant: id-level reads for the service role
--    sweeper and embedding job.

-- 1. property_unit embedding columns -----------------------------------------------------------

alter table public.property_unit
  drop column content_hash,
  drop column embedded_hash,
  drop column embedding;

-- 2. content_hash ------------------------------------------------------------------------------

-- A JSON array keeps ("a|b", "c") and ("a", "b|c") apart.
create function private.kb_document_content_hash(p_title text, p_body text)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.encode(
    extensions.digest(pg_catalog.jsonb_build_array(p_title, p_body)::text, 'sha256'),
    'hex'
  );
$$;

revoke all on function private.kb_document_content_hash(text, text) from public;
grant execute on function private.kb_document_content_hash(text, text) to authenticated;

alter table public.kb_document disable trigger kb_document_set_updated_at;
update public.kb_document
  set content_hash = private.kb_document_content_hash(title, body);
alter table public.kb_document enable trigger kb_document_set_updated_at;

-- 3. Write guard -------------------------------------------------------------------------------
-- Members and agent tokens share the authenticated role, so column grants alone cannot give the
-- tenant token a column members lack; this trigger separates them. service_role and postgres
-- (migrations, tests) are not guarded.

create function private.kb_document_before_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_embedding_changed boolean;
  v_tenant_token boolean;
begin
  new.content_hash := private.kb_document_content_hash(new.title, new.body);

  if tg_op <> 'UPDATE' then
    return new;
  end if;

  -- Compared as text: vector's = operator lives in extensions, outside the empty search_path.
  v_embedding_changed := new.embedding::text is distinct from old.embedding::text
    or new.embedded_hash is distinct from old.embedded_hash;

  if current_user = 'authenticated' then
    v_tenant_token := (select private.agent_tenant_id()) is not null
      and (select private.agent_conversation_id()) is null;

    if v_tenant_token then
      if new.title is distinct from old.title
        or new.body is distinct from old.body
        or new.kind is distinct from old.kind
        or new.property_id is distinct from old.property_id
        or new.property_unit_id is distinct from old.property_unit_id
        or new.source_unanswered_question_id is distinct from old.source_unanswered_question_id
      then
        raise exception 'the tenant token may change only embedding and embedded_hash'
          using errcode = '42501';
      end if;
    elsif v_embedding_changed then
      raise exception 'only the tenant token may change embedding and embedded_hash'
        using errcode = '42501';
    end if;
  end if;

  if v_embedding_changed
    and new.title is not distinct from old.title
    and new.body is not distinct from old.body
  then
    new.updated_at := old.updated_at;
  end if;

  return new;
end;
$$;

revoke all on function private.kb_document_before_write() from public;

-- Triggers of the same timing fire in name order: write_guard must run after set_updated_at so it
-- can restore updated_at on an embedding save.
create trigger kb_document_write_guard
  before insert or update on public.kb_document
  for each row execute function private.kb_document_before_write();

-- 4. Column grants -----------------------------------------------------------------------------
-- tenant_id and property_id stay updatable so a move into another tenant is refused by RLS and the
-- immutability trigger with 42501, as before.

revoke insert, update on table public.kb_document from anon, authenticated;

grant insert (
  id, tenant_id, property_id, property_unit_id, kind, title, body, source_unanswered_question_id
) on public.kb_document to authenticated;

grant update (
  tenant_id, property_id, property_unit_id, kind, title, body, embedding, embedded_hash
) on public.kb_document to authenticated;

-- 5. Tenant token update policy ----------------------------------------------------------------
-- The per-conversation chat token gets no write on kb_document.

create policy kb_document_update_tenant_token on public.kb_document
  for update to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and (select private.agent_conversation_id()) is null
  )
  with check (
    tenant_id = (select private.agent_tenant_id())
    and (select private.agent_conversation_id()) is null
  );

-- 6. match_kb ----------------------------------------------------------------------------------
-- No vector index (decision 8): an approximate index (HNSW, IVFFlat) finds the nearest rows across
-- every tenant first and RLS filters afterwards, so a tenant could get too few or zero results.
-- v1 scans exactly within one tenant's property through
-- kb_document_tenant_id_property_id_property_unit_id_idx. Revisit past about 100k rows with
-- per-tenant partial indexes or pgvector iterative scans.

create function public.match_kb(
  query_embedding extensions.vector(1536),
  property_id uuid,
  property_unit_id uuid,
  match_count integer default 5,
  min_similarity double precision default 0.3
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
  order by k.embedding operator(extensions.<=>) match_kb.query_embedding, k.id
  limit least(greatest(match_kb.match_count, 1), 20);
$$;

comment on function public.match_kb(extensions.vector, uuid, uuid, integer, double precision) is
  'Top match_count knowledge base entries of one property that apply to the whole property or to the given unit, by cosine similarity. No tenant filter: RLS limits it to the caller''s tenant. min_similarity 0.3 is the cosine floor for text-embedding-3-small, where unrelated short texts score about 0.1 to 0.2 and a matching question and entry about 0.35 to 0.7 (the floor of the legacy match_documents); tune it against the evals, not by guessing (issue #40).';

revoke all on function public.match_kb(extensions.vector, uuid, uuid, integer, double precision)
  from public, anon;
grant execute on function public.match_kb(extensions.vector, uuid, uuid, integer, double precision)
  to authenticated;

-- 7. Service role reads ------------------------------------------------------------------------
-- Ids, tenant and hash only, never title or body.

create function public.stale_kb_documents(max_rows integer default 100)
returns table (id uuid, tenant_id uuid, content_hash text)
language sql
stable
security invoker
set search_path = ''
as $$
  select k.id, k.tenant_id, k.content_hash
  from public.kb_document k
  where k.content_hash is distinct from k.embedded_hash
  order by k.updated_at, k.id
  limit least(greatest(stale_kb_documents.max_rows, 0), 500);
$$;

comment on function public.stale_kb_documents(integer) is
  'Knowledge base entries whose embedding lags their text, for the service role sweeper that re-sends kb/changed events (issue #40).';

revoke all on function public.stale_kb_documents(integer) from public, anon, authenticated;
grant execute on function public.stale_kb_documents(integer) to service_role;

create function public.kb_document_tenant(kb_document_id uuid)
returns uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select k.tenant_id from public.kb_document k where k.id = kb_document_tenant.kb_document_id;
$$;

comment on function public.kb_document_tenant(uuid) is
  'The tenant of a knowledge base entry, or null when it is gone, for the service role embedding job (issue #40).';

revoke all on function public.kb_document_tenant(uuid) from public, anon, authenticated;
grant execute on function public.kb_document_tenant(uuid) to service_role;

-- Column comments ------------------------------------------------------------------------------

comment on column public.kb_document.content_hash is
  'sha256 of title and body, set by the kb_document_write_guard trigger.';
comment on column public.kb_document.embedded_hash is
  'The content_hash the embedding was computed from; differs from content_hash while stale.';
comment on column public.kb_document.embedding is
  'openai/text-embedding-3-small of title and body, written only by the tenant token.';
