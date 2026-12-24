-- One row per login for settings that belong to the person, not to a guest or a tenant (issue #270).
-- First setting: the analytics consent. It is not a column on public.guest: a guest row exists only
-- for logins that travel, and hosts can read the guest rows of their conversations. No tenant_id,
-- for the same reason guest has none. Only the login itself and the service role read it.

create table public.user_profile (
  user_id uuid primary key references auth.users (id) on delete cascade,
  analytics_consent text null check (analytics_consent in ('granted', 'denied')),
  analytics_consent_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint user_profile_analytics_consent_time_check
    check ((analytics_consent is null) = (analytics_consent_at is null))
);

comment on table public.user_profile is 'Settings of one login, shared by its guest and host profiles. Readable only by that login and the service role.';
comment on column public.user_profile.user_id is 'The login (auth.users) these settings belong to.';
comment on column public.user_profile.analytics_consent is 'The product analytics choice: granted, denied, or null while the person has not chosen.';
comment on column public.user_profile.analytics_consent_at is 'When the person made the current analytics choice; null exactly while there is none.';
comment on column public.user_profile.created_at is 'When the row was created.';

alter table public.user_profile enable row level security;

create policy user_profile_select_own on public.user_profile
  for select to authenticated
  using (user_id = (select auth.uid()));

-- No direct writes: set_analytics_consent is the only way in, so the time is always the server's.
revoke all on table public.user_profile from anon, authenticated;
grant select on table public.user_profile to authenticated;

-- set_analytics_consent ------------------------------------------------------------------------
-- Stores the caller's own analytics choice with its time. Security definer because the caller has
-- no write privilege on the table; the row is always the caller's (auth.uid()).

create function public.set_analytics_consent(consent text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'set_analytics_consent requires a logged-in user' using errcode = '42501';
  end if;
  if consent is null or consent not in ('granted', 'denied') then
    raise exception 'consent must be granted or denied' using errcode = '22023';
  end if;

  insert into public.user_profile (user_id, analytics_consent, analytics_consent_at)
  values (v_user, consent, now())
  on conflict (user_id) do update
    set analytics_consent = excluded.analytics_consent,
        analytics_consent_at = excluded.analytics_consent_at;
end;
$$;

revoke all on function public.set_analytics_consent(text) from public, anon;
grant execute on function public.set_analytics_consent(text) to authenticated;
