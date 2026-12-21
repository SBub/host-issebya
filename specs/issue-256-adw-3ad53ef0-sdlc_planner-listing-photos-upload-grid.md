# Feature: Listing photos: host uploads unit photos, stay page shows a photo grid

## Metadata

issue_number: `256`
adw_id: `3ad53ef0`
issue_json: `{"number":256,"title":"Listing photos: host uploads unit photos, stay page shows a photo grid"}`

## Feature Description

Units have no photos, so `/stay/[unitId]` does not look like a real listing in the demo. This
feature adds listing photos end to end:

- **Storage:** a public Supabase Storage bucket `unit-photos` (5 MB per file, JPEG, PNG and WebP
  only). Objects live at `<tenant_id>/<unit_id>/<uuid>.<ext>`. Storage RLS lets only members of
  the tenant named by the first path segment (and only for a unit of that tenant, named by the
  second segment) insert, update, delete or list objects; nobody lists another tenant's folder.
  Reading a photo is public through its public URL.
- **Table** `public.unit_photo` (`id`, `tenant_id`, `property_unit_id`, `storage_path` UNIQUE,
  `position`, `alt_text`, `created_at`) with UNIQUE (`property_unit_id`, `position`), at most 20
  photos per unit enforced by the database, tenant members managing their rows under RLS, and the
  public read for anyone through a security definer RPC `public.get_public_unit_photos(unit_id)`
  that uses the same visibility rule as `get_public_unit`.
- **Host UI:** a **Photos** card on `/dashboard/units/[unitId]`: upload one or more files, thumbnails
  in order (the first is the cover), Move up / Move down, Delete with a confirmation dialog, alt
  text editing, errors in a red Callout. The browser uploads straight to Storage with the host's
  session; a server action writes the row after the upload succeeds; a failed row write deletes the
  uploaded object.
- **Stay page:** above the summary, an Airbnb-like grid (cover large on the left, the next four in a
  2x2 grid on the right, rounded corners) that degrades for 1 to 4 photos, plus a **Show all
  photos** button opening a Radix `Dialog` with every photo in a scrollable column. No photos: no
  grid. Images go through `next/image`, with the local and hosted Supabase storage hosts allowed in
  `next.config.ts`.
- **Demo data:** no seed images are committed; the owner uploads real photos.

## User Story

As a host
I want to upload, order, describe and delete photos of each unit
So that guests see my unit's public page as a real listing with a photo grid

## Problem Statement

`property_unit` has no images, the design table `unit_image` (`docs/design/multi-tenant.md`
section on tables) was never built, there is no Storage bucket, and the stay page shows only text.
A demo listing without photos does not convince anyone.

## Solution Statement

1. One new migration creates the bucket, the storage policies, `public.unit_photo` (with a path
   CHECK tying the path to its tenant and unit, a deferrable UNIQUE on position so two photos can
   swap in one statement, a BEFORE INSERT trigger that locks the unit, enforces the 20-photo limit,
   assigns the next position and refuses a row whose object is not in the bucket), member RLS
   policies, column grants, `public.move_unit_photo(photo_id, direction)` (security invoker, so
   RLS decides) and `public.get_public_unit_photos(unit_id)` (security definer, for anon and
   authenticated, same joins as `get_public_unit`).
2. Why an RPC for the public read instead of an anon policy on the table: the catalog test
   `supabase/tests/rls_enabled.test.sql` asserts that no policy in `public` grants anything to
   `anon` or `public`, and the stay page already reads every public unit field through the security
   definer `get_public_unit`. The RPC keeps that invariant (a rule we must not weaken) while giving
   exactly what the issue asks: anyone reads the photo rows of a publicly visible unit, nothing
   else.
3. Pure helpers in `apps/web/src/lib/unit-photos.ts` (file validation, path building and checking,
   public URL, move neighbour and reorder, grid layout choice by count, error text) plus the data
   functions (load, register uploaded photo with cleanup on failure, move, alt text, delete),
   unit-tested.
4. Server actions in `apps/web/src/app/dashboard/units/[unitId]/photos/actions.ts`, client components
   for the uploader and each photo item, a server `PhotosSection` card on the unit page.
5. A server `PhotoGrid` component on the stay page fed by `get_public_unit_photos`, and
   `images.remotePatterns` in `apps/web/next.config.ts`.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repository conventions (Yarn only, conventional commits, lefthook).
- `.adw/project.md` - profile: commands, protected actions (no hosted Supabase, never edit an
  applied migration, no dev servers, no em-dash).
- `docs/design/multi-tenant.md` - D2 (tenant_id on every tenant table, UNIQUE rule), the testing
  plan (isolation tests per table), and the `unit_image` row of the tables list, which this feature
  realises as `unit_photo` (update that row).
- `docs/conditional-docs.md` - index; add the new doc entry under `apps/web` and a pointer under
  `supabase`.
- `apps/web/AGENTS.md` - web rules: anon key and session only, every write through a server action
  (this feature adds the single exception: the Storage upload and its cleanup `remove` from the
  browser), never send `tenant_id` from the browser as a trusted value, `isUuid`, `failOnDbError`,
  `@/` imports, Radix only, DOM tests named `*.dom.test.tsx`.
- `apps/web/app_docs/stay-listing.md` - the stay page layout (#255) the grid goes into.
- `apps/web/app_docs/host-content-edits.md` - dashboard forms and actions for units, and
  `get_public_unit` / `/stay/[unitId]` changes.
- `apps/web/app_docs/login.md` - adding a public read path for unit data (`get_public_unit`
  pattern, grants to anon).
- `apps/web/app_docs/ui-shell.md` - Radix Themes setup and layout conventions.
- `apps/web/app_docs/integration-test-fixture.md` - fixture tenants and cleanup for the integration
  test.
- `supabase/app_docs/tenant-core-schema.md` and `supabase/app_docs/seasonal-prices.md` - the child
  table pattern (composite FK to `property_unit (tenant_id, id)`, tenant_id immutability trigger,
  member policies via `private.member_tenant_ids()`, column grants) this table copies.
- `supabase/migrations/20261216232420_seasonal_price_period.sql` - the closest template for a
  member-managed child table of a unit.
- `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql` - the current
  `get_public_unit` (joins `property_unit`, `property`, `tenant`; grants to anon and authenticated):
  the visibility rule to mirror.
- `supabase/migrations/20261210140108_tenant_core_rls.sql` - `private.member_tenant_ids()`.
- `supabase/config.toml` - `[storage]` is enabled, global `file_size_limit = "50MiB"` (the bucket's
  own 5 MB limit is stricter and wins); no `[storage.buckets.*]` block is added, the migration is the
  single source of the bucket.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as` and
  the fixed ids (tenant A/B, unit A/B, owner A, staff A, owner B, stranger).
- `supabase/tests/price_period.test.sql` - model for the new pgTAP file.
- `supabase/tests/rls_enabled.test.sql` - add `has_table('public', 'unit_photo', ...)` and bump the
  plan count.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx` - unit page; add the Photos card.
- `apps/web/src/app/dashboard/units/[unitId]/prices/seasonal-prices-section.tsx` and
  `prices/actions.ts` - section and server action patterns to follow.
- `apps/web/src/app/dashboard/units/actions.ts` - `deleteUnitAction`: best-effort removal of the
  unit's photo objects after the unit is deleted (the rows cascade, the objects do not).
- `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts` - extend for the Photos card.
- `apps/web/src/app/stay/[unitId]/page.tsx` - stay page; load photos and render the grid above the
  summary.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` - extend for the grid and for no photos.
- `apps/web/src/app/stay/[unitId]/amenities-section.tsx` - the Radix `Dialog` pattern for "Show
  all".
- `apps/web/src/lib/host-content.ts` - `loadUnitForEdit` (gives `tenant_id` under RLS).
- `apps/web/src/lib/price-periods.ts`, `apps/web/src/lib/db-errors.ts` - data function and error
  mapping patterns (constraint names matched in the message).
- `apps/web/src/lib/supabase/client.ts` - browser client; its comment must name the Storage upload
  exception.
- `apps/web/src/lib/supabase/server.ts`, `apps/web/src/lib/supabase/db-failure.ts`,
  `apps/web/src/lib/env.ts` (`supabaseEnv`), `apps/web/src/lib/uuid.ts`, `apps/web/src/lib/routes.ts`
  (`unitPath`), `apps/web/src/lib/form-state.ts`.
- `apps/web/src/testing/fake-supabase.ts` - fake client (`rpc:<name>` calls) for unit tests.
- `apps/web/next.config.ts` and `apps/web/tests/next-config.unit.test.ts` - add and test
  `images.remotePatterns`.
- `apps/web/tests/integration/price-periods.integration.test.ts`, `local-supabase.ts`,
  `fixture-tenant.ts` - integration test model.
- `knip.json` - new files must have no unused exports.

### New Files

- `supabase/migrations/<timestamp>_unit_photos.sql` - created with `yarn supabase migration new unit_photos`.
- `supabase/tests/unit_photo.test.sql` - pgTAP: schema, bucket settings, storage RLS, table RLS,
  limits, reorder, public RPC, isolation.
- `apps/web/src/lib/unit-photos.ts` - pure helpers and data functions.
- `apps/web/src/lib/unit-photos.unit.test.ts` - unit tests for the helpers and the
  register-with-cleanup logic.
- `apps/web/src/app/dashboard/units/[unitId]/photos/actions.ts` - server actions.
- `apps/web/src/app/dashboard/units/[unitId]/photos/actions.unit.test.ts` - action tests.
- `apps/web/src/app/dashboard/units/[unitId]/photos/photos-section.tsx` - server card.
- `apps/web/src/app/dashboard/units/[unitId]/photos/photo-uploader.tsx` - client uploader.
- `apps/web/src/app/dashboard/units/[unitId]/photos/photo-item.tsx` - client thumbnail row (move,
  alt text, delete with confirmation).
- `apps/web/src/app/dashboard/units/[unitId]/photos/photo-uploader.dom.test.tsx` and
  `photo-item.dom.test.tsx` - DOM tests.
- `apps/web/src/app/stay/[unitId]/photo-grid.tsx` - stay page grid and Show all photos dialog.
- `apps/web/src/app/stay/[unitId]/photo-grid.dom.test.tsx` - DOM test of the layouts and dialog.
- `apps/web/tests/integration/unit-photos.integration.test.ts` - real Storage and RLS through the
  API.
- `apps/web/app_docs/unit-photos.md` - feature doc.

## Implementation Plan

### Phase 1: Foundation

Database and storage: the migration (bucket, storage policies, table, trigger, RPCs, grants) and
its pgTAP test, plus the `rls_enabled` catalog test update. Nothing in the web app can work before
the bucket and table exist.

### Phase 2: Core Implementation

`apps/web/src/lib/unit-photos.ts` (pure helpers first, unit-tested, then data functions), the
server actions, the host Photos card with uploader and items, and the stay page `PhotoGrid`.

### Phase 3: Integration

Wire the card into `/dashboard/units/[unitId]`, the grid into `/stay/[unitId]`, `next.config.ts`
image hosts, best-effort object cleanup in `deleteUnitAction`, the integration test against the
local stack, then the docs (feature doc, conditional-docs, design table row, `apps/web/AGENTS.md`
exception, browser client comment).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration

- Run `yarn supabase migration new unit_photos` (never edit an applied migration). Header comment
  in the style of the existing migrations: issue #256, D2, what each numbered part does.
- **Bucket:** `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('unit-photos', 'unit-photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
allowed_mime_types = excluded.allowed_mime_types;`
- **Path helper** `private.unit_photo_path_unit(p_name text) returns uuid` (sql, stable, security
  definer, `set search_path = ''`): returns the unit id when `p_name` matches
  `^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$` (case-sensitive, lower-case hex)
  and a `public.property_unit` row exists with `tenant_id::text = split_part(p_name, '/', 1)` and
  `id::text = split_part(p_name, '/', 2)` and `tenant_id in (select private.member_tenant_ids())`;
  otherwise null. Compare as text, never cast a segment to uuid (a non-uuid segment must be a
  refusal, not an error). `revoke all ... from public, anon, authenticated; grant execute ... to
authenticated;` with a comment.
- **Storage policies** on `storage.objects`, all `to authenticated`, all starting with
  `bucket_id = 'unit-photos' and private.unit_photo_path_unit(name) is not null`:
  `unit_photos_insert_member` (with check), `unit_photos_select_member` (using; needed by the
  Storage API for `remove` and for listing, and it limits listing to the member's own unit
  folders), `unit_photos_update_member` (using and with check), `unit_photos_delete_member`
  (using). No anon policy: the bucket is public, so `/storage/v1/object/public/unit-photos/...`
  serves files without one, and anon cannot list.
- **Table** `public.unit_photo`: `id uuid primary key default gen_random_uuid()`,
  `tenant_id uuid not null references public.tenant (id) on delete cascade`,
  `property_unit_id uuid not null`, `storage_path text not null`, `position integer not null`,
  `alt_text text`, `created_at timestamptz not null default now()`; constraints
  `unit_photo_unit_fkey foreign key (tenant_id, property_unit_id) references public.property_unit
(tenant_id, id) on delete cascade`, `unit_photo_storage_path_key unique (storage_path)`,
  `unit_photo_position_key unique (property_unit_id, position) deferrable initially immediate`
  (checked at the end of each statement, so one UPDATE can swap two positions),
  `unit_photo_position_check check (position >= 0)`,
  `unit_photo_alt_text_check check (alt_text is null or char_length(alt_text) <= 200)`,
  `unit_photo_path_check check (storage_path ~ ('^' || tenant_id::text || '/' ||
property_unit_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$'))`. Index on `tenant_id`. Trigger
  `unit_photo_tenant_id_immutable` (`private.prevent_tenant_id_change()`, required by
  `rls_enabled.test.sql`). Table comment.
- **Insert trigger** `unit_photo_before_insert` -> `private.unit_photo_before_insert()` (plpgsql,
  security definer, `set search_path = ''`): `perform 1 from public.property_unit where id =
new.property_unit_id for update` (serialises concurrent inserts of one unit); if `count(*)` of
  the unit's photos `>= 20`, `raise exception 'a unit has at most 20 photos (unit_photo_limit)'
using errcode = '23514'`; refuse (`23514`, message containing `unit_photo_object_missing`) when no
  `storage.objects` row exists with `bucket_id = 'unit-photos' and name = new.storage_path`; set
  `new.position := coalesce(max(position) + 1, 0)` of the unit. Revoke execute from public.
- **RLS:** enable; policies `unit_photo_select_member`, `unit_photo_insert_member`,
  `unit_photo_update_member`, `unit_photo_delete_member`, all `to authenticated` with
  `tenant_id in (select private.member_tenant_ids())` (members: owners and staff).
- **Grants:** `revoke all on public.unit_photo from anon, authenticated; grant select, delete to
authenticated; grant insert (tenant_id, property_unit_id, storage_path, alt_text) to
authenticated; grant update (alt_text, position) to authenticated;` (position is assigned by the
  trigger on insert; it changes only through updates under RLS, normally via `move_unit_photo`).
- **`public.move_unit_photo(photo_id uuid, direction text) returns boolean`** (plpgsql, security
  invoker, `set search_path = ''`): `direction` must be `'up'` or `'down'` (else `22023`); select
  the photo `for update` (RLS hides other tenants' rows): none -> `raise ... using errcode =
'P0002'` (not found); find the neighbour (`up`: the largest position below; `down`: the smallest
  above) of the same unit `for update`; none -> return false; swap both positions in one UPDATE
  (`position = case id when a then pos_b else pos_a end where id in (a, b)`); return true. Grant
  execute to authenticated only; revoke from public, anon. Comment.
- **`public.get_public_unit_photos(unit_id uuid) returns table (id uuid, storage_path text,
position integer, alt_text text)`** (sql, stable, security definer, `set search_path = ''`):
  `from public.unit_photo ph join public.property_unit pu on pu.tenant_id = ph.tenant_id and pu.id
= ph.property_unit_id join public.property p on p.tenant_id = pu.tenant_id and p.id =
pu.property_id join public.tenant t on t.id = pu.tenant_id where pu.id = unit_id order by
ph.position` (the same joins and filter as `get_public_unit`, so a photo is public exactly when its
  unit's page is). Never `tenant_id`. Grant execute to anon, authenticated; revoke from public.
  Comment says the visibility rule must stay in step with `get_public_unit`.

### 2. pgTAP tests

- New `supabase/tests/unit_photo.test.sql` (`begin; select plan(n); select
tests.seed_two_tenants(); ... rollback;`). Insert storage objects as the acting user with
  `insert into storage.objects (bucket_id, name) values ('unit-photos', '<tenant>/<unit>/<uuid>.jpg')`.
  For delete checks on `storage.objects` use `set local storage.allow_delete_query = 'true'` (the
  `storage.protect_delete` trigger otherwise refuses any direct delete) and assert by counting the
  remaining rows as the postgres role. Cover:
  - Schema: table, not-null columns, `unit_photo_storage_path_key` and `unit_photo_position_key`
    exist (names pinned for the web app), RLS enabled.
  - Bucket: `public = true`, `file_size_limit = 5242880`, mime list exactly jpeg, png, webp.
  - Storage RLS: owner A and staff A insert into `A/unitA/...`; owner B inserting into
    `A/unitA/...` throws `42501`; owner A inserting into `A/unitB/...` (unit of another tenant)
    and into `not-a-uuid/x/y.jpg` throws `42501` (no cast error); stranger and anon cannot insert;
    owner B selects no object under A's folder (no listing); owner B update of A's object affects 0
    rows; owner B delete of A's object leaves it in place; owner A deletes its own object.
  - Table: owner A inserts three photos, positions are 0, 1, 2 (trigger); a client-supplied
    `position` on insert is refused (`42501`, column privilege); a path of another unit or tenant is
    refused (`23514` `unit_photo_path_check`); a row whose object is not in the bucket is refused
    (`unit_photo_object_missing`); a duplicate `storage_path` is refused (`23505`); setting a
    position to an existing one is refused (`23505` `unit_photo_position_key`); the 21st photo is
    refused (`23514`, message contains `unit_photo_limit`); `tenant_id` change refused by the
    immutability trigger.
  - Reorder: `move_unit_photo(second, 'up')` makes it position 0 and the old cover 1;
    `move_unit_photo(first, 'up')` returns false; a bad direction throws `22023`; owner B calling
    `move_unit_photo` on A's photo throws `P0002` and A's positions are unchanged.
  - Isolation: owner B selects none of A's rows; owner B update of A's `alt_text` and delete of A's
    row affect 0 rows; owner B cannot insert a row with tenant A (`42501`).
  - Public read: as anon, `get_public_unit_photos(unit A)` returns A's rows in position order and
    no `tenant_id` column; for an unknown unit id it returns nothing; after the unit is deleted (as
    postgres) the rows are gone (cascade) and the RPC returns nothing. Anon `select` on
    `public.unit_photo` throws `42501` (no grant).
- `supabase/tests/rls_enabled.test.sql`: add `select has_table('public', 'unit_photo', 'table
unit_photo exists');` and raise `plan(31)` to `plan(32)`.

### 3. Pure helpers and their unit tests (`apps/web/src/lib/unit-photos.ts`)

- Constants: `UNIT_PHOTO_BUCKET = "unit-photos"`, `MAX_UNIT_PHOTOS = 20`,
  `MAX_UNIT_PHOTO_BYTES = 5 * 1024 * 1024`, `UNIT_PHOTO_TYPES` (`image/jpeg` -> `jpg`,
  `image/png` -> `png`, `image/webp` -> `webp`), `ALT_TEXT_MAX = 200`; user texts
  `PHOTO_TYPE_TEXT`, `PHOTO_SIZE_TEXT`, `PHOTO_LIMIT_TEXT` ("A unit can have at most 20 photos."),
  `PHOTO_DELETE_CONFIRM_TEXT`.
- `validatePhotoFile({ type, size })`: error text or null.
- `unitPhotoFolder(tenantId, unitId)`, `newUnitPhotoPath(folder, id, type)`,
  `isUnitPhotoPathFor(path, tenantId, unitId)` (same regex as the database CHECK).
- `unitPhotoPublicUrl(supabaseUrl, path)`: `<url>/storage/v1/object/public/unit-photos/<path>`
  with trailing slashes trimmed; `isLoopbackUrl(url)` (127.0.0.1, localhost, ::1), used to pass
  `unoptimized` to `next/image` for the local stack (Next 16's optimizer refuses private and
  loopback upstreams by default; hosted URLs stay optimized).
- `photoMoveNeighbour(photos, id, direction)` -> neighbour id or null, and
  `movePhoto(photos, id, direction)` -> the reordered array (same array when no move), on photos
  sorted by `position`; used for disabling Move up on the cover and Move down on the last photo.
- `photoGridLayout(count)`: `"none"` (0), `"single"` (1, full width), `"pair"` (2, two equal
  columns), `"trio"` (3, cover left, two stacked right), `"quad"` (4, 2x2), `"full"` (5 or more,
  cover left and a 2x2 of the next four on the right); `gridPhotos(photos)` the first five;
  `showAllPhotosButton(count)` true from 2 photos.
- `unitPhotoErrorText(error)`: `unit_photo_limit` -> `PHOTO_LIMIT_TEXT`, otherwise `dbErrorText`.
- Data functions (every query as the logged-in user, RLS decides, no tenant filter):
  `loadUnitPhotos(supabase, unitId)` (ordered by position), `loadPublicUnitPhotos(supabase, unitId)`
  (`get_public_unit_photos`), `registerUploadedPhoto(supabase, unit, path, altText)` (checks
  `isUnitPhotoPathFor` against the RLS-read unit, inserts the row with `tenant_id` from the unit
  row, and on any insert error calls `supabase.storage.from(UNIT_PHOTO_BUCKET).remove([path])`
  before returning the error), `moveUnitPhoto`, `updateUnitPhotoAlt`, `deleteUnitPhoto` (deletes
  the row with `.select("storage_path")`, then removes the object; a row gone with the object left
  is acceptable, never the reverse).
- `apps/web/src/lib/unit-photos.unit.test.ts`: file validation (each type, 5 MB exactly accepted,
  5 MB + 1 refused, gif refused); path building and `isUnitPhotoPathFor` (other tenant, other unit,
  bad extension, upper-case, extra segment refused); public URL with and without a trailing slash;
  loopback detection; `photoMoveNeighbour` and `movePhoto` (cover up = no move, last down = no
  move, middle up and down, unsorted input, unknown id); `photoGridLayout` for 0, 1, 2, 3, 4, 5 and
  12 and `gridPhotos` taking five; `showAllPhotosButton` at 1 and 2; `unitPhotoErrorText` for the
  limit; `registerUploadedPhoto` with a stub client: an insert error removes the uploaded object, a
  success does not, a path for another unit inserts nothing.

### 4. Server actions

- `apps/web/src/app/dashboard/units/[unitId]/photos/actions.ts` (`"use server"`), each validating
  ids with `isUuid` (`notFound()` otherwise) and using `createClient()` from
  `@/lib/supabase/server`:
  - `addUnitPhotoAction(unitId, path, altText)` -> `{ ok: true } | { ok: false; message }`:
    `loadUnitForEdit` (null -> not found message), `registerUploadedPhoto`, `revalidatePath` of
    `unitPath(unitId)` and `/stay/<unitId>`.
  - `moveUnitPhotoAction(unitId, photoId, direction)` -> same result shape; `P0002` -> not found
    text.
  - `updateUnitPhotoAltAction(unitId, photoId, prev, formData)` -> `FormState` (trimmed, empty ->
    null, over 200 characters refused before the database).
  - `deleteUnitPhotoAction(unitId, photoId)` -> same result shape.
  - Errors other than the mapped ones go through `failOnDbError` where the action has no result to
    return (follow `removePricePeriodAction`), otherwise into the message.
- `actions.unit.test.ts`: with `fake-supabase` and mocked `next/cache`, `next/navigation` and
  `@/lib/supabase/server`: a bad unit id is a 404, a failed insert removes the object and returns
  the message, the limit error returns `PHOTO_LIMIT_TEXT`, a move of an unknown photo returns the
  not found text, alt text over 200 characters is refused without a database call.
- `apps/web/src/app/dashboard/units/actions.ts` `deleteUnitAction`: before deleting, read the unit's
  `unit_photo.storage_path`s; after a successful delete, best-effort `remove` of those objects
  (failure ignored: the unit is already gone). Extend `actions.unit.test.ts` for it.

### 5. Host Photos card

- `photos/photos-section.tsx` (server): `Card size="3" mt="5" asChild` around
  `<section aria-labelledby="unit-photos-heading">`, `Heading` "Photos", a gray hint ("The first
  photo is the cover. JPEG, PNG or WebP, up to 5 MB each, at most 20 photos."), `PhotoUploader`
  (props: `unitId`, `folder` = `unitPhotoFolder(unit.tenant_id, unit.id)` computed on the server
  from the RLS-read unit, `remaining` = 20 minus count), then an ordered list (`ol`) of `PhotoItem`
  or "No photos yet.".
- `photos/photo-uploader.tsx` (client): Radix layout, a labelled `<input type="file" multiple
accept="image/jpeg,image/png,image/webp">` and an "Upload photos" `Button`. On submit, inside
  `useTransition`: take at most `remaining` files (the rest reported); per file
  `validatePhotoFile`, `newUnitPhotoPath(folder, crypto.randomUUID(), file.type)`, upload with the
  browser client (`supabase.storage.from(UNIT_PHOTO_BUCKET).upload(path, file, { contentType:
file.type, upsert: false })`), then `addUnitPhotoAction`; if the action throws, the client
  `remove`s the object itself. Errors collected into one red `Callout.Root color="red"`; at the end
  `router.refresh()`. Disabled while uploading and when `remaining` is 0.
- `photos/photo-item.tsx` (client): thumbnail (`next/image`, `width`/`height` 160x107,
  `style={{ objectFit: "cover", borderRadius: "var(--radius-3)" }}`, `unoptimized` for loopback,
  `alt` = alt text or "Photo N"), a "Cover" `Badge` on the first, "Move up" / "Move down" buttons
  (disabled via `photoMoveNeighbour`), an alt text form (`TextField`, `maxLength` 200, "Save alt
  text", `useActionState` with `updateUnitPhotoAltAction`, the existing form message component), a
  "Delete" button opening a Radix `AlertDialog` with `PHOTO_DELETE_CONFIRM_TEXT`, Cancel and a red
  Delete. Errors in a red Callout.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx`: `loadUnitPhotos(supabase, unit.id)` and
  render `PhotosSection` after the unit form card, before Seasonal prices.
- DOM tests: `photo-uploader.dom.test.tsx` (mock the browser client and the action: a GIF shows
  the red callout and uploads nothing; two valid files upload two paths under the folder and call
  the action twice; an action throw removes the object; the button is disabled with `remaining`
  0); `photo-item.dom.test.tsx` (Move up disabled on the cover, Move down disabled on the last,
  Delete asks for confirmation before calling the action, Cancel calls nothing). Extend
  `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts` so the Photos heading and the
  thumbnails render.

### 6. Stay page grid

- `apps/web/src/app/stay/[unitId]/photo-grid.tsx` (server component; Radix `Dialog` ships its
  own client boundary, as in `amenities-section.tsx`): props `photos` (`{ id, url, alt }[]`,
  `unoptimized` per photo). Renders nothing for `"none"`. Otherwise a `section` with
  `aria-label="Photos"`, a Radix `Grid` whose `columns`/`rows`/`areas` follow
  `photoGridLayout`, `gap="2"`, fixed height (`height={{ initial: "260px", md: "420px" }}`), the
  outer `Box` with `style={{ borderRadius: "var(--radius-5)", overflow: "hidden" }}`; each cell a
  `Box position="relative"` with `next/image` `fill`, `sizes` (cover `"(min-width: 1024px) 50vw,
100vw"`, small ones `"25vw"`), `style={{ objectFit: "cover" }}`, the cover with `priority`. On a
  phone (`initial`) only the cover shows (`display={{ initial: "none", sm: "block" }}` on the
  others). `showAllPhotosButton` -> a "Show all photos" `Button` (soft, bottom right over the
  grid on wide screens, below it on a phone) opening `Dialog.Content maxWidth="900px"` with
  `Dialog.Title` "All photos" and every photo in a `Flex direction="column" gap="3"` inside a
  `ScrollArea` (each `next/image` with `width`/`height` and `style={{ width: "100%", height:
"auto" }}`), and a Close button.
- `apps/web/src/app/stay/[unitId]/page.tsx`: load `get_public_unit_photos` with the other
  `Promise.all` RPCs (error -> `failOnDbError(..., "Could not load the photos")`), map to `{ id,
url: unitPhotoPublicUrl(supabaseEnv().url, path), alt: alt_text ?? \`${unit.name} photo N\`,
  unoptimized: isLoopbackUrl(url) }`, and render `<PhotoGrid>`between the header`Flex`and the
listing`Grid`(above the summary, full width). Loaders,`startChat` and every existing text stay
  unchanged.
- `photo-grid.dom.test.tsx`: 0 photos renders nothing; 1 renders one image and no button; 3
  renders three and the button; 7 renders five in the grid, and the dialog shows all seven after
  clicking "Show all photos". Mock `next/image` as a plain `img`.
- Extend `apps/web/src/app/stay/[unitId]/page.unit.test.ts`: with photos the Photos section and
  the cover's public URL render above the summary; with none there is no Photos section; an
  RPC error goes through `failOnDbError`.

### 7. next.config image hosts

- `apps/web/next.config.ts`: `images.remotePatterns` with `pathname:
"/storage/v1/object/public/unit-photos/**"` for `http://127.0.0.1:54531`,
  `http://localhost:54531` (local stack, `supabase/config.toml` API port) and
  `https://*.supabase.co` (hosted), plus the host of `NEXT_PUBLIC_SUPABASE_URL` when it is set
  and parses (read at config load, never throwing when unset, so `next build` passes without env).
- `apps/web/tests/next-config.unit.test.ts`: the local and hosted storage URLs of the bucket
  match a pattern; another path on those hosts and a foreign host do not.

### 8. Integration test

- `apps/web/tests/integration/unit-photos.integration.test.ts` (skips through `skipOrFail`,
  fixture tenants via `createFixtureTenant`, two hosts): host A uploads a small valid PNG buffer to
  its unit folder with its session and `registerUploadedPhoto` writes the row; an anon fetch of
  the public URL returns 200; host B's upload into A's folder is refused by Storage; a 5 MB + 1
  file and a `text/plain` file are refused by the bucket; host B's `list` of A's folder returns
  nothing; `registerUploadedPhoto` with a path whose object was never uploaded fails and leaves no
  row; a forced row failure (duplicate path) removes the uploaded object; anon
  `get_public_unit_photos` returns A's photo. `afterAll` removes every uploaded object with the
  owner's session before `cleanupFixture` (fixture deletion cascades rows, not objects), asserting
  no leftovers.

### 9. Documentation and rules

- `apps/web/app_docs/unit-photos.md`: bucket, path, storage policies, table, trigger, RPCs, why the
  public read is an RPC, the upload flow and cleanup order, grid layouts by count, image hosts and
  the loopback `unoptimized`, tests.
- `docs/conditional-docs.md`: entry at the end of the `apps/web` section (when changing unit photos,
  the `unit-photos` bucket or its policies, the stay page photo grid) and at the end of the
  `supabase` section (when changing `unit_photo`, `move_unit_photo` or `get_public_unit_photos`).
- `docs/design/multi-tenant.md`: the `unit_image` row becomes `unit_photo` with its columns.
- `apps/web/AGENTS.md`: the single exception to "Never write from a client component": the photo
  uploader uploads (and on failure removes) its own object in the `unit-photos` bucket with the
  user's session; the row is always written by a server action. Same note in the comment of
  `apps/web/src/lib/supabase/client.ts`.
- `apps/web/app_docs/stay-listing.md`: one line in Layout pointing to the photo grid doc.

### 10. Review evidence (no E2E in this project)

- The profile says E2E is none and review is from the diff, plan and test output. If a reviewer
  does open a browser, the paths are `/dashboard/units/<unitId>` (Photos card: upload, thumbnails
  in order with a Cover badge, Move up/Move down, alt text, Delete confirmation, red Callout on a
  GIF) and `/stay/<unitId>` with 0, 1, 3 and 5+ photos at 1280px (cover left, 2x2 right, rounded
  corners, Show all photos dialog) and 390px (cover only, button below). No `e2e/*.md` journey is
  added: every behaviour is covered by unit, DOM, integration and pgTAP tests.

### 11. Validation

- Run every command in `Validation Commands` and fix anything that fails without weakening a rule,
  test, type or policy.

## Testing Strategy

### Unit Tests

- `apps/web/src/lib/unit-photos.unit.test.ts`: validation, paths, public URL, loopback, reorder
  (`photoMoveNeighbour`, `movePhoto`), grid layout by count, show-all threshold, error text,
  `registerUploadedPhoto` cleanup.
- `apps/web/src/app/dashboard/units/[unitId]/photos/actions.unit.test.ts` and the extended
  `apps/web/src/app/dashboard/units/actions.unit.test.ts`.
- DOM tests for the uploader, the photo item and the grid; extended page unit tests for the unit
  page and the stay page; `tests/next-config.unit.test.ts` for the image hosts.

### Test Coverage

- `supabase/tests/unit_photo.test.sql` (pgTAP): tenant A cannot upload into, list, update or
  delete tenant B's objects, cannot read, reorder, edit or delete B's rows; the 20-photo limit,
  position UNIQUE, path CHECK and object existence hold; anon reads public unit photos only through
  the RPC. Nothing tests this today because none of it exists.
- `supabase/tests/rls_enabled.test.sql` (pgTAP): pins that `unit_photo` exists under the catalog
  checks (RLS on, no anon policy, immutability trigger).
- `apps/web/src/lib/unit-photos.unit.test.ts` (Vitest unit): the reorder logic and the grid layout
  choice by photo count the issue requires, plus the cleanup of a failed row write.
- `photos/actions.unit.test.ts` (Vitest unit): the actions map errors and remove the object on a
  failed insert.
- `photo-uploader.dom.test.tsx`, `photo-item.dom.test.tsx`, `photo-grid.dom.test.tsx` (Vitest
  jsdom): client validation and the red Callout, disabled moves at the ends, delete confirmation,
  grid cells per count and the Show all photos dialog.
- `src/app/stay/[unitId]/page.unit.test.ts` and `src/app/dashboard/units/[unitId]/page.unit.test.ts`
  (Vitest unit): the grid above the summary and nothing for no photos; the Photos card on the unit
  page.
- `tests/next-config.unit.test.ts` (Vitest unit): local and hosted storage hosts allowed for
  `next/image`.
- `tests/integration/unit-photos.integration.test.ts` (Vitest integration): the real Storage API
  enforces the bucket limits and the policies with real sessions, and the public URL serves the
  file to anon.

### Edge Cases

- 0 photos (no grid, no button, page unchanged); exactly 1, 2, 3, 4, 5 and more than 5.
- 20 photos: uploader disabled; selecting more files than remaining uploads only the remaining
  number and reports the rest; two concurrent uploads at 19 (the unit row lock lets one through).
- File of exactly 5 MB accepted, 5 MB + 1 byte refused (client and bucket); GIF, SVG, HEIC refused.
- Upload succeeds but the row write fails (limit reached meanwhile, network, RLS): object removed.
- Row written but the client never gets the response: the row exists and the next refresh shows it.
- Moving the cover up or the last photo down: buttons disabled; the RPC returns false anyway.
- Positions with gaps after deletions: order and the cover still follow `position`.
- Alt text empty (stored as null, alt falls back to "<unit name> photo N"), exactly 200, 201.
- A path with upper-case hex, a non-uuid segment, another tenant's or another unit's folder.
- Staff member (not owner) manages photos; a stranger and a guest cannot.
- Unit deleted: rows cascade, objects removed best-effort, stay page 404 as before.
- Local stack URL (`127.0.0.1:54531`, `unoptimized`) and hosted `*.supabase.co` URL (optimized).

## Acceptance Criteria

- A new migration (no applied migration edited) creates the public `unit-photos` bucket with a
  5242880-byte limit and only `image/jpeg`, `image/png`, `image/webp`, and the storage policies
  allow insert, update, delete and list only to members of the tenant in the path's first segment,
  for a unit of that tenant in the second.
- `public.unit_photo` exists with the issue's columns, `storage_path` UNIQUE, UNIQUE
  (`property_unit_id`, `position`), RLS on, member policies, the tenant_id immutability trigger, and
  the database refuses a 21st photo of a unit.
- Anyone can read the photos of a publicly visible unit via `get_public_unit_photos`, with the
  same visibility as `get_public_unit`; no policy in `public` is open to anon.
- On `/dashboard/units/[unitId]` a member uploads one or more files straight to Storage, sees
  thumbnails in order with the first marked as cover, moves photos up and down, edits alt text and
  deletes with confirmation; errors show in a red Callout; a failed row write deletes the uploaded
  object.
- On `/stay/[unitId]` the grid sits above the summary: cover left and a 2x2 on the right for 5 or
  more, the simpler layouts for 1 to 4, rounded corners, a Show all photos button opening a Radix
  `Dialog` with every photo in a scrollable column; no photos means no grid and no error.
- Images render through `next/image` for both the local and the hosted Supabase storage URLs.
- No seed images committed; no Tailwind; no em-dash; no hosted Supabase command.
- Every command below passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - types of the new lib, actions, components and
  next.config.
- `yarn turbo run lint --filter=./apps/web` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of every changed file, the SQL and the docs included.
- `yarn knip` - no unused exports or files from the new modules.
- `yarn check:em-dash` - no em-dash in any tracked file (spec, migration, docs).
- `yarn turbo run test --filter=./apps/web` - unit, DOM and integration tests (integration runs
  against the local stack started below).
- `yarn turbo run build --filter=./apps/web` - `next build` with the new `images` config.
- `yarn supabase start` - local stack only (idempotent).
- `yarn supabase db reset` - local only: applies the new migration from scratch.
- `yarn supabase test db` - pgTAP, including `unit_photo.test.sql` and `rls_enabled.test.sql`.
- `yarn turbo run test --filter=./apps/web` - rerun after the reset so the integration test runs
  against the new schema and bucket.

## Notes

- No new dependency: `next/image`, `@radix-ui/themes` (`Dialog`, `AlertDialog`, `ScrollArea`,
  `Badge`, `Callout`) and `@supabase/supabase-js` Storage are already installed.
- Deviation from the issue's wording on purpose: "anyone can read rows of units that are publicly
  visible" is implemented as the security definer RPC `get_public_unit_photos`, not an anon policy
  on the table, because `rls_enabled.test.sql` forbids anon policies in `public` and the stay page
  already reads public unit data through `get_public_unit`. The result for a visitor is the same.
  Today every existing unit is publicly visible (no listing flag); when one is added, change
  `get_public_unit` and `get_public_unit_photos` together.
- Public bucket: anyone who knows an object URL can fetch it (intended: listing photos are public).
  Unguessable uuid file names and the absence of an anon select policy mean nobody can list folders.
- Direct SQL deletes on `storage.objects` are blocked by the `storage.protect_delete` trigger, so
  object removal always goes through the Storage API (browser client or server action as the
  user); pgTAP opts in with `set local storage.allow_delete_query = 'true'`.
- Objects are not deleted by the database when a row or unit goes away; the actions remove them
  best-effort. A periodic orphan sweep (objects without a row) is a possible follow-up.
- Next 16 refuses to optimize images from loopback hosts, so local stack URLs use `unoptimized`;
  hosted URLs go through the optimizer.
- Image transformation (Supabase resizing) is a Pro feature and is not used; `next/image` resizes.
- Never `supabase link`, `db push` or `--linked`; the bucket reaches a hosted project only through
  this migration when someone deploys it.
