# Feature: M1.1 Host edits property, units and knowledge base

## Metadata

issue_number: `26`
adw_id: `fdfdfa55`
issue_json: `{"number":26,"title":"M1.1 Host edits property, units and knowledge base","body":"Blocked by #24 (merged in PR #25). Dashboard pages in apps/web to create and edit a property (name, address, IANA time zone defaulting to the browser zone), units (name, type, description, max guests, nightly price and currency, check-in and check-out times, amenities, house rules, chat_enabled) and kb_document entries (title, body, applies to the whole property or one unit). Only owners see delete buttons; staff create and edit where RLS allows. Deleting a unit asks for confirmation: \"Guests will no longer be able to message about this unit.\" tenant_id always comes from the server side. Optimistic locking on property, property_unit and kb_document via updated_at (add updated_at plus trigger to property); zero rows updated shows \"Someone else changed this. Reload to see their version.\" (or not found) and keeps the input; updated_at passed as the exact Postgres string, never through a JS Date. New UNIQUE property_unit (property_id, name), duplicates handled by the migration, form shows \"A unit with this name already exists in this property\" on 23505 for that constraint. get_public_unit dropped and recreated with the public unit fields (never ical_export_token, hashes, embeddings), shown on /stay/[unitId]. Seed a second host host-b@test.local, tenant \"Second Host\", one property, two units. Acceptance: pgTAP isolation host B vs host A (select, insert naming A's property_id or tenant_id, update, delete), staff cannot delete, UNIQUE unit name, get_public_unit secret-free; web tests for create and edit, owner vs staff buttons, lost update conflict, duplicate unit name message, /stay shows new fields; all tests and build pass."}`

## Feature Description

The first slice of the M1 walking skeleton (`docs/design/multi-tenant.md` section 9, M1 row and
"Hosts and guests"). Today a host can only list a business (`create_tenant`) and toggle the AI chat
per unit; properties and units exist only in the seed or through raw PostgREST calls. This feature
gives the host dashboard (`apps/web`) real editing:

- **Property**: create (owner) and edit (owner and staff) the name, address and time zone. The time
  zone is a `<select>` of IANA zones that defaults to the browser's zone on create.
- **Units**: create (owner) and edit (owner and staff) name, type, description, max guests, nightly
  price and currency, check-in and check-out times, amenities, house rules and the chat switch
  (`chat_enabled`). Delete (owner only) behind a confirmation that says "Guests will no longer be
  able to message about this unit."
- **Knowledge base** (`kb_document`): add and edit (owner and staff), delete (owner only) a title
  and body that applies either to the whole property (`property_unit_id` null) or to one unit of it.
  No embeddings and no `content_hash` (M1.4).
- **Optimistic locking**: every edit form carries the row's `updated_at` exactly as Postgres
  returned it; the save is `UPDATE ... WHERE id = $id AND updated_at = $loaded RETURNING ...`. A lost
  race shows "Someone else changed this. Reload to see their version." and keeps the user's input.
- **Unique unit names per property**: a new UNIQUE `property_unit (property_id, name)`, surfaced in
  the form as "A unit with this name already exists in this property".
- **Public unit page**: `get_public_unit` returns the public listing fields and `/stay/[unitId]`
  shows them; secret columns stay out by a fixed column list.
- **Seed**: a second host (`host-b@test.local`, tenant "Second Host") for hand isolation checks.

RLS stays the real guard everywhere; the UI only hides what RLS would refuse.

## User Story

As a host (tenant owner or staff member)
I want to create and edit my property, its units and the knowledge base text in the dashboard
So that guests see accurate listings and, from M1.4 on, the agent answers from my own content, without two colleagues silently overwriting each other's edits

## Problem Statement

M1 needs real tenant content (properties, units, knowledge base) entered by hosts, but the web app
has no way to create or edit any of it. Without optimistic locking, two members editing the same
row would silently lose one edit. Without a unique unit name per property, the agent cannot ask a
guest "which unit?" unambiguously and a double click creates two identical units. The public unit
page shows only names, so guests learn nothing about the place. Manual isolation testing needs a
second seeded host.

## Solution Statement

1. **Database (two new migrations, never editing applied ones)**:
   - `property.updated_at timestamptz not null default now()` with a
     `property_set_updated_at` trigger (`extensions.moddatetime (updated_at)`, the same trigger
     `property_unit` and `kb_document` use).
   - A guard that raises a clear error listing any duplicate `(property_id, name)` pairs (decision:
     **fail clearly**, never rename silently), then
     `constraint property_unit_property_id_name_key unique (property_id, name)`.
   - `drop function public.get_public_unit(uuid)` and recreate it with an explicit, fixed column
     list: the five existing columns plus `type, description, max_guests, nightly_price_cents,
currency, check_in_time, check_out_time, amenities, house_rules`. Same `security definer`,
     empty `search_path`, same grants.
2. **Web data layer** (`apps/web/src/lib/`, pure TypeScript functions that take a
   `SupabaseClient`, shared by the server actions and the integration test, like `profiles.ts`):
   form parsing and validation, an `updateWithVersion` helper that implements the versioned update
   and the conflict / not found re-read, a duplicate-unit-name detector, role helpers and time zone
   options.
3. **Web pages and server actions** under `/dashboard` (already protected by the proxy): property
   create and edit, unit create and edit and delete, knowledge base create and edit and delete.
   Forms are small client components using `useActionState`; every write is a server action acting
   as the logged-in user. `tenant_id` is never read from the form: on create it comes from the
   caller's owned membership (property) or from the parent property row re-read under RLS (unit, kb
   entry).
4. **Public page**: `/stay/[unitId]` renders the new fields with pure formatting helpers.
5. **Seed**: second host, tenant, property, two units; richer demo fields on the existing units.
6. **Tests**: new pgTAP files (host B vs host A isolation, unit name UNIQUE, property `updated_at`,
   optimistic update at SQL level), updated `get_public_unit` pgTAP test, Vitest unit tests for the
   helpers, actions and pages, and a new web integration test against local Supabase for the real
   lost-update race, duplicate name and staff vs owner behaviour.

## Relevant Files

Use these files to implement the feature:

- `README.md`: repository overview (read first).
- `AGENTS.md`: yarn only, conventional commits, lefthook, documentation convention.
- `.adw/project.md`: commands, protected actions (never edit an applied migration; local Supabase
  only; no service role key in `apps/web/src`; no em-dashes).
- `docs/conditional-docs.md`: documentation index; gets a new `apps/web` entry.
- `docs/design/multi-tenant.md`: section 9 (M1 row, "Hosts and guests"), D1 (tenant_id on every
  row, RLS), D2 (UNIQUE table, composite foreign keys, money as integer cents), D4 (policy shapes).
- `apps/web/AGENTS.md`: anon key plus session only, every write through a server action, never send
  `tenant_id`/`property_id` as data from the browser, no tenant filter where RLS decides,
  `supabaseEnv()` at call time, `isUuid` on route ids, integration tests local-only and skippable.
- `apps/web/app_docs/login.md`: `get_public_unit` contract, demo seed, test layout (matches the
  conditions "When calling ... get_public_unit", "When adding a public read path for unit or
  property data", "When using or changing the demo seed").
- `supabase/app_docs/tenant-core-schema.md`: tenant table rules, owner vs staff, pgTAP isolation
  test conventions (matches "When adding or changing a tenant table ... or a migration", "When
  writing a pgTAP isolation test").
- `supabase/app_docs/guest-conversation-agent-rls.md`: `kb_document` policies and chat
  availability (matches "When inserting ... knowledge base entries", "When touching chat
  availability (`chat_enabled` ...)").
- `supabase/migrations/20261210140106_tenant_core_schema.sql`: `property` and `property_unit`
  columns, the `moddatetime` trigger pattern (`property_unit_set_updated_at`).
- `supabase/migrations/20261210140108_tenant_core_rls.sql`: property and unit policies (members
  read and update, owners insert and delete).
- `supabase/migrations/20261210174336_tenant_core_invariants.sql`: `tenant_id` immutability
  triggers.
- `supabase/migrations/20261210205600_guest_conversation_schema.sql`: `kb_document` table and
  composite foreign keys `(tenant_id, property_id)` and `(tenant_id, property_id,
property_unit_id)`.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql`: `kb_document` policies (members
  select, insert, update; owners delete).
- `supabase/migrations/20261213154207_close_guest_side_holes.sql`: `property_unit.type` check
  (`room`, `apartment`, `studio`, `house`); deleting a unit nulls `conversation.property_unit_id`.
- `supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql`: current
  `get_public_unit` (drop and recreate pattern, grants), `chat_enabled`, `unit_chat_available`.
- `supabase/migrations/20261214122144_guest_message_insert_rechecks_chat.sql`: #24, guests post no
  new message once the unit link is null (the reason behind the delete confirmation text).
- `supabase/seed.sql`: demo tenant; extend with host B.
- `supabase/tests/00000-test-helpers.sql`: `tests.seed_two_tenants`, `tests.authenticate_as`,
  fixed fixture UUIDs.
- `supabase/tests/get_public_unit.test.sql`: asserts the exact output columns; must be updated.
- `supabase/tests/property.test.sql`, `supabase/tests/property_unit.test.sql`,
  `supabase/tests/kb_document.test.sql`: existing tenant A perspective tests; structure to copy.
- `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/app/dashboard/actions.ts`: current
  dashboard (tenant list, unit list, chat toggle); extend with property links and create buttons.
- `apps/web/src/app/host/start/actions.ts`, `apps/web/src/app/host/start/list-property-form.tsx`:
  the existing `useActionState` server action and form pattern to copy.
- `apps/web/src/app/stay/[unitId]/page.tsx`, `apps/web/src/app/stay/[unitId]/page.unit.test.ts`:
  public unit page and its mocked-client render test to extend.
- `apps/web/src/app/chats/page.tsx`: also calls `get_public_unit` (reads names only; keep working).
- `apps/web/src/lib/profiles.ts`: data loader pattern (functions taking a `SupabaseClient`, shared
  by pages and integration test).
- `apps/web/src/lib/routes.ts`: shared path builders; add dashboard paths.
- `apps/web/src/lib/uuid.ts`: `isUuid` for route ids and form-picked ids.
- `apps/web/src/lib/supabase/server.ts`: `createClient()` acting as the user.
- `apps/web/tests/integration/local-supabase.ts`, `apps/web/tests/integration/demo-seed.ts`,
  `apps/web/tests/integration/login.integration.test.ts`: local Supabase helpers, OTP login, seed
  ids; `login.integration.test.ts` asserts the full `get_public_unit` row and must be updated.
- `apps/web/vitest.config.ts`: test globs (`src/**/*.unit.test.ts`,
  `tests/**/*.integration.test.ts`); unit tests are `.ts`, so render with `React.createElement`.
- `knip.json`: `apps/web` entries; new files must all be imported or be tests.
- `apps/web/README.md`: pages list (update in the documentation step).

### New Files

- `supabase/migrations/<timestamp>_property_updated_at_unique_unit_name.sql`: created with
  `yarn supabase migration new property_updated_at_unique_unit_name`.
- `supabase/migrations/<timestamp>_public_unit_fields.sql`: created with
  `yarn supabase migration new public_unit_fields` (after the first, so it sorts later).
- `supabase/tests/host_b_isolation.test.sql`: host B vs host A for property, units, kb entries.
- `supabase/tests/unit_name_unique.test.sql`: UNIQUE `(property_id, name)`.
- `supabase/tests/optimistic_update.test.sql`: `property.updated_at` trigger and the versioned
  update on all three tables.
- `apps/web/src/lib/form-values.ts` + `form-values.unit.test.ts`: parse and validate property, unit
  and kb form data (price to cents, times, amenities, type, currency, lengths).
- `apps/web/src/lib/optimistic-update.ts` + `optimistic-update.unit.test.ts`: `updateWithVersion`
  and the conflict / not found texts.
- `apps/web/src/lib/db-errors.ts` + `db-errors.unit.test.ts`: `isDuplicateUnitName(error)`.
- `apps/web/src/lib/permissions.ts` + `permissions.unit.test.ts`: `canDelete`, `canCreateProperty`,
  `canCreateUnit`, `canCreateKb` from a role.
- `apps/web/src/lib/timezones.ts` + `timezones.unit.test.ts`: IANA option list.
- `apps/web/src/lib/unit-display.ts` + `unit-display.unit.test.ts`: price, time, type formatting
  for `/stay` and the dashboard.
- `apps/web/src/lib/host-content.ts`: data functions (load property with role, create and update
  property, unit, kb entry, delete unit and kb entry) taking a `SupabaseClient`.
- `apps/web/src/app/dashboard/properties/new/page.tsx`: create property (owner only).
- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx`: edit property, list units and kb
  entries, role-based buttons.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.unit.test.ts`: owner vs staff buttons.
- `apps/web/src/app/dashboard/properties/[propertyId]/units/new/page.tsx`: create unit (owner).
- `apps/web/src/app/dashboard/properties/[propertyId]/kb/new/page.tsx`: create kb entry.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx` + `page.unit.test.ts`: edit unit, owner-only
  delete with confirmation.
- `apps/web/src/app/dashboard/kb/[kbId]/page.tsx`: edit kb entry, owner-only delete.
- `apps/web/src/app/dashboard/properties/actions.ts` + `actions.unit.test.ts`: property server
  actions.
- `apps/web/src/app/dashboard/units/actions.ts` + `actions.unit.test.ts`: unit server actions.
- `apps/web/src/app/dashboard/kb/actions.ts` + `actions.unit.test.ts`: kb server actions.
- `apps/web/src/app/dashboard/property-form.tsx`, `unit-form.tsx`, `kb-form.tsx`: client forms
  (`"use client"`, `useActionState`).
- `apps/web/tests/integration/host-content.integration.test.ts`: real create, edit, lost update,
  duplicate name, owner vs staff, host isolation through the API.
- `apps/web/app_docs/host-content-editing.md`: feature doc (documentation step).

## Implementation Plan

### Phase 1: Foundation

Database first, because the web code and its tests depend on the new column, constraint and
function shape. Two migrations, the seed, and pgTAP tests (including the updated
`get_public_unit.test.sql`), validated with `yarn supabase db reset` and `yarn supabase test db`.

### Phase 2: Core Implementation

Pure libraries in `apps/web/src/lib/` with unit tests (form parsing, versioned update, duplicate
name detection, permissions, time zones, display formatting), then `host-content.ts` data
functions, then server actions and pages and client forms under `/dashboard`.

### Phase 3: Integration

Link the new pages from the existing dashboard, extend `/stay/[unitId]`, update the existing tests
that assert the old `get_public_unit` shape, add the web integration test, document, and run the
full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the conventions

- Read `AGENTS.md`, `apps/web/AGENTS.md`, `apps/web/app_docs/login.md`,
  `supabase/app_docs/tenant-core-schema.md`, `supabase/app_docs/guest-conversation-agent-rls.md`
  and section 9 plus D1, D2, D4 of `docs/design/multi-tenant.md`.
- No em-dashes in any file written by this feature.

### 2. Migration: property `updated_at` and UNIQUE unit name

- `yarn supabase migration new property_updated_at_unique_unit_name` (never edit an applied
  migration). Header comment names issue #26 and the decisions.
- `alter table public.property add column updated_at timestamptz not null default now();`
- `create trigger property_set_updated_at before update on public.property for each row execute
procedure extensions.moddatetime (updated_at);` (same as `property_unit_set_updated_at`).
- Duplicate guard, decision **fail clearly** (documented in the migration header and the feature
  doc): a `do $$ ... $$` block that aggregates `property_id, name, count(*)` having `count(*) > 1`
  and, if any, `raise exception` with errcode `23505`, a message listing the pairs, and a hint
  "rename the duplicate units, then rerun the migration". Rationale: the seed has no duplicates,
  `supabase db reset` rebuilds from migrations before the seed runs, no hosted project exists, and
  a silent rename would change listing names guests see.
- `alter table public.property_unit add constraint property_unit_property_id_name_key unique
(property_id, name);` with a comment explaining why (the agent asks guests which unit; a double
  click must not create two units). Name comparison is exact (case and spaces as stored); the web
  action trims the name before saving.
- `comment on column public.property.updated_at` (optimistic locking version).

### 3. Migration: `get_public_unit` with the public unit fields

- `yarn supabase migration new public_unit_fields`.
- `drop function public.get_public_unit(uuid);` then `create function public.get_public_unit(unit_id
uuid) returns table (id uuid, name text, property_id uuid, property_name text, chat_available
boolean, type text, description text, max_guests integer, nightly_price_cents integer, currency
text, check_in_time time, check_out_time time, amenities text[], house_rules text)`,
  `language sql stable security definer set search_path = ''`, the same joins as today, selecting
  each column explicitly (never `pu.*`). Comment lists what must never be added:
  `ical_export_token`, `content_hash`, `embedded_hash`, `embedding`, `tenant_id`, cancellation
  policy (M4).
- `revoke all ... from public; grant execute ... to anon, authenticated;`.
- `apps/web/src/app/chats/page.tsx` reads only names from it; no change needed there beyond the
  typecheck still passing.

### 4. Seed: second host and richer demo units

- In `supabase/seed.sql`, update the header table and add (fixed UUIDs in the same `5eed` scheme):
  user `5eed0000-0000-4000-8000-0000000000b1` `host-b@test.local` (auth.users plus
  auth.identities, same columns and `''` token columns as host A), tenant
  `5eed0000-0000-4000-8000-000000000002` "Second Host" plan `pro`, owner membership, property
  `5eed0000-0000-4000-8000-000000000012` "Second House" `Europe/Madrid`, units
  `5eed0000-0000-4000-8000-000000000023` "Loft" (apartment, chat_enabled true) and
  `5eed0000-0000-4000-8000-000000000024` "Garden Room" (room, chat off).
- Give the demo units public fields (description, check-in `15:00`, check-out `11:00`, amenities,
  house rules) so `/stay` shows them by hand. Optionally one `kb_document` per tenant (whole
  property) for manual edit checks.
- Extend `apps/web/tests/integration/demo-seed.ts` with the host B ids and email.

### 5. pgTAP: update `get_public_unit.test.sql`

- Update the two `results_eq` rows to the new 14-column shape (values from
  `tests.seed_two_tenants`: type `apartment`, max guests, prices, `EUR`, nulls, `'{}'::text[]`), or
  select the old five columns explicitly plus a separate assertion on the new ones.
- Update the `proargnames` and `proargmodes` assertions to the new exact list.
- Add: no output column is named `ical_export_token`, `content_hash`, `embedded_hash`,
  `embedding`, `tenant_id`, `cancellation_policy_type` or `cancellation_policy_text` (assert on
  `proargnames` with `&&`), and the function's return type contains no `vector` column
  (`proallargtypes` does not contain `'extensions.vector'::regtype`).
- Add: anon reads the description, amenities and times of a unit after they are set.

### 6. pgTAP: `supabase/tests/host_b_isolation.test.sql`

Using `tests.seed_two_tenants()`, acting as owner B (`...0000000000b1`), plus staff A for deletes:

- select: owner B sees no property, unit or kb entry of tenant A (by id and in full lists).
- insert property naming tenant A: `42501`.
- insert unit with `tenant_id` A and `property_id` A: `42501`; with `tenant_id` B and
  `property_id` A: `23503` (composite foreign key) and nothing is created.
- insert kb entry with `tenant_id` A: `42501`; with `tenant_id` B and `property_id` A: `23503`;
  with tenant B, property B and `property_unit_id` of unit A: `23503`.
- update A's property, unit, kb entry: affects 0 rows (`update ... returning` is empty), rows
  unchanged when read back as postgres.
- delete A's property, unit, kb entry: affects 0 rows, rows still exist.
- staff A cannot delete a property, a unit or a kb entry of tenant A (0 rows, rows still exist);
  owner A can delete a unit and a kb entry (positive control).
- Comment at the top explains it mirrors the existing tenant A perspective files from the other
  side, as the issue's acceptance asks.

### 7. pgTAP: `supabase/tests/unit_name_unique.test.sql`

- `col_is_unique('public', 'property_unit', array['property_id', 'name'], ...)`.
- As owner A: inserting a second "Unit A" into property A throws `23505` and
  `throws_ok(..., '23505', 'duplicate key value violates unique constraint
"property_unit_property_id_name_key"', ...)` so the constraint name is pinned.
- Renaming another unit of property A to "Unit A" (update) throws `23505`.
- As owner B: a unit named "Unit A" in property B is accepted (same name, other property).
- As owner A: a second property of tenant A may also have a "Unit A".

### 8. pgTAP: `supabase/tests/optimistic_update.test.sql`

- `has_column('public', 'property', 'updated_at')`, `col_not_null`, `has_trigger('public',
'property', 'property_set_updated_at')`.
- Insert a property, a unit and a kb entry of tenant A with `updated_at = '2000-01-01
00:00:00.123456+00'` (microseconds on purpose).
- For each table as staff A: the first `update ... where id = $id and updated_at = '2000-01-01
00:00:00.123456+00' returning id` returns one row and `updated_at` advances; the second identical
  versioned update returns no row and the value from the first update is kept.
- A versioned update with the millisecond-truncated value `'2000-01-01 00:00:00.123+00'` matches
  no row (documents why the web must not round-trip through `Date`).
- `property.created_at` does not change on update.

### 9. Run the database checks

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix until green. Leave
  Supabase running.

### 10. Web lib: form parsing (`src/lib/form-values.ts`)

- `parsePropertyForm(formData)`: `name` trimmed 1..200, `address` trimmed, empty to null, max 500,
  `timezone` non-empty and in `timeZoneOptions()` (the database CHECK stays the final word).
- `parseUnitForm(formData)`: `name` trimmed 1..200; `type` one of `UNIT_TYPES = ["room",
"apartment", "studio", "house"]`; `description` empty to null; `max_guests` integer 1..100;
  `nightly_price` decimal string with at most two decimals, `>= 0`, converted to integer cents by
  string arithmetic (no float multiplication: `"120.5"` to `12050`, `"0.29"` to `29`); `currency`
  one of a fixed list (`EUR`, `USD`, `GBP`, `CHF`, `CAD`, `AUD`, all two-decimal currencies);
  `check_in_time`/`check_out_time` `HH:MM` or empty to null; `amenities` textarea split on new
  lines, trimmed, empties dropped, duplicates dropped, each at most 100 characters, at most 50;
  `house_rules` empty to null; `chat_enabled` checkbox `"on"` to true.
- `parseKbForm(formData)`: `title` trimmed 1..200, `body` trimmed 1..20000, `applies_to` empty
  string to `null` (whole property) or a uuid (`isUuid`), else an error.
- Each returns `{ ok: true, value } | { ok: false, error, values }` where `values` is the raw
  string map of what the user typed. None of them reads `tenant_id`, `property_id` or `id`.
- Unit tests for every rule, including that a `tenant_id` field in the form is ignored.

### 11. Web lib: versioned update (`src/lib/optimistic-update.ts`)

- Exported texts: `CONFLICT_TEXT = "Someone else changed this. Reload to see their version."`,
  `NOT_FOUND_TEXT = "This item was not found. It may have been deleted."`.
- `updateWithVersion<T>(supabase, table: "property" | "property_unit" | "kb_document", id,
loadedUpdatedAt: string, patch, columns: string)`:
  `supabase.from(table).update(patch).eq("id", id).eq("updated_at", loadedUpdatedAt)
.select(columns)`. One row: `{ status: "saved", row }` (the row carries the new `updated_at`
  string). Zero rows: re-read `select("id").eq("id", id).maybeSingle()`; a row is
  `{ status: "conflict" }`, none (deleted or hidden by RLS) is `{ status: "not_found" }`. A
  PostgREST error is `{ status: "error", error }` for the caller to map (duplicate name, foreign
  key).
- `loadedUpdatedAt` is a `string` typed parameter and is passed through untouched: no `new Date`,
  no `toISOString`, no reformatting. A code comment says why (Postgres microseconds vs `Date`
  milliseconds).
- Unit tests with a recording fake client: the `updated_at` filter receives the exact input string
  (`"2026-12-14T10:11:12.123456+00:00"`), the three outcomes map correctly, and the patch is
  forwarded unchanged.

### 12. Web lib: errors, permissions, time zones, display

- `src/lib/db-errors.ts`: `UNIT_NAME_CONSTRAINT = "property_unit_property_id_name_key"`,
  `DUPLICATE_UNIT_NAME_TEXT = "A unit with this name already exists in this property"`,
  `isDuplicateUnitName(error)`: `error.code === "23505"` and the message contains the quoted
  constraint identifier `"property_unit_property_id_name_key"`. PostgREST exposes no separate
  constraint field; matching the identifier (not the English wording) is the closest to "by code
  and constraint name". Unit tests: matches that error; does not match `23505` on
  `property_unit_ical_export_token_key`; does not match other codes.
- `src/lib/permissions.ts`: `type MemberRole = "owner" | "staff"`; `canDelete(role)`,
  `canCreateProperty(role)`, `canCreateUnit(role)` true for owner only (mirrors RLS);
  `canCreateKb(role)` and `canEdit(role)` true for both. Unit tests.
- `src/lib/timezones.ts`: `timeZoneOptions(current?: string)`: `Intl.supportedValuesOf("timeZone")`
  plus `"UTC"`, sorted, deduplicated, always including `current` when given (an existing value the
  runtime does not list stays selectable). Unit tests.
- `src/lib/unit-display.ts`: `formatPrice(cents, currency)` via `Intl.NumberFormat("en", { style:
"currency", currency })` on `cents / 100`; `formatTime("15:00:00")` to `"15:00"`, null to null;
  `UNIT_TYPE_LABELS`. Unit tests.
- Add dashboard path builders to `src/lib/routes.ts` (`propertyPath(id)`, `unitPath(id)`,
  `kbPath(id)`, `newPropertyPath`, `newUnitPath(propertyId)`, `newKbPath(propertyId)`) with tests in
  `routes.unit.test.ts`. All are under `/dashboard`, already protected.

### 13. Web lib: data functions (`src/lib/host-content.ts`)

All take a `SupabaseClient` acting as the user; no tenant filter where RLS decides.

- `loadMemberships(supabase, userId)`: `tenant_member` rows `(tenant_id, role)` filtered by
  `user_id` (required: members see every membership of their tenants). Add to `profiles.ts` if it
  fits better there.
- `loadPropertyForEdit(supabase, propertyId)`: `property` `id, tenant_id, name, address, timezone,
updated_at` plus its units (`id, name, chat_enabled, updated_at`) and kb entries (`id, title,
property_unit_id, kind, updated_at`), or null when RLS hides it.
- `createProperty(supabase, userId, value)`: `tenant_id` is the caller's owned tenant read from
  `tenant_member` (`role = 'owner'`, a login owns at most one); none means "Only owners can add a
  property" (RLS would refuse anyway). Returns the new id.
- `createUnit(supabase, propertyId, value)`: re-read `property` `id, tenant_id` by id under RLS
  (none: not found); insert with that row's `tenant_id` and `id`. Returns the new id or the
  PostgREST error.
- `createKbEntry(supabase, propertyId, value)`: same parent re-read; if `applies_to` is a unit id,
  re-read `property_unit` with `.eq("id", unitId).eq("property_id", propertyId)` under RLS (none:
  "That unit is not part of this property"); the composite foreign key is the final guard.
- `updateProperty`, `updateUnit`, `updateKbEntry`: build the patch from the parsed value only
  (never `tenant_id`, `property_id`, `id`, hashes, embeddings, `kind`), call `updateWithVersion`.
  `updateKbEntry` validates a changed `property_unit_id` the same way as create.
- `deleteUnit`, `deleteKbEntry`: `.delete().eq("id", id).select("id")`; zero rows means "not found
  or not allowed" (staff delete is a silent 0 under RLS).

### 14. Server actions

Thin wrappers in `src/app/dashboard/properties/actions.ts`, `src/app/dashboard/units/actions.ts`,
`src/app/dashboard/kb/actions.ts` (`"use server"`, `createClient()`, `isUuid` on every id, parse
form, call `host-content.ts`, map the result, `revalidatePath`, `redirect` after create and delete).

- State type `{ status: "idle" | "saved" | "error" | "conflict" | "not_found", message?: string,
values?: Record<string, string>, updatedAt?: string }`.
- On `conflict`: `message: CONFLICT_TEXT`, `values` = what the user submitted, `updatedAt` stays
  the originally loaded value (so a second click still conflicts instead of overwriting; the user
  must reload). On `saved`: `updatedAt` = the new string from the returned row.
- Unit create and update: `isDuplicateUnitName(error)` maps to `DUPLICATE_UNIT_NAME_TEXT` with the
  user's values kept. Foreign key `23503` on kb maps to "That unit is not part of this property".
- Ids: the property id for a create and the row id for an edit are bound from the route param in
  the server component (`action.bind(null, id)`); they are ids of what the user picked, always
  re-read under RLS, never trusted for `tenant_id`. The loaded `updated_at` travels as a hidden
  input `loaded_updated_at` and is read with `formData.get(...)` as a string.
- Unit tests (`actions.unit.test.ts`, mocking `@/lib/supabase/server`, `next/cache`,
  `next/navigation` like `stay/[unitId]/page.unit.test.ts`):
  - create unit inserts `tenant_id` from the parent property row even when the form contains a
    forged `tenant_id` and `property_id`;
  - update unit with a version mismatch returns `conflict`, the conflict text and the submitted
    values, and issues no second write;
  - duplicate unit name returns the duplicate text with the user's values;
  - create kb with `applies_to` empty stores `property_unit_id: null`;
  - delete returning zero rows reports not found.

### 15. Client forms

- `src/app/dashboard/property-form.tsx`, `unit-form.tsx`, `kb-form.tsx`: `"use client"`,
  `useActionState`, copied from `list-property-form.tsx`.
- React 19 resets an uncontrolled form after an action finishes. To keep the user's input on a
  conflict or error, render inputs with `defaultValue={state.values?.x ?? initial.x}` and give the
  `<form>` a `key` that changes on every response (for example a counter in the returned state), so
  it remounts with the returned values. Hidden input `loaded_updated_at` holds `state.updatedAt ??
initial.updated_at`.
- Errors in `<p role="alert">`; conflict text includes a "Reload" link to the same path.
- Property time zone: a `<select>` of `timeZoneOptions(initial.timezone)`. On create the default is
  the browser zone, read with `useSyncExternalStore(noop, () =>
Intl.DateTimeFormat().resolvedOptions().timeZone, () => null)` and a controlled value `picked ??
browserZone ?? "UTC"` (no `useEffect`, no hydration mismatch). On edit it is the stored zone.
- Unit form: type `<select>`, currency `<select>`, `<input type="number" step="0.01" min="0">` for
  the price (prefilled from cents with `(cents / 100).toFixed(2)`), `<input type="time">` for
  times (prefilled with `formatTime`), amenities textarea one per line, chat checkbox.
- Kb form: title, body textarea (`maxLength` 20000), "Applies to" `<select>` with "Whole property"
  (value `""`) and each unit of the property.

### 16. Pages

- `/dashboard` (`page.tsx`): per tenant, list properties (link to `propertyPath`) with the caller's
  role; "Add property" link only when `canCreateProperty(role)`. Keep the existing unit list and
  chat toggle.
- `/dashboard/properties/new`: owner gate (staff or non-member sees "Only owners can add a
  property" or is redirected to `/dashboard`); renders the property form.
- `/dashboard/properties/[propertyId]`: `isUuid` then `loadPropertyForEdit` (null: `notFound()`);
  role from memberships for the property's `tenant_id`; property edit form; units list with edit
  links and "Add unit" (owner only); kb list with edit links, scope label ("Whole property" or the
  unit name) and "Add entry" (owner and staff); delete buttons for kb entries only when
  `canDelete(role)`.
- `/dashboard/properties/[propertyId]/units/new`, `/dashboard/properties/[propertyId]/kb/new`: load
  the parent property under RLS (null: `notFound()`), render the form with the action bound to the
  property id.
- `/dashboard/units/[unitId]`: load the unit (all editable columns plus `updated_at`, never
  `ical_export_token`, hashes, embeddings) and the role; edit form; when `canDelete(role)`, a
  server-rendered `<details>` "Delete unit" block that shows `UNIT_DELETE_CONFIRM_TEXT = "Guests
will no longer be able to message about this unit."` (exported constant, plus a line that its
  knowledge base entries are deleted too) and a "Yes, delete this unit" submit bound to
  `deleteUnit`. Works without JavaScript.
- `/dashboard/kb/[kbId]`: load the entry and the property's units; edit form; owner-only delete.
- Page render tests (`.unit.test.ts`, mocked client, `renderToStaticMarkup` with
  `React.createElement` as needed):
  - `properties/[propertyId]/page.unit.test.ts`: owner sees "Add unit" and kb "Delete"; staff sees
    the edit forms and "Add entry" but no "Delete" and no "Add unit".
  - `units/[unitId]/page.unit.test.ts`: owner sees the confirmation text and the delete button;
    staff sees neither; an invalid id calls `notFound`.

### 17. Public unit page

- `src/app/stay/[unitId]/page.tsx`: extend the `PublicUnit` type with the new columns; render type
  label, description, "Up to N guests", price per night (`formatPrice`), check-in and check-out
  (`formatTime`, omitted when null), amenities as a list (omitted when empty), house rules.
- Extend `page.unit.test.ts`: the mocked `get_public_unit` row includes the new fields and a test
  asserts the rendered HTML contains the description, "Up to 4 guests", the formatted price, the
  times, an amenity and the house rules, and contains no `ical`/token text.

### 18. Integration test (`tests/integration/host-content.integration.test.ts`)

`describe.skipIf(!env)` like `login.integration.test.ts`, using `loginWithOtp` and fresh emails, the
`host-content.ts` functions directly (server actions need Next cookies):

- Owner creates a tenant (`create_tenant`), a property via `createProperty`, a unit via
  `createUnit`, a kb entry via `createKbEntry` (whole property) and one for the unit; reads them
  back.
- Lost update: load the unit once (`updated_at` string kept); `updateUnit` with that version
  succeeds; a second `updateUnit` with the same loaded version returns `conflict`; reading the row
  shows the first save's values. Same for the property and a kb entry.
- Duplicate name: creating a second unit with the same name in the same property returns an error
  for which `isDuplicateUnitName` is true; the same name in a second property succeeds.
- Staff: the owner inserts a `tenant_member` row with role `staff` for a second fresh login
  (owner insert policy allows it); staff can update the unit and add a kb entry, `deleteUnit` and
  `deleteKbEntry` as staff return not found and the rows still exist; `createUnit` as staff fails.
- Isolation: a second owner (host B) cannot load, update (`not_found`) or delete host A's rows, and
  `createUnit` against A's property id returns not found.
- Update `login.integration.test.ts` line ~76 to the new `get_public_unit` row shape and add host B
  seed ids to `requireDemoSeed` checks only if useful.

### 19. Browser review evidence (no E2E suite in this project)

The profile says E2E is `none` and the web dev server stays off, so there is no browser spec to add.
The reviewer checks from the diff, the plan and the test output. For when the app is run by hand
(`host@test.local`, `host-b@test.local` via Mailpit OTP, after `yarn supabase db reset`), the paths
and what they must show, desktop 1280x800 and mobile 375x812 (forms must stay usable on mobile):

- `/dashboard`: Demo Host with "Demo House" linked and "Add property" for the owner.
- `/dashboard/properties/5eed0000-0000-4000-8000-000000000011`: property form with name, address,
  time zone select set to `Europe/Lisbon`; units and kb lists with delete buttons (owner).
- `/dashboard/units/5eed0000-0000-4000-8000-000000000021`: unit form with all fields; expanding
  "Delete unit" shows "Guests will no longer be able to message about this unit."
- `/dashboard/properties/new`: time zone preselected to the browser's zone.
- `/stay/5eed0000-0000-4000-8000-000000000021` logged out: description, guests, price per night,
  check-in and check-out, amenities, house rules.
- Host B on host A's property URL: 404.

### 20. Documentation

- `apps/web/app_docs/host-content-editing.md`: pages, actions, `host-content.ts`, optimistic
  locking (exact string, conflict and not found texts, why the loaded version is kept on conflict,
  React 19 form reset), UNIQUE unit name and the fail-clearly duplicate guard, role rules, where
  `tenant_id` comes from, `get_public_unit` new columns and the never-return list, seed host B,
  tests and how to run them.
- Append an entry at the end of the `apps/web` section of `docs/conditional-docs.md` with two or
  three "when to read" conditions (editing property, unit or kb content in the dashboard; changing
  optimistic locking or `updateWithVersion`; changing `get_public_unit` columns or `/stay`).
- Update `apps/web/app_docs/login.md` (the `get_public_unit` columns and the seed section mention
  host B) and `supabase/app_docs/tenant-core-schema.md` (`property.updated_at`, UNIQUE
  `(property_id, name)`), and the pages list in `apps/web/README.md`.
- Add one rule to `apps/web/AGENTS.md`: edits use `updateWithVersion` with the loaded
  `updated_at` string, never a `Date`; a create derives `tenant_id` from the caller's owned
  membership or the parent row re-read under RLS.

### 21. Run the Validation Commands

- Run every command below from the worktree root, fix any failure, rerun until all pass.

## Testing Strategy

### Unit Tests

- `form-values.unit.test.ts`: price string to cents without float error, decimal limits, negative
  and non-numeric prices, max guests bounds, type and currency lists, `HH:MM` times and empty to
  null, amenities split/trim/dedupe/limits, kb `applies_to` empty or uuid or garbage, name and
  title trimming and length bounds, forged `tenant_id` ignored.
- `optimistic-update.unit.test.ts`: exact `updated_at` string forwarded, saved / conflict /
  not_found / error mapping.
- `db-errors.unit.test.ts`: duplicate unit name matched only by code `23505` plus the constraint
  identifier.
- `permissions.unit.test.ts`, `timezones.unit.test.ts`, `unit-display.unit.test.ts`,
  `routes.unit.test.ts` additions.
- `actions.unit.test.ts` for properties, units, kb: tenant from server side, conflict keeps values,
  duplicate name text, delete zero rows.
- Page render tests: owner vs staff buttons, unit delete confirmation text, `/stay` new fields.

### Test Coverage

- pgTAP `supabase/tests/host_b_isolation.test.sql`: host B cannot select, insert (naming A's
  `tenant_id` or A's `property_id` under B's tenant), update or delete A's property, units or kb
  entries, and staff cannot delete; today only the tenant A perspective is tested and the mixed
  `tenant_id` B plus `property_id` A insert is not.
- pgTAP `supabase/tests/unit_name_unique.test.sql`: fails without the new constraint (duplicate in
  the same property accepted today); pins the constraint name the web matches on.
- pgTAP `supabase/tests/optimistic_update.test.sql`: fails today (`property.updated_at` does not
  exist); proves a second versioned update from the same loaded version changes nothing and that a
  millisecond-truncated version never matches.
- pgTAP `supabase/tests/get_public_unit.test.sql` (updated): fails without the new migration
  (column list), and catches any future addition of a secret column.
- Vitest unit `src/lib/optimistic-update.unit.test.ts`: catches reformatting the version string or
  mis-mapping a zero-row update (silent lost update).
- Vitest unit `src/lib/db-errors.unit.test.ts` and `src/app/dashboard/units/actions.unit.test.ts`:
  the duplicate-name message and the conflict state that keeps user input; neither exists today.
- Vitest unit `src/app/dashboard/properties/[propertyId]/page.unit.test.ts` and
  `src/app/dashboard/units/[unitId]/page.unit.test.ts`: owner vs staff buttons and the delete
  confirmation text.
- Vitest unit `src/app/stay/[unitId]/page.unit.test.ts` (extended): the new public fields render.
- Vitest integration `tests/integration/host-content.integration.test.ts`: the real race through
  PostgREST (URL encoding of `+00:00` and microseconds), duplicate name 23505 shape from PostgREST,
  staff vs owner and host isolation end to end. Skips when local Supabase is not running.

### Edge Cases

- `updated_at` with microseconds and a `+00:00` offset in the PostgREST filter (URL encoding of `+`).
- Second save after a conflict without reloading still conflicts (loaded version kept).
- Saving a row that another member deleted meanwhile: "not found", input kept.
- Staff opening a unit page: no delete button; a forged delete request deletes nothing (RLS).
- Staff creating a unit or property: not offered; forged request refused by RLS, shown as an error.
- A login that is staff in tenant X and owner of tenant Y: role resolved per property's tenant.
- Unit name differing only by surrounding spaces (trimmed, so it collides); by case (allowed,
  documented).
- Kb entry pointing at a unit of another property of the same tenant (refused by the composite
  foreign key and the RLS re-read).
- Price `0`, `0.1`, `120.50`, `1e3`, `-1`, `12.345`; max guests `0`, `1.5`; empty times.
- Time zone not known to Postgres (CHECK `23514`) shown as a form error, not a crash.
- Deleting a unit with conversations: conversations stay with `property_unit_id` null (existing
  behaviour from #11/#24); its kb entries cascade.
- `/stay` for a unit with no description, no times, no amenities: those sections are omitted.
- The chat toggle on `/dashboard` changes `updated_at`, so an open unit form then conflicts
  (expected, documented).

## Acceptance Criteria

- A new migration adds `property.updated_at` with the `property_set_updated_at` moddatetime trigger;
  no applied migration is edited.
- A new migration adds UNIQUE `property_unit_property_id_name_key (property_id, name)`, preceded by a
  guard that fails clearly on existing duplicates; the choice is documented.
- `get_public_unit` is dropped and recreated with the five old columns plus `type, description,
max_guests, nightly_price_cents, currency, check_in_time, check_out_time, amenities,
house_rules`, explicit column list, security definer, empty search_path, anon and authenticated
  execute; it returns no `ical_export_token`, hash, embedding or `tenant_id`.
- An owner can create and edit a property (time zone select of IANA zones, browser zone default),
  create, edit and delete units (delete behind the confirmation text), and add, edit and delete kb
  entries scoped to the property or one unit. Staff can edit property and units and add and edit kb
  entries, and see no delete buttons and no create buttons RLS would refuse.
- No server action reads `tenant_id` from the form; it comes from the owned membership or the parent
  row read under RLS.
- Two saves from the same loaded version: the first wins, the second shows "Someone else changed
  this. Reload to see their version.", keeps the input and changes nothing. A deleted or hidden row
  shows not found. `updated_at` never passes through a JavaScript `Date`.
- A duplicate unit name in the same property shows "A unit with this name already exists in this
  property"; the same name in another property is accepted.
- `/stay/[unitId]` shows the new public fields.
- `supabase/seed.sql` adds `host-b@test.local`, tenant "Second Host", one property, two units.
- pgTAP: host B isolation, staff cannot delete, UNIQUE unit name, `get_public_unit` secret-free,
  optimistic update; all existing pgTAP tests pass.
- Web unit and integration tests above pass; all existing tests, typecheck, lint, prettier, knip
  and build pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - new pages, actions, libs and the changed
  `get_public_unit` row type compile.
- `yarn turbo run lint --filter=./apps/web` - lint rules (security, Next, prettier config) on the
  new code.
- `yarn prettier --check .` - formatting of every changed file, SQL docs and markdown included.
- `yarn knip` - no unused exports or files among the new libs, forms and constants.
- `yarn turbo run test --filter=./apps/web` - unit tests, plus the integration tests when local
  Supabase is running (run after the database steps below so they do not skip).
- `yarn turbo run build --filter=./apps/web` - Next build of the new routes without env.
- `yarn turbo run build` - unfiltered build, since `supabase/` also changed.
- `yarn supabase start` - local database (idempotent, ports 5453x).
- `yarn supabase db reset` - applies both new migrations from scratch and loads the extended seed
  (proves the duplicate guard passes on clean data and the seed respects the new UNIQUE).
- `yarn supabase test db` - every pgTAP file, new and existing.
- `yarn turbo run test --filter=./apps/web` - rerun with Supabase up so
  `host-content.integration.test.ts` and `login.integration.test.ts` actually run against the reset
  database.

## Notes

- No new dependency. `Intl.supportedValuesOf("timeZone")` is built into Node 24 and modern
  browsers; the TypeScript `lib` already includes `esnext`.
- Duplicate unit names: the migration **fails clearly** rather than renaming. Local data is rebuilt
  by `supabase db reset` (migrations run before the seed), there is no hosted project, and an
  automatic rename would silently change names guests see.
- PostgREST returns no separate constraint name field, so `isDuplicateUnitName` matches error code
  `23505` plus the quoted constraint identifier in the error, not the English wording. The pgTAP
  test pins the identifier so a rename breaks a test, not production silently.
- The property id bound to a create action and the row id bound to an edit action are ids of what
  the user picked; they are re-read under RLS and `tenant_id` always comes from that row or the
  caller's owned membership. The composite foreign keys are the final guard.
- Out of scope: property delete (cascades conversations; needs its own confirmation design),
  cancellation policy (M4), iCal (M3), photos, embeddings and `content_hash` (M1.4), member invites
  (M5), case-insensitive unit names.
- Currency list is two-decimal currencies only; zero-decimal currencies (JPY) need minor-unit
  handling before they are offered.
- Commits: `feat(db): ...` for `supabase/`, `feat(web): ...` is not a listed scope, so use the
  workspace name `web` per the profile rule (`feat(web): ...`); a commit touching both is
  unscoped. No `Co-Authored-By` lines.
