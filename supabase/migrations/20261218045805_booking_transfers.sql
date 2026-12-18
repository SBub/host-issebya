-- M4.6 Transfers to the host after check-out (issue #165, docs/design/multi-tenant.md D2, D4 and
-- D5).
--
-- 1. public.booking gains the transfer bookkeeping: transfer_status, stripe_transfer_id (UNIQUE:
--    one Stripe transfer pays one booking, D5), transfer_amount_cents (always total_cents -
--    platform_fee_cents), transfer_claimed_at, transferred_at and transfer_last_error.
-- 2. private.booking_check_transfer_move: transfer_status only moves forward; a recorded transfer
--    id or amount never changes.
-- 3. booking_transfer_due_idx: the confirmed bookings not paid out yet, by check-out day.
-- 4. outbox_kind_check gains host_payout_blocked.
-- 5. private.unit_local_today is executable by the service role (the invoker claim below).
-- 6. public.claim_due_transfers, public.record_transfer, public.release_transfer_claim,
--    public.skip_transfer, public.note_transfer_error and public.outbox_payout_blocked_email.
--
-- Every new function is service role only.
--
-- Lock order: claim_due_transfers locks booking rows only (for update of k skip locked; the payment
-- and tenant rows are read, never locked). record_transfer, release_transfer_claim, skip_transfer
-- and note_transfer_error lock one booking row, then insert into booking_event or outbox. None of
-- them locks a unit or payment row, so they fit the order of issue #164 (unit, then booking, then
-- payment) and no cycle exists with private.confirm_booking_payment, private.settle_late_payment or
-- release_booking_hold_system.
--
-- transfer_claimed_at, not updated_at, dates a claim: moddatetime rewrites updated_at on every
-- booking update (a cancellation, a payment change), which would postpone a re-claim. Money is
-- integer cents and never computed outside the database.

-- 1. Columns and constraints -----------------------------------------------------------------------

alter table public.booking
  add column transfer_status text not null default 'none',
  add column stripe_transfer_id text null,
  add column transfer_amount_cents bigint null,
  add column transfer_claimed_at timestamptz null,
  add column transferred_at timestamptz null,
  add column transfer_last_error text null,
  add constraint booking_transfer_status_check
    check (transfer_status in ('none', 'pending', 'transferred', 'skipped')),
  add constraint booking_transfer_amount_check
    check (
      transfer_amount_cents is null
      or (transfer_amount_cents >= 0 and transfer_amount_cents = total_cents - platform_fee_cents)
    ),
  add constraint booking_transfer_id_check
    check ((transfer_status = 'transferred') = (stripe_transfer_id is not null)),
  add constraint booking_transferred_check
    check (
      transfer_status <> 'transferred'
      or (transferred_at is not null and transfer_amount_cents is not null)
    ),
  add constraint booking_transfer_pending_check
    check (
      transfer_status <> 'pending'
      or (transfer_claimed_at is not null and transfer_amount_cents is not null)
    ),
  -- D5: one Stripe transfer pays one booking. Nulls are distinct.
  add constraint booking_stripe_transfer_id_key unique (stripe_transfer_id);

comment on column public.booking.transfer_status is
  'The host''s payout of this booking: none (not claimed, or a claim released because the host''s Stripe account was not ready), pending (claimed by the transfer job), transferred (Stripe transfer recorded) or skipped (nothing to pay out). Moves: none -> pending, pending -> transferred, none or pending -> skipped, pending -> none only with transfer_last_error. Written only by the service role (issue #165, D5).';
comment on column public.booking.stripe_transfer_id is
  'The tr_ id of the Stripe transfer that paid this booking out; UNIQUE (booking_stripe_transfer_id_key). Never changes once set (issue #165, D5).';
comment on column public.booking.transfer_amount_cents is
  'The payout in integer cents, always total_cents - platform_fee_cents (booking_transfer_amount_check), written by the claim. Never changes once set (issue #165, D5).';
comment on column public.booking.transfer_claimed_at is
  'When the transfer job last claimed the booking; a pending row is claimed again once this is more than 1 hour old (issue #165).';
comment on column public.booking.transferred_at is
  'When the Stripe transfer was recorded (issue #165).';
comment on column public.booking.transfer_last_error is
  'Why the last payout attempt did not finish (a plain text, never a Stripe account detail): the host''s Stripe setup is not finished, or a Stripe error. Cleared when the transfer is recorded (issue #165).';

-- 2. Transfer moves --------------------------------------------------------------------------------

-- The same status is allowed (a re-claim is pending -> pending), but a recorded transfer id or
-- amount never changes.
create function private.booking_check_transfer_move()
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
    ('pending', 'skipped')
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

create trigger booking_transfer_move
  before update of transfer_status, stripe_transfer_id, transfer_amount_cents on public.booking
  for each row execute function private.booking_check_transfer_move();

comment on table public.booking is
  'One stay of a guest in a unit, [start_date, end_date). booking_no_overlap (EXCLUDE USING gist) refuses two holds or confirmed bookings of one unit that overlap; back-to-back stays are allowed, expired and cancelled bookings never block. Dates, price snapshot (nightly, total_cents, platform_fee_cents, currency) and client_request_id never change. Status moves: hold -> confirmed, expired or cancelled; expired -> confirmed; confirmed -> cancelled. Transfer moves (the host''s payout, M4.6): none -> pending, pending -> transferred, none or pending -> skipped, pending -> none with transfer_last_error; transferred and skipped are final, a recorded stripe_transfer_id (UNIQUE) or transfer_amount_cents never changes. The transfer columns hold no secret (a Stripe transfer id and amounts), so the booking''s guest may read them too. Never deleted (D5). Written only by security definer functions or the service role; members and the booking''s guest read (issues #160, #165, D2, D5).';

-- 3. Index -----------------------------------------------------------------------------------------

create index booking_transfer_due_idx on public.booking (end_date)
  where status = 'confirmed' and transfer_status in ('none', 'pending');
comment on index public.booking_transfer_due_idx is
  'The confirmed bookings not paid out yet, by check-out day: what public.claim_due_transfers reads (issue #165).';

-- 4. Outbox kind -----------------------------------------------------------------------------------

alter table public.outbox
  drop constraint outbox_kind_check,
  add constraint outbox_kind_check
    check (kind in (
      'host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing',
      'guest_booking_confirmed', 'host_new_booking', 'guest_booking_refunded',
      'host_payout_blocked'
    ));

-- 5. private.unit_local_today ----------------------------------------------------------------------
-- The security invoker claim below runs as the service role and needs it. Usage on the private
-- schema was granted to the service role in 20261218025442_booking_payment_confirm.sql; the
-- function only reads a property's time zone, which the service role already reads directly.
grant execute on function private.unit_local_today(uuid) to service_role;

-- 6. Functions -------------------------------------------------------------------------------------

create function public.claim_due_transfers(
  batch_size integer default 50,
  only_tenant uuid default null
)
returns table (
  booking_id uuid,
  tenant_id uuid,
  amount_cents bigint,
  currency text,
  stripe_account_id text,
  stripe_charge_id text,
  stripe_payment_intent_id text,
  transfers_active boolean
)
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  if claim_due_transfers.batch_size is null or claim_due_transfers.batch_size < 1 then
    raise exception 'claim_due_transfers: batch_size must be at least 1' using errcode = '22023';
  end if;

  return query
  with due as (
    select k.id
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
      and (claim_due_transfers.only_tenant is null or k.tenant_id = claim_due_transfers.only_tenant)
    order by k.end_date, k.id
    limit least(claim_due_transfers.batch_size, 200)
    for update of k skip locked
  ),
  claimed as (
    update public.booking k
      set transfer_status = 'pending',
        transfer_claimed_at = now(),
        transfer_amount_cents = k.total_cents - k.platform_fee_cents
      from due
      where k.id = due.id
      returning k.id, k.tenant_id, k.end_date, k.transfer_amount_cents, k.currency
  )
  select
    c.id,
    c.tenant_id,
    c.transfer_amount_cents,
    c.currency,
    t.stripe_account_id,
    p.stripe_charge_id,
    p.stripe_payment_intent_id,
    t.stripe_account_transfers_active
  from claimed c
  join public.tenant t on t.id = c.tenant_id
  join public.payment p on p.booking_id = c.id
  order by c.end_date, c.id;
end;
$$;

comment on function public.claim_due_transfers(integer, uuid) is
  'Claims up to batch_size (at least 1, 22023 otherwise; capped at 200) bookings due for the host''s payout: confirmed, payment paid, check-out day (end_date) on or before today in the property''s time zone, and transfer_status none, or pending with transfer_claimed_at more than 1 hour old (a crashed run). Moves them to pending with transfer_claimed_at = now() and transfer_amount_cents = total_cents - platform_fee_cents, and returns them with the amount, currency, the tenant''s Stripe account id and transfers_active, and the payment''s charge and payment intent ids. Skips booking rows another transaction holds (for update skip locked), so two runs never claim one booking. A refunded or cancelled booking is never returned. only_tenant is for tests (only that tenant''s bookings); the job passes none. Service role only (issue #165, D5).';

revoke all on function public.claim_due_transfers(integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_due_transfers(integer, uuid) to service_role;

create function public.record_transfer(booking_id uuid, transfer_id text)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_booking public.booking%rowtype;
begin
  if record_transfer.booking_id is null or record_transfer.transfer_id is null then
    raise exception 'record_transfer needs booking_id and transfer_id' using errcode = '22004';
  end if;
  if record_transfer.transfer_id !~ '^tr_' then
    raise exception 'transfer_id must be a Stripe transfer id' using errcode = '22023';
  end if;

  select * into v_booking
    from public.booking k
    where k.id = record_transfer.booking_id
    for update;
  if not found then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;

  if v_booking.transfer_status = 'transferred' then
    if v_booking.stripe_transfer_id = record_transfer.transfer_id then
      return 'already_recorded';
    end if;
    raise exception 'booking already transferred with another transfer' using errcode = 'P0001';
  end if;
  if v_booking.transfer_status <> 'pending' then
    raise exception 'booking transfer not claimed' using errcode = 'P0001';
  end if;

  -- A transfer id already on another booking raises 23505 booking_stripe_transfer_id_key.
  update public.booking k
    set transfer_status = 'transferred',
      stripe_transfer_id = record_transfer.transfer_id,
      transferred_at = now(),
      transfer_last_error = null
    where k.id = v_booking.id;

  insert into public.booking_event (tenant_id, booking_id, type, data)
  values (
    v_booking.tenant_id,
    v_booking.id,
    'transferred',
    pg_catalog.jsonb_build_object(
      'amount_cents', v_booking.transfer_amount_cents,
      'transfer_id', record_transfer.transfer_id
    )
  );
  return 'recorded';
end;
$$;

comment on function public.record_transfer(uuid, text) is
  'Records the Stripe transfer (a tr_ id, 22023 otherwise) of a pending booking: recorded (transferred with the id and transferred_at, transfer_last_error cleared, one booking_event transferred {amount_cents, transfer_id}) or already_recorded (the same id is already recorded, nothing changes). P0001 for another id on a transferred booking or a booking that is not pending; P0002 for an unknown booking; 22004 on a null argument; a transfer id already on another booking raises 23505 booking_stripe_transfer_id_key. Locks the booking row only. Service role only (issue #165, D5).';

revoke all on function public.record_transfer(uuid, text) from public, anon, authenticated;
grant execute on function public.record_transfer(uuid, text) to service_role;

create function public.release_transfer_claim(booking_id uuid, error text)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_tenant uuid;
begin
  if release_transfer_claim.booking_id is null
    or release_transfer_claim.error is null
    or btrim(release_transfer_claim.error) = '' then
    raise exception 'release_transfer_claim needs booking_id and an error' using errcode = '22004';
  end if;

  update public.booking k
    set transfer_status = 'none',
      transfer_last_error = left(release_transfer_claim.error, 500),
      transfer_claimed_at = null
    where k.id = release_transfer_claim.booking_id and k.transfer_status = 'pending'
    returning k.tenant_id into v_tenant;
  if not found then
    return false;
  end if;

  insert into public.outbox (tenant_id, kind, payload, dedupe_key)
  values (
    v_tenant,
    'host_payout_blocked',
    pg_catalog.jsonb_build_object('tenant_id', v_tenant),
    'payout-blocked-' || v_tenant || '-'
      || pg_catalog.to_char(now() at time zone 'UTC', 'YYYY-MM-DD')
  )
  on conflict on constraint outbox_dedupe_key_key do nothing;
  return true;
end;
$$;

comment on function public.release_transfer_claim(uuid, text) is
  'Gives a pending booking back (pending -> none) because the host''s Stripe account cannot take transfers: stores error in transfer_last_error, clears transfer_claimed_at, queues one host_payout_blocked outbox row per tenant and UTC day (dedupe key payout-blocked-<tenant_id>-<YYYY-MM-DD>) and returns true; false when the booking is not pending. 22004 without booking_id or with a null or blank error. The next claim picks the booking up again. Service role only (issue #165, D5, D6).';

revoke all on function public.release_transfer_claim(uuid, text) from public, anon, authenticated;
grant execute on function public.release_transfer_claim(uuid, text) to service_role;

create function public.skip_transfer(booking_id uuid, reason text)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_booking public.booking%rowtype;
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
  if v_booking.total_cents - v_booking.platform_fee_cents <> 0 then
    raise exception 'a positive transfer is never skipped' using errcode = '23514';
  end if;

  update public.booking k
    set transfer_status = 'skipped',
      transfer_amount_cents = 0,
      transfer_last_error = left(skip_transfer.reason, 500)
    where k.id = v_booking.id;
  return true;
end;
$$;

comment on function public.skip_transfer(uuid, text) is
  'Marks a booking with nothing to pay out (total_cents - platform_fee_cents = 0) as skipped from none or pending, with transfer_amount_cents 0 and reason in transfer_last_error, and returns true; false when already skipped. 23514 for a positive amount, P0001 for a transferred booking, P0002 for an unknown one, 22004 on a null argument. Service role only (issue #165, D5).';

revoke all on function public.skip_transfer(uuid, text) from public, anon, authenticated;
grant execute on function public.skip_transfer(uuid, text) to service_role;

create function public.note_transfer_error(booking_id uuid, error text)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  if note_transfer_error.booking_id is null or note_transfer_error.error is null then
    raise exception 'note_transfer_error needs booking_id and error' using errcode = '22004';
  end if;

  update public.booking k
    set transfer_last_error = left(note_transfer_error.error, 500)
    where k.id = note_transfer_error.booking_id and k.transfer_status = 'pending';
  return found;
end;
$$;

comment on function public.note_transfer_error(uuid, text) is
  'Stores the error of a failed payout attempt (first 500 characters) in transfer_last_error of a pending booking and returns true; false otherwise. The status does not change: the booking is claimed again once its claim is 1 hour old. 22004 on a null argument. Service role only (issue #165, D5).';

revoke all on function public.note_transfer_error(uuid, text) from public, anon, authenticated;
grant execute on function public.note_transfer_error(uuid, text) to service_role;

-- Security definer (auth.users), service role only. No Stripe id.
create function public.outbox_payout_blocked_email(tenant_id uuid)
returns table (
  recipients text[],
  tenant_name text,
  account_ready boolean,
  waiting_count integer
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
    t.stripe_account_id is not null and t.stripe_account_transfers_active,
    (
      select count(*)::integer
      from public.booking k
      where k.tenant_id = t.id
        and k.status = 'confirmed'
        and k.transfer_status = 'none'
        and k.transfer_last_error is not null
    )
  from public.tenant t
  where t.id = outbox_payout_blocked_email.tenant_id;
$$;

comment on function public.outbox_payout_blocked_email(uuid) is
  'The "finish your Stripe setup" email of a tenant: the owners'' emails, the tenant name, whether the Stripe account can take transfers now (account_ready, so the worker skips a stale email) and the number of confirmed bookings waiting for it (transfer_status none with transfer_last_error). Never a Stripe id. No row for an unknown tenant. Service role only (issue #165, D6).';

revoke all on function public.outbox_payout_blocked_email(uuid) from public, anon, authenticated;
grant execute on function public.outbox_payout_blocked_email(uuid) to service_role;
