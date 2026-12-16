# Host edits: property, units and knowledge base

**Specifications:**

- specs/issue-26-adw-fdfdfa55-sdlc_planner-host-edits-property-units-kb.md
- specs/issue-29-adw-4a5aab06-sdlc_planner-fix-reload-after-save-conflict.md

## Overview

The host dashboard (`/dashboard`) lets a host create and edit properties, units and knowledge base
entries, instead of relying on the seed or raw PostgREST calls. Every edit uses optimistic locking, unit
names are unique per property, and the public unit page shows the public listing fields. RLS stays the
real guard; the UI only hides what RLS would refuse.

## How it works

- Property: the owner creates, the owner and staff edit name, address and time zone.
- Unit: the owner creates and deletes (after a confirmation), the owner and staff edit name, type,
  description, max guests, nightly price and currency, check-in and check-out times, amenities, house
  rules and `chat_enabled`.
- Knowledge base (`kb_document`): title and body for a whole property (`property_unit_id` null) or one
  unit. The owner and staff add and edit, the owner deletes. No embeddings or `content_hash` yet (M1.4).
- Optimistic locking: each form carries the row's `updated_at` exactly as Postgres returned it. The save
  is `UPDATE ... WHERE id = $id AND updated_at = $loaded RETURNING ...`. Zero rows means a conflict
  ("Someone else changed this. Reload to see their version.") or a deleted row, and the user's input is kept.
- Reload: the conflict message's Reload button calls `router.refresh()`. Once the server returns a newer
  `updated_at` than the one the form holds, the form switches to the server's values and version
  (`formView` in `apps/web/src/lib/form-state.ts`); until then the user's input is kept.
- A missing or blank `loaded_updated_at` returns "This form is out of date. Reload and try again."
  (`STALE_FORM_TEXT` in `apps/web/src/lib/optimistic-update.ts`) without a database call.
- `tenant_id` is never read from a form: on create it comes from the caller's owned membership
  (property) or from the parent property row re-read under RLS (unit, kb entry).

Files:

- `supabase/migrations/20261214124533_property_updated_at_unique_unit_name.sql`: `property.updated_at`
  with the `moddatetime` trigger, and `property_unit_property_id_name_key` UNIQUE `(property_id, name)`.
  Fails clearly (23505, lists the pairs) if duplicates exist.
- `supabase/migrations/20261214124536_public_unit_fields.sql`: recreates `get_public_unit` with a fixed
  column list that adds `type, description, max_guests, nightly_price_cents, currency, check_in_time,
check_out_time, amenities, house_rules`. Never returns `ical_export_token`, `content_hash`,
  `embedded_hash`, `embedding`, `tenant_id`.
- `supabase/migrations/20261216225247_availability_quote_follow_ups.sql`: recreates `get_public_unit`
  again with two more columns, `timezone` and `has_calendar_feeds` (issue #114); still never returns
  the iCal token, hashes, embeddings or `tenant_id`.
- `supabase/seed.sql`: richer demo units and a second host (`host-b@test.local`, tenant "Second Host").
- `apps/web/src/lib/host-content.ts`: data functions shared by the server actions and the integration test.
- `apps/web/src/lib/optimistic-update.ts`: `updateWithVersion`. Passes `updated_at` through untouched
  (no `Date` round trip, which would lose microseconds and make every save a conflict).
- `apps/web/src/lib/form-values.ts`, `form-state.ts`, `db-errors.ts`, `permissions.ts`, `timezones.ts`,
  `unit-display.ts`: form parsing and validation, action state, error mapping (including the duplicate
  unit name message), owner versus staff helpers, IANA zone options, public page formatting.
- `apps/web/src/lib/routes.ts`: dashboard content paths (`propertyPath`, `newUnitPath`, `unitPath`,
  `kbPath`, ...).
- `apps/web/src/app/dashboard/properties/`, `units/`, `kb/`: pages and server actions.
- `apps/web/src/app/dashboard/property-form.tsx`, `unit-form.tsx`, `kb-form.tsx`: client forms using `useActionState`.
- `apps/web/src/app/stay/[unitId]/page.tsx`: renders the public listing fields.

## How to Use

1. Sign in as a host and open `/dashboard`.
2. Create a property (owner), then add units and knowledge base entries from the property page.
3. Edit any item and save. On a conflict, click Reload: the form shows the latest saved version; reapply the change and save.
4. Open `/stay/<unitId>` to see the public listing.

## Configuration

None. The time zone defaults to the browser's zone on create.

## Testing

- pgTAP: `supabase/tests/host_b_isolation.test.sql`, `unit_name_unique.test.sql`, `optimistic_update.test.sql`, `get_public_unit.test.sql`.
- Vitest unit tests next to each lib, action and page (`*.unit.test.ts`).
- `apps/web/tests/integration/host-content.integration.test.ts`: real lost-update race, duplicate name,
  staff versus owner, against the local Supabase.
- The integration tests (`host-content.integration.test.ts`, `login.integration.test.ts`) delete the
  properties they create in a `finally` block, which cascades their units, kb entries and conversations,
  so repeated runs leave the `property` and `property_unit` counts unchanged.

## Notes

- The change also touches the database (`supabase/`); this doc sits with `apps/web`, which holds most of it.
- Hosted-style rename of existing duplicates is deliberately not done; local data is rebuilt by `supabase db reset`.
