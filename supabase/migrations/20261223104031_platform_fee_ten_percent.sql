-- The platform fee is 10 percent of the price the guest sees (issue #263, D5).
--
-- 1. private.platform_fee_bps() returns 1000 instead of 0. create_booking_hold already snapshots
--    (total_cents * platform_fee_bps()) / 10000 into booking.platform_fee_cents and the transfer is
--    already total_cents - platform_fee_cents, so neither changes. Existing bookings keep their
--    snapshot: nothing here updates public.booking.
-- 2. public.platform_fee_bps(): the read-only rate for signed-in users, so the dashboard shows the
--    payout without its own copy of the rate.

create or replace function private.platform_fee_bps()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 1000;
$$;

comment on function private.platform_fee_bps() is
  'The platform fee in basis points: 1000, 10 percent of the price the guest sees, taken from the host''s side. create_booking_hold snapshots it into booking.platform_fee_cents (integer division, truncated); existing bookings keep their snapshot (issue #263).';

revoke all on function private.platform_fee_bps() from public, anon, authenticated;

-- Security definer: authenticated may not execute the private function.
create function public.platform_fee_bps()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select private.platform_fee_bps();
$$;

comment on function public.platform_fee_bps() is
  'The current platform fee in basis points, read-only, for signed-in users: the dashboard''s payout preview (issue #263). A booking''s own fee is booking.platform_fee_cents.';

revoke all on function public.platform_fee_bps() from public, anon, authenticated, service_role;
grant execute on function public.platform_fee_bps() to authenticated;
