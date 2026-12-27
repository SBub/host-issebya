-- Host emails show a preview of the guest's message (issue #314, docs/design/multi-tenant.md D6, D9).
--
-- Both email context readers also read the latest guest message of a direct item's conversation; the
-- worker cuts it. They keep their arguments, return columns and grants. In the digest the message is
-- a key of its own: code that does not know it still prints the fixed question.

create or replace function public.outbox_host_question_email(question_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  question text,
  unit_name text,
  question_status text,
  direct boolean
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
        where tm.tenant_id = q.tenant_id and u.email is not null
      ),
      '{}'::text[]
    ),
    t.name,
    case
      when q.direct then (
        select m.content
        from public.message m
        where m.tenant_id = q.tenant_id
          and m.conversation_id = q.conversation_id
          and m.role = 'guest'
        order by m.created_at desc, m.id desc
        limit 1
      )
      else q.question
    end,
    pu.name,
    q.status,
    q.direct
  from public.unanswered_question q
  join public.tenant t on t.id = q.tenant_id
  join public.conversation c on c.tenant_id = q.tenant_id and c.id = q.conversation_id
  left join public.property_unit pu
    on pu.tenant_id = c.tenant_id and pu.property_id = c.property_id and pu.id = c.property_unit_id
  where q.id = outbox_host_question_email.question_id;
$$;

comment on function public.outbox_host_question_email(uuid) is
  'The host email of a question: every member''s email, the tenant name, the question, the unit name, the question status and direct (a guest message sent on Free, not an agent question). question is the agent''s question; for a direct item it is the latest guest message of the conversation, uncut, null when there is none. It goes only to the tenant''s own members; never log it. No row when the question is gone. Service role only (issues #52, #267, #314).';

revoke all on function public.outbox_host_question_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_host_question_email(uuid) to service_role;

create or replace function public.outbox_questions_waiting_email(tenant_id uuid)
returns table (
  recipients text[],
  guest_count integer,
  questions jsonb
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
    waiting.guest_count,
    waiting.questions
  from public.tenant t
  cross join lateral (
    select
      count(distinct c.guest_id)::integer as guest_count,
      coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'question', q.question,
            'unit_name', pu.name,
            'created_at', q.created_at,
            'conversation_id', q.conversation_id,
            'guest_message', case when q.direct then (
              select m.content
              from public.message m
              where m.tenant_id = q.tenant_id
                and m.conversation_id = q.conversation_id
                and m.role = 'guest'
              order by m.created_at desc, m.id desc
              limit 1
            ) end
          )
          order by q.created_at, q.id
        ),
        '[]'::jsonb
      ) as questions
    from public.unanswered_question q
    join public.conversation c on c.tenant_id = q.tenant_id and c.id = q.conversation_id
    left join public.property_unit pu
      on pu.tenant_id = c.tenant_id
      and pu.property_id = c.property_id
      and pu.id = c.property_unit_id
    where q.tenant_id = t.id and q.status = 'open'
  ) waiting
  where t.id = outbox_questions_waiting_email.tenant_id;
$$;

comment on function public.outbox_questions_waiting_email(uuid) is
  'The reminder digest of a tenant: every member''s email, how many guests wait, and the questions open now, oldest first, as [{question, unit_name (null when the unit is gone), created_at, conversation_id, guest_message}]. question is the stored text; guest_message is the latest guest message of a direct item''s conversation, uncut, null for an agent question or when there is none. It goes only to the tenant''s own members; never log it. [] and 0 when nothing is open; no row for an unknown tenant. Service role only (issues #264, #314, D6, D9).';

revoke all on function public.outbox_questions_waiting_email(uuid)
  from public, anon, authenticated;
grant execute on function public.outbox_questions_waiting_email(uuid) to service_role;
