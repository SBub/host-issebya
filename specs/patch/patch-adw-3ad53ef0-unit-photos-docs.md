# Patch: add the missing unit photos documentation (spec step 9)

## Metadata

adw_id: `3ad53ef0`
review_change_request: `Issue #2: Spec step 9 (Documentation and rules) is only partly done. The apps/web/AGENTS.md exception and the apps/web/src/lib/supabase/client.ts comment are in the diff. Missing: (1) the feature doc apps/web/app_docs/unit-photos.md; (2) the docs/conditional-docs.md entries, one at the end of the apps/web section and a pointer at the end of the supabase section; (3) in docs/design/multi-tenant.md, the unit_image row becomes unit_photo with its columns; (4) the one-line pointer in the Layout section of apps/web/app_docs/stay-listing.md. Use no em-dash, then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-256-adw-3ad53ef0-sdlc_planner-listing-photos-upload-grid.md`
**Issue:** Step 9 of the spec asks for four documentation changes that are not on the branch:
`git diff origin/develop --stat` touches no file under `docs/`, `apps/web/app_docs/` or
`supabase/app_docs/`. Nothing later in the pipeline adds the design table row, the stay-listing
pointer or the `supabase` index entry.
**Solution:** Documentation only, no code change. Write `apps/web/app_docs/unit-photos.md` from
the code on this branch, add the two index entries, rename the design table row and add the
stay-listing pointer. Every fact in the doc is read from the source files named below, never
invented. No em-dash anywhere (write "-", ":" or a new sentence instead).

## Files to Modify

- `apps/web/app_docs/unit-photos.md` (new)
- `docs/conditional-docs.md`
- `docs/design/multi-tenant.md`
- `apps/web/app_docs/stay-listing.md`

Read only (sources for the doc): `supabase/migrations/20261221085911_unit_photos.sql`,
`apps/web/src/lib/unit-photos.ts`, `apps/web/src/lib/unit-photo-loader.ts`,
`apps/web/src/app/dashboard/units/[unitId]/photos/*.tsx` and `actions.ts`,
`apps/web/src/app/dashboard/units/actions.ts` (`deleteUnitAction`),
`apps/web/src/app/stay/[unitId]/photo-grid.tsx`, `apps/web/src/app/stay/[unitId]/page.tsx`,
`apps/web/next.config.ts`, `supabase/tests/unit_photo.test.sql`,
`apps/web/tests/integration/unit-photos.integration.test.ts`, the spec's Notes section, and an
existing doc such as `apps/web/app_docs/stay-listing.md` for the house style (`#` title,
`## Overview`, short bullets, `## Tests`).

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Write `apps/web/app_docs/unit-photos.md`

One doc, these sections, each fact checked against the source:

- `# Unit photos: host uploads and the stay page photo grid` and `## Overview` (issue #256; hosts
  add, reorder, caption and delete up to 20 photos per unit; the stay page shows them in a grid).
- `## Bucket and path`: public bucket `unit-photos` (5 MB, JPEG, PNG, WebP; `UNIT_PHOTO_BUCKET`,
  `MAX_UNIT_PHOTO_BYTES`), object path `<tenant_id>/<unit_id>/<uuid>.<jpg|png|webp>`
  (`unitPhotoFolder`, `newUnitPhotoPath`, `isUnitPhotoPathFor`), public URL via
  `unitPhotoPublicUrl`; uuid names and no anon select policy mean folders cannot be listed.
- `## Storage policies`: `unit_photos_insert_member`, `_select_member`, `_update_member`,
  `_delete_member` on `storage.objects`; the helpers `private.unit_photo_path_unit` (member of the
  tenant and the unit belongs to it) and `private.unit_photo_path_orphan` (member of the tenant,
  unit gone: lets the cleanup after a unit delete remove the objects); select and delete accept
  either, insert and update only the first. Direct SQL deletes are blocked by
  `storage.protect_delete`, so removal goes through the Storage API.
- `## Table and trigger`: `public.unit_photo` columns (`id`, `tenant_id`, `property_unit_id`,
  `storage_path`, `position`, `alt_text`, `created_at`), `unit_photo_storage_path_key`,
  deferrable `unit_photo_position_key`, `unit_photo_position_check`, `unit_photo_alt_text_check`
  (200), `unit_photo_path_check`, composite FK to `property_unit` with cascade, tenant id
  immutable trigger, RLS for members; `private.unit_photo_before_insert` locks the unit, enforces
  20, refuses a row whose object is not in the bucket and assigns the next position (0 is the
  cover).
- `## RPCs`: `move_unit_photo` (swap with neighbour, security invoker) and
  `get_public_unit_photos` (security definer, same visibility as `get_public_unit`).
  `### Why the public read is an RPC`: `rls_enabled.test.sql` forbids anon policies in `public`
  and the stay page already reads through `get_public_unit`; change both together when a listing
  flag is added.
- `## Upload flow and cleanup order`: the uploader (client component, user's session) validates
  (`validatePhotoFile`), uploads the object, then calls `addUnitPhotoAction`; on a failed insert it
  removes its own object (the single exception noted in `apps/web/AGENTS.md`). Delete photo:
  row first, then `removeUnitPhotoObjects` best-effort. Delete unit: `unitPhotoPaths` read before
  the delete, then objects removed after (needs the orphan helper). Error texts from
  `unitPhotoErrorText`. Orphan sweep is a possible follow-up.
- `## Grid layouts`: `photoGridLayout` by count (`none`, `single`, `pair`, `trio`, `quad`,
  `full`, read the exact thresholds from the code), `gridPhotos`, `showAllPhotosButton` and the
  all-photos dialog in `photo-grid.tsx`; server-only loader `unit-photo-loader.ts`.
- `## Image hosts`: `images.remotePatterns` in `next.config.ts` (read the hosts it derives);
  loopback URLs (`isLoopbackUrl`) get `unoptimized` because Next 16 refuses to optimize them;
  no Supabase image transformation.
- `## Tests`: `unit-photos.unit.test.ts`, `actions.unit.test.ts` files, `photo-item.dom.test.tsx`,
  `photo-uploader.dom.test.tsx`, `photo-grid.dom.test.tsx`, the two `page.unit.test.ts`,
  `next-config.unit.test.ts`, `unit-photos.integration.test.ts`,
  `supabase/tests/unit_photo.test.sql` and the `rls_enabled.test.sql` change.

### Step 2: Add the `docs/conditional-docs.md` entries

- At the end of the `## apps/web` section (after the `apps/web/app_docs/stay-listing.md` entry,
  before `## apps/guest-communication-agent`), same shape as its neighbours:

```md
- `apps/web/app_docs/unit-photos.md`
  - Conditions:
    - When changing unit photo uploads, reordering, alt text or deletion on the host unit page
    - When changing the `unit-photos` bucket, its object paths or its storage policies
    - When changing the stay page photo grid, `images.remotePatterns` or the loopback `unoptimized` rule
```

- At the end of the `## supabase` section (after the `supabase/app_docs/booking-conflict.md`
  entry, before `## apps/web`), a pointer to the same doc:

```md
- `apps/web/app_docs/unit-photos.md` (the schema part of unit photos)
  - Conditions:
    - When changing `unit_photo`, its constraints, `unit_photo_before_insert` or its RLS
    - When changing `move_unit_photo`, `get_public_unit_photos` or `private.unit_photo_path_unit` / `private.unit_photo_path_orphan`
    - When writing pgTAP tests for unit photos or the `unit-photos` storage policies
```

### Step 3: Update `docs/design/multi-tenant.md`

- Replace the `unit_image` row of the table near line 253 with
  `| \`unit_photo\` | \`id\`, \`tenant_id\`, \`property_unit_id\`, \`storage_path\` (object in the public \`unit-photos\` bucket, UNIQUE), \`position\` (0 is the cover, UNIQUE per unit), \`alt_text\`, \`created_at\` |`.
- Search the file for any other `unit_image` mention and rename it the same way. Let prettier
  realign the table (Step 5).

### Step 4: Add the pointer in `apps/web/app_docs/stay-listing.md`

- Append one bullet at the end of `## Layout`:
  `- The photo grid above the summary (\`photo-grid.tsx\`) is described in \`apps/web/app_docs/unit-photos.md\`.`Check in`src/app/stay/[unitId]/page.tsx` where the grid actually renders and word the position
  to match.

### Step 5: Format and check

- `yarn prettier --write apps/web/app_docs/unit-photos.md apps/web/app_docs/stay-listing.md docs/conditional-docs.md docs/design/multi-tenant.md`
- Then run the Validation commands.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the four docs (the design table realigned).
- `yarn check:em-dash` - no em-dash in any tracked file, the new doc and this patch plan included
  (the new doc must be `git add`ed for the tracked-files check to see it).
- `yarn knip` - unchanged (no code touched).
- `git diff origin/develop --stat` - now lists `apps/web/app_docs/unit-photos.md`,
  `apps/web/app_docs/stay-listing.md`, `docs/conditional-docs.md` and `docs/design/multi-tenant.md`.

## Patch Scope

**Lines of code to change:** about 120 lines of Markdown (one new doc of about 100 lines, about 15
index lines, one table row, one bullet); 0 lines of code.
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code, schema or test changes.
