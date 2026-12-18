-- property_unit: column-level UPDATE grants for members (issue #197, folded-in #212, from #210).
--
-- The core schema left property_unit with a table-wide UPDATE for authenticated, so a member could
-- write ical_export_last_fetched_at (forging the echo rule's evidence, private.blocked_date_is_echo)
-- and ical_export_token (only public.rotate_ical_export_token should write it). From now on a
-- member may update only the columns the unit form and the chat toggle write.
--
-- Not granted: id, ical_export_token (rotate_ical_export_token), ical_export_last_fetched_at
-- (public.ical_export), created_at, updated_at (the moddatetime trigger sets it and needs no column
-- privilege). Security definer functions keep writing those columns as their owner.
--
-- tenant_id and property_id stay granted on purpose: property_unit_tenant_id_immutable and the
-- composite foreign key to property refuse a move with their own errors (42501 'tenant_id is
-- immutable', asserted in tenant_invariants.test.sql); without the grant a member would get a bare
-- permission error instead.
--
-- The policy property_unit_update_member still decides which rows a member may update.

revoke update on table public.property_unit from authenticated;

grant update (
  name,
  type,
  description,
  max_guests,
  nightly_price_cents,
  currency,
  check_in_time,
  check_out_time,
  amenities,
  house_rules,
  chat_enabled,
  cancellation_policy_type,
  cancellation_policy_text,
  tenant_id,
  property_id
) on table public.property_unit to authenticated;
