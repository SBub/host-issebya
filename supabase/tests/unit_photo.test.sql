-- public.unit_photo and the unit-photos bucket (issue #256, D2): schema, bucket settings, storage
-- policies, table RLS and tenant isolation, the path CHECK, the object existence check, the
-- 20-photo limit, reordering through move_unit_photo and the public read through
-- get_public_unit_photos.
--
-- Paths: tenant A 00000000-0000-0000-0000-00000000000a, unit A 00000000-0000-0000-0002-00000000000a,
-- tenant B ...00000000000b, unit B ...0002-00000000000b; file names 00000000-0000-0000-00f0-...
begin;
select plan(64);
select tests.seed_two_tenants();

-- Schema -------------------------------------------------------------------------------------
select has_table('public', 'unit_photo', 'table unit_photo exists');
select col_not_null('public', 'unit_photo', 'tenant_id', 'tenant_id is required');
select col_not_null('public', 'unit_photo', 'property_unit_id', 'property_unit_id is required');
select col_not_null('public', 'unit_photo', 'storage_path', 'storage_path is required');
select col_not_null('public', 'unit_photo', 'position', 'position is required');
select results_eq(
  $$select conname::text collate "default" from pg_catalog.pg_constraint
    where conrelid = 'public.unit_photo'::regclass and contype = 'u' order by conname$$,
  array['unit_photo_position_key', 'unit_photo_storage_path_key'],
  'the UNIQUE constraint names the web app matches exist'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class where oid = 'public.unit_photo'::regclass),
  'RLS is enabled on unit_photo'
);

-- Bucket -------------------------------------------------------------------------------------
select results_eq(
  $$select public, file_size_limit, allowed_mime_types from storage.buckets
    where id = 'unit-photos'$$,
  $$values (true, 5242880::bigint, array['image/jpeg', 'image/png', 'image/webp'])$$,
  'the unit-photos bucket is public, 5 MB, JPEG, PNG and WebP only'
);

-- Storage policies ---------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$insert into storage.objects (bucket_id, name) values
    ('unit-photos', '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000001.jpg'),
    ('unit-photos', '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000002.png'),
    ('unit-photos', '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000003.webp'),
    ('unit-photos', '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000009.jpg')$$,
  'owner A uploads into the folder of unit A'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000b/00000000-0000-0000-00f0-0000000000f1.jpg')$$,
  '42501', null,
  'owner A cannot upload into a folder naming a unit of another tenant'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos', 'not-a-uuid/x/y.jpg')$$,
  '42501', null,
  'a path with a non-uuid segment is refused, not a cast error'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-0000000000f2.gif')$$,
  '42501', null,
  'a path with another extension is refused'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000004.jpg')$$,
  'staff A uploads into the folder of unit A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-0000000000f3.jpg')$$,
  '42501', null,
  'owner B cannot upload into a folder of tenant A'
);
select is_empty(
  $$select name from storage.objects
    where bucket_id = 'unit-photos' and name like '00000000-0000-0000-0000-00000000000a/%'$$,
  'owner B lists no object of tenant A'
);
select is_empty(
  $$update storage.objects set metadata = '{}'::jsonb
    where bucket_id = 'unit-photos' and name like '00000000-0000-0000-0000-00000000000a/%'
    returning id$$,
  'an update by owner B affects no object of tenant A'
);
set local storage.allow_delete_query = 'true';
select is_empty(
  $$delete from storage.objects
    where bucket_id = 'unit-photos' and name like '00000000-0000-0000-0000-00000000000a/%'
    returning id$$,
  'a delete by owner B removes no object of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-0000000000f4.jpg')$$,
  '42501', null,
  'a stranger cannot upload'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-0000000000f5.jpg')$$,
  '42501', null,
  'anon cannot upload'
);
select is_empty(
  $$select name from storage.objects where bucket_id = 'unit-photos'$$,
  'anon lists nothing'
);

select tests.clear_authentication();
select is(
  (select count(*)::integer from storage.objects
    where bucket_id = 'unit-photos' and name like '00000000-0000-0000-0000-00000000000a/%'),
  5,
  'every object of tenant A is still there'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$delete from storage.objects
    where bucket_id = 'unit-photos'
      and name = '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000009.jpg'
    returning name$$,
  array['00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000009.jpg'],
  'owner A deletes its own object'
);
set local storage.allow_delete_query = 'false';

-- Table, as owner A --------------------------------------------------------------------------
select lives_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path, alt_text)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000001.jpg',
      'Living room')$$,
  'owner A adds a first photo'
);
select lives_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000002.png')$$,
  'owner A adds a second photo'
);
select lives_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000003.webp')$$,
  'owner A adds a third photo'
);
select results_eq(
  $$select position from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' order by storage_path$$,
  array[0, 1, 2],
  'the trigger assigns positions 0, 1, 2 in insert order'
);
select throws_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path, position)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000004.jpg',
      7)$$,
  '42501', null,
  'a client-supplied position is refused (no column privilege)'
);
select throws_like(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-0000000000aa.jpg')$$,
  '%unit_photo_object_missing%',
  'a row whose object is not in the bucket is refused'
);
select throws_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000001.jpg')$$,
  '23505', null,
  'a duplicate storage_path is refused'
);
select throws_like(
  $$update public.unit_photo set position = 0
    where storage_path like '%00000000-0000-0000-00f0-000000000002.png'$$,
  '%unit_photo_position_key%',
  'a position already taken in the unit is refused'
);

-- A path naming another unit: the object exists (put there by the database owner), the CHECK
-- still refuses the row.
select tests.clear_authentication();
insert into storage.objects (bucket_id, name) values ('unit-photos',
  '00000000-0000-0000-0000-00000000000b/00000000-0000-0000-0002-00000000000b/00000000-0000-0000-00f0-0000000000b1.jpg');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000b/00000000-0000-0000-0002-00000000000b/00000000-0000-0000-00f0-0000000000b1.jpg')$$,
  '23514', null,
  'a path of another tenant and unit is refused'
);
select throws_like(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000b/00000000-0000-0000-0002-00000000000b/00000000-0000-0000-00f0-0000000000b1.jpg')$$,
  '%unit_photo_path_check%',
  'the error names unit_photo_path_check'
);

-- Reorder ------------------------------------------------------------------------------------
select set_config(
  'tests.photo1',
  (select id::text from public.unit_photo where storage_path like '%-000000000001.jpg'),
  true
);
select set_config(
  'tests.photo2',
  (select id::text from public.unit_photo where storage_path like '%-000000000002.png'),
  true
);
select is(
  public.move_unit_photo(current_setting('tests.photo2')::uuid, 'up'),
  true,
  'moving the second photo up succeeds'
);
select results_eq(
  $$select right(storage_path, 8) from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' order by position$$,
  array['0002.png', '0001.jpg', '003.webp'],
  'the second photo is now the cover and the old cover second'
);
select results_eq(
  $$select position from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' order by position$$,
  array[0, 1, 2],
  'positions stay 0, 1, 2 after the swap'
);
select is(
  public.move_unit_photo(current_setting('tests.photo2')::uuid, 'up'),
  false,
  'moving the cover up does nothing'
);
select is(
  public.move_unit_photo(current_setting('tests.photo1')::uuid, 'down'),
  true,
  'moving the second photo down succeeds'
);
select results_eq(
  $$select right(storage_path, 8) from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' order by position$$,
  array['0002.png', '003.webp', '0001.jpg'],
  'the photo moved down is last'
);
select throws_ok(
  $$select public.move_unit_photo(current_setting('tests.photo1')::uuid, 'left')$$,
  '22023', null,
  'a direction other than up or down is refused'
);

-- Isolation ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.move_unit_photo(current_setting('tests.photo1')::uuid, 'up')$$,
  'P0002', null,
  'owner B cannot move a photo of tenant A (not found)'
);
select is_empty(
  $$select id from public.unit_photo where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'owner B sees no photo of tenant A'
);
select is_empty(
  $$update public.unit_photo set alt_text = 'Hacked'
    where tenant_id = '00000000-0000-0000-0000-00000000000a' returning id$$,
  'an update by owner B affects no photo of tenant A'
);
select is_empty(
  $$delete from public.unit_photo
    where tenant_id = '00000000-0000-0000-0000-00000000000a' returning id$$,
  'a delete by owner B affects no photo of tenant A'
);
select throws_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/00000000-0000-0000-00f0-000000000004.jpg')$$,
  '42501', null,
  'owner B cannot add a photo to tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select right(storage_path, 8) from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' order by position$$,
  array['0002.png', '003.webp', '0001.jpg'],
  'staff A sees the photos of unit A, unchanged by owner B'
);
select results_eq(
  $$update public.unit_photo set alt_text = 'Bedroom'
    where storage_path like '%-000000000002.png' returning alt_text$$,
  array['Bedroom'],
  'staff A edits alt text'
);
select throws_ok(
  $$update public.unit_photo set alt_text = repeat('a', 201)
    where storage_path like '%-000000000002.png'$$,
  '23514', null,
  'alt text over 200 characters is refused'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.unit_photo$$, 'a stranger sees no photo');

-- Public read --------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.unit_photo$$,
  '42501', null,
  'anon has no privilege on unit_photo'
);
select results_eq(
  $$select right(storage_path, 8), position, alt_text
    from public.get_public_unit_photos('00000000-0000-0000-0002-00000000000a')$$,
  $$values ('0002.png', 0, 'Bedroom'::text), ('003.webp', 1, null), ('0001.jpg', 2, 'Living room')$$,
  'anon reads the photos of unit A in position order'
);
select is_empty(
  $$select id from public.get_public_unit_photos('00000000-0000-0000-0002-0000000000ff')$$,
  'an unknown unit has no photos'
);
select is(
  (select count(*)::integer
    from pg_catalog.pg_proc p, unnest(p.proargnames) as a (name)
    where p.proname = 'get_public_unit_photos' and a.name = 'tenant_id'),
  0,
  'get_public_unit_photos never returns tenant_id'
);

-- Limit and cascade, on a new unit A3 --------------------------------------------------------
select tests.clear_authentication();
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A3', 2, 100, 'EUR');
do $$
declare
  v_path text;
begin
  for i in 1..20 loop
    v_path := '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/'
      || '00000000-0000-0000-00f3-' || lpad(i::text, 12, '0') || '.jpg';
    insert into storage.objects (bucket_id, name) values ('unit-photos', v_path);
    insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
      values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000a3',
        v_path);
  end loop;
end;
$$;
select results_eq(
  $$select min(position), max(position), count(*)::integer from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-0000000000a3'$$,
  $$values (0, 19, 20)$$,
  'unit A3 has 20 photos at positions 0 to 19'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
insert into storage.objects (bucket_id, name) values ('unit-photos',
  '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/00000000-0000-0000-00f3-000000000021.jpg');
select throws_ok(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000a3',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/00000000-0000-0000-00f3-000000000021.jpg')$$,
  '23514', null,
  'the 21st photo of a unit is refused'
);
select throws_like(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000a3',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/00000000-0000-0000-00f3-000000000021.jpg')$$,
  '%unit_photo_limit%',
  'the error names unit_photo_limit'
);
select lives_ok(
  $$delete from public.unit_photo where storage_path like '%-00f3-000000000005.jpg'$$,
  'owner A deletes one photo of unit A3'
);
select results_eq(
  $$insert into public.unit_photo (tenant_id, property_unit_id, storage_path)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000a3',
      '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/00000000-0000-0000-00f3-000000000021.jpg')
    returning position$$,
  array[20],
  'after a delete a new photo fits again, after the last position'
);

-- As postgres --------------------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$update public.unit_photo set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where storage_path like '%-000000000001.jpg'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id cannot change, even for the database owner (immutability trigger)'
);
delete from public.property_unit where id = '00000000-0000-0000-0002-0000000000a3';
select is_empty(
  $$select id from public.unit_photo
    where property_unit_id = '00000000-0000-0000-0002-0000000000a3'$$,
  'deleting a unit deletes its photo rows'
);
select tests.authenticate_as_anon();
select is_empty(
  $$select id from public.get_public_unit_photos('00000000-0000-0000-0002-0000000000a3')$$,
  'a deleted unit has no public photos'
);

-- The objects of the deleted unit A3: 20 from the loop and the 21st (photo 5's row is gone, its
-- object stays). The cleanup after a unit delete removes them (issue #256).
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('unit-photos',
    '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/00000000-0000-0000-00f3-000000000099.jpg')$$,
  '42501', null,
  'owner A cannot upload into the folder of a deleted unit'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
set local storage.allow_delete_query = 'true';
select is_empty(
  $$delete from storage.objects
    where bucket_id = 'unit-photos'
      and name like '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/%'
    returning id$$,
  'owner B removes no object of a deleted unit of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$with d as (
      delete from storage.objects
        where bucket_id = 'unit-photos'
          and name like '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/%'
        returning 1
    )
    select count(*)::integer from d$$,
  array[21],
  'owner A removes the objects of its deleted unit'
);
set local storage.allow_delete_query = 'false';

select tests.clear_authentication();
select is(
  (select count(*)::integer from storage.objects
    where bucket_id = 'unit-photos'
      and name like '00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/%'),
  0,
  'nothing is left in the deleted unit''s folder'
);

select * from finish();
rollback;
