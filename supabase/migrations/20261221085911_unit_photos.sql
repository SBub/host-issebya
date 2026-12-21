-- Listing photos of a unit (issue #256, docs/design/multi-tenant.md D2: the unit_image table of
-- the design, built as unit_photo).
--
-- 1. The public Storage bucket unit-photos: 5 MB per file, JPEG, PNG and WebP only. Objects live
--    at <tenant_id>/<unit_id>/<uuid>.<ext>. Public, so /storage/v1/object/public/unit-photos/...
--    serves a file to anyone who knows its URL; nobody but a member lists a folder.
-- 2. private.unit_photo_path_unit: the unit of an object path when the caller is a member of the
--    tenant in the first segment and the second segment is a unit of that tenant, otherwise null.
--    private.unit_photo_path_orphan: true when the caller is a member of the tenant in the first
--    segment and the second segment is no longer a unit of that tenant (a deleted unit's folder).
-- 3. Storage policies on storage.objects: members insert, list, update and delete objects in their
--    own units' folders only. Members may also list and delete (never insert or update) objects of
--    their own tenant whose unit is gone, so the cleanup after a unit delete works. No anon policy.
-- 4. public.unit_photo: one row per photo, storage_path UNIQUE, UNIQUE (property_unit_id,
--    position) deferrable so one statement can swap two positions, a CHECK tying the path to the
--    row's tenant and unit, and a BEFORE INSERT trigger that locks the unit, enforces at most 20
--    photos, refuses a row whose object is not in the bucket and assigns the next position.
-- 5. RLS and privileges: members (owners and staff) read, add, edit and delete their tenant's rows.
-- 6. public.move_unit_photo: swaps a photo with its neighbour (security invoker, RLS decides).
-- 7. public.get_public_unit_photos: the photos of a publicly visible unit for anyone, with the same
--    joins as get_public_unit. An RPC, not an anon policy: no policy in public is open to anon.

-- 1. Bucket ------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'unit-photos',
  'unit-photos',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 2. Path helper -------------------------------------------------------------------------------

-- Compares the segments as text, never casts them to uuid: a non-uuid segment is a refusal (null),
-- not an error.
create function private.unit_photo_path_unit(p_name text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select pu.id
  from public.property_unit pu
  where p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
    and pu.tenant_id::text = pg_catalog.split_part(p_name, '/', 1)
    and pu.id::text = pg_catalog.split_part(p_name, '/', 2)
    and pu.tenant_id in (select private.member_tenant_ids());
$$;

comment on function private.unit_photo_path_unit(text) is
  'The unit id of a unit-photos object path <tenant_id>/<unit_id>/<uuid>.<jpg|png|webp> when the caller is a member of that tenant and the unit belongs to it; null otherwise (also for a malformed path). Used by the storage policies of the unit-photos bucket (issue #256).';

revoke all on function private.unit_photo_path_unit(text) from public, anon, authenticated;
grant execute on function private.unit_photo_path_unit(text) to authenticated;

-- Same text comparison as unit_photo_path_unit: a non-uuid segment is false, never an error.
create function private.unit_photo_path_orphan(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
    and pg_catalog.split_part(p_name, '/', 1) in (
      select t::text from private.member_tenant_ids() t
    )
    and not exists (
      select 1 from public.property_unit pu
      where pu.tenant_id::text = pg_catalog.split_part(p_name, '/', 1)
        and pu.id::text = pg_catalog.split_part(p_name, '/', 2)
    );
$$;

comment on function private.unit_photo_path_orphan(text) is
  'True when a well-formed unit-photos object path <tenant_id>/<unit_id>/<uuid>.<jpg|png|webp> is in a tenant the caller is a member of and its unit no longer exists in that tenant (a deleted unit''s leftover object). Used only by the select and delete policies of unit-photos, so the cleanup after a unit delete can remove the objects (issue #256).';

revoke all on function private.unit_photo_path_orphan(text) from public, anon, authenticated;
grant execute on function private.unit_photo_path_orphan(text) to authenticated;

-- 3. Storage policies --------------------------------------------------------------------------

-- The select policy is what the Storage API needs for remove and list; it limits listing to the
-- member's own unit folders. Reading a file goes through the public URL and needs no policy.
-- Select and delete also cover the folder of a deleted unit of the member's tenant, so remove
-- (DELETE ... RETURNING) works in the cleanup after the unit delete. Insert and update do not:
-- nobody uploads into a deleted unit's folder.
create policy unit_photos_insert_member on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'unit-photos' and private.unit_photo_path_unit(name) is not null
  );

create policy unit_photos_select_member on storage.objects
  for select to authenticated
  using (
    bucket_id = 'unit-photos'
    and (
      private.unit_photo_path_unit(name) is not null
      or private.unit_photo_path_orphan(name)
    )
  );

create policy unit_photos_update_member on storage.objects
  for update to authenticated
  using (
    bucket_id = 'unit-photos' and private.unit_photo_path_unit(name) is not null
  )
  with check (
    bucket_id = 'unit-photos' and private.unit_photo_path_unit(name) is not null
  );

create policy unit_photos_delete_member on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'unit-photos'
    and (
      private.unit_photo_path_unit(name) is not null
      or private.unit_photo_path_orphan(name)
    )
  );

-- 4. unit_photo --------------------------------------------------------------------------------

create table public.unit_photo (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  property_unit_id uuid not null,
  storage_path text not null,
  -- 0 is the cover. Assigned by unit_photo_before_insert; gaps after deletions are fine.
  position integer not null,
  alt_text text,
  created_at timestamptz not null default now(),
  constraint unit_photo_unit_fkey foreign key (tenant_id, property_unit_id)
    references public.property_unit (tenant_id, id) on delete cascade,
  -- The web app matches both constraint names.
  constraint unit_photo_storage_path_key unique (storage_path),
  -- Deferrable and checked at the end of each statement, so one UPDATE can swap two positions.
  constraint unit_photo_position_key unique (property_unit_id, position)
    deferrable initially immediate,
  constraint unit_photo_position_check check (position >= 0),
  constraint unit_photo_alt_text_check check (alt_text is null or char_length(alt_text) <= 200),
  constraint unit_photo_path_check check (
    storage_path ~ (
      '^' || tenant_id::text || '/' || property_unit_id::text
      || '/[0-9a-f-]{36}\.(jpg|png|webp)$'
    )
  )
);

create index unit_photo_tenant_id_idx on public.unit_photo (tenant_id);

create trigger unit_photo_tenant_id_immutable
  before update of tenant_id on public.unit_photo
  for each row execute function private.prevent_tenant_id_change();

comment on table public.unit_photo is
  'A listing photo of a unit: storage_path is the object <tenant_id>/<unit_id>/<uuid>.<ext> in the public unit-photos bucket, position 0 is the cover. At most 20 per unit (unit_photo_before_insert). Members read, add, reorder (move_unit_photo), edit alt_text and delete; anyone reads the photos of a public unit through get_public_unit_photos (issue #256, D2).';

-- Locks the unit row so two concurrent inserts of one unit see each other's count and position.
create function private.unit_photo_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_max integer;
begin
  perform 1 from public.property_unit where id = new.property_unit_id for update;

  select count(*)::integer, max(ph.position)
    into v_count, v_max
    from public.unit_photo ph
    where ph.property_unit_id = new.property_unit_id;

  if v_count >= 20 then
    raise exception 'a unit has at most 20 photos (unit_photo_limit)'
      using errcode = '23514';
  end if;

  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'unit-photos' and o.name = new.storage_path
  ) then
    raise exception 'the photo is not in the unit-photos bucket (unit_photo_object_missing)'
      using errcode = '23514';
  end if;

  new.position := coalesce(v_max + 1, 0);
  return new;
end;
$$;

revoke all on function private.unit_photo_before_insert() from public, anon, authenticated;

create trigger unit_photo_before_insert
  before insert on public.unit_photo
  for each row execute function private.unit_photo_before_insert();

-- 5. RLS and privileges ------------------------------------------------------------------------

alter table public.unit_photo enable row level security;

create policy unit_photo_select_member on public.unit_photo
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

create policy unit_photo_insert_member on public.unit_photo
  for insert to authenticated
  with check (tenant_id in (select private.member_tenant_ids()));

create policy unit_photo_update_member on public.unit_photo
  for update to authenticated
  using (tenant_id in (select private.member_tenant_ids()))
  with check (tenant_id in (select private.member_tenant_ids()));

create policy unit_photo_delete_member on public.unit_photo
  for delete to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

-- position is assigned by the trigger on insert and changes only through updates (move_unit_photo).
-- A photo never moves to another unit or path: delete and upload again.
revoke all on table public.unit_photo from anon, authenticated;
grant select, delete on table public.unit_photo to authenticated;
grant insert (tenant_id, property_unit_id, storage_path, alt_text)
  on public.unit_photo to authenticated;
grant update (alt_text, position) on public.unit_photo to authenticated;

-- 6. move_unit_photo ---------------------------------------------------------------------------

create function public.move_unit_photo(photo_id uuid, direction text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_photo record;
  v_other record;
begin
  if move_unit_photo.direction is null or move_unit_photo.direction not in ('up', 'down') then
    raise exception 'direction must be up or down' using errcode = '22023';
  end if;

  select ph.id, ph.property_unit_id, ph.position
    into v_photo
    from public.unit_photo ph
    where ph.id = move_unit_photo.photo_id
    for update;

  if not found then
    raise exception 'photo not found' using errcode = 'P0002';
  end if;

  if move_unit_photo.direction = 'up' then
    select ph.id, ph.position
      into v_other
      from public.unit_photo ph
      where ph.property_unit_id = v_photo.property_unit_id and ph.position < v_photo.position
      order by ph.position desc
      limit 1
      for update;
  else
    select ph.id, ph.position
      into v_other
      from public.unit_photo ph
      where ph.property_unit_id = v_photo.property_unit_id and ph.position > v_photo.position
      order by ph.position
      limit 1
      for update;
  end if;

  if not found then
    return false;
  end if;

  update public.unit_photo ph
    set position = case ph.id when v_photo.id then v_other.position else v_photo.position end
    where ph.id in (v_photo.id, v_other.id);

  return true;
end;
$$;

comment on function public.move_unit_photo(uuid, text) is
  'Swaps a photo with its neighbour of the same unit: up (the previous position) or down (the next). Returns false when there is no neighbour (the cover moved up, the last photo moved down). 22023 for a direction other than up or down, P0002 when the caller cannot see the photo. Security invoker: RLS decides (issue #256).';

revoke all on function public.move_unit_photo(uuid, text) from public, anon, authenticated;
grant execute on function public.move_unit_photo(uuid, text) to authenticated;

-- 7. get_public_unit_photos --------------------------------------------------------------------

create function public.get_public_unit_photos(unit_id uuid)
returns table (
  id uuid,
  storage_path text,
  "position" integer,
  alt_text text
)
language sql
stable
security definer
set search_path = ''
as $$
  select ph.id, ph.storage_path, ph.position, ph.alt_text
  from public.unit_photo ph
  join public.property_unit pu on pu.tenant_id = ph.tenant_id and pu.id = ph.property_unit_id
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  join public.tenant t on t.id = pu.tenant_id
  where pu.id = get_public_unit_photos.unit_id
  order by ph.position;
$$;

comment on function public.get_public_unit_photos(uuid) is
  'The photos of a unit page in position order (id, storage_path, position, alt_text), never tenant_id. A photo is public exactly when its unit''s page is: the joins and filter must stay in step with get_public_unit. Anyone may call it (issue #256).';

revoke all on function public.get_public_unit_photos(uuid) from public;
grant execute on function public.get_public_unit_photos(uuid) to anon, authenticated;
