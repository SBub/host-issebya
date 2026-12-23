-- One digest email reminding the hosts of a tenant about unanswered guest questions (issue #264,
-- docs/design/multi-tenant.md D4, D6, D9).
--
-- 1. outbox_kind_check gains host_questions_waiting.
-- 2. private.queue_waiting_question_reminders decides which tenants are due a reminder and queues at
--    most one outbox row per tenant (dedupe key host-waiting-<tenant_id>-<anchor epoch>-<step>).
--    public.queue_waiting_question_reminders is the wrapper the waiting-questions-reminder job
--    calls: PostgREST exposes only public.
-- 3. public.outbox_questions_waiting_email renders the digest from the questions open at send time.
--
-- Every new function is service role only.

-- 1. Outbox kind ----------------------------------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded',
      'host_payout_blocked', 'host_booking_conflict', 'guest_booking_cancelled',
      'host_payment_check_stuck', 'host_refund_disputed', 'host_questions_waiting'
    ));

-- 2. Reminder decision ----------------------------------------------------------------------------
-- anchor = the oldest open question's created_at, or the tenant's last close when that is newer.
-- answered_at is set on dismiss too, so a dismissal restarts the schedule like an answer.
-- Steps after the anchor: 1 from 2 hours, 2 from 12 hours, then one more each day, none after
-- 7 days. Only the current step is queued, never the missed ones: a job that was down sends one
-- digest, not a burst.

create function private.queue_waiting_question_reminders(as_of timestamptz default now())
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with open_question as (
    select q.tenant_id, min(q.created_at) as oldest
    from public.unanswered_question q
    where q.status = 'open'
    group by q.tenant_id
  ),
  anchored as (
    select
      o.tenant_id,
      -- greatest ignores null: a tenant that never closed a question.
      greatest(
        o.oldest,
        (
          select max(a.answered_at)
          from public.unanswered_question a
          where a.tenant_id = o.tenant_id
        )
      ) as anchor
    from open_question o
  ),
  due as (
    select
      n.tenant_id,
      floor(extract(epoch from n.anchor))::bigint as anchor_seconds,
      case
        when as_of - n.anchor < interval '12 hours' then 1
        else 2 + floor(
          extract(epoch from as_of - n.anchor - interval '12 hours') / 86400
        )::integer
      end as step
    from anchored n
    where as_of - n.anchor between interval '2 hours' and interval '7 days'
  ),
  queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select
      d.tenant_id,
      'host_questions_waiting',
      pg_catalog.jsonb_build_object('tenant_id', d.tenant_id),
      'host-waiting-' || d.tenant_id || '-' || d.anchor_seconds || '-' || d.step
    from due d
    on conflict on constraint outbox_dedupe_key_key do nothing
    returning 1
  )
  select count(*)::integer from queued;
$$;

comment on function private.queue_waiting_question_reminders(timestamptz) is
  'Queues at most one host_questions_waiting email per tenant with open questions and returns how many it queued. The anchor is the oldest open question''s created_at or the tenant''s last answer or dismissal, whichever is newer; step 1 is due 2 hours after it, step 2 at 12 hours, then one a day, none after 7 days. Only the current step is queued. Dedupe key host-waiting-<tenant_id>-<anchor epoch seconds>-<step>, so a rerun writes nothing. as_of is for tests. Service role only (issue #264, D6, D9).';

revoke all on function private.queue_waiting_question_reminders(timestamptz)
  from public, anon, authenticated;
grant execute on function private.queue_waiting_question_reminders(timestamptz) to service_role;

-- No as_of: the job cannot pass a wrong time.
create function public.queue_waiting_question_reminders()
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.queue_waiting_question_reminders();
$$;

comment on function public.queue_waiting_question_reminders() is
  'Runs private.queue_waiting_question_reminders at now() for the waiting-questions-reminder job; returns how many emails it queued. Service role only (issue #264, D4, D6).';

revoke all on function public.queue_waiting_question_reminders() from public, anon, authenticated;
grant execute on function public.queue_waiting_question_reminders() to service_role;

-- 3. Email context --------------------------------------------------------------------------------

-- Security definer (auth.users), service role only.
create function public.outbox_questions_waiting_email(tenant_id uuid)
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
            'created_at', q.created_at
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
  'The reminder digest of a tenant: every member''s email, how many guests wait, and the questions open now, oldest first, as [{question, unit_name (null when the unit is gone), created_at}]. [] and 0 when nothing is open; no row for an unknown tenant. Service role only (issue #264, D6, D9).';

revoke all on function public.outbox_questions_waiting_email(uuid)
  from public, anon, authenticated;
grant execute on function public.outbox_questions_waiting_email(uuid) to service_role;
