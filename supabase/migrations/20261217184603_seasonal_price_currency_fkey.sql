-- Seasonal prices keep their unit's currency (issue #151, follow-up of #127, D2).
--
-- Seasonal prices are integer cents in the currency of their unit. Issue #127 refused a unit
-- currency change in the web app (updateUnit counts the unit's seasons first), but that is a
-- check-then-act race: a season added in another tab between the count and the update was
-- silently relabelled. A BEFORE UPDATE trigger on property_unit would not close it either: under
-- READ COMMITTED it cannot see a season another transaction inserted but has not committed yet.
--
-- The database now enforces it with foreign key locks:
--   1. property_unit_tenant_id_id_currency_key: a unique key that makes currency a key column, so
--      a currency change takes FOR UPDATE on the unit row and conflicts with the FOR KEY SHARE
--      lock of every season's foreign key check. An edit that keeps the currency still takes only
--      FOR NO KEY UPDATE (no new contention for ordinary unit edits).
--   2. price_period.currency, backfilled from the unit and set on every insert by the
--      price_period_set_currency trigger (clients never send it).
--   3. price_period_unit_currency_fkey (tenant_id, property_unit_id, currency) ON UPDATE RESTRICT:
--      a currency change is refused (23503) while the unit has any season. In both orders of a
--      race the data stays consistent:
--        season first: the currency update waits on the uncommitted season's KEY SHARE lock, then
--          its RESTRICT check sees the committed season and fails with 23503;
--        currency first: the season insert waits on the uncommitted currency update, then reads
--          the new currency and commits in it.

-- 1. Unique key on the unit ---------------------------------------------------------------------

alter table public.property_unit
  add constraint property_unit_tenant_id_id_currency_key unique (tenant_id, id, currency);

comment on constraint property_unit_tenant_id_id_currency_key on public.property_unit is
  'Target of price_period_unit_currency_fkey. It also makes currency a key column, so a currency change takes FOR UPDATE and conflicts with the KEY SHARE lock of every season''s foreign key check (issue #151).';

-- 2. price_period.currency ----------------------------------------------------------------------

alter table public.price_period add column currency text;

update public.price_period pp
  set currency = pu.currency
  from public.property_unit pu
  where pu.tenant_id = pp.tenant_id and pu.id = pp.property_unit_id;

-- NOT NULL is required: with the default MATCH SIMPLE a null currency would skip the foreign key
-- check entirely.
alter table public.price_period alter column currency set not null;

comment on column public.price_period.currency is
  'Always the currency of the unit: set on insert by the price_period_set_currency trigger, never written by clients, and kept in step by price_period_unit_currency_fkey (issue #151).';

-- 3. The insert trigger -------------------------------------------------------------------------

create function private.price_period_set_currency()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_currency text;
begin
  -- LANDMINE: FOR KEY SHARE waits for an uncommitted currency change of the unit, so a season
  -- inserted during one is saved in the new currency, not the old one.
  select pu.currency into v_currency
  from public.property_unit pu
  where pu.tenant_id = new.tenant_id and pu.id = new.property_unit_id
  for key share;

  -- The NOT NULL check runs before the foreign key triggers, so a missing unit would otherwise
  -- surface as 23502. The lookup is by (tenant_id, id): it reveals nothing about another
  -- tenant's unit.
  if not found then
    raise exception using
      errcode = '23503',
      message = 'insert or update on table "price_period" violates foreign key constraint "price_period_unit_fkey"';
  end if;

  new.currency := v_currency;
  return new;
end;
$$;

comment on function private.price_period_set_currency() is
  'BEFORE INSERT on price_period: sets currency to the unit''s, read FOR KEY SHARE so a concurrent currency change is waited for; 23503 when the unit is not the tenant''s (issue #151).';

revoke all on function private.price_period_set_currency() from public;

-- Not on update: property_unit_id and currency are not in the update grant, and the foreign key
-- keeps them consistent.
create trigger price_period_set_currency
  before insert on public.price_period
  for each row execute function private.price_period_set_currency();

-- 4. The composite foreign key ------------------------------------------------------------------

-- The web app matches this constraint name (23503). price_period_unit_fkey stays as it is.
alter table public.price_period
  add constraint price_period_unit_currency_fkey foreign key (tenant_id, property_unit_id, currency)
  references public.property_unit (tenant_id, id, currency)
  on update restrict on delete cascade;

-- Serves the RESTRICT and cascade checks from the unit.
create index price_period_tenant_id_unit_id_currency_idx
  on public.price_period (tenant_id, property_unit_id, currency);

comment on table public.price_period is
  'A seasonal nightly price of a unit for [start_date, end_date), in integer cents of the unit''s currency. price_period_no_overlap (EXCLUDE USING gist) refuses two overlapping periods of one unit; back-to-back periods are allowed. currency is always the unit''s (set on insert), and price_period_unit_currency_fkey refuses a unit currency change while any season exists (issue #151). Members read, add, edit and delete; quote_stay reads it for the agent (issue #96, D2, D5).';
