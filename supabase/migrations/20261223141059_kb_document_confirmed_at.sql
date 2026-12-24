-- Knowledge base review (issue #279, docs/design/multi-tenant.md D2, D4, D6): an entry no host has
-- confirmed for 6 months is due for review, and its tenant gets one email a month about it.
--
-- 1. kb_document.confirmed_at, backfilled from updated_at. updated_at stays "the text last
--    changed": the edit form's version check and the embedding sweeper's order depend on it.
-- 2. Members may name confirmed_at in an update; a trigger replaces their value with now().
-- 3. kb_document_confirm_on_edit (an edit confirms) and kb_document_still_true (a confirmation
--    alone keeps updated_at).
-- 4. kb_document_before_write: confirmed_at joins the columns the tenant token may not change.
-- 5. private.kb_review_due, the only place with the 6 months, its PostgREST computed field, and
--    public.confirm_kb_entry behind the "Still true" button.
-- 6. outbox_kind_check gains host_kb_review.
-- 7. private.queue_kb_review_emails queues at most one row per tenant and UTC month (dedupe key
--    kb-review-<tenant_id>-<YYYY-MM>); public.queue_kb_review_emails is the wrapper the
--    kb-review-email job calls, because PostgREST exposes only public.
-- 8. public.outbox_kb_review_email reads the entries due at send time.

-- 1. Column ---------------------------------------------------------------------------------------
-- supabase/tests/kb_review_backfill.test.sql replays the statements up to "set not null".

alter table public.kb_document add column confirmed_at timestamptz;

alter table public.kb_document disable trigger kb_document_set_updated_at;
update public.kb_document set confirmed_at = updated_at;
alter table public.kb_document enable trigger kb_document_set_updated_at;

alter table public.kb_document alter column confirmed_at set default now();
alter table public.kb_document alter column confirmed_at set not null;

comment on column public.kb_document.updated_at is
  'When the text or settings of the entry last changed. An embedding save and a confirmation (confirmed_at) keep it.';
comment on column public.kb_document.confirmed_at is
  'When a host last edited the entry or confirmed that it is still true. Set by triggers, never by the client (issue #279).';

-- 2. Column grant ---------------------------------------------------------------------------------
-- No insert grant: a new entry takes the default.

grant update (confirmed_at) on public.kb_document to authenticated;

-- 3. Triggers -------------------------------------------------------------------------------------
-- Triggers of the same timing fire in name order, and the names here rely on it:
-- confirm_on_edit, set_updated_at, still_true (restores what set_updated_at wrote),
-- tenant_id_immutable, write_guard (sees the final confirmed_at).

create function private.kb_document_confirm_on_edit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.confirmed_at := now();
  return new;
end;
$$;

comment on function private.kb_document_confirm_on_edit() is
  'Editing is confirming: sets confirmed_at to now() when an update names a host-edited column, even with an unchanged value (issue #279).';

revoke all on function private.kb_document_confirm_on_edit() from public;

-- A column list, not "any update": an embedding save and the foreign key's set null on
-- source_unanswered_question_id are not confirmations.
create trigger kb_document_confirm_on_edit
  before update of title, body, kind, property_unit_id, secret on public.kb_document
  for each row execute function private.kb_document_confirm_on_edit();

create function private.kb_document_still_true()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    new.confirmed_at := now();
  end if;

  -- A real edit in the same request still moves updated_at, so it cannot hide a lost update.
  if new.title is not distinct from old.title
    and new.body is not distinct from old.body
    and new.kind is not distinct from old.kind
    and new.property_id is not distinct from old.property_id
    and new.property_unit_id is not distinct from old.property_unit_id
    and new.secret is not distinct from old.secret
    and new.source_unanswered_question_id is not distinct from old.source_unanswered_question_id
  then
    new.updated_at := old.updated_at;
  end if;

  return new;
end;
$$;

comment on function private.kb_document_still_true() is
  'On an update that names confirmed_at: a client gets now() whatever it sent, and updated_at is kept unless the entry itself changed (issue #279).';

revoke all on function private.kb_document_still_true() from public;

create trigger kb_document_still_true
  before update of confirmed_at on public.kb_document
  for each row execute function private.kb_document_still_true();

-- 4. Write guard ----------------------------------------------------------------------------------

create or replace function private.kb_document_before_write()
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
        or new.secret is distinct from old.secret
        or new.confirmed_at is distinct from old.confirmed_at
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

-- 5. Review rule and confirmation -----------------------------------------------------------------

create function private.kb_review_due(confirmed_at timestamptz, as_of timestamptz default now())
returns boolean
language sql
stable
set search_path = ''
as $$
  select kb_review_due.confirmed_at <= kb_review_due.as_of - interval '6 months';
$$;

comment on function private.kb_review_due(timestamptz, timestamptz) is
  'Whether an entry last confirmed at confirmed_at is due for review: 6 months or longer ago. The only place with the interval; the pages and the monthly email both use it. as_of is for the job and its tests (issue #279).';

revoke all on function private.kb_review_due(timestamptz, timestamptz) from public, anon;
grant execute on function private.kb_review_due(timestamptz, timestamptz)
  to authenticated, service_role;

create function public.kb_review_due(entry public.kb_document)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.kb_review_due(entry.confirmed_at);
$$;

comment on function public.kb_review_due(public.kb_document) is
  'PostgREST computed field of kb_document: private.kb_review_due at now(). Selectable and sortable as kb_review_due (issue #279).';

revoke all on function public.kb_review_due(public.kb_document) from public, anon;
grant execute on function public.kb_review_due(public.kb_document) to authenticated;

-- Security invoker: RLS decides, as for every other entry edit.
create function public.confirm_kb_entry(kb_document_id uuid)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  update public.kb_document k
  set confirmed_at = now()
  where k.id = confirm_kb_entry.kb_document_id
  returning k.property_id;
$$;

comment on function public.confirm_kb_entry(uuid) is
  'The "Still true" button: sets confirmed_at to now() and nothing else, so updated_at, content_hash and the embedding stay. Returns the entry''s property id, null when the entry does not exist or is not the caller''s to edit (issue #279).';

revoke all on function public.confirm_kb_entry(uuid) from public, anon;
grant execute on function public.confirm_kb_entry(uuid) to authenticated;

-- 6. Outbox kind ----------------------------------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded',
      'host_payout_blocked', 'host_booking_conflict', 'guest_booking_cancelled',
      'host_payment_check_stuck', 'host_refund_disputed', 'host_questions_waiting',
      'host_kb_review'
    ));

-- 7. Monthly email --------------------------------------------------------------------------------

create function private.queue_kb_review_emails(as_of timestamptz default now())
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with due as (
    select distinct k.tenant_id
    from public.kb_document k
    where private.kb_review_due(k.confirmed_at, queue_kb_review_emails.as_of)
  ),
  queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select
      d.tenant_id,
      'host_kb_review',
      pg_catalog.jsonb_build_object('tenant_id', d.tenant_id),
      'kb-review-' || d.tenant_id || '-'
        || pg_catalog.to_char(queue_kb_review_emails.as_of at time zone 'UTC', 'YYYY-MM')
    from due d
    on conflict on constraint outbox_dedupe_key_key do nothing
    returning 1
  )
  select count(*)::integer from queued;
$$;

comment on function private.queue_kb_review_emails(timestamptz) is
  'Queues one host_kb_review email per tenant with at least one entry due for review and returns how many it queued. Dedupe key kb-review-<tenant_id>-<UTC month as YYYY-MM>, so a tenant gets at most one a month; an entry due after this month''s email is in next month''s. as_of is for tests. Service role only (issue #279, D6).';

revoke all on function private.queue_kb_review_emails(timestamptz)
  from public, anon, authenticated;
grant execute on function private.queue_kb_review_emails(timestamptz) to service_role;

-- No as_of: the job cannot pass a wrong time.
create function public.queue_kb_review_emails()
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.queue_kb_review_emails();
$$;

comment on function public.queue_kb_review_emails() is
  'Runs private.queue_kb_review_emails at now() for the kb-review-email job; returns how many emails it queued. Service role only (issue #279, D4, D6).';

revoke all on function public.queue_kb_review_emails() from public, anon, authenticated;
grant execute on function public.queue_kb_review_emails() to service_role;

-- 8. Email context --------------------------------------------------------------------------------

-- Security definer (auth.users), service role only. Never the body: it can hold door codes.
create function public.outbox_kb_review_email(tenant_id uuid)
returns table (
  recipients text[],
  due_count integer,
  entries jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce(
      (
        select array_agg(distinct u.email::text)
        from public.tenant_member tm
        join auth.users u on u.id = tm.user_id
        where tm.tenant_id = t.id and u.email is not null
      ),
      '{}'::text[]
    ),
    review.due_count,
    review.entries
  from public.tenant t
  cross join lateral (
    select
      count(*)::integer as due_count,
      coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object('title', d.title, 'property_name', d.property_name)
          order by d.n
        ) filter (where d.n <= 10),
        '[]'::jsonb
      ) as entries
    from (
      select
        k.title,
        p.name as property_name,
        row_number() over (order by k.confirmed_at, k.id) as n
      from public.kb_document k
      join public.property p on p.tenant_id = k.tenant_id and p.id = k.property_id
      where k.tenant_id = t.id and private.kb_review_due(k.confirmed_at)
    ) d
  ) review
  where t.id = outbox_kb_review_email.tenant_id;
$$;

comment on function public.outbox_kb_review_email(uuid) is
  'The monthly review email of a tenant: every member''s email, how many entries are due for review now, and the 10 confirmed longest ago, oldest first, as [{title, property_name}]. 0 and [] when nothing is due; no row for an unknown tenant. Service role only (issue #279, D6).';

revoke all on function public.outbox_kb_review_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_kb_review_email(uuid) to service_role;
