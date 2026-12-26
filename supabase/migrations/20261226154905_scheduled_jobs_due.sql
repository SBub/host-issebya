-- Read-only "is anything due" checks for the scheduled jobs, and a grace for the iCal claim (issue
-- #338, docs/design/multi-tenant.md D3, D5, D6, D7).
--
-- The Inngest plan counts a run as one execution and each step as one more. A scheduled job first
-- calls its check outside a step and stops when nothing is due, so an empty run costs one execution.
-- Each check repeats the condition of its claim: it is true whenever the claim would touch a row.
--
-- 1. claim_due_ical_feeds also claims a feed due within the next 5 minutes; ical_feeds_due.
-- 2. outbox_due, booking_sweep_due, transfers_due, stale_reservations_due.
-- 3. The two queue jobs: the decision moves into private.<...>_to_queue, which the queue function
--    and the check (waiting_question_reminders_due, kb_review_emails_due) both read.
--
-- Every new function is service role only.

-- 1. iCal feeds -----------------------------------------------------------------------------------

-- The grace: the scheduler's cron and the lease have the same period (15 minutes), and the lease
-- starts a few seconds after the tick. Without it a feed is not due yet at the next tick and syncs
-- only every 30 minutes, the age at which create_booking_hold refuses the calendar.
create or replace function public.claim_due_ical_feeds(batch_size integer default 500)
returns table (id uuid, source text, slot text, sync_version bigint)
language sql
volatile
security definer
set search_path = ''
as $$
  with due as (
    select f.id, f.next_sync_at
    from public.ical_feed f
    where f.next_sync_at <= now() + interval '5 minutes'
    order by f.next_sync_at
    limit least(greatest(claim_due_ical_feeds.batch_size, 1), 1000)
    for update skip locked
  )
  update public.ical_feed f
    set next_sync_at = now() + interval '15 minutes'
    from due
    where f.id = due.id
    returning f.id, f.source, private.ical_sync_slot(due.next_sync_at), f.sync_version;
$$;

comment on function public.claim_due_ical_feeds(integer) is
  'The iCal scheduler''s claim (FOR UPDATE SKIP LOCKED): up to batch_size (1 to 1000) feeds due now or within the next 5 minutes, with the slot of their old next_sync_at and their sync_version (the fence for the run''s onFailure), each moved to 15 minutes from now. The 5 minutes keep a feed on every tick of the 15 minute cron. Service role only (issues #94, #128, #338, D7).';

create function public.ical_feeds_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.ical_feed f
    where f.next_sync_at <= now() + interval '5 minutes'
  );
$$;

comment on function public.ical_feeds_due() is
  'Whether claim_due_ical_feeds would claim a feed now. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D7).';

revoke all on function public.ical_feeds_due() from public, anon, authenticated;
grant execute on function public.ical_feeds_due() to service_role;

-- 2. Outbox, bookings, transfers, reservations ------------------------------------------------------

-- Exhausted sending rows count too: the claim has to mark them failed.
create function public.outbox_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.outbox o
    where (o.status = 'pending' and o.send_after <= now())
      or (o.status = 'sending' and o.locked_until < now())
  );
$$;

comment on function public.outbox_due() is
  'Whether claim_outbox would touch a row now: pending and due, or sending with an expired lease. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D6).';

revoke all on function public.outbox_due() from public, anon, authenticated;
grant execute on function public.outbox_due() to service_role;

create function public.booking_sweep_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select
    exists (
      select 1
      from public.booking k
      left join public.booking_sweeper_failure f on f.booking_id = k.id
      where k.status = 'hold' and k.hold_expires_at < now()
        and (f.retry_at is null or f.retry_at <= now())
    )
    or exists (
      select 1
      from public.booking k
      join public.payment p on p.booking_id = k.id
      left join public.booking_sweeper_failure f on f.booking_id = k.id
      where k.status in ('expired', 'cancelled') and p.status in ('open', 'paid')
        and (f.retry_at is null or f.retry_at <= now())
    )
    or exists (
      select 1
      from public.payment p
      where p.status = 'refund_pending'
        and p.updated_at < now() - interval '10 minutes'
        and p.stripe_payment_intent_id is not null
        and not exists (
          select 1
          from public.booking_event e
          where e.booking_id = p.booking_id
            and e.type = 'payment_failed'
            and e.data ->> 'reason' = 'refund_failed'
        )
    );
$$;

comment on function public.booking_sweep_due() is
  'Whether claim_expired_holds, claim_unsettled_bookings or claim_stale_refunds would return a row now. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D5).';

revoke all on function public.booking_sweep_due() from public, anon, authenticated;
grant execute on function public.booking_sweep_due() to service_role;

create function public.transfers_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.status = 'confirmed'
      and p.status = 'paid'
      and k.transfer_status in ('none', 'pending')
      and (
        k.transfer_status = 'none'
        or k.transfer_claimed_at < now() - interval '1 hour'
      )
      and k.end_date <= private.unit_local_today(k.property_unit_id)
  );
$$;

comment on function public.transfers_due() is
  'Whether claim_due_transfers would claim a booking now. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D5).';

revoke all on function public.transfers_due() from public, anon, authenticated;
grant execute on function public.transfers_due() to service_role;

create function public.stale_reservations_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from public.usage_event e
    where e.status = 'reserved'
      and e.updated_at <= now() - interval '2 hours'
  );
$$;

comment on function public.stale_reservations_due() is
  'Whether sweep_stale_reservations with its default older_than would settle a usage event now. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D8).';

revoke all on function public.stale_reservations_due() from public, anon, authenticated;
grant execute on function public.stale_reservations_due() to service_role;

-- 3. The two queue jobs -----------------------------------------------------------------------------
-- An open question or an old entry stays for days, so "due" leaves out what is already queued.

-- anchor = the oldest open question's created_at, or the tenant's last close when that is newer.
-- answered_at is set on dismiss too, so a dismissal restarts the schedule like an answer.
-- Steps after the anchor: 1 from 2 hours, 2 from 12 hours, then one more each day, none after
-- 7 days. Only the current step is returned, never the missed ones: a job that was down sends one
-- digest, not a burst.
create function private.waiting_question_reminders_to_queue(as_of timestamptz)
returns table (tenant_id uuid, dedupe_key text)
language sql
stable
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
  keyed as (
    select
      d.tenant_id,
      'host-waiting-' || d.tenant_id || '-' || d.anchor_seconds || '-' || d.step as dedupe_key
    from due d
  )
  select k.tenant_id, k.dedupe_key
  from keyed k
  where not exists (select 1 from public.outbox x where x.dedupe_key = k.dedupe_key);
$$;

comment on function private.waiting_question_reminders_to_queue(timestamptz) is
  'The host_questions_waiting emails due at as_of and not queued yet, at most one per tenant with open questions. The anchor is the oldest open question''s created_at or the tenant''s last answer or dismissal, whichever is newer; step 1 is due 2 hours after it, step 2 at 12 hours, then one a day, none after 7 days. Dedupe key host-waiting-<tenant_id>-<anchor epoch seconds>-<step>. Read by private.queue_waiting_question_reminders and public.waiting_question_reminders_due. Service role only (issues #264, #338, D6, D9).';

revoke all on function private.waiting_question_reminders_to_queue(timestamptz)
  from public, anon, authenticated;
grant execute on function private.waiting_question_reminders_to_queue(timestamptz) to service_role;

create or replace function private.queue_waiting_question_reminders(as_of timestamptz default now())
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select
      d.tenant_id,
      'host_questions_waiting',
      pg_catalog.jsonb_build_object('tenant_id', d.tenant_id),
      d.dedupe_key
    from private.waiting_question_reminders_to_queue(
      queue_waiting_question_reminders.as_of
    ) d
    on conflict on constraint outbox_dedupe_key_key do nothing
    returning 1
  )
  select count(*)::integer from queued;
$$;

comment on function private.queue_waiting_question_reminders(timestamptz) is
  'Queues the host_questions_waiting emails of private.waiting_question_reminders_to_queue and returns how many it queued. A rerun writes nothing. as_of is for tests. Service role only (issues #264, #338, D6, D9).';

create function public.waiting_question_reminders_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (select 1 from private.waiting_question_reminders_to_queue(now()));
$$;

comment on function public.waiting_question_reminders_due() is
  'Whether queue_waiting_question_reminders would queue an email now. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D6).';

revoke all on function public.waiting_question_reminders_due() from public, anon, authenticated;
grant execute on function public.waiting_question_reminders_due() to service_role;

create function private.kb_review_emails_to_queue(as_of timestamptz)
returns table (tenant_id uuid, dedupe_key text)
language sql
stable
security invoker
set search_path = ''
as $$
  with due as (
    select distinct k.tenant_id
    from public.kb_document k
    where private.kb_review_due(k.confirmed_at, kb_review_emails_to_queue.as_of)
  ),
  keyed as (
    select
      d.tenant_id,
      'kb-review-' || d.tenant_id || '-'
        || pg_catalog.to_char(kb_review_emails_to_queue.as_of at time zone 'UTC', 'YYYY-MM')
        as dedupe_key
    from due d
  )
  select k.tenant_id, k.dedupe_key
  from keyed k
  where not exists (select 1 from public.outbox x where x.dedupe_key = k.dedupe_key);
$$;

comment on function private.kb_review_emails_to_queue(timestamptz) is
  'The host_kb_review emails due at as_of and not queued yet: one per tenant with at least one entry due for review. Dedupe key kb-review-<tenant_id>-<UTC month as YYYY-MM>. Read by private.queue_kb_review_emails and public.kb_review_emails_due. Service role only (issues #279, #338, D6).';

revoke all on function private.kb_review_emails_to_queue(timestamptz)
  from public, anon, authenticated;
grant execute on function private.kb_review_emails_to_queue(timestamptz) to service_role;

create or replace function private.queue_kb_review_emails(as_of timestamptz default now())
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with queued as (
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    select
      d.tenant_id,
      'host_kb_review',
      pg_catalog.jsonb_build_object('tenant_id', d.tenant_id),
      d.dedupe_key
    from private.kb_review_emails_to_queue(queue_kb_review_emails.as_of) d
    on conflict on constraint outbox_dedupe_key_key do nothing
    returning 1
  )
  select count(*)::integer from queued;
$$;

comment on function private.queue_kb_review_emails(timestamptz) is
  'Queues the host_kb_review emails of private.kb_review_emails_to_queue and returns how many it queued. A tenant gets at most one a month; an entry due after this month''s email is in next month''s. as_of is for tests. Service role only (issues #279, #338, D6).';

create function public.kb_review_emails_due()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (select 1 from private.kb_review_emails_to_queue(now()));
$$;

comment on function public.kb_review_emails_due() is
  'Whether queue_kb_review_emails would queue an email now. Read only, for the scheduled job''s empty-run check. Service role only (issue #338, D6).';

revoke all on function public.kb_review_emails_due() from public, anon, authenticated;
grant execute on function public.kb_review_emails_due() to service_role;
