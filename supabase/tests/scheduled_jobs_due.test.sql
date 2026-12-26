-- The scheduled jobs' read-only checks (issue #338, D5, D6, D7, D8): each is true exactly when its
-- claim or queue function would touch a row, false again after that function ran, and service role
-- only. The checks look at every tenant, so this transaction first moves all other rows out of the
-- way. now() is constant here, so times are set explicitly.
begin;
select plan(40);
select tests.seed_two_tenants();

create function pg_temp.local_day(p_offset integer)
returns date
language sql
as $$ select (now() at time zone 'Europe/Lisbon')::date + p_offset $$;

-- A 2 night booking of tenant A's unit from local_day(p_from).
create function pg_temp.add_booking(
  p_id uuid, p_status text, p_from integer, p_hold_expires_at timestamptz default null
)
returns void
language sql
as $$
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  ) values (
    p_id, '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', pg_temp.local_day(p_from),
    pg_temp.local_day(p_from + 2), 2, p_status, p_hold_expires_at, '[{}, {}]', 20000, 'EUR',
    gen_random_uuid()
  );
$$;

create function pg_temp.add_payment(
  p_booking uuid, p_status text, p_updated_at timestamptz default now()
)
returns void
language sql
as $$
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id, amount_cents,
    currency, status, paid_at, updated_at
  ) values (
    '00000000-0000-0000-0000-00000000000a', p_booking, 'cs_' || p_booking, 'pi_' || p_booking,
    20000, 'EUR', p_status, case when p_status = 'open' then null else now() end, p_updated_at
  );
$$;

-- No hold, no payment: none of the booking checks has a cause left.
create function pg_temp.reset_bookings()
returns void
language sql
as $$
  delete from public.payment;
  update public.booking set status = 'expired' where status = 'hold';
$$;

-- Everything else out of the way ----------------------------------------------------------------
select pg_temp.reset_bookings();
delete from public.usage_event;
delete from public.unanswered_question;
update public.kb_document set confirmed_at = now();
update public.ical_feed set next_sync_at = '2100-01-01 00:00:00+00';
delete from public.outbox;

-- outbox_due ------------------------------------------------------------------------------------
insert into public.outbox (id, tenant_id, kind, dedupe_key, send_after) values (
  '00000000-0000-0000-0010-000000000001', '00000000-0000-0000-0000-00000000000a',
  'host_new_question', 'due-test-1', now() + interval '1 minute'
);
set local role service_role;
select is(public.outbox_due(), false, 'outbox_due: false for a future send_after');
reset role;
update public.outbox set send_after = now();
set local role service_role;
select is(public.outbox_due(), true, 'outbox_due: true for a due pending row');
select is((select count(*)::int from public.claim_outbox(20)), 1, 'claim_outbox claims it');
select is(public.outbox_due(), false, 'outbox_due: false after the claim');
reset role;
update public.outbox set locked_until = now() - interval '1 second';
set local role service_role;
select is(public.outbox_due(), true, 'outbox_due: true for an expired sending lease');
reset role;
update public.outbox set attempts = 5;
set local role service_role;
select is(public.outbox_due(), true, 'outbox_due: true for an exhausted row, which the claim fails');
select is((select count(*)::int from public.claim_outbox(20)), 0, 'the exhausted row is not returned');
select is(public.outbox_due(), false, 'outbox_due: false once the row is failed');
reset role;

-- booking_sweep_due: an expired hold --------------------------------------------------------------
set local role service_role;
select is(public.booking_sweep_due(), false, 'booking_sweep_due: false when nothing is due');
reset role;
select pg_temp.add_booking('00000000-0000-0000-000f-000000000001', 'hold', 10,
  now() + interval '1 minute');
set local role service_role;
select is(public.booking_sweep_due(), false, 'booking_sweep_due: false for a live hold');
reset role;
select pg_temp.reset_bookings();
select pg_temp.add_booking('00000000-0000-0000-000f-000000000002', 'hold', 10,
  now() - interval '1 minute');
set local role service_role;
select is(public.booking_sweep_due(), true, 'booking_sweep_due: true for an expired hold alone');
reset role;
insert into public.booking_sweeper_failure (booking_id, tenant_id, failures, retry_at) values (
  '00000000-0000-0000-000f-000000000002', '00000000-0000-0000-0000-00000000000a', 5,
  now() + interval '1 hour'
);
set local role service_role;
select is(public.booking_sweep_due(), false,
  'booking_sweep_due: false for a hold whose retry_at is ahead');
select is_empty('select * from public.claim_expired_holds(200)', 'nor does the claim return it');
select is(
  public.release_booking_hold_system('00000000-0000-0000-000f-000000000002',
    'checkout_never_created'),
  'released', 'the hold is released'
);
reset role;
delete from public.booking_sweeper_failure;
set local role service_role;
select is(public.booking_sweep_due(), false, 'booking_sweep_due: false after the release');
reset role;

-- booking_sweep_due: an unsettled payment -----------------------------------------------------------
select pg_temp.add_payment('00000000-0000-0000-000f-000000000002', 'open');
set local role service_role;
select is(public.booking_sweep_due(), true,
  'booking_sweep_due: true for an expired booking with an open payment alone');
reset role;
insert into public.booking_sweeper_failure (booking_id, tenant_id, failures, retry_at) values (
  '00000000-0000-0000-000f-000000000002', '00000000-0000-0000-0000-00000000000a', 5,
  now() + interval '1 hour'
);
set local role service_role;
select is(public.booking_sweep_due(), false,
  'booking_sweep_due: false for an unsettled booking whose retry_at is ahead');
reset role;
select pg_temp.reset_bookings();

-- booking_sweep_due: a stale refund -----------------------------------------------------------------
select pg_temp.add_booking('00000000-0000-0000-000f-000000000003', 'cancelled', 20);
select pg_temp.add_payment('00000000-0000-0000-000f-000000000003', 'refund_pending',
  now() - interval '9 minutes');
set local role service_role;
select is(public.booking_sweep_due(), false,
  'booking_sweep_due: false for a refund pending for 9 minutes');
reset role;
select pg_temp.reset_bookings();
select pg_temp.add_payment('00000000-0000-0000-000f-000000000003', 'refund_pending',
  now() - interval '11 minutes');
set local role service_role;
select is(public.booking_sweep_due(), true, 'booking_sweep_due: true for a stale refund alone');
select is((select count(*)::int from public.claim_stale_refunds(50)), 1,
  'claim_stale_refunds claims it');
select is(public.booking_sweep_due(), false, 'booking_sweep_due: false after the claim');
reset role;
select pg_temp.reset_bookings();
select pg_temp.add_payment('00000000-0000-0000-000f-000000000003', 'refund_pending',
  now() - interval '11 minutes');
insert into public.booking_event (tenant_id, booking_id, type, data) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000f-000000000003',
  'payment_failed', '{"reason": "refund_failed"}'
);
set local role service_role;
select is(public.booking_sweep_due(), false,
  'booking_sweep_due: false for a refund that failed for good');
reset role;
select pg_temp.reset_bookings();

-- transfers_due -----------------------------------------------------------------------------------
select pg_temp.add_booking('00000000-0000-0000-000f-000000000004', 'confirmed', -1);
select pg_temp.add_payment('00000000-0000-0000-000f-000000000004', 'paid');
set local role service_role;
select is(public.transfers_due(), false, 'transfers_due: false for a stay that has not ended');
reset role;
select pg_temp.add_booking('00000000-0000-0000-000f-000000000005', 'confirmed', -3);
select pg_temp.add_payment('00000000-0000-0000-000f-000000000005', 'paid');
set local role service_role;
select is(public.transfers_due(), true, 'transfers_due: true for an ended, paid stay');
select is((select count(*)::int from public.claim_due_transfers(50)), 1,
  'claim_due_transfers claims it');
select is(public.transfers_due(), false, 'transfers_due: false for a claim younger than 1 hour');
reset role;
update public.booking set transfer_claimed_at = now() - interval '61 minutes'
  where id = '00000000-0000-0000-000f-000000000005';
set local role service_role;
select is(public.transfers_due(), true, 'transfers_due: true for a claim older than 1 hour');
reset role;

-- stale_reservations_due --------------------------------------------------------------------------
insert into public.usage_event (
  tenant_id, conversation_id, message_id, period_start, updated_at
) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
  '00000000-0000-0000-0005-00000000000a', date_trunc('month', now())::date,
  now() - interval '119 minutes'
);
set local role service_role;
select is(public.stale_reservations_due(), false,
  'stale_reservations_due: false for a reservation of 119 minutes');
reset role;
update public.usage_event set updated_at = now() - interval '2 hours';
set local role service_role;
select is(public.stale_reservations_due(), true, 'stale_reservations_due: true after 2 hours');
select isnt_empty('select * from public.sweep_stale_reservations()', 'the sweep runs');
select is(public.stale_reservations_due(), false, 'stale_reservations_due: false after the sweep');
reset role;

-- ical_feeds_due ----------------------------------------------------------------------------------
update public.ical_feed set next_sync_at = now() + interval '6 minutes'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(public.ical_feeds_due(), false, 'ical_feeds_due: false for a feed due in 6 minutes');
reset role;
update public.ical_feed set next_sync_at = now() + interval '4 minutes'
  where id = '00000000-0000-0000-0009-00000000000a';
set local role service_role;
select is(public.ical_feeds_due(), true, 'ical_feeds_due: true within the 5 minute grace');
select isnt_empty('select * from public.claim_due_ical_feeds(500)', 'the claim takes it');
select is(public.ical_feeds_due(), false, 'ical_feeds_due: false after the claim');
reset role;

-- waiting_question_reminders_due --------------------------------------------------------------------
insert into public.unanswered_question (
  tenant_id, conversation_id, message_id, question, created_at
) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
  '00000000-0000-0000-0005-00000000000a', 'Is there a crib?', now() - interval '3 hours'
);
set local role service_role;
select results_eq(
  $$select public.waiting_question_reminders_due(), public.queue_waiting_question_reminders(),
      (select count(*)::int from public.unanswered_question where status = 'open')$$,
  $$values (true, 1, 1)$$,
  'waiting_question_reminders_due: true for a question open for 3 hours, which is queued once'
);
select is(public.waiting_question_reminders_due(), false,
  'waiting_question_reminders_due: false once this step is queued, the question still open');
reset role;

-- kb_review_emails_due ------------------------------------------------------------------------------
update public.kb_document set confirmed_at = now() - interval '7 months'
  where id = '00000000-0000-0000-0006-00000000000a';
set local role service_role;
select results_eq(
  $$select public.kb_review_emails_due(), public.queue_kb_review_emails()$$,
  $$values (true, 1)$$,
  'kb_review_emails_due: true for an entry confirmed 7 months ago, which is queued once'
);
select is(public.kb_review_emails_due(), false,
  'kb_review_emails_due: false once this month is queued, the entry still old');
reset role;

-- Grants --------------------------------------------------------------------------------------------
select is_empty(
  $$select f.signature
    from unnest(array[
      'public.outbox_due()', 'public.booking_sweep_due()', 'public.transfers_due()',
      'public.stale_reservations_due()', 'public.ical_feeds_due()',
      'public.waiting_question_reminders_due()', 'public.kb_review_emails_due()',
      'private.waiting_question_reminders_to_queue(timestamptz)',
      'private.kb_review_emails_to_queue(timestamptz)'
    ]) as f(signature)
    where has_function_privilege('authenticated', f.signature, 'execute')
      or has_function_privilege('anon', f.signature, 'execute')
      or not has_function_privilege('service_role', f.signature, 'execute')$$,
  'the checks and what they read are executable by the service role only'
);

select * from finish();
rollback;
