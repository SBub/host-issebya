-- M2.6 Online evals: score a sample of real replies per tenant (issue #93,
-- docs/design/multi-tenant.md D10 "Online").
--
-- 1. public.tenant.eval_consent: opt-in to anonymised host answers becoming candidate eval cases.
--    Service role only (members keep update on name alone).
-- 2. public.llm_call: purpose eval_judge (platform cost, never charged to the tenant) and UNIQUE
--    (tenant_id, id), the target of eval_score's composite foreign key.
-- 3. public.eval_score: one LLM judge verdict per (assistant reply, judge, judge version), UNIQUE
--    so retries, overlapping sampler runs and reruns never score the same reply twice.
-- 4. private.redact_contact_details(text), public.eval_candidate and the AFTER UPDATE trigger on
--    unanswered_question that stores one redacted candidate case per answered question of a
--    consenting tenant (UNIQUE unanswered_question_id).
-- 5. Service role functions for the sampler, the scorer and the report: the deterministic sample
--    bucket private.eval_sample_bucket(uuid), public.eval_reply_candidates(...),
--    public.eval_budget_today(as_of) and public.eval_online_report(...). They return ids, counts
--    and sums, never message content.

-- 1. tenant.eval_consent -----------------------------------------------------------------------

alter table public.tenant add column eval_consent boolean not null default false;

comment on column public.tenant.eval_consent is
  'Opt-in: a host answer to an escalated question becomes an anonymised candidate eval case (eval_candidate). Set only by the service role (eval:consent), never by members (issue #93, D10).';

-- 2. llm_call ----------------------------------------------------------------------------------

alter table public.llm_call drop constraint llm_call_purpose_check;
alter table public.llm_call
  add constraint llm_call_purpose_check
  check (purpose in ('guest_reply', 'embedding', 'eval_judge'));

-- Target of eval_score_llm_call_fkey.
alter table public.llm_call
  add constraint llm_call_tenant_id_id_key unique (tenant_id, id);

comment on table public.llm_call is
  'What we pay: one row per model or embedding call, failed calls and retries included, with tokens and the OpenRouter cost in USD (issue #59, D8). eval_judge rows are online eval judge calls: platform cost, never charged to the tenant (issue #93, D10).';

-- 3. eval_score --------------------------------------------------------------------------------

create table public.eval_score (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  conversation_id uuid not null,
  message_id uuid not null,
  judge text not null check (judge in ('groundedness', 'escalation')),
  judge_version text not null check (char_length(judge_version) between 1 and 100),
  verdict text not null check (verdict in ('pass', 'fail', 'unsure')),
  score numeric(4, 3) null check (score between 0 and 1),
  reason text not null check (char_length(reason) <= 1000),
  model text not null check (char_length(model) between 1 and 200),
  llm_call_id uuid null,
  created_at timestamptz not null default now(),
  -- The scored reply is in the same conversation and tenant.
  constraint eval_score_message_fkey foreign key (tenant_id, conversation_id, message_id)
    references public.message (tenant_id, conversation_id, id) on delete cascade,
  -- The judge call of the same tenant; the score outlives a deleted cost row.
  constraint eval_score_llm_call_fkey foreign key (tenant_id, llm_call_id)
    references public.llm_call (tenant_id, id) on delete set null (llm_call_id),
  -- One verdict per reply, judge and judge version: a retry or a second sampler run never scores
  -- (and pays for) the same reply twice; a new judge version scores again (D10).
  constraint eval_score_message_id_judge_judge_version_key unique (message_id, judge, judge_version)
);

create index eval_score_tenant_id_created_at_idx on public.eval_score (tenant_id, created_at);
create index eval_score_tenant_id_conversation_id_message_id_idx
  on public.eval_score (tenant_id, conversation_id, message_id);
create index eval_score_tenant_id_llm_call_id_idx
  on public.eval_score (tenant_id, llm_call_id) where llm_call_id is not null;

create trigger eval_score_tenant_id_immutable
  before update of tenant_id on public.eval_score
  for each row execute function private.prevent_tenant_id_change();

create function private.eval_score_before_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.message m
    where m.tenant_id = new.tenant_id
      and m.conversation_id = new.conversation_id
      and m.id = new.message_id
      and m.role <> 'assistant'
  ) then
    raise exception 'a score must point at an assistant message' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.eval_score_before_insert() from public;

create trigger eval_score_before_insert
  before insert on public.eval_score
  for each row execute function private.eval_score_before_insert();

comment on table public.eval_score is
  'One online eval judge verdict per assistant reply, judge and judge version (UNIQUE message_id, judge, judge_version): retries and overlapping sampler runs never score the same reply twice. Members read, only the service role writes (issue #93, D10).';

alter table public.eval_score enable row level security;

create policy eval_score_select_member on public.eval_score
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.eval_score from anon, authenticated;
grant select on table public.eval_score to authenticated;

-- 4. eval_candidate ----------------------------------------------------------------------------

-- Emails become [email]; phone numbers become [phone]: a + followed by at least 7 digits, or any
-- run of at least 9 digits, with optional spaces, dots, dashes or parentheses between the digits.
-- A run touching another digit or a colon is not a phone, so dates (2026-12-16, also with a time
-- after it), times, door codes (4 to 6 digits) and prices stay.
create function private.redact_contact_details(value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(
        value,
        '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',
        '[email]',
        'g'
      ),
      '\+[ .()-]*[0-9]([ .()-]*[0-9]){6,}(?![0-9:])',
      '[phone]',
      'g'
    ),
    '(?<![0-9])\(?[0-9]([ .()-]*[0-9]){8,}(?![0-9:])',
    '[phone]',
    'g'
  );
$$;

revoke all on function private.redact_contact_details(text) from public;

create table public.eval_candidate (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  unanswered_question_id uuid not null,
  property_unit_id uuid null,
  question text not null check (char_length(question) between 1 and 2000),
  guest_message text not null check (char_length(guest_message) between 1 and 8000),
  answer text not null check (char_length(answer) between 1 and 8000),
  created_at timestamptz not null default now(),
  constraint eval_candidate_question_fkey foreign key (tenant_id, unanswered_question_id)
    references public.unanswered_question (tenant_id, id) on delete cascade,
  constraint eval_candidate_unit_fkey foreign key (tenant_id, property_unit_id)
    references public.property_unit (tenant_id, id) on delete set null (property_unit_id),
  -- One candidate per answered question, however often the answer is submitted (D10).
  constraint eval_candidate_unanswered_question_id_key unique (unanswered_question_id)
);

create index eval_candidate_tenant_id_created_at_idx
  on public.eval_candidate (tenant_id, created_at);
create index eval_candidate_tenant_id_property_unit_id_idx
  on public.eval_candidate (tenant_id, property_unit_id) where property_unit_id is not null;

create trigger eval_candidate_tenant_id_immutable
  before update of tenant_id on public.eval_candidate
  for each row execute function private.prevent_tenant_id_change();

comment on table public.eval_candidate is
  'A redacted host answer to an escalated question of a consenting tenant, a candidate case for the offline eval suite that a human reviews (eval:export-candidates). One per question (UNIQUE unanswered_question_id). Members read, only the service role and the answer trigger write (issue #93, D10).';

alter table public.eval_candidate enable row level security;

create policy eval_candidate_select_member on public.eval_candidate
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.eval_candidate from anon, authenticated;
grant select on table public.eval_candidate to authenticated;

create function private.eval_candidate_after_answer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_answer text;
  v_guest_message text;
  v_unit_id uuid;
begin
  if not coalesce(
    (select t.eval_consent from public.tenant t where t.id = new.tenant_id), false
  ) then
    return null;
  end if;

  select m.content into v_answer
  from public.message m
  where m.tenant_id = new.tenant_id
    and m.conversation_id = new.conversation_id
    and m.role = 'host'
    and m.reply_to_message_id = new.message_id
  order by m.created_at desc, m.id desc
  limit 1;
  if v_answer is null then
    return null;
  end if;

  select m.content into v_guest_message
  from public.message m
  where m.tenant_id = new.tenant_id
    and m.conversation_id = new.conversation_id
    and m.id = new.message_id;

  select c.property_unit_id into v_unit_id
  from public.conversation c
  where c.tenant_id = new.tenant_id and c.id = new.conversation_id;

  -- A candidate can never fail the host's answer transaction.
  begin
    insert into public.eval_candidate (
      tenant_id, unanswered_question_id, property_unit_id, question, guest_message, answer
    )
    values (
      new.tenant_id,
      new.id,
      v_unit_id,
      left(private.redact_contact_details(new.question), 2000),
      left(private.redact_contact_details(v_guest_message), 8000),
      left(private.redact_contact_details(v_answer), 8000)
    )
    on conflict on constraint eval_candidate_unanswered_question_id_key do nothing;
  exception when others then
    raise warning 'eval_candidate for question % not stored: %', new.id, sqlerrm;
  end;

  return null;
end;
$$;

revoke all on function private.eval_candidate_after_answer() from public;

create trigger unanswered_question_eval_candidate
  after update of status on public.unanswered_question
  for each row
  when (old.status = 'open' and new.status = 'answered')
  execute function private.eval_candidate_after_answer();

-- 5. Service role functions --------------------------------------------------------------------

-- The deterministic sample bucket 0 to 99 of a reply: the first 7 hex characters of the SHA-256
-- of its id as text, modulo 100. LANDMINE: sampleBucket in
-- apps/guest-communication-agent/src/online-evals/sample.ts computes the same value; change both.
create function private.eval_sample_bucket(message_id uuid)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (
    ('x' || left(
      pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(eval_sample_bucket.message_id::text, 'UTF8')),
        'hex'
      ),
      7
    ))::bit(28)::integer
  ) % 100;
$$;

revoke all on function private.eval_sample_bucket(uuid) from public;

-- The sampler scans assistant replies of the last 48 hours across all tenants.
create index message_assistant_created_at_idx
  on public.message (created_at) where role = 'assistant';

create function public.eval_reply_candidates(
  groundedness_version text,
  escalation_version text,
  sample_percent integer,
  max_rows integer default 1000,
  as_of timestamptz default now(),
  only_tenant uuid default null
)
returns table (
  tenant_id uuid,
  conversation_id uuid,
  message_id uuid,
  created_at timestamptz,
  missing_judges text[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if eval_reply_candidates.sample_percent is null
    or eval_reply_candidates.sample_percent not between 0 and 100 then
    raise exception 'sample_percent must be 0 to 100' using errcode = '22023';
  end if;
  if eval_reply_candidates.max_rows is null
    or eval_reply_candidates.max_rows not between 0 and 5000 then
    raise exception 'max_rows must be 0 to 5000' using errcode = '22023';
  end if;

  return query
  select c.tenant_id, c.conversation_id, c.message_id, c.created_at, c.missing_judges
  from (
    select
      m.tenant_id,
      m.conversation_id,
      m.id as message_id,
      m.created_at,
      pg_catalog.array_remove(array[
        case when not exists (
          select 1 from public.eval_score s
          where s.message_id = m.id
            and s.judge = 'groundedness'
            and s.judge_version = eval_reply_candidates.groundedness_version
        ) then 'groundedness' end,
        case when not exists (
          select 1 from public.eval_score s
          where s.message_id = m.id
            and s.judge = 'escalation'
            and s.judge_version = eval_reply_candidates.escalation_version
        ) then 'escalation' end
      ], null) as missing_judges
    from public.message m
    join public.message g
      on g.tenant_id = m.tenant_id
      and g.conversation_id = m.conversation_id
      and g.id = m.reply_to_message_id
      and g.role = 'guest'
    join public.message_turn t
      on t.tenant_id = m.tenant_id
      and t.conversation_id = m.conversation_id
      and t.message_id = m.id
    where m.role = 'assistant'
      and m.created_at >= eval_reply_candidates.as_of - interval '48 hours'
      and m.created_at <= eval_reply_candidates.as_of - interval '10 minutes'
      and (eval_reply_candidates.only_tenant is null
        or m.tenant_id = eval_reply_candidates.only_tenant)
      -- Fallback replies and rows without the fallback field or the messages array are skipped.
      and pg_catalog.jsonb_typeof(t.turn_messages -> 'messages') = 'array'
      and (t.turn_messages ->> 'fallback') = 'false'
      and private.eval_sample_bucket(m.id) < eval_reply_candidates.sample_percent
  ) c
  where pg_catalog.cardinality(c.missing_judges) > 0
  order by c.created_at, c.message_id
  limit eval_reply_candidates.max_rows;
end;
$$;

comment on function public.eval_reply_candidates(text, text, integer, integer, timestamptz, uuid) is
  'The online eval sample: assistant replies 10 minutes to 48 hours before as_of (inclusive) that answer a guest message, are not a fallback, fall in the deterministic sample (private.eval_sample_bucket(id) < sample_percent) and miss a score of at least one current judge version, oldest first. Ids only. Service role only (issue #93, D10).';

revoke all on function public.eval_reply_candidates(text, text, integer, integer, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.eval_reply_candidates(text, text, integer, integer, timestamptz, uuid)
  to service_role;

create function public.eval_budget_today(as_of timestamptz default now())
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select
      (pg_catalog.date_trunc('day', eval_budget_today.as_of at time zone 'utc')
        at time zone 'utc') as day_start
  )
  select pg_catalog.jsonb_build_object(
    'spent_usd',
    (
      select coalesce(sum(l.cost_usd), 0)
      from public.llm_call l, bounds b
      where l.purpose = 'eval_judge'
        and l.started_at >= b.day_start
        and l.started_at < b.day_start + interval '1 day'
    ),
    'scored_by_tenant',
    (
      select coalesce(pg_catalog.jsonb_object_agg(x.tenant_id, x.scored), '{}'::jsonb)
      from (
        select s.tenant_id, count(distinct s.message_id) as scored
        from public.eval_score s, bounds b
        where s.created_at >= b.day_start
          and s.created_at < b.day_start + interval '1 day'
        group by s.tenant_id
      ) x
    )
  );
$$;

comment on function public.eval_budget_today(timestamptz) is
  'The online eval budget of the UTC day of as_of: spent_usd (eval_judge llm_call cost) and scored_by_tenant (distinct replies scored per tenant). Service role only (issue #93, D10).';

revoke all on function public.eval_budget_today(timestamptz) from public, anon, authenticated;
grant execute on function public.eval_budget_today(timestamptz) to service_role;

create function public.eval_online_report(
  since timestamptz,
  groundedness_version text,
  escalation_version text
)
returns table (
  tenant_id uuid,
  tenant_name text,
  replies_scored integer,
  groundedness_pass integer,
  groundedness_fail integer,
  groundedness_unsure integer,
  escalation_tp integer,
  escalation_fp integer,
  escalation_fn integer,
  escalation_tn integer,
  escalation_unsure integer,
  judge_cost_usd numeric
)
language sql
stable
security definer
set search_path = ''
as $$
  with scores as (
    select
      s.tenant_id,
      s.message_id,
      s.judge,
      s.verdict,
      exists (
        select 1
        from public.message r
        join public.unanswered_question q
          on q.tenant_id = r.tenant_id and q.message_id = r.reply_to_message_id
        where r.id = s.message_id
      ) as escalated
    from public.eval_score s
    where s.created_at >= eval_online_report.since
      and (
        (s.judge = 'groundedness' and s.judge_version = eval_online_report.groundedness_version)
        or (s.judge = 'escalation' and s.judge_version = eval_online_report.escalation_version)
      )
  ),
  per_tenant as (
    select
      sc.tenant_id,
      count(distinct sc.message_id)::integer as replies_scored,
      count(*) filter (where sc.judge = 'groundedness' and sc.verdict = 'pass')::integer as g_pass,
      count(*) filter (where sc.judge = 'groundedness' and sc.verdict = 'fail')::integer as g_fail,
      count(*) filter (where sc.judge = 'groundedness' and sc.verdict = 'unsure')::integer
        as g_unsure,
      count(*) filter (where sc.judge = 'escalation' and sc.verdict = 'pass' and sc.escalated)
        ::integer as e_tp,
      count(*) filter (where sc.judge = 'escalation' and sc.verdict = 'fail' and sc.escalated)
        ::integer as e_fp,
      count(*) filter (where sc.judge = 'escalation' and sc.verdict = 'fail' and not sc.escalated)
        ::integer as e_fn,
      count(*) filter (where sc.judge = 'escalation' and sc.verdict = 'pass' and not sc.escalated)
        ::integer as e_tn,
      count(*) filter (where sc.judge = 'escalation' and sc.verdict = 'unsure')::integer
        as e_unsure
    from scores sc
    group by sc.tenant_id
  )
  select
    p.tenant_id,
    t.name,
    p.replies_scored,
    p.g_pass,
    p.g_fail,
    p.g_unsure,
    p.e_tp,
    p.e_fp,
    p.e_fn,
    p.e_tn,
    p.e_unsure,
    (
      select coalesce(sum(l.cost_usd), 0)
      from public.llm_call l
      where l.tenant_id = p.tenant_id
        and l.purpose = 'eval_judge'
        and l.started_at >= eval_online_report.since
    )
  from per_tenant p
  join public.tenant t on t.id = p.tenant_id
  order by t.name, p.tenant_id;
$$;

comment on function public.eval_online_report(timestamptz, text, text) is
  'The online eval report per tenant since a time, current judge versions only: replies scored, groundedness pass, fail and unsure, escalation tp, fp, fn, tn and unsure (escalated = an unanswered_question exists for the reply''s guest message), and the eval_judge cost. Counts and sums only. Service role only (issue #93, D10).';

revoke all on function public.eval_online_report(timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.eval_online_report(timestamptz, text, text) to service_role;
