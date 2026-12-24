# Unit photos: host uploads and the stay page photo grid

**Specifications:**

- specs/issue-256-adw-3ad53ef0-sdlc_planner-listing-photos-upload-grid.md
- specs/patch/patch-adw-3ad53ef0-unit-photos-docs.md

## Overview

Issue #256. On the unit page of the dashboard, hosts add, reorder, caption (alt text) and delete
up to 20 photos per unit. `/stay/[unitId]` shows them in a grid under the page header, with every
photo in an "All photos" dialog. The design's `unit_image` table (D2) is built as `unit_photo`.

## Bucket and path

- Public Storage bucket `unit-photos` (`UNIT_PHOTO_BUCKET`): 5 MB per file
  (`MAX_UNIT_PHOTO_BYTES`), JPEG, PNG and WebP only.
- Object path `<tenant_id>/<unit_id>/<uuid>.<jpg|png|webp>`, built by `unitPhotoFolder` and
  `newUnitPhotoPath` and checked by `isUnitPhotoPathFor` (the same rule as
  `unit_photo_path_check`). All in `src/lib/unit-photos.ts`.
- `unitPhotoPublicUrl` gives `/storage/v1/object/public/unit-photos/<path>`. Anyone with the URL
  reads the file; the uuid file names and the absence of any anon select policy mean nobody but a
  member can list a folder.

## Storage policies

- On `storage.objects`, for `authenticated` only: `unit_photos_insert_member`,
  `unit_photos_select_member`, `unit_photos_update_member` and `unit_photos_delete_member`.
- Path helpers (security definer, compare the segments as text, so a malformed path is a refusal,
  never an error):
  - `private.unit_photo_path_unit(name)`: the unit id when the caller is a member of the tenant in
    the first segment and the second segment is a unit of that tenant, otherwise null.
  - `private.unit_photo_path_orphan(name)`: true when the caller is a member of that tenant and the
    unit no longer exists (a deleted unit's leftover object).
- Select and delete accept either helper, so the cleanup after a unit delete can remove the
  objects. Insert and update accept only `unit_photo_path_unit`: nobody uploads into a deleted
  unit's folder.
- Direct SQL deletes on `storage.objects` are blocked by `storage.protect_delete`, so objects are
  always removed through the Storage API (`remove`).

## Table and trigger

- `public.unit_photo`: `id`, `tenant_id`, `property_unit_id`, `storage_path`, `position`,
  `alt_text`, `created_at`.
- Constraints: `unit_photo_storage_path_key` (UNIQUE), `unit_photo_position_key` (UNIQUE
  `(property_unit_id, position)`, deferrable, so one statement can swap two positions),
  `unit_photo_position_check` (`>= 0`), `unit_photo_alt_text_check` (at most 200 characters),
  `unit_photo_path_check` (the path starts with the row's tenant and unit), and the composite FK
  `unit_photo_unit_fkey` to `property_unit (tenant_id, id)` with `on delete cascade`.
- `unit_photo_tenant_id_immutable` trigger; RLS on, members (owners and staff) select, insert,
  update and delete their tenant's rows. Column grants: insert only `tenant_id`,
  `property_unit_id`, `storage_path`, `alt_text`; update only `alt_text` and `position`.
- `private.unit_photo_before_insert` (BEFORE INSERT): locks the unit row, refuses a 21st photo
  (`unit_photo_limit`, 23514), refuses a row whose object is not in the bucket
  (`unit_photo_object_missing`, 23514) and assigns the next position (max + 1; 0 is the cover,
  gaps after deletions are fine).

## RPCs

- `public.move_unit_photo(photo_id, direction)`: swaps a photo with its neighbour, `up` or `down`;
  false when there is none, 22023 for another direction, P0002 when the caller cannot see the
  photo. Security invoker: RLS decides.
- `public.get_public_unit_photos(unit_id)`: `id`, `storage_path`, `position`, `alt_text` in
  position order, never `tenant_id`. Security definer, callable by anon, with the same joins as
  `get_public_unit`, so a photo is public exactly when its unit's page is.

### Why the public read is an RPC

`supabase/tests/rls_enabled.test.sql` forbids any anon policy in `public`, and the stay page
already reads the unit through `get_public_unit`. When a listing visibility flag is added, change
`get_public_unit` and `get_public_unit_photos` together.

## Upload flow and cleanup order

- `src/app/dashboard/units/[unitId]/photos/photo-uploader.tsx` (client, the user's session): checks
  each file with `validatePhotoFile`, uploads it to `newUnitPhotoPath` in the unit's folder, then
  calls `addUnitPhotoAction` (`photos/actions.ts`). This is the single client-side write noted in
  `apps/web/AGENTS.md`.
- `addUnitPhotoAction` re-reads the unit under RLS and calls `registerUploadedPhoto`, which takes
  `tenant_id` from that row and, when the insert is refused, removes the uploaded object (unless
  the path is already a registered photo, `unit_photo_storage_path_key`). When the action call
  itself fails, the uploader removes the object only if no row points at it.
- Delete a photo (`deleteUnitPhoto`): the row first, then `removeUnitPhotoObjects` (best effort,
  never throws). A leftover object is an orphan, never a broken photo.
- Delete a unit (`deleteUnitAction` in `src/app/dashboard/units/actions.ts`): `unitPhotoPaths`
  reads the paths before the delete, the rows cascade, then the objects are removed after it
  (this needs `private.unit_photo_path_orphan`).
- Error texts come from `unitPhotoErrorText` (the limit and missing-object markers, else
  `dbErrorText`). A sweep of orphaned objects is a possible follow-up.
- Reorder, alt text and delete: `moveUnitPhotoAction`, `updateUnitPhotoAltAction` and
  `deleteUnitPhotoAction`, via `moveUnitPhoto`, `updateUnitPhotoAlt` and `deleteUnitPhoto` (the
  last two filter by unit, since RLS only scopes to the tenant).

## Grid layouts

- `photoGridLayout(count)`: `none` (0), `single` (1), `pair` (2), `trio` (3), `quad` (4), `full`
  (5 or more: the cover on the left and a 2x2 of the next four on the right).
- `gridPhotos` keeps the first five; `showAllPhotosButton` is true from two photos.
- `src/app/stay/[unitId]/photo-grid.tsx` renders the grid (from `sm`; on a phone only the cover)
  and the "Show all photos" button opening the "All photos" dialog. Nothing renders without
  photos.
- The host page loads its photos through `loadUnitPhotos` in `src/lib/unit-photo-loader.ts`,
  server-only (it uses `failOnDbError`), kept apart from `unit-photos.ts`, which the client
  uploader imports.
- The stay page calls `get_public_unit_photos` and maps the rows with `publicPhotos` (alt text
  falls back to `<unit name> photo <n>`).

## Image hosts

- `images.remotePatterns` in `next.config.ts`, all limited to
  `/storage/v1/object/public/unit-photos/**`: `http://127.0.0.1:54531`, `http://localhost:54531`,
  `https://*.supabase.co`, and the host of `NEXT_PUBLIC_SUPABASE_URL` when set (never throws, so
  `next build` passes without env).
- Loopback URLs (`isLoopbackUrl`) are passed to `next/image` with `unoptimized`, because the Next 16
  image optimizer refuses loopback upstreams. No Supabase image transformation is used.

## Tests

- `src/lib/unit-photos.unit.test.ts`: file validation, paths, public URLs, loopback, move
  neighbours, grid layouts, error texts and the register, delete and cleanup helpers.
- `src/app/dashboard/units/[unitId]/photos/actions.unit.test.ts` and
  `src/app/dashboard/units/actions.unit.test.ts`: the photo actions and the object cleanup after a
  unit delete.
- `photos/photo-item.dom.test.tsx`, `photos/photo-uploader.dom.test.tsx` and
  `src/app/stay/[unitId]/photo-grid.dom.test.tsx`: the host controls, the uploader and the grid.
- `src/app/dashboard/units/[unitId]/page.unit.test.ts` and
  `src/app/stay/[unitId]/page.unit.test.ts`: the photos on both pages.
- `tests/next-config.unit.test.ts`: the remote patterns.
- `tests/integration/unit-photos.integration.test.ts`: the bucket, the storage policies and the row
  checks against the local Supabase.
- `supabase/tests/unit_photo.test.sql` (pgTAP: constraints, trigger, RLS, storage policies,
  tenant isolation, RPCs) and the `unit_photo` table check added to `supabase/tests/rls_enabled.test.sql`.
