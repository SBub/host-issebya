-- M4.2 Stripe Connect onboarding for hosts (issue #161, docs/design/multi-tenant.md D2, D4, D5).
--
-- 1. public.tenant readiness columns of the linked Connect account (transfers capability, payouts
--    enabled, details submitted, disabled reason, last sync time). Service role writes only:
--    authenticated may update only tenant.name (20261210174336), so no grant is needed.
-- 2. public.stripe_event: the new outcome unknown_account; the table now also records the
--    account.updated events of Connect accounts.
-- 3. public.apply_stripe_account_state(...): links an account to a tenant (only an unlinked one,
--    never a relink) and stores its readiness in one transaction, idempotent by event id and order
--    safe by stripe_account_synced_at. Service role only (D4: a cross-tenant system job).
-- 4. private.tenant_can_take_bookings(tenant_id): the bookable rule (M4.3 uses it).
-- 5. public.tenant_bookings_ready(tenant_id): that rule for members of the tenant (null for anyone
--    else), so the payouts page shows the database's answer.

-- 1. tenant readiness columns --------------------------------------------------------------------

alter table public.tenant
  add column stripe_account_transfers_active boolean not null default false,
  add column stripe_account_payouts_enabled boolean not null default false,
  add column stripe_account_details_submitted boolean not null default false,
  add column stripe_account_disabled_reason text null,
  add column stripe_account_synced_at timestamptz null;

comment on column public.tenant.stripe_account_id is
  'The Stripe Connect (Express) account that receives this tenant''s payouts. Linked by apply_stripe_account_state, only while null (never relinked); written only by the service role (issue #161, D5).';
comment on column public.tenant.stripe_account_transfers_active is
  'Whether the linked account''s transfers capability is active. Written only by the service role (apply_stripe_account_state, issue #161).';
comment on column public.tenant.stripe_account_payouts_enabled is
  'Whether Stripe pays out to the linked account''s bank account. Written only by the service role (apply_stripe_account_state, issue #161).';
comment on column public.tenant.stripe_account_details_submitted is
  'Whether the host finished Stripe-hosted onboarding of the linked account. Written only by the service role (apply_stripe_account_state, issue #161).';
comment on column public.tenant.stripe_account_disabled_reason is
  'Stripe''s requirements.disabled_reason of the linked account, null when Stripe gave none. Written only by the service role (apply_stripe_account_state, issue #161).';
comment on column public.tenant.stripe_account_synced_at is
  'As-of time of the newest applied account state (event created time or API read time); an older state is stale. Written only by the service role (apply_stripe_account_state, issue #161).';

-- 2. stripe_event outcome ------------------------------------------------------------------------

alter table public.stripe_event
  drop constraint stripe_event_outcome_check,
  add constraint stripe_event_outcome_check check (
    outcome in ('applied', 'stale', 'unknown_customer', 'ignored', 'unknown_account')
  );

comment on table public.stripe_event is
  'Every Stripe event apply_stripe_event (billing) or apply_stripe_account_state (Connect account.updated) received, once (event_id is UNIQUE, D2), with its outcome. Service role only (issues #60, #161, D4).';

-- 3. apply_stripe_account_state ------------------------------------------------------------------

create function public.apply_stripe_account_state(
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
    if not found then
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
  'Applies one Stripe Connect account state (a verified account.updated event, or an API read when event_id is null) in one transaction and returns its outcome: duplicate (event_id seen before, nothing changes), unknown_account (no tenant linked to the account and the hint links nothing; an account linked by a concurrent call while this one waited is found again first), stale (as_of strictly older than the stored stripe_account_synced_at; an equal as_of applies) or applied (the readiness columns and stripe_account_synced_at are written). The hint links the account only to a tenant with no account; a linked tenant is never relinked. A null as_of or account_id raises 22004 and writes nothing. Service role only (issue #161, D2, D4, D5).';

revoke all on function public.apply_stripe_account_state(
  text, timestamptz, text, uuid, boolean, boolean, boolean, text
) from public, anon, authenticated;
grant execute on function public.apply_stripe_account_state(
  text, timestamptz, text, uuid, boolean, boolean, boolean, text
) to service_role;

-- 4. tenant_can_take_bookings --------------------------------------------------------------------

create function private.tenant_can_take_bookings(p_tenant_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(
    (
      select t.stripe_account_id is not null
        and t.stripe_account_transfers_active
        and t.stripe_account_payouts_enabled
      from public.tenant t
      where t.id = p_tenant_id
    ),
    false
  );
$$;

comment on function private.tenant_can_take_bookings(uuid) is
  'Whether the tenant can take paid bookings: it has a linked Stripe Connect account whose transfers capability is active and whose payouts are enabled. M4.3 uses this to decide whether a unit is bookable (issue #161, D5).';

revoke all on function private.tenant_can_take_bookings(uuid) from public, anon, authenticated;
grant execute on function private.tenant_can_take_bookings(uuid) to service_role;

-- 5. tenant_bookings_ready -----------------------------------------------------------------------
-- Security definer because private.tenant_can_take_bookings is not executable by authenticated;
-- the membership check is the guard, and a non-member gets null.

create function public.tenant_bookings_ready(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_tenant_id in (select private.member_tenant_ids())
      then private.tenant_can_take_bookings(p_tenant_id)
    else null
  end;
$$;

comment on function public.tenant_bookings_ready(uuid) is
  'private.tenant_can_take_bookings for a member of the tenant; null for anyone else, so a non-member learns nothing. Shown on the payouts page (issue #161).';

revoke all on function public.tenant_bookings_ready(uuid) from public, anon;
grant execute on function public.tenant_bookings_ready(uuid) to authenticated, service_role;
