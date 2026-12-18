-- M4 follow-ups (issue #200, docs/design/multi-tenant.md D2, D4, D5 and D6).
--
-- 1. public.booking: transfer_failures (failed payout attempts) and the final transfer status
--    failed (pending -> failed after 3 failures, never left again). booking_event_type_check gains
--    transfer_skipped and transfer_failed.
-- 2. public.skip_transfer (same signature): a positive amount is skipped only for a charge refunded
--    outside the app (refunded_outside_app) or disputed (disputed), with one transfer_skipped event.
-- 3. public.note_transfer_error (re-created, returns text): counts the failure and moves the
--    booking to failed on the 3rd one (one transfer_failed event).
-- 4. stripe_event_outcome_check gains failed. public.receive_stripe_connect_event records a
--    Connect event id before the Stripe read, public.fail_stripe_connect_event ends it as failed,
--    and public.apply_stripe_account_state (same signature) applies an event received but not
--    finished yet.
-- 5. public.booking_sweeper_failure gains last_error_code. public.record_sweeper_failure
--    (re-created with an optional error_code) queues one host_payment_check_stuck email on the 5th
--    failure (outbox_kind_check gains it). public.outbox_payment_check_stuck_email renders it.
--
-- Every new function is service role only.
--
-- Lock order: skip_transfer and note_transfer_error lock one booking row, then insert into
-- booking_event. record_sweeper_failure locks its booking_sweeper_failure row (key-sharing the
-- booking row through the foreign key), then inserts into outbox. receive_stripe_connect_event and
-- fail_stripe_connect_event lock one stripe_event row; apply_stripe_account_state locks it, then the
-- tenant row, as before. None of them locks a unit or payment row, so they fit the order of issue
-- #164 (unit, then booking, then payment) and no new cycle exists.

-- 1. Transfer failures and the failed status -------------------------------------------------------

alter table public.booking
  add column transfer_failures integer not null default 0,
  add constraint booking_transfer_failures_check check (transfer_failures >= 0),
  drop constraint booking_transfer_status_check,
  add constraint booking_transfer_status_check
    check (transfer_status in ('none', 'pending', 'transferred', 'skipped', 'failed'));

comment on column public.booking.transfer_failures is
  'Failed payout attempts of this booking, counted by public.note_transfer_error; the 3rd moves the booking to transfer_status failed (issue #200, D5).';
comment on column public.booking.transfer_status is
  'The host''s payout of this booking: none (not claimed, or a claim released because the host''s Stripe account was not ready), pending (claimed by the transfer job), transferred (Stripe transfer recorded), skipped (nothing to pay out, or the charge was refunded outside the app or disputed: transfer_last_error says which) or failed (3 failed payout attempts; an owner settles it by hand). Moves: none -> pending, pending -> transferred, none or pending -> skipped, pending -> failed, pending -> none only with transfer_last_error. transferred, skipped and failed are final. Written only by the service role (issues #165, #200, D5).';
comment on column public.booking.transfer_last_error is
  'Why the last payout attempt did not finish (a plain text, never a Stripe account detail): the host''s Stripe setup is not finished, or a Stripe error. On a skipped booking the reason of the skip (refunded_outside_app or disputed for a positive amount). Cleared when the transfer is recorded (issues #165, #200).';

create or replace function private.booking_check_transfer_move()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.stripe_transfer_id is not null
    and new.stripe_transfer_id is distinct from old.stripe_transfer_id then
    raise exception 'a recorded booking transfer id never changes' using errcode = '23514';
  end if;
  if old.transfer_amount_cents is not null
    and new.transfer_amount_cents is distinct from old.transfer_amount_cents then
    raise exception 'a booking transfer amount never changes' using errcode = '23514';
  end if;
  if new.transfer_status is not distinct from old.transfer_status then
    return new;
  end if;
  if (old.transfer_status, new.transfer_status) in (
    ('none', 'pending'),
    ('pending', 'transferred'),
    ('none', 'skipped'),
    ('pending', 'skipped'),
    ('pending', 'failed')
  ) then
    return new;
  end if;
  -- A released claim always says why.
  if old.transfer_status = 'pending' and new.transfer_status = 'none'
    and new.transfer_last_error is not null then
    return new;
  end if;
  raise exception 'booking transfer status cannot move from % to %',
    old.transfer_status, new.transfer_status
    using errcode = '23514';
end;
$$;

revoke all on function private.booking_check_transfer_move() from public;

comment on table public.booking is
  'One stay of a guest in a unit, [start_date, end_date). booking_no_overlap (EXCLUDE USING gist) refuses two holds or confirmed bookings of one unit that overlap; back-to-back stays are allowed, expired and cancelled bookings never block. Dates, price snapshot (nightly, total_cents, platform_fee_cents, currency) and client_request_id never change. Status moves: hold -> confirmed, expired or cancelled; expired -> confirmed; confirmed -> cancelled. Transfer moves (the host''s payout, M4.6): none -> pending, pending -> transferred, none or pending -> skipped, pending -> failed, pending -> none with transfer_last_error; transferred, skipped and failed are final, a recorded stripe_transfer_id (UNIQUE) or transfer_amount_cents never changes. The transfer columns hold no secret (a Stripe transfer id and amounts), so the booking''s guest may read them too. Never deleted (D5). Written only by security definer functions or the service role; members and the booking''s guest read (issues #160, #165, #200, D2, D5).';

alter table public.booking_event
  drop constraint booking_event_type_check,
  add constraint booking_event_type_check check (
    type in (
      'hold_created', 'checkout_opened', 'paid', 'payment_after_expiry', 'payment_failed',
      'expired', 'cancelled', 'conflict', 'refund_requested', 'refunded', 'transferred',
      'transfer_skipped', 'transfer_failed'
    )
  );

-- 2. skip_transfer ---------------------------------------------------------------------------------

create or replace function public.skip_transfer(booking_id uuid, reason text)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_booking public.booking%rowtype;
  v_amount bigint;
begin
  if skip_transfer.booking_id is null or skip_transfer.reason is null then
    raise exception 'skip_transfer needs booking_id and reason' using errcode = '22004';
  end if;

  select * into v_booking
    from public.booking k
    where k.id = skip_transfer.booking_id
    for update;
  if not found then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  if v_booking.transfer_status = 'skipped' then
    return false;
  end if;
  if v_booking.transfer_status = 'transferred' then
    raise exception 'booking already transferred' using errcode = 'P0001';
  end if;

  v_amount := v_booking.total_cents - v_booking.platform_fee_cents;
  if v_amount = 0 then
    update public.booking k
      set transfer_status = 'skipped',
        transfer_amount_cents = 0,
        transfer_last_error = left(skip_transfer.reason, 500)
      where k.id = v_booking.id;
    return true;
  end if;

  if skip_transfer.reason not in ('refunded_outside_app', 'disputed') then
    raise exception 'a positive transfer is never skipped' using errcode = '23514';
  end if;

  -- The claimed amount stays (the move trigger refuses to change it); from none it stays null.
  update public.booking k
    set transfer_status = 'skipped',
      transfer_last_error = skip_transfer.reason
    where k.id = v_booking.id;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_booking.tenant_id,
    v_booking.id,
    'transfer_skipped',
    pg_catalog.jsonb_build_object('reason', skip_transfer.reason, 'amount_cents', v_amount)
  );
  return true;
end;
$$;

comment on function public.skip_transfer(uuid, text) is
  'Marks a booking skipped from none or pending and returns true; false when already skipped. With nothing to pay out (total_cents - platform_fee_cents = 0): transfer_amount_cents 0 and reason in transfer_last_error, no event. A positive amount is skipped only with reason refunded_outside_app or disputed (the charge was refunded outside the app or disputed): transfer_amount_cents stays as claimed, the reason goes to transfer_last_error and one booking_event transfer_skipped {reason, amount_cents} is written; any other reason raises 23514. P0001 for a transferred booking, P0002 for an unknown one, 22004 on a null argument. Locks the booking row only. Service role only (issues #165, #200, D5).';

revoke all on function public.skip_transfer(uuid, text) from public, anon, authenticated;
grant execute on function public.skip_transfer(uuid, text) to service_role;

-- 3. note_transfer_error ---------------------------------------------------------------------------

drop function public.note_transfer_error(uuid, text);

create function public.note_transfer_error(booking_id uuid, error text)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_tenant uuid;
  v_status text;
  v_failures integer;
begin
  if note_transfer_error.booking_id is null or note_transfer_error.error is null then
    raise exception 'note_transfer_error needs booking_id and error' using errcode = '22004';
  end if;

  update public.booking k
    set transfer_last_error = left(note_transfer_error.error, 500),
      transfer_failures = k.transfer_failures + 1,
      transfer_status = case
        when k.transfer_failures + 1 >= 3 then 'failed'
        else k.transfer_status
      end
    where k.id = note_transfer_error.booking_id and k.transfer_status = 'pending'
    returning k.tenant_id, k.transfer_status, k.transfer_failures
      into v_tenant, v_status, v_failures;
  if not found then
    return 'not_pending';
  end if;
  if v_status <> 'failed' then
    return 'noted';
  end if;

  -- Never the error text: it may name a Stripe object.
  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_tenant,
    note_transfer_error.booking_id,
    'transfer_failed',
    pg_catalog.jsonb_build_object('failures', v_failures)
  );
  return 'failed';
end;
$$;

comment on function public.note_transfer_error(uuid, text) is
  'Counts a failed payout attempt of a pending booking: stores the error (first 500 characters) in transfer_last_error and adds one to transfer_failures. Returns noted (still pending, claimed again once its claim is 1 hour old), failed (the 3rd failure moved the booking to the final transfer_status failed and wrote one booking_event transfer_failed {failures}) or not_pending (nothing changes). 22004 on a null argument. Locks the booking row only. Service role only (issues #165, #200, D5).';

revoke all on function public.note_transfer_error(uuid, text) from public, anon, authenticated;
grant execute on function public.note_transfer_error(uuid, text) to service_role;

comment on function public.claim_due_transfers(integer, uuid) is
  'Claims up to batch_size (at least 1, 22023 otherwise; capped at 200) bookings due for the host''s payout: confirmed, payment paid, check-out day (end_date) on or before today in the property''s time zone, and transfer_status none, or pending with transfer_claimed_at more than 1 hour old (a crashed run). A transferred, skipped or failed booking is never claimed. Moves them to pending with transfer_claimed_at = now() and transfer_amount_cents = total_cents - platform_fee_cents, and returns them with the amount, currency, the tenant''s Stripe account id and transfers_active, and the payment''s charge and payment intent ids. Skips booking rows another transaction holds (for update skip locked), so two runs never claim one booking. A refunded or cancelled booking is never returned. It never asks Stripe: the transfer job checks the charge for a refund or dispute made outside the app before paying out. only_tenant is for tests (only that tenant''s bookings); the job passes none. Service role only (issues #165, #200, D5).';

-- 4. Connect events --------------------------------------------------------------------------------

alter table public.stripe_event
  drop constraint stripe_event_outcome_check,
  add constraint stripe_event_outcome_check check (
    outcome in (
      'applied', 'stale', 'unknown_customer', 'ignored', 'unknown_account',
      'confirmed', 'already_confirmed', 'payment_after_expiry', 'unknown_booking',
      'released', 'already_done', 'reconfirmed', 'refund_required', 'already_refunded',
      'failed'
    )
  );

comment on table public.stripe_event is
  'Every Stripe event apply_stripe_event (billing), apply_stripe_account_state (Connect account.updated, recorded first by receive_stripe_connect_event), apply_booking_payment_event (booking checkout.session.completed) or release_booking_hold_system (booking checkout.session.expired) received, once (event_id is UNIQUE, D2), with its outcome. outcome is null while an event is received but not finished. failed: a Connect event whose account Stripe will never return (fail_stripe_connect_event). payment_after_expiry is only on rows stored before M4.5. Service role only (issues #60, #161, #163, #164, #200, D4).';

create function public.receive_stripe_connect_event(event_id text, account_id text)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_outcome text;
begin
  if receive_stripe_connect_event.event_id is null
    or receive_stripe_connect_event.account_id is null then
    raise exception 'receive_stripe_connect_event needs event_id and account_id'
      using errcode = '22004';
  end if;

  insert into public.stripe_event (event_id, type, stripe_object_id)
  values (
    receive_stripe_connect_event.event_id,
    'account.updated',
    receive_stripe_connect_event.account_id
  )
  on conflict on constraint stripe_event_pkey do nothing;
  if found then
    return 'received';
  end if;

  select e.outcome into v_outcome
    from public.stripe_event e
    where e.event_id = receive_stripe_connect_event.event_id
    for update;
  if v_outcome is null then
    return 'received';
  end if;
  return 'duplicate';
end;
$$;

comment on function public.receive_stripe_connect_event(text, text) is
  'Records a Connect account.updated event id before the account is read from Stripe: received for a new id or one whose earlier attempt did not finish (outcome still null), duplicate for a finished one (any outcome), so a redelivery of a finished event never calls Stripe. 22004 on a null argument. Locks the stripe_event row only. Service role only (issue #200, D4).';

revoke all on function public.receive_stripe_connect_event(text, text)
  from public, anon, authenticated;
grant execute on function public.receive_stripe_connect_event(text, text) to service_role;

create function public.fail_stripe_connect_event(event_id text)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  if fail_stripe_connect_event.event_id is null then
    raise exception 'fail_stripe_connect_event needs event_id' using errcode = '22004';
  end if;

  update public.stripe_event e
    set outcome = 'failed', processed_at = now()
    where e.event_id = fail_stripe_connect_event.event_id and e.outcome is null;
  return found;
end;
$$;

comment on function public.fail_stripe_connect_event(text) is
  'Ends a received Connect event as failed (the account cannot be read from Stripe for good, or its metadata does not match) and returns true; false when the event is unknown or already finished. A later redelivery answers duplicate. 22004 on a null argument. Service role only (issue #200, D4).';

revoke all on function public.fail_stripe_connect_event(text) from public, anon, authenticated;
grant execute on function public.fail_stripe_connect_event(text) to service_role;

create or replace function public.apply_stripe_account_state(
  event_id text,
  as_of timestamptz,
  account_id text,
  tenant_hint uuid,
  transfers_active boolean,
  payouts_enabled boolean,
  details_submitted boolean,
  disabled_reason text
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_tenant uuid;
  v_synced_at timestamptz;
  v_outcome text;
  v_prev text;
begin
  if apply_stripe_account_state.as_of is null or apply_stripe_account_state.account_id is null then
    raise exception 'apply_stripe_account_state needs as_of and account_id'
      using errcode = '22004';
  end if;

  if apply_stripe_account_state.event_id is not null then
    insert into public.stripe_event (event_id, type, stripe_object_id)
    values (
      apply_stripe_account_state.event_id,
      'account.updated',
      apply_stripe_account_state.account_id
    )
    on conflict on constraint stripe_event_pkey do nothing;
    -- A row recorded by receive_stripe_connect_event has no outcome yet and is applied now.
    select e.outcome into v_prev
      from public.stripe_event e
      where e.event_id = apply_stripe_account_state.event_id
      for update;
    if v_prev is not null then
      return 'duplicate';
    end if;
  end if;

  select t.id into v_tenant
  from public.tenant t
  where t.stripe_account_id = apply_stripe_account_state.account_id
  for update;

  -- The hint is our own metadata.tenant_id; a tenant already linked to another account is never
  -- relinked.
  if v_tenant is null and apply_stripe_account_state.tenant_hint is not null then
    update public.tenant t
      set stripe_account_id = apply_stripe_account_state.account_id
      where t.id = apply_stripe_account_state.tenant_hint and t.stripe_account_id is null
      returning t.id into v_tenant;

    -- A concurrent call may have linked the account after the lookup above: the update then waited
    -- for its row lock and matched nothing. This statement sees that committed link (issue #85).
    if v_tenant is null then
      select t.id into v_tenant
      from public.tenant t
      where t.stripe_account_id = apply_stripe_account_state.account_id
      for update;
    end if;
  end if;

  if v_tenant is null then
    v_outcome := 'unknown_account';
  else
    select t.stripe_account_synced_at into v_synced_at
    from public.tenant t
    where t.id = v_tenant;

    if v_synced_at is not null and apply_stripe_account_state.as_of < v_synced_at then
      v_outcome := 'stale';
    else
      update public.tenant t
        set stripe_account_transfers_active = coalesce(apply_stripe_account_state.transfers_active, false),
          stripe_account_payouts_enabled = coalesce(apply_stripe_account_state.payouts_enabled, false),
          stripe_account_details_submitted = coalesce(apply_stripe_account_state.details_submitted, false),
          stripe_account_disabled_reason = apply_stripe_account_state.disabled_reason,
          stripe_account_synced_at = apply_stripe_account_state.as_of
        where t.id = v_tenant;
      v_outcome := 'applied';
    end if;
  end if;

  if apply_stripe_account_state.event_id is not null then
    update public.stripe_event e
      set processed_at = now(), outcome = v_outcome
      where e.event_id = apply_stripe_account_state.event_id;
  end if;
  return v_outcome;
end;
$$;

comment on function public.apply_stripe_account_state(
  text, timestamptz, text, uuid, boolean, boolean, boolean, text
) is
  'Applies one Stripe Connect account state (a verified account.updated event, or an API read when event_id is null) in one transaction and returns its outcome: duplicate (event_id already finished with any outcome, nothing changes; an event recorded by receive_stripe_connect_event and not finished yet is applied), unknown_account (no tenant linked to the account and the hint links nothing; an account linked by a concurrent call while this one waited is found again first), stale (as_of strictly older than the stored stripe_account_synced_at; an equal as_of applies) or applied (the readiness columns and stripe_account_synced_at are written). The hint links the account only to a tenant with no account; a linked tenant is never relinked. A null as_of or account_id raises 22004 and writes nothing. Locks the stripe_event row, then the tenant row. Service role only (issues #161, #200, D2, D4, D5).';

revoke all on function public.apply_stripe_account_state(
  text, timestamptz, text, uuid, boolean, boolean, boolean, text
) from public, anon, authenticated;
grant execute on function public.apply_stripe_account_state(
  text, timestamptz, text, uuid, boolean, boolean, boolean, text
) to service_role;

-- 5. Sweeper failures and the stuck alert ----------------------------------------------------------

alter table public.booking_sweeper_failure add column last_error_code text null;

comment on column public.booking_sweeper_failure.last_error_code is
  'Stripe''s error code of the last error (resource_missing), at most 100 characters; null when the error had none. Never an error message (issue #200).';
comment on column public.booking_sweeper_failure.last_error_type is
  'The type of the last error: Stripe''s raw error type (invalid_request_error), else the error name; at most 100 characters. Never an error message (issues #205, #200).';
comment on table public.booking_sweeper_failure is
  'The hold sweeper''s consecutive failures per booking: written by public.record_sweeper_failure, deleted by public.clear_sweeper_failure once a check succeeds. After 5 failures in a row the claims skip the booking until retry_at (1 hour), and the 5th queues one host_payment_check_stuck email per booking; nothing is released automatically. Never touches the booking row. Service role only, RLS on without policy (issues #205, #200, D5).';

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded',
      'host_payout_blocked', 'host_booking_conflict', 'guest_booking_cancelled',
      'host_payment_check_stuck'
    ));

drop function public.record_sweeper_failure(uuid, text);

create function public.record_sweeper_failure(
  booking_id uuid,
  error_type text,
  error_code text default null
)
returns integer
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_failures integer;
  v_tenant uuid;
begin
  if record_sweeper_failure.booking_id is null then
    raise exception 'record_sweeper_failure needs booking_id' using errcode = '22004';
  end if;

  insert into public.booking_sweeper_failure as f (
    booking_id, tenant_id, failures, retry_at, last_error_type, last_error_code, updated_at
  )
  select k.id, k.tenant_id, 1, null, left(record_sweeper_failure.error_type, 100),
    left(record_sweeper_failure.error_code, 100), now()
  from public.booking k
  where k.id = record_sweeper_failure.booking_id
  on conflict on constraint booking_sweeper_failure_pkey do update
    set failures = f.failures + 1,
      last_error_type = excluded.last_error_type,
      last_error_code = excluded.last_error_code,
      updated_at = now(),
      retry_at = case when f.failures + 1 >= 5 then now() + interval '1 hour' else null end
  returning f.failures, f.tenant_id into v_failures, v_tenant;

  if v_failures >= 5 then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_tenant,
      'host_payment_check_stuck',
      pg_catalog.jsonb_build_object(
        'tenant_id', v_tenant,
        'booking_id', record_sweeper_failure.booking_id
      ),
      'sweeper-stuck-' || record_sweeper_failure.booking_id
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
  end if;

  return coalesce(v_failures, 0);
end;
$$;

comment on function public.record_sweeper_failure(uuid, text, text) is
  'Counts one failed hold sweeper check of the booking and returns the new count of failures in a row; from 5 on, retry_at is set 1 hour ahead and the claims skip the booking until then, and one host_payment_check_stuck email is queued to the tenant''s owners (dedupe key sweeper-stuck-<booking_id>, once per booking ever). Nothing is released automatically. error_type (Stripe''s raw type or an error name) and error_code (Stripe''s code, optional) are stored cut to 100 characters, never a message. 0 and no row for an unknown booking; 22004 without booking_id. Service role only (issues #205, #200, D5, D6).';

revoke all on function public.record_sweeper_failure(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.record_sweeper_failure(uuid, text, text) to service_role;

-- Security definer (auth.users), service role only. No Stripe id.
create function public.outbox_payment_check_stuck_email(booking_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  unit_name text,
  start_date date,
  end_date date,
  still_stuck boolean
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
        where tm.tenant_id = t.id and tm.role = 'owner' and u.email is not null
      ),
      '{}'::text[]
    ),
    t.name,
    pu.name,
    k.start_date,
    k.end_date,
    exists (
      select 1
      from public.booking_sweeper_failure f
      where f.booking_id = k.id and f.failures >= 5
    )
  from public.booking k
  join public.tenant t on t.id = k.tenant_id
  join public.property_unit pu on pu.id = k.property_unit_id
  where k.id = outbox_payment_check_stuck_email.booking_id;
$$;

comment on function public.outbox_payment_check_stuck_email(uuid) is
  'The "a payment could not be checked" email of a booking the hold sweeper failed 5 times in a row: the owners'' emails, the tenant name, the unit name, the stay dates and whether the booking is still stuck (still_stuck, so the worker skips a resolved one). Never a Stripe id. No row for an unknown booking. Service role only (issue #200, D6).';

revoke all on function public.outbox_payment_check_stuck_email(uuid)
  from public, anon, authenticated;
grant execute on function public.outbox_payment_check_stuck_email(uuid) to service_role;
