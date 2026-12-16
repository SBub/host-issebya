-- apply_stripe_event: a checkout keeps a stored trialing status (issue #99).
--
-- The web normalizer does not know the status of a Checkout Session, so checkout.session.completed
-- always arrives with status active. Stripe usually sends it after customer.subscription.created,
-- in the same or a later second, so it was not stale and the upsert overwrote the status: a stored
-- trialing became active until the next customer.subscription.updated. Now a checkout for the
-- stored subscription keeps a stored trialing status. Any other stored status still becomes active:
-- Stripe can create the subscription as incomplete during Checkout and send the checkout before the
-- customer.subscription.updated to active, and keeping incomplete would leave a paid tenant on free.
--
-- Same signature and body as 20261216144726_apply_stripe_event_keep_period_on_checkout.sql except
-- that a checkout for the stored subscription keeps a stored trialing status.

create or replace function public.apply_stripe_event(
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
  v_keep_period boolean := false;
  v_status text := apply_stripe_event.subscription_status;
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

      -- A concurrent call may have linked the customer after the lookup above: the update then
      -- waited for its row lock and matched nothing. This statement sees that committed link.
      if v_tenant is null then
        select t.id into v_tenant
        from public.tenant t
        where t.stripe_customer_id = apply_stripe_event.customer_id;
      end if;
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
    -- A checkout carries no period, so it never erases what a customer.subscription.* event stored
    -- for the same subscription.
    v_keep_period := apply_stripe_event.event_type = 'checkout.session.completed'
      and v_sub.stripe_subscription_id = apply_stripe_event.subscription_id;

    -- A checkout's active is a placeholder for paid: it never hides a trial.
    if v_keep_period and v_sub.status = 'trialing' then
      v_status := v_sub.status;
    end if;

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
    v_status,
    apply_stripe_event.current_period_end,
    coalesce(apply_stripe_event.cancel_at_period_end, false),
    apply_stripe_event.event_created,
    now()
  )
  on conflict (tenant_id) do update
    set stripe_subscription_id = excluded.stripe_subscription_id,
      status = excluded.status,
      current_period_end = case
        when v_keep_period then tenant_subscription.current_period_end
        else excluded.current_period_end
      end,
      cancel_at_period_end = case
        when v_keep_period then tenant_subscription.cancel_at_period_end
        else excluded.cancel_at_period_end
      end,
      stripe_event_created = excluded.stripe_event_created,
      updated_at = excluded.updated_at;

  update public.tenant t
    set plan = case when v_status = any (v_pro) then 'pro' else 'free' end
    where t.id = v_tenant
      and t.plan is distinct from
        (case when v_status = any (v_pro) then 'pro' else 'free' end);

  update public.stripe_event e
    set processed_at = now(), outcome = 'applied'
    where e.event_id = apply_stripe_event.event_id;
  return 'applied';
end;
$$;

comment on function public.apply_stripe_event(
  text, text, timestamptz, text, text, text, timestamptz, boolean, uuid
) is
  'Applies one verified Stripe event in one transaction and returns its outcome: duplicate (event_id seen before, nothing changes), unknown_customer (no tenant for the customer, hint not followed; a customer linked by a concurrent call while this one waited is found again first), ignored (no subscription yet; the customer link stays), stale (must not apply) or applied (tenant_subscription and tenant.plan updated: active, trialing and past_due give pro, anything else free). Ordering: an event older than the stored stripe_event_created is stale; the same subscription never leaves a terminal status (canceled, incomplete_expired); a different subscription replaces the stored one only when the stored status does not grant pro or the incoming one does. A checkout.session.completed for the stored subscription keeps current_period_end and cancel_at_period_end (it carries no period) and keeps a stored trialing status (its active is a placeholder). Service role only (issues #60, #83, #85, #99, D2, D4, D8).';

revoke all on function public.apply_stripe_event(
  text, text, timestamptz, text, text, text, timestamptz, boolean, uuid
) from public, anon, authenticated;
grant execute on function public.apply_stripe_event(
  text, text, timestamptz, text, text, text, timestamptz, boolean, uuid
) to service_role;
