-- M0.1 tenant core schema (docs/design/multi-tenant.md D1, D2).
--
-- Shared tables with tenant_id directly on every tenant-owned row (D1). Singular table names,
-- money as integer cents plus a currency code, and composite foreign keys that include tenant_id
-- so a row can never point at another tenant's row (D2). RLS and policies live in the next
-- migration; nothing here is reachable by anon or authenticated until those policies exist.

create extension if not exists vector with schema extensions;
create extension if not exists moddatetime with schema extensions;

-- Helper functions that must never be exposed through PostgREST. `private` is not listed in
-- config.toml's [api] schemas.
create schema if not exists private;
revoke all on schema private from public;

-- Used by the CHECK on property.timezone: accepts only names Postgres knows as IANA zones.
create or replace function private.is_iana_timezone(tz text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from pg_catalog.pg_timezone_names where name = tz);
$$;

revoke all on function private.is_iana_timezone(text) from public;

-- tenant ---------------------------------------------------------------------------------------

create table public.tenant (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  plan text not null default 'free',
  stripe_account_id text null,
  created_at timestamptz not null default now(),
  constraint tenant_stripe_account_id_key unique (stripe_account_id)
);

comment on table public.tenant is 'A host business on the platform; every tenant-owned row carries its id.';

-- tenant_member --------------------------------------------------------------------------------

create table public.tenant_member (
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'staff')),
  created_at timestamptz not null default now(),
  constraint tenant_member_tenant_id_user_id_key unique (tenant_id, user_id)
);

-- D4: every member policy filters tenant_member by user_id.
create index tenant_member_user_id_idx on public.tenant_member (user_id);

comment on table public.tenant_member is 'Which users belong to which tenant, and as owner or staff.';

-- property -------------------------------------------------------------------------------------

create table public.property (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  address text null,
  timezone text not null check (private.is_iana_timezone(timezone)),
  created_at timestamptz not null default now(),
  -- Target of the composite foreign key from property_unit; tenant_id first (D1).
  constraint property_tenant_id_id_key unique (tenant_id, id)
);

comment on table public.property is 'A building or place a tenant rents out; holds one or more units.';

-- property_unit --------------------------------------------------------------------------------

create table public.property_unit (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  property_id uuid not null,
  type text not null,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  description text null,
  max_guests integer not null check (max_guests > 0),
  nightly_price_cents integer not null check (nightly_price_cents >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  check_in_time time null,
  check_out_time time null,
  amenities text[] not null default '{}',
  house_rules text null,
  cancellation_policy_type text null,
  cancellation_policy_text text null,
  ical_export_token text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  content_hash text null,
  embedded_hash text null,
  embedding extensions.vector(1536) null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A unit can only belong to a property of the same tenant.
  constraint property_unit_property_fkey foreign key (tenant_id, property_id)
    references public.property (tenant_id, id) on delete cascade,
  -- Global, not per tenant: the export URL /ical/<token>.ics carries no tenant.
  constraint property_unit_ical_export_token_key unique (ical_export_token),
  -- Target for future child tables (unit_image, ical_feed, booking) using the same pattern.
  constraint property_unit_tenant_id_id_key unique (tenant_id, id)
);

-- Covers the composite foreign key.
create index property_unit_tenant_id_property_id_idx
  on public.property_unit (tenant_id, property_id);

create trigger property_unit_set_updated_at
  before update on public.property_unit
  for each row execute procedure extensions.moddatetime (updated_at);

comment on table public.property_unit is 'A bookable unit inside a property, with its price, rules and listing content.';
