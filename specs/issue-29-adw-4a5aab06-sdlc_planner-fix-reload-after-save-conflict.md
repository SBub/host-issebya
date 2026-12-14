# Bug: Reload after a save conflict does not load the latest version

## Metadata

issue_number: `29`
adw_id: `4a5aab06`
issue_json: `{"number":29,"title":"Dashboard: Reload after a save conflict does not load the latest version","body":"## Problem (found in the #26 review, confirmed by hand)\n\nAfter a save conflict the form shows \"Someone else changed this. Reload to see their version.\" Clicking **Reload** does not load the other person's version: the form still shows the user's own input and keeps the old `updated_at`, so the next save conflicts again. Only a hard browser refresh helps.\n\nCause (from the review): `apps/web/src/app/dashboard/form-message.tsx:15-18`renders a Next`<Link>`to the same URL, a soft navigation. The forms keep their`useActionState`state and prefer`state.updatedAt`and`state.values` over the fresh props (`unit-form.tsx:25-26`, same lines in `kb-form.tsx`and`property-form.tsx`).\n\n## Scope\n\n1. Reload after a conflict must show the latest saved values and carry the latest `updated_at`, for property, unit and kb forms. Pick the cleanest fix (for example `router.refresh()`plus a form`key`derived from the server's`updated_at`, so the form remounts with fresh props; or reset the action state). Saving after Reload must succeed.\n2. Nit: if the hidden `loaded_updated_at`field is missing or empty, return a clear form error (\"This form is out of date. Reload and try again.\") instead of passing`\"\"` to Postgres and showing a raw timestamp syntax error.\n3. Nit: integration tests must clean up what they create (the \"Integration Room\" units and extra \"Loft\" units in throwaway properties), or create them in a tenant they delete afterwards. Running the suite twice leaves no extra rows.\n\n## Acceptance\n\n- Web test: conflict, then Reload, shows the other save's values; a second save succeeds.\n- Web test: a missing version field gives the clear message, no database call.\n- Running the integration tests leaves the local DB row counts for property and property_unit unchanged.\n- All tests, typecheck, lint, build pass.\n"}`

## Bug Description

On the host dashboard edit pages (`/dashboard/properties/<id>`, `/dashboard/units/<id>`,
`/dashboard/kb/<id>`), when a save loses the optimistic-locking race the form shows
"Someone else changed this. Reload to see their version." with a **Reload** link.

- Expected: Reload shows the values the other person saved and the form carries their
  `updated_at`, so the next save succeeds.
- Actual: Reload changes nothing visible. The form still shows the user's own input and still
  posts the old `updated_at` in `loaded_updated_at`, so every further save conflicts again. Only a
  hard browser refresh (which drops the React state) recovers.

Two smaller defects ride along:

- If `loaded_updated_at` is missing or empty, the update actions pass `""` to Postgres
  (`.eq("updated_at", "")`) and the user sees a raw timestamp syntax error instead of a clear
  message.
- The web integration tests leave rows behind on every run: "Integration Property" /
  "Integration Room" (`login.integration.test.ts`), "Race House" / "First" and "Other House" with
  its "Loft" unit (`host-content.integration.test.ts`). Row counts of `property` and
  `property_unit` grow with each run.

## Problem Statement

1. The Reload control must cause the server props to be re-fetched, and the client form must then
   prefer those fresh props (values and version) over the stale `useActionState` state, for all
   three edit forms, without losing the user's input on a plain conflict (before Reload) or the
   "Saved." message after a successful save.
2. The three update server actions must refuse a missing or blank `loaded_updated_at` with
   "This form is out of date. Reload and try again." before any database call.
3. The two integration tests must delete the properties they create (units and kb entries go with
   them by `on delete cascade`).

## Solution Statement

1. **Reload re-fetches the server props.** Replace the `<Link href={reloadHref}>` in
   `form-message.tsx` with a small client `ReloadButton` (`<button type="button">Reload</button>`)
   that calls `useRouter().refresh()` from `next/navigation`. `router.refresh()` re-renders the
   (dynamic) server page and hands the form fresh `initial` / `initialUpdatedAt` props while client
   state is preserved. `ReloadButton` is its own component, mounted only on a conflict, so
   `useRouter` never runs during the page unit tests (`renderToStaticMarkup` has no app router).
   The now-unused `reloadHref` prop is removed from `FormMessage`, the three forms and the three
   edit pages.
2. **The form prefers fresh props once they are newer than its state.** Add one pure helper,
   `formView(state, initial, initialUpdatedAt)` in `apps/web/src/lib/form-state.ts`, used by all
   three forms instead of the inline `state.values ?? initial` / `state.updatedAt ?? initialUpdatedAt`:
   - `reloaded` is true when `state.status !== "saved"` and both `state.updatedAt` and
     `initialUpdatedAt` are defined and differ. That happens exactly when the server props carry a
     newer version than the one the state was saving against (after Reload). On a plain conflict
     the props are not revalidated, so the versions are equal and the user's input stays. After a
     successful save the status is `saved`, so a lagging prop can never hide the "Saved." message.
   - When `reloaded`: `values = initial`, `updatedAt = initialUpdatedAt`, `message` hidden (the
     shown state is `{ status: "idle", round: state.round }`).
   - Otherwise: `values = state.values ?? initial`, `updatedAt = state.updatedAt ?? initialUpdatedAt`,
     shown state is `state` (today's behaviour).
   - `key = \`${state.round}:${initialUpdatedAt ?? ""}\``: the form key changes on every action
response (as today) and on every fresh server version, so the uncontrolled inputs remount with
the fresh `defaultValue`s.
The forms use `view.key`as the`<form key>`, `view.values`, `view.updatedAt`for the hidden
field and pass`view.shown`to`FormMessage`. In `property-form.tsx`the controlled time zone`picked`state is tagged with the`view.key` it was picked under
(`useState<{ key: string; zone: string } | null>`) and ignored when the key differs, so Reload
     also resets the time zone to the server's value. The next save after Reload posts the fresh
     version and succeeds.
3. **Missing version.** Add `STALE_FORM_TEXT = "This form is out of date. Reload and try again."`
   and `readLoadedVersion(formData): string | null` (returns `null` when the field is absent, not a
   string, or blank after trim; otherwise the string untouched, no `Date` round trip) to
   `apps/web/src/lib/optimistic-update.ts`. Each update action (`updatePropertyAction`,
   `updateUnitAction`, `updateKbAction`) parses the form (pure), then, if the version is `null`,
   returns `nextFormState(prev, { status: "error", message: STALE_FORM_TEXT, values: parsed.values })`
   without `updatedAt` and without calling `createClient`. Leaving `updatedAt` undefined makes the
   form fall back to the page's `initialUpdatedAt`, so a retry works. The properties action's local
   `loadedVersion` helper is removed in favour of the shared one.
4. **Integration cleanup.** Both integration tests wrap their body in `try { ... } finally { ... }`
   and, in `finally`, the owner session deletes every property the test created
   (`from("property").delete().eq("id", id)`), asserting no error. RLS `property_delete_owner`
   allows it; units, kb entries and conversations cascade. Tenants and auth users stay (there is
   no delete policy for `tenant`; the acceptance criterion only covers `property` and
   `property_unit`).

This is the fix the issue suggests (`router.refresh()` plus a key derived from the server's
`updated_at`), with the key computed inside the client form rather than on the page: a page-level
key would also remount the form after every successful save and wipe the "Saved." message.

## Steps to Reproduce

1. `yarn supabase start` and `yarn supabase db reset` (local only), sign in as the demo host
   (`host@test.local`) in two browser windows (local dev server, done by a human; ADW never starts
   it).
2. Open the same unit, `/dashboard/units/5eed0000-0000-4000-8000-000000000021`, in both.
3. Window B: change Max guests to 3, Save unit ("Saved.").
4. Window A: change Max guests to 9, Save unit: "Someone else changed this. Reload to see their
   version." with Reload.
5. Window A: click Reload. Bug: Max guests still shows 9 and the hidden `loaded_updated_at` still
   holds the old version; Save unit conflicts again.
6. Missing version: remove the hidden `loaded_updated_at` input in devtools and save: a raw
   Postgres timestamp syntax error is shown.
7. Leftover rows: `docker exec supabase_db_host-issebya psql -U postgres -tAc "select (select count(*) from public.property), (select count(*) from public.property_unit)"`,
   run `yarn turbo run test --filter=./apps/web`, run the count again: both numbers grew.

In code, the new unit tests below (`formView` reload case, missing-version action cases) fail
against the unfixed code, which is the automated reproduction.

## Root Cause Analysis

- `form-message.tsx:15-18` renders a Next `<Link>` to the page's own URL. A soft navigation to the
  same route keeps the client component tree, so the forms' `useActionState` state (the conflict
  state with the user's `values` and the old `updatedAt`) survives.
- The forms read `state.values ?? initial` and `state.updatedAt ?? initialUpdatedAt`
  (`unit-form.tsx:25-26`, `kb-form.tsx:26-27`, `property-form.tsx:42,44`). Once any action has
  returned, `state.values` and `state.updatedAt` are always set, so fresh props from the server can
  never win, and the form `key` (`state.round`) does not change on a refresh, so the uncontrolled
  inputs keep their old `defaultValue`s too. The action deliberately returns the old version on a
  conflict (`form-state.ts` comment), which is correct only as long as Reload actually replaces it.
- Missing version: `units/actions.ts:65-66`, `kb/actions.ts:70-71` and
  `properties/actions.ts:14-17` coerce a missing field to `""` and pass it to
  `updateWithVersion`, which sends `updated_at=eq.` to PostgREST; Postgres rejects `""` as a
  `timestamptz` and the raw message is shown.
- Leftover rows: the integration tests create properties and units under fresh tenants and never
  delete them.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md` - repository conventions (Yarn only, conventional commits, lefthook).
- `apps/web/AGENTS.md` - web rules: writes only via server actions, anon key and session only,
  integration tests against local Supabase only.
- `docs/conditional-docs.md` - the index; the `apps/web/app_docs/host-content-edits.md` entry
  matches ("handling the conflict message", "changing the dashboard forms or actions").
- `apps/web/app_docs/host-content-edits.md` - feature doc for the dashboard edits and optimistic
  locking; gets a short note on Reload and the stale-form message.
- `apps/web/src/app/dashboard/form-message.tsx` - the Reload `<Link>`; becomes a `ReloadButton`
  calling `router.refresh()`.
- `apps/web/src/lib/form-state.ts` - `FormState`, `nextFormState`; gets the pure `formView` helper.
- `apps/web/src/app/dashboard/unit-form.tsx`, `kb-form.tsx`, `property-form.tsx` - the forms that
  prefer stale state; switch to `formView`, drop `reloadHref`.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx`, `kb/[kbId]/page.tsx`,
  `properties/[propertyId]/page.tsx` - pass `reloadHref`; drop it.
- `apps/web/src/lib/optimistic-update.ts` - `CONFLICT_TEXT`, `updateWithVersion`; gets
  `STALE_FORM_TEXT` and `readLoadedVersion`.
- `apps/web/src/app/dashboard/units/actions.ts`, `kb/actions.ts`, `properties/actions.ts` - the
  update actions that coerce the missing version to `""`.
- `apps/web/src/app/dashboard/units/actions.unit.test.ts`, `kb/actions.unit.test.ts`,
  `properties/actions.unit.test.ts` - existing action tests; extended with the missing-version and
  save-after-reload cases.
- `apps/web/src/lib/optimistic-update.unit.test.ts` - extended with `readLoadedVersion` cases.
- `apps/web/src/testing/fake-supabase.ts` - the recording fake client used to prove "no database
  call".
- `apps/web/src/lib/form-values.ts` - `unitFormValues` / property and kb equivalents, used by the
  integration test to build `initial` after a reload.
- `apps/web/tests/integration/host-content.integration.test.ts` - real lost-update race; gets the
  reload-then-save sequence and cleanup.
- `apps/web/tests/integration/login.integration.test.ts` - creates "Integration Property" /
  "Integration Room"; gets cleanup.
- `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts`,
  `properties/[propertyId]/page.unit.test.ts` - render the forms with `renderToStaticMarkup`; must
  keep passing (they render the idle state, so `ReloadButton` and `useRouter` never mount).

### New Files

- `apps/web/src/lib/form-state.unit.test.ts` - unit tests for `formView`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Shared version reading and stale-form text

- In `apps/web/src/lib/optimistic-update.ts` add
  `export const STALE_FORM_TEXT = "This form is out of date. Reload and try again.";` and
  `export function readLoadedVersion(formData: FormData): string | null` returning `null` when
  `formData.get("loaded_updated_at")` is not a string or `.trim() === ""`, otherwise the raw
  string untouched (keep the existing comment's rule: no `Date` round trip).
- Extend `apps/web/src/lib/optimistic-update.unit.test.ts`: absent field, `""`, `"   "` give
  `null`; `"2026-12-14T10:11:12.123456+00:00"` comes back byte for byte.

### 2. Update actions refuse a missing version before any database call

- `units/actions.ts` `updateUnitAction`, `kb/actions.ts` `updateKbAction`,
  `properties/actions.ts` `updatePropertyAction`: after `isUuid`, parse the form, then
  `const loaded = readLoadedVersion(formData); if (loaded === null) return nextFormState(prev, { status: "error", message: STALE_FORM_TEXT, values: parsed.values });`
  before the parse-error branch and before `createClient()`. Keep the rest unchanged (all later
  branches use `loaded`, now typed `string`). Remove the local `loadedVersion` helper in
  `properties/actions.ts`.
- Extend each of the three `actions.unit.test.ts` files with: (a) no `loaded_updated_at` and (b)
  `loaded_updated_at: ""` give `{ status: "error", message: STALE_FORM_TEXT }`, `updatedAt`
  undefined, the submitted values kept, and `calls` (from `use(...)`) has length 0.

### 3. Pure `formView` helper

- In `apps/web/src/lib/form-state.ts` add:
  ```ts
  export type FormView = {
    values: Record<string, string>;
    updatedAt?: string;
    shown: FormState;
    key: string;
  };
  export function formView(
    state: FormState,
    initial: Record<string, string>,
    initialUpdatedAt?: string,
  ): FormView;
  ```
  implementing the rule from the Solution Statement (`reloaded` when status is not `saved`, both
  versions defined and different; then props win and the message is hidden). Add a short comment
  saying why (`router.refresh()` brings a newer server version after a conflict; a plain conflict
  keeps the user's input; a saved state always wins). Update the `updatedAt` comment on
  `FormState` to say the user reloads with `router.refresh()`. Use the same values type the forms
  use (`RawValues` from `form-values.ts` if it is `Record<string, string>`; import it rather than
  duplicating).
- Create `apps/web/src/lib/form-state.unit.test.ts`:
  - idle initial state: props values and version, key `0:v1`.
  - conflict with props still at the loaded version: user's values, loaded version, conflict
    message shown.
  - conflict, then Reload (props now `v2` with the other save's values): props values, `v2`,
    `shown.message` undefined, key differs from the pre-reload key.
  - saved state with props still at the old version: state values and the new version, "Saved."
    shown.
  - error state without `updatedAt` (stale form): props version is used for the hidden field, the
    stale message is shown.
  - create form (no `initialUpdatedAt`): `updatedAt` undefined, state values after an error.

### 4. Forms use `formView`

- `unit-form.tsx`, `kb-form.tsx`, `property-form.tsx`: replace the inline `values` / `updatedAt`
  lines with `const view = formView(state, initial, initialUpdatedAt);`, use `view.key` as the
  `<form key>`, `view.values`, `view.updatedAt`, and `<FormMessage state={view.shown} />`. Remove
  the `reloadHref` prop from each form's props.
- `property-form.tsx`: change `picked` to `useState<{ key: string; zone: string } | null>(null)`,
  set it with `setPicked({ key: view.key, zone: event.target.value })`, and compute
  `timezone = (picked?.key === view.key ? picked.zone : null) ?? (view.values.timezone || browserZone || "UTC")`.
  No `useEffect`.

### 5. Reload re-fetches the page

- `apps/web/src/app/dashboard/form-message.tsx`: add `"use client";`, drop the `next/link` import
  and the `reloadHref` prop, and on `state.status === "conflict"` render `{" "}<ReloadButton />`.
  `ReloadButton` (same file, not exported) calls `const router = useRouter();` from
  `next/navigation` and renders `<button type="button" onClick={() => router.refresh()}>Reload</button>`.
- Remove `reloadHref={...}` from `units/[unitId]/page.tsx`, `kb/[kbId]/page.tsx` and
  `properties/[propertyId]/page.tsx`; drop any route import that becomes unused there.

### 6. Integration: reload-then-save on the real database

- In `host-content.integration.test.ts`, right after the existing unit lost-update block
  (`second.status === "conflict"`), add: build the conflict state with
  `nextFormState(INITIAL_FORM_STATE, { status: "conflict", message: CONFLICT_TEXT, values: { ...unitFormValues(<the row as loaded>), max_guests: "9" }, updatedAt: version })`,
  reload with `loadUnitForEdit(owner, unitId)`, compute
  `formView(conflict, unitFormValues(reloaded), reloaded.updated_at)`, assert
  `view.values.max_guests === "3"` (the other save's value) and `view.updatedAt === reloaded.updated_at`,
  then `updateUnit(owner, unitId, view.updatedAt, unitValue("Loft", { max_guests: 5 }))` is
  `saved`. Keep the following assertions consistent (re-read versions where the test already does;
  the later `fresh` read already reloads).

### 7. Integration tests clean up what they create

- `host-content.integration.test.ts`: declare `const created: string[] = []` and push
  `propertyId` and `otherPropertyId` as they are created; wrap the body after login in
  `try { ... } finally { for (const id of created) { const { error } = await owner.from("property").delete().eq("id", id); expect(error).toBeNull(); } }`.
- `login.integration.test.ts` (first test): same pattern for host A's "Integration Property"
  (deleted by `hostA`), which cascades the "Integration Room" unit and its conversations.
- No other test creates `property` or `property_unit` rows (the other tests only create tenants,
  guests and conversations on seeded units).

### 8. Documentation

- `apps/web/app_docs/host-content-edits.md`: under "How it works" add that Reload calls
  `router.refresh()` and the form switches to the server's values and version once that version is
  newer (`formView` in `form-state.ts`), and that a missing or blank `loaded_updated_at` returns
  "This form is out of date. Reload and try again." without a database call. Under "Testing" note
  that the integration tests delete the properties they create. Step 3 of "How to Use" becomes
  "On a conflict, click Reload: the form shows the latest saved version; reapply the change and
  save." No new entry in `docs/conditional-docs.md` (the existing entry already covers this). No
  em-dashes.

### 9. Browser coverage

- No E2E suite exists (profile: E2E none) and the `web` dev server stays off, so no spec and no
  screenshots. The review phase checks the fix from the diff, the plan and the test output, as the
  profile's Review section prescribes. The behaviour is covered by the `formView` unit tests, the
  action unit tests and the real-database integration sequence.

### 10. Validate

- Run every command in `Validation Commands`, in order.

## Test Coverage

- `apps/web/src/lib/form-state.unit.test.ts` (Vitest `*.unit.test.ts`): "conflict, then Reload
  shows the other save's values and version, message hidden" fails today (no `formView`; the
  inline logic keeps `state.values` and the old version) and catches the stale form after Reload.
- `units|kb|properties/actions.unit.test.ts` (Vitest unit): a missing or blank
  `loaded_updated_at` returns `STALE_FORM_TEXT` with zero fake-client calls; fails today (an update
  with `updated_at = ""` is issued).
- `apps/web/tests/integration/host-content.integration.test.ts` (Vitest integration, local
  Supabase): conflict, reload, `formView` picks the other save's values and version, second save is
  `saved`; proves the version handed over after Reload is the exact string Postgres accepts.
- Leftover rows: proven by the before/after row count commands below (two full test runs leave
  `property` and `property_unit` counts unchanged).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local Supabase for the integration tests (idempotent).
- `yarn supabase db reset` - local only: clean schema and seed, so the counts start from the seed.
- `docker exec supabase_db_host-issebya psql -U postgres -tAc "select (select count(*) from public.property), (select count(*) from public.property_unit)"` - baseline row counts (note them). If the container name differs, take it from `docker ps --filter name=supabase_db`.
- `yarn turbo run typecheck --filter=./apps/web` - types of `formView`, `readLoadedVersion` and the removed `reloadHref` prop.
- `yarn turbo run lint --filter=./apps/web` - lint (React hooks rules for `ReloadButton`, no unused imports).
- `yarn prettier --check .` - formatting.
- `yarn knip` - no dead exports or unused imports left by removing `reloadHref` and `loadedVersion`.
- `yarn turbo run test --filter=./apps/web` - unit and integration tests (new `formView`, missing-version and reload-then-save cases).
- `yarn turbo run test --filter=./apps/web --force` - a second full run, so the integration tests run twice.
- `docker exec supabase_db_host-issebya psql -U postgres -tAc "select (select count(*) from public.property), (select count(*) from public.property_unit)"` - must equal the baseline.
- `yarn supabase test db` - pgTAP suite still passes (no database change, run because `supabase/tests/` exists).
- `yarn turbo run build --filter=./apps/web` - Next build passes.

## Notes

- No new dependency.
- No database change: `supabase/` is untouched; owners already may delete properties under RLS
  (`property_delete_owner`) and units, kb entries and conversations cascade.
- Tenants and auth users created by the integration tests still remain (no `tenant` delete policy;
  deleting a tenant is a service-role offboarding job). The issue's acceptance criterion is about
  `property` and `property_unit`, which this plan covers.
- Why not `key={updated_at}` on the page: it would remount the form after every successful save
  (revalidation brings the new version) and drop the "Saved." message. Computing the key and the
  "props win" rule inside the form keeps that message and the user's input on a plain conflict.
- Leave the local Supabase running at the end, as the profile asks.
- Commit scope: `web` workspace change, e.g. `fix(web): reload after a save conflict loads the latest version`.
