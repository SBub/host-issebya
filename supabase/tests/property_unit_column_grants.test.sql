-- property_unit column-level UPDATE grants (issue #197, folded-in #212): a member can no longer
-- write ical_export_last_fetched_at (the echo rule's evidence) or ical_export_token (only
-- rotate_ical_export_token writes it); the unit form's update and the chat toggle still work.
begin;
select plan(8);
select tests.seed_two_tenants();

select is(
  pg_catalog.has_column_privilege('authenticated', 'public.property_unit',
    'ical_export_last_fetched_at', 'UPDATE'),
  false,
  'authenticated cannot update ical_export_last_fetched_at'
);
select is(
  pg_catalog.has_column_privilege('authenticated', 'public.property_unit',
    'ical_export_token', 'UPDATE'),
  false,
  'authenticated cannot update ical_export_token'
);
select is(
  pg_catalog.has_table_privilege('authenticated', 'public.property_unit', 'UPDATE'),
  false,
  'authenticated has no table-wide UPDATE on property_unit'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.property_unit set ical_export_last_fetched_at = now() + interval '1 day'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', null, 'an owner cannot forge the export fetch stamp'
);
select throws_ok(
  $$update public.property_unit set ical_export_token = 'forged'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', null, 'an owner cannot set the export token'
);

-- The unit form's update (every column of unitPatch, with updateWithVersion's updated_at filter).
with updated as (
  update public.property_unit
    set name = 'Unit A edited',
      type = 'apartment',
      description = 'Bright and quiet',
      max_guests = 3,
      nightly_price_cents = 12000,
      currency = 'EUR',
      check_in_time = '15:00',
      check_out_time = '11:00',
      amenities = array['wifi'],
      house_rules = 'No parties',
      chat_enabled = true
    where id = '00000000-0000-0000-0002-00000000000a'
      and updated_at = (select pu.updated_at from public.property_unit pu
        where pu.id = '00000000-0000-0000-0002-00000000000a')
    returning id
)
select is(
  (select count(*)::integer from updated),
  1,
  'an owner''s unit form update with the updated_at filter returns the row'
);
select lives_ok(
  $$update public.property_unit set chat_enabled = false
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  'the chat toggle still works'
);
select tests.clear_authentication();
select is(
  (select name || ' ' || max_guests from public.property_unit
    where id = '00000000-0000-0000-0002-00000000000a'),
  'Unit A edited 3',
  'the unit form update was stored'
);

select * from finish();
rollback;
