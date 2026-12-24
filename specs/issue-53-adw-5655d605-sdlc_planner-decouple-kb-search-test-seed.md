# Bug: kb-search integration test depends on mutable local seed content

## Metadata

issue_number: `53`
adw_id: `5655d605`
issue_json: `{"number":53,"title":"kb-search.integration.test.ts fails when the local Supabase seed rows have been edited"}`

## Bug Description

`apps/guest-communication-agent/tests/tenant-agent/kb-search.integration.test.ts`, case
"saves embeddings with compare-and-set and keeps each tenant's search to its own rows", runs
against the shared, long-lived local Supabase (`project_id = "host-issebya"`). It finds each demo
tenant's knowledge base entry by the seeded title `Parking` and then asserts that `match_kb`
returns exactly the seeded body text from `supabase/seed.sql` (`'Public garage two streets away.'`
and `'Free street parking in front of the house.'`).

Someone edited tenant 2's `Parking` row through the web dashboard (its body is now
`'No Parking at all all'`), so the test fails on every run:

`AssertionError: expected [ 'No Parking at all all' ] to deeply equal [ 'Public garage two streets away.' ]`

The lefthook pre-push hook runs `yarn turbo run test` without resetting the database, so one
manual edit blocks every ADW push (adw_id 2e8527d0, issue #51) until someone runs
`yarn supabase db reset`.

Expected: the test checks compare-and-set, the refused cross-tenant update and tenant-scoped
`match_kb` regardless of what a host typed into the demo entries. Actual: it fails whenever the
seed text, the seed title or the number of entries changes.

## Problem Statement

The test asserts on content (title and body) that the local database lets any demo host edit,
instead of on the identity of the rows it acted on. Isolation is a property of row ids and
tenants, not of text.

## Solution Statement

Option (b) from the issue, kept surgical and in the one affected file:

1. Replace the title lookup `parkingRow(tenantId)` with a lookup that does not depend on any
   editable column: the tenant token reads the tenant's knowledge base rows scoped to the seed
   property id (`TENANT_X.propertyId`) with `property_unit_id is null`, ordered by `id`, limit 1.
   The seed property ids are fixed in `supabase/seed.sql`. If no row exists, fail with a clear
   message (`"The demo seed is missing: run yarn supabase db reset to load supabase/seed.sql"`),
   the same wording `apps/web/tests/integration/login.integration.test.ts` uses.
2. `search()` returns the `id` column (already returned by `match_kb`) instead of `body`.
3. Replace the body assertions with id assertions:
   - `search(TENANT_2, TENANT_1)` stays `toEqual([])` (RLS hides tenant 1's property entirely).
   - `search(TENANT_2, TENANT_2)` ids contain `two.id` and do not contain `one.id`.
   - `search(TENANT_1, TENANT_1)` ids contain `one.id` and do not contain `two.id`.
4. The compare-and-set and cross-tenant update assertions stay exactly as they are; they read
   `content_hash` fresh, so edited text does not affect them.

Option (a) (fixture rows per run) is not chosen: the tenant token has no INSERT or DELETE on
`kb_document` (only tenant members through `tenant_member` and `auth.uid()` do), so it would need
an OTP login helper this app does not have, or the service role key, which the integration tests
must never use. Option (b) removes the dependency on mutable text with a few lines.

## Steps to Reproduce

1. `yarn supabase start` (local only).
2. Edit the body of tenant 2's `Parking` row locally, for example through the web dashboard as
   the seeded host B, to `No Parking at all all`.
3. `yarn turbo run test --filter=./apps/guest-communication-agent`.
4. Observe the `AssertionError` above in `kb-search.integration.test.ts`.
   Renaming the title instead makes `parkingRow` fail on `.single()`.

## Root Cause Analysis

The test encodes two pieces of seed content as facts: the title `Parking` (used to find the row)
and the body text (used to prove which rows `match_kb` returned). Both columns are editable by
tenant members by design (`kb_document_update_member`), and the local stack is shared across
runs and manual use and is never reset by the hooks. The assertion meant "search returns the
caller tenant's own row and none of the other tenant's", but was written as "search returns this
exact string", which conflates isolation with content. The ids `parkingRow` already returns are
the right thing to assert on.

## Relevant Files

Use these files to fix the bug:

- `apps/guest-communication-agent/tests/tenant-agent/kb-search.integration.test.ts` - the failing
  test; the only file that changes.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - how the test reaches the
  local stack and why it skips; unchanged, read for context.
- `supabase/seed.sql` - the fixed tenant and property ids (`5eed...0011`, `5eed...0012`) and the
  two seeded whole-property entries the test relies on existing.
- `supabase/migrations/20261215094411_kb_embeddings_match_kb.sql` - `match_kb` returns `id`;
  the tenant token update policy and column grants the compare-and-set exercises.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - `kb_document` policies:
  the tenant token can select its own rows but cannot insert or delete, which rules out option (a).
- `apps/guest-communication-agent/AGENTS.md` - workspace conventions (comments rule).
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md` - feature doc that
  describes this test (lines 102 to 103); unchanged unless wording names seed text.
- `apps/web/tests/integration/*.integration.test.ts` - reviewed per the issue: they create their
  own rows (fresh tenants, `kbValue("Parking")` is their own fixture) or only check that the seed
  exists, and assert on no seed text. No change needed.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Replace the title lookup with an id-stable lookup

- In `kb-search.integration.test.ts`, rename `parkingRow` to `seedEntry(scope: typeof TENANT_1)`.
- Query as `asTenant(scope.tenantId)`: `.from("kb_document").select("id, content_hash")
.eq("property_id", scope.propertyId).is("property_unit_id", null).order("id").limit(1)`.
- `expect(error).toBeNull()`; if no row, throw
  `new Error("The demo seed is missing: run yarn supabase db reset to load supabase/seed.sql")`.
- Update both call sites (`one`, `two` in the first case, `one` in the refused-edit case).

### 2. Assert on ids in the search checks

- Change `search()` to return `{ id: string }[]` and map to ids at the call sites.
- Keep `expect(await search(TENANT_2.tenantId, TENANT_1)).toEqual([])`.
- Replace the two body `toEqual` assertions with:
  - ids of `search(TENANT_2.tenantId, TENANT_2)` `toContain(two.id)` and `not.toContain(one.id)`;
  - ids of `search(TENANT_1.tenantId, TENANT_1)` `toContain(one.id)` and `not.toContain(two.id)`.
- Leave the four `embed(...)` compare-and-set and cross-tenant assertions unchanged.
- Update the header comment only if it names seed text; keep it to facts (no history), no
  em-dashes.

### 3. Prove the fix against an edited seed row

- With the local stack running and tenant 2's entry body edited (the current local state, or edit
  it again as host B through the dashboard), run the GCA test suite: it must pass. Do not run
  `yarn supabase db reset` before this check, so the edited state is what the test sees.
- Then run `yarn supabase db reset` and the suite again: it must still pass on a clean seed.

### 4. Run the validation commands

- Run every command in `Validation Commands`.

No browser coverage: the change is confined to a test file in `guest-communication-agent`, a
webhook service with no browser surface that ADW never starts.

## Test Coverage

The regression test is the fixed `kb-search.integration.test.ts` itself (layer
`*.integration.test.ts`, Vitest against the local Supabase). Run against a local database whose
seeded entry body or title has been edited, the unfixed test fails and the fixed one passes,
while it still checks compare-and-set, the refused cross-tenant update and tenant-scoped
`match_kb`. No separate test is added: the bug is in the test, and step 3 is the before/after
proof.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local stack for the integration test (idempotent, local only).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - with the edited seed row still
  in place: before the fix it fails with the AssertionError, after the fix it passes (the bug
  reproduction and fix check).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types of the changed test.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint.
- `yarn prettier --check .` - format.
- `yarn knip` - dead code (the renamed helper leaves nothing unused).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - build.
- `yarn supabase db reset` - local only: rebuild the clean seed.
- `yarn supabase test db` - pgTAP, unchanged, confirms nothing in the database regressed.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - passes on the clean seed too.

## Notes

- Immediate workaround for blocked runs, unchanged by this plan: `yarn supabase db reset` on the
  local stack (allowed by the profile).
- No new dependency. No migration, no seed change, no policy change.
- The test still needs the two seeded whole-property entries to exist; deleting them all is
  reported with an actionable message instead of an opaque `.single()` error.
- An earlier run may leave the test vector on a different row of the same property if a host adds
  entries; the `toContain`/`not.toContain` assertions tolerate that, while the cross-tenant checks
  stay strict.
- Commit scope: `guest-communication-agent` (for example
  `test(guest-communication-agent): assert kb search isolation on ids, not seed text`).
