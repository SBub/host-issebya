# Patch: let the photo cleanup remove the objects of a deleted unit

## Metadata

adw_id: `3ad53ef0`
review_change_request: `Issue #1: The cleanup in deleteUnitAction (spec step 4; edge case 'Unit deleted: rows cascade, objects removed best-effort') never removes any object. The unit_photos_delete_member policy on storage.objects requires private.unit_photo_path_unit(name) is not null, which is null once the public.property_unit row is gone, so every delete after the unit delete is filtered out silently (0 rows) and every deleted unit leaves its photos as publicly reachable orphans. Resolution option (a), preferred: let the delete policy also allow a member of the tenant in the first path segment to delete an object when no property_unit with that id exists in that tenant, through a second private helper that compares the segments as text. Add a pgTAP case (owner deletes the object of a deleted unit, owner B still cannot) and extend the integration test to delete the unit and assert the folder is empty. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-256-adw-3ad53ef0-sdlc_planner-listing-photos-upload-grid.md`
**Issue:** `deleteUnitAction` (`apps/web/src/app/dashboard/units/actions.ts`) reads the unit's
`storage_path`s, deletes the unit, then calls `removeUnitPhotoObjects`. By then
`private.unit_photo_path_unit(name)` returns null (no `property_unit` row), so the storage delete
policy filters every object out with no error. The Storage API `remove` runs
`DELETE ... RETURNING`, so the select policy (same helper) also hides the rows. Every deleted unit
leaves its photos as public orphans. The unit test cannot catch this: the fake `storage.remove`
always succeeds.
**Solution:** Option (a). The migration `supabase/migrations/20261221085911_unit_photos.sql` is not
on `develop` yet (only on this branch), so edit it in place; no new migration. Add
`private.unit_photo_path_orphan(p_name text) returns boolean`: true when the path is well formed,
the caller is a member of the tenant in segment 1, and no `public.property_unit` with that id
exists in that tenant (segments compared as text, never cast). Widen only the **select** and
**delete** storage policies to `unit_photo_path_unit(name) is not null or
unit_photo_path_orphan(name)`. Insert and update stay unchanged, so nobody can upload into a
deleted unit's folder. `deleteUnitAction` keeps its order (delete first, cleanup after), so the
booking FK refusal never removes the photos of a unit that still exists. No app code change.

## Files to Modify

- `supabase/migrations/20261221085911_unit_photos.sql` - new helper, widened select and delete
  policies, header comment.
- `supabase/tests/unit_photo.test.sql` - pgTAP cases for the deleted unit's objects; `plan(60)`
  becomes `plan(64)`.
- `apps/web/tests/integration/unit-photos.integration.test.ts` - delete the unit, run the cleanup,
  assert the folder is empty.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the orphan helper to the migration

- In section 2 (`Path helper`), after `private.unit_photo_path_unit` and its comment and grants, add:
  ```sql
  create function private.unit_photo_path_orphan(p_name text)
  returns boolean
  language sql
  stable
  security definer
  set search_path = ''
  as $$
    select p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
      and exists (
        select 1 from private.member_tenant_ids() m (tenant_id)
        where m.tenant_id::text = pg_catalog.split_part(p_name, '/', 1)
      )
      and not exists (
        select 1 from public.property_unit pu
        where pu.tenant_id::text = pg_catalog.split_part(p_name, '/', 1)
          and pu.id::text = pg_catalog.split_part(p_name, '/', 2)
      );
  $$;
  ```
  Check the column name `private.member_tenant_ids()` returns (read its definition in
  `supabase/migrations/`); if it returns `setof uuid`, write
  `pg_catalog.split_part(p_name, '/', 1) in (select t::text from private.member_tenant_ids() t)`
  instead.
- `comment on function`: the path's unit no longer exists in the caller's tenant (a deleted
  unit's leftover object); used only by the select and delete policies of unit-photos, so the
  cleanup after a unit delete can remove the objects (issue #256).
- `revoke all ... from public, anon, authenticated; grant execute ... to authenticated;` like the
  first helper.
- Header comment item 2 and 3: mention the helper and that members may also list and delete
  objects of their own tenant whose unit is gone (never insert or update).

### Step 2: Widen the select and delete storage policies

- `unit_photos_select_member` and `unit_photos_delete_member` `using` become
  `bucket_id = 'unit-photos' and (private.unit_photo_path_unit(name) is not null or private.unit_photo_path_orphan(name))`.
- Leave `unit_photos_insert_member` and `unit_photos_update_member` unchanged.
- Update the comment above the policies: select and delete also cover a deleted unit's folder so
  `remove` (which is `DELETE ... RETURNING`) works after the unit delete.

### Step 3: pgTAP cases in `supabase/tests/unit_photo.test.sql`

- `select plan(60);` becomes `select plan(64);`.
- At the end, after `'a deleted unit has no public photos'` (unit A3 is deleted there; its folder
  still holds 21 objects: 20 from the loop and `...-00f3-000000000021.jpg`; the deleted row of
  photo 5 left its object), add:
  1. `tests.authenticate_as('00000000-0000-0000-0000-0000000000a1')`, then `throws_ok` inserting
     `.../00000000-0000-0000-0002-0000000000a3/00000000-0000-0000-00f3-000000000099.jpg` into
     `storage.objects` with `'42501'`: 'owner A cannot upload into the folder of a deleted unit'.
  2. `tests.authenticate_as('00000000-0000-0000-0000-0000000000b1')` (owner B, as used earlier in
     the file), `set local storage.allow_delete_query = 'true';`, `is_empty` on
     `delete from storage.objects where bucket_id = 'unit-photos' and name like
'00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-0000000000a3/%' returning id`:
     'owner B removes no object of a deleted unit of tenant A'.
  3. `tests.authenticate_as('00000000-0000-0000-0000-0000000000a1')`, `results_eq` on
     `with d as (delete ... same where ... returning 1) select count(*)::integer from d` against
     `array[21]`: 'owner A removes the objects of its deleted unit'.
  4. `set local storage.allow_delete_query = 'false';`, `tests.clear_authentication()`, `is`
     count of objects under that folder = 0: 'nothing is left in the deleted unit''s folder'.
- Use the exact owner B user id from `tests.seed_two_tenants()` as the earlier owner B section of
  the file does.

### Step 4: Integration test

- In `apps/web/tests/integration/unit-photos.integration.test.ts`, import `deleteUnit` from
  `@/lib/host-content` and `removeUnitPhotoObjects`, `unitPhotoPaths` from `@/lib/unit-photos`.
- At the end of the `it` block (after `expect((await bucket.list(folder)).error).toBeNull();`),
  mirror `deleteUnitAction`:
  ```ts
  // Deleting the unit cascades the rows; the cleanup after it removes the objects.
  const paths = await unitPhotoPaths(a.client, unitId);
  expect(paths).toEqual([first]);
  expect((await deleteUnit(a.client, unitId)).status).not.toBe("error");
  await removeUnitPhotoObjects(a.client, paths);
  expect(await listNames(service!, folder)).toEqual([]);
  expect((await fetch(unitPhotoPublicUrl(env.url, first))).status).not.toBe(200);
  ```
  Check the `DeleteResult` shape in `apps/web/src/lib/host-content.ts` and assert its success
  status exactly. `listNames` through the service client proves the folder is empty regardless of
  policies; `afterAll` keeps working (the folder is empty or, if the test fails earlier, its list
  now succeeds through the widened select policy).

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn turbo run typecheck --filter=./apps/web` then `yarn turbo run lint --filter=./apps/web`
2. `yarn prettier --check .` then `yarn knip` then `yarn check:em-dash`
3. `yarn supabase start` then `yarn supabase db reset` then `yarn supabase test db` (pgTAP, 64 in
   `unit_photo.test.sql`, `rls_enabled.test.sql` still passes)
4. `yarn turbo run test --filter=./apps/web` (unit, DOM and the integration test against the reset
   stack; must run, not skip)
5. `yarn turbo run build --filter=./apps/web`

## Patch Scope

**Lines of code to change:** about 80 (30 SQL migration, 35 pgTAP, 15 TypeScript test)
**Risk level:** low
**Testing required:** pgTAP for the orphan delete and its tenant isolation, the integration test
deleting a unit and checking its folder through the real Storage API, the full web test suite.
