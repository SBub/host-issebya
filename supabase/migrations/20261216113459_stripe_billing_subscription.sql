-- M2.4 Host billing: a Stripe Billing subscription sets tenant.plan (issue #60,
-- docs/design/multi-tenant.md D2, D4, D8).
--
-- 1. public.tenant.stripe_customer_id: the tenant's Stripe customer (UNIQUE), service role only.
-- 2. public.tenant_subscription: the tenant's current Stripe subscription. Members read their own
--    row, only the service role writes.
-- 3. public.stripe_event: every received Stripe event (event_id is the D2 UNIQUE), service role
--    only. The primary key makes a redelivered or retried event a no-op.
-- 4. private.tenant_plan_follow_quota(): a plan change moves the current month's tenant_quota to
--    the new plan's included and overage_percent and keeps used, whoever changes the plan (the
--    billing job or admin:set-plan).
-- 5. public.apply_stripe_event(...): applies one verified Stripe event in one transaction,
--    idempotent and order safe. Service role only (D4: billing is a cross-tenant system job).

-- 1. tenant.stripe_customer_id -------------------------------------------------------------------
-- authenticated may update only tenant.name (20261210174336), so this column is service role only.

alter table public.tenant
  add column stripe_customer_id text null,
  add constraint tenant_stripe_customer_id_key unique (stripe_customer_id);

comment on column public.tenant.stripe_customer_id is
  'The Stripe customer that pays for this tenant''s plan (Stripe Billing, issue #60). Linked by apply_stripe_event from a signed webhook event; written only by the service role.';

-- 2. tenant_subscription -------------------------------------------------------------------------

create table public.tenant_subscription (
  tenant_id uuid primary key references public.tenant (id) on delete cascade,
  stripe_subscription_id text not null,
  status text not null check (
    status in (
      'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid',
      'paused'
    )
  ),
  current_period_end timestamptz null,
  cancel_at_period_end boolean not null default false,
  stripe_event_created timestamptz not null,
  updated_at timestamptz not null default now(),
  constraint tenant_subscription_stripe_subscription_id_key unique (stripe_subscription_id)
);

create trigger tenant_subscription_tenant_id_immutable
  before update of tenant_id on public.tenant_subscription
  for each row execute function private.prevent_tenant_id_change();

comment on table public.tenant_subscription is
  'The tenant''s current Stripe Billing subscription as of the newest applied event (stripe_event_created). Members read it; written only by apply_stripe_event (issue #60, D4).';

alter table public.tenant_subscription enable row level security;

create policy tenant_subscription_select_member on public.tenant_subscription
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

revoke all on table public.tenant_subscription from anon, authenticated;
grant select on table public.tenant_subscription to authenticated;

-- 3. stripe_event --------------------------------------------------------------------------------

create table public.stripe_event (
  event_id text primary key,
  type text not null,
  stripe_object_id text null,
  received_at timestamptz not null default now(),
  processed_at timestamptz null,
  outcome text null check (outcome in ('applied', 'stale', 'unknown_customer', 'ignored'))
);

comment on table public.stripe_event is
  'Every Stripe event apply_stripe_event received, once (event_id is UNIQUE, D2), with its outcome. Service role only (issue #60, D4).';

alter table public.stripe_event enable row level security;

revoke all on table public.stripe_event from anon, authenticated;

-- 4. Quota follows the plan ----------------------------------------------------------------------
-- Lock order: this runs under the tenant row lock and then locks the month's quota row.
-- reserve_reply, release_reply and sweep_stale_reservations never lock the tenant row, so there is
-- no cycle. used and warned_at are kept; with no row for the month nothing happens (the first
-- reservation creates it from the new plan).

create function private.tenant_plan_follow_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.tenant_quota q
    set included = p.included_replies,
      overage_percent = p.overage_percent,
      updated_at = now()
    from public.plan p
    where p.name = new.plan
      and q.tenant_id = new.id
      and q.period_start = private.current_period_start();
  return null;
end;
$$;

revoke all on function private.tenant_plan_follow_quota() from public;

create trigger tenant_plan_follow_quota
  after update of plan on public.tenant
  for each row
  when (new.plan is distinct from old.plan)
  execute function private.tenant_plan_follow_quota();

comment on table public.tenant_quota is
  'AI replies used by a tenant in one calendar month (UTC), against included plus overage_percent of its plan. Both are set when the row is created and move together to the new plan''s values when tenant.plan changes (trigger tenant_plan_follow_quota); used is kept. Written only by reserve_reply, release_reply, sweep_stale_reservations and that trigger (issues #59, #60, #76, D8).';

-- 5. apply_stripe_event --------------------------------------------------------------------------

create function public.apply_stripe_event(
  event_id text,
  event_type text,
  event_created timestamptz,
  customer_id text,
  subscription_id text,
  subscription_status text,
  current_period_end timestamptz,
  cancel_at_period_end boolean,
  tenant_hint uuid
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_terminal constant text[] := array['canceled', 'incomplete_expired'];
  v_pro constant text[] := array['active', 'trialing', 'past_due'];
  v_tenant uuid;
  v_sub public.tenant_subscription;
  v_stale boolean := false;
begin
  insert into public.stripe_event (event_id, type, stripe_object_id)
  values (
    apply_stripe_event.event_id,
    apply_stripe_event.event_type,
    coalesce(apply_stripe_event.subscription_id, apply_stripe_event.customer_id)
  )
  on conflict on constraint stripe_event_pkey do nothing;
  if not found then
    return 'duplicate';
  end if;

  if apply_stripe_event.customer_id is not null then
    select t.id into v_tenant
    from public.tenant t
    where t.stripe_customer_id = apply_stripe_event.customer_id;

    -- The hint is our own client_reference_id or metadata.tenant_id; a tenant already linked to
    -- another customer is never relinked.
    if v_tenant is null and apply_stripe_event.tenant_hint is not null then
      update public.tenant t
        set stripe_customer_id = apply_stripe_event.customer_id
        where t.id = apply_stripe_event.tenant_hint and t.stripe_customer_id is null
        returning t.id into v_tenant;
    end if;
  end if;

  if v_tenant is null then
    update public.stripe_event e
      set processed_at = now(), outcome = 'unknown_customer'
      where e.event_id = apply_stripe_event.event_id;
    return 'unknown_customer';
  end if;

  if apply_stripe_event.subscription_id is null or apply_stripe_event.subscription_status is null
  then
    update public.stripe_event e
      set processed_at = now(), outcome = 'ignored'
      where e.event_id = apply_stripe_event.event_id;
    return 'ignored';
  end if;

  -- Lock order tenant, then tenant_subscription, then (through the plan trigger) tenant_quota.
  -- The tenant row lock serialises every event of a tenant, the first one included.
  perform 1 from public.tenant t where t.id = v_tenant for update;

  select * into v_sub
  from public.tenant_subscription s
  where s.tenant_id = v_tenant
  for update;

  if found then
    if apply_stripe_event.event_created < v_sub.stripe_event_created then
      v_stale := true;
    elsif v_sub.stripe_subscription_id = apply_stripe_event.subscription_id then
      -- Stripe never reactivates an ended subscription: a late update never undoes its end.
      v_stale := v_sub.status = any (v_terminal)
        and not (apply_stripe_event.subscription_status = any (v_terminal));
    else
      -- The end of an old subscription never ends the current one.
      v_stale := v_sub.status = any (v_pro)
        and not (apply_stripe_event.subscription_status = any (v_pro));
    end if;
  end if;

  if v_stale then
    update public.stripe_event e
      set processed_at = now(), outcome = 'stale'
      where e.event_id = apply_stripe_event.event_id;
    return 'stale';
  end if;

  insert into public.tenant_subscription (
    tenant_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end,
    stripe_event_created, updated_at
  )
  values (
    v_tenant,
    apply_stripe_event.subscription_id,
    apply_stripe_event.subscription_status,
    apply_stripe_event.current_period_end,
    coalesce(apply_stripe_event.cancel_at_period_end, false),
    apply_stripe_event.event_created,
    now()
  )
  on conflict (tenant_id) do update
    set stripe_subscription_id = excluded.stripe_subscription_id,
      status = excluded.status,
      current_period_end = excluded.current_period_end,
      cancel_at_period_end = excluded.cancel_at_period_end,
      stripe_event_created = excluded.stripe_event_created,
      updated_at = excluded.updated_at;

  update public.tenant t
    set plan = case when apply_stripe_event.subscription_status = any (v_pro) then 'pro' else 'free' end
    where t.id = v_tenant
      and t.plan is distinct from
        (case when apply_stripe_event.subscription_status = any (v_pro) then 'pro' else 'free' end);

  update public.stripe_event e
    set processed_at = now(), outcome = 'applied'
    where e.event_id = apply_stripe_event.event_id;
  return 'applied';
end;
$$;

comment on function public.apply_stripe_event(
  text, text, timestamptz, text, text, text, timestamptz, boolean, uuid
) is
  'Applies one verified Stripe event in one transaction and returns its outcome: duplicate (event_id seen before, nothing changes), unknown_customer (no tenant for the customer, hint not followed), ignored (no subscription yet; the customer link stays), stale (must not apply) or applied (tenant_subscription and tenant.plan updated: active, trialing and past_due give pro, anything else free). Ordering: an event older than the stored stripe_event_created is stale; the same subscription never leaves a terminal status (canceled, incomplete_expired); a different subscription replaces the stored one only when the stored status does not grant pro or the incoming one does. Service role only (issue #60, D2, D4, D8).';

revoke all on function public.apply_stripe_event(
  text, text, timestamptz, text, text, text, timestamptz, boolean, uuid
) from public, anon, authenticated;
grant execute on function public.apply_stripe_event(
  text, text, timestamptz, text, text, text, timestamptz, boolean, uuid
) to service_role;
