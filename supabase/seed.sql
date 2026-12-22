-- Local-only seed, run by `supabase db reset` after the migrations (config.toml [db.seed]).
-- No real data, no secrets. A clickable demo tenant (issue #19), fixed UUIDs:
--   host user         5eed0000-0000-4000-8000-0000000000a1  host@test.local (logs in by email OTP)
--   tenant            5eed0000-0000-4000-8000-000000000001  "Demo Host", plan 'free' (the demo
--                     shows the upgrade to Pro through Stripe test Checkout; until then the
--                     Sea View chat is switched on but not available)
--   property          5eed0000-0000-4000-8000-000000000011  "Demo House", Europe/Lisbon
--   unit with chat    5eed0000-0000-4000-8000-000000000021  "Sea View Apartment", chat_enabled
--   unit without chat 5eed0000-0000-4000-8000-000000000022  "Garden Apartment"
-- A second host for hand isolation checks (issue #26):
--   host B user       5eed0000-0000-4000-8000-0000000000b1  host-b@test.local (email OTP)
--   tenant            5eed0000-0000-4000-8000-000000000002  "Second Host", plan 'pro'
--   property          5eed0000-0000-4000-8000-000000000012  "Second House", Europe/Madrid
--   unit with chat    5eed0000-0000-4000-8000-000000000023  "Loft", chat_enabled
--   unit without chat 5eed0000-0000-4000-8000-000000000024  "Garden Room"
-- One knowledge base entry per tenant (whole property) for manual edit checks.
-- A booked guest and one confirmed booking for availability and iCal export checks (issue #160):
--   booked guest user 5eed0000-0000-4000-8000-0000000000c1  booked-guest@test.local
--   guest             5eed0000-0000-4000-8000-000000000031
--   booking           5eed0000-0000-4000-8000-000000000041  confirmed, Sea View Apartment, 3 nights
--                     starting 10 days after the reset day in Lisbon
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
), (
  '00000000-0000-0000-0000-000000000000', '5eed0000-0000-4000-8000-0000000000b1',
  'authenticated', 'authenticated', 'host-b@test.local', '', now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
  '', '', '', ''
), (
  '00000000-0000-0000-0000-000000000000', '5eed0000-0000-4000-8000-0000000000c1',
  'authenticated', 'authenticated', 'booked-guest@test.local', '', now(),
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
), (
  '5eed0000-0000-4000-8000-0000000000b1', '5eed0000-0000-4000-8000-0000000000b1', 'email',
  '5eed0000-0000-4000-8000-0000000000b1',
  '{"sub":"5eed0000-0000-4000-8000-0000000000b1","email":"host-b@test.local","email_verified":true}'::jsonb,
  now(), now(), now()
), (
  '5eed0000-0000-4000-8000-0000000000c1', '5eed0000-0000-4000-8000-0000000000c1', 'email',
  '5eed0000-0000-4000-8000-0000000000c1',
  '{"sub":"5eed0000-0000-4000-8000-0000000000c1","email":"booked-guest@test.local","email_verified":true}'::jsonb,
  now(), now(), now()
);

insert into public.tenant (id, name, plan) values
  ('5eed0000-0000-4000-8000-000000000001', 'Demo Host', 'free'),
  ('5eed0000-0000-4000-8000-000000000002', 'Second Host', 'pro');

insert into public.tenant_member (tenant_id, user_id, role) values
  ('5eed0000-0000-4000-8000-000000000001', '5eed0000-0000-4000-8000-0000000000a1', 'owner'),
  ('5eed0000-0000-4000-8000-000000000002', '5eed0000-0000-4000-8000-0000000000b1', 'owner');

insert into public.property (id, tenant_id, name, address, timezone) values
  ('5eed0000-0000-4000-8000-000000000011', '5eed0000-0000-4000-8000-000000000001',
    'Demo House', 'Rua do Mar 1, Lisbon', 'Europe/Lisbon'),
  ('5eed0000-0000-4000-8000-000000000012', '5eed0000-0000-4000-8000-000000000002',
    'Second House', 'Calle Mayor 2, Madrid', 'Europe/Madrid');

insert into public.property_unit (
  id, tenant_id, property_id, type, name, description, max_guests, nightly_price_cents, currency,
  check_in_time, check_out_time, amenities, house_rules, chat_enabled
) values
  ('5eed0000-0000-4000-8000-000000000021', '5eed0000-0000-4000-8000-000000000001',
    '5eed0000-0000-4000-8000-000000000011', 'apartment', 'Sea View Apartment',
    'A bright apartment on the top floor with a view of the sea.', 4, 12000, 'EUR',
    '15:00', '11:00', array['Wi-Fi', 'Kitchen', 'Sea view'], 'No smoking. Quiet after 22:00.',
    true),
  ('5eed0000-0000-4000-8000-000000000022', '5eed0000-0000-4000-8000-000000000001',
    '5eed0000-0000-4000-8000-000000000011', 'apartment', 'Garden Apartment',
    'A ground floor apartment opening onto the garden.', 2, 9000, 'EUR',
    '15:00', '11:00', array['Wi-Fi', 'Garden'], 'No parties.', false),
  ('5eed0000-0000-4000-8000-000000000023', '5eed0000-0000-4000-8000-000000000002',
    '5eed0000-0000-4000-8000-000000000012', 'apartment', 'Loft',
    'An open loft under the roof.', 3, 15000, 'EUR',
    '16:00', '10:00', array['Wi-Fi', 'Air conditioning'], 'No pets.', true),
  ('5eed0000-0000-4000-8000-000000000024', '5eed0000-0000-4000-8000-000000000002',
    '5eed0000-0000-4000-8000-000000000012', 'room', 'Garden Room', null, 2, 7000, 'EUR',
    null, null, '{}', null, false);

insert into public.kb_document (tenant_id, property_id, property_unit_id, title, body) values
  ('5eed0000-0000-4000-8000-000000000001', '5eed0000-0000-4000-8000-000000000011', null,
    'Parking', 'Free street parking in front of the house.'),
  ('5eed0000-0000-4000-8000-000000000002', '5eed0000-0000-4000-8000-000000000012', null,
    'Parking', 'Public garage two streets away.');

insert into public.guest (id, user_id, name) values
  ('5eed0000-0000-4000-8000-000000000031', '5eed0000-0000-4000-8000-0000000000c1', 'Booked Guest');

-- One confirmed 3-night stay on the Sea View Apartment, 10 days after the reset day in Lisbon.
insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  confirmed_at, nightly, total_cents, currency, client_request_id
)
select
  '5eed0000-0000-4000-8000-000000000041', '5eed0000-0000-4000-8000-000000000001',
  '5eed0000-0000-4000-8000-000000000021', '5eed0000-0000-4000-8000-000000000031',
  s.start_date, s.start_date + 3, 2, 'confirmed', now(),
  (
    select jsonb_agg(
      jsonb_build_object('date', d::date, 'price_cents', 12000, 'period', null) order by d
    )
    from generate_series(s.start_date, s.start_date + 2, interval '1 day') as d
  ),
  36000, 'EUR', '5eed0000-0000-4000-8000-000000000051'
from (select (now() at time zone 'Europe/Lisbon')::date + 10 as start_date) as s;
