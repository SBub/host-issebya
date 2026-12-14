-- Local-only seed, run by `supabase db reset` after the migrations (config.toml [db.seed]).
-- No real data, no secrets. A clickable demo tenant (issue #19), fixed UUIDs:
--   host user         5eed0000-0000-4000-8000-0000000000a1  host@test.local (logs in by email OTP)
--   tenant            5eed0000-0000-4000-8000-000000000001  "Demo Host", plan 'pro'
--   property          5eed0000-0000-4000-8000-000000000011  "Demo House", Europe/Lisbon
--   unit with chat    5eed0000-0000-4000-8000-000000000021  "Sea View Apartment", chat_enabled
--   unit without chat 5eed0000-0000-4000-8000-000000000022  "Garden Apartment"
-- guest@test.local is not seeded: the OTP login creates it.

-- The token columns must be '' (not null), or GoTrue fails to load the user.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values (
  '00000000-0000-0000-0000-000000000000', '5eed0000-0000-4000-8000-0000000000a1',
  'authenticated', 'authenticated', 'host@test.local', '', now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
  '', '', '', ''
);

insert into auth.identities (
  id, user_id, provider, provider_id, identity_data, last_sign_in_at, created_at, updated_at
) values (
  '5eed0000-0000-4000-8000-0000000000a1', '5eed0000-0000-4000-8000-0000000000a1', 'email',
  '5eed0000-0000-4000-8000-0000000000a1',
  '{"sub":"5eed0000-0000-4000-8000-0000000000a1","email":"host@test.local","email_verified":true}'::jsonb,
  now(), now(), now()
);

insert into public.tenant (id, name, plan) values
  ('5eed0000-0000-4000-8000-000000000001', 'Demo Host', 'pro');

insert into public.tenant_member (tenant_id, user_id, role) values
  ('5eed0000-0000-4000-8000-000000000001', '5eed0000-0000-4000-8000-0000000000a1', 'owner');

insert into public.property (id, tenant_id, name, timezone) values
  ('5eed0000-0000-4000-8000-000000000011', '5eed0000-0000-4000-8000-000000000001',
    'Demo House', 'Europe/Lisbon');

insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency, chat_enabled
) values
  ('5eed0000-0000-4000-8000-000000000021', '5eed0000-0000-4000-8000-000000000001',
    '5eed0000-0000-4000-8000-000000000011', 'apartment', 'Sea View Apartment', 4, 12000, 'EUR',
    true),
  ('5eed0000-0000-4000-8000-000000000022', '5eed0000-0000-4000-8000-000000000001',
    '5eed0000-0000-4000-8000-000000000011', 'apartment', 'Garden Apartment', 2, 9000, 'EUR',
    false);
