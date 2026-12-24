# Chore: Nits from #84 review: migration comment, test cleanup order, line width

## Metadata

issue_number: `87`
adw_id: `b163fc93`
issue_json: `{"number":87,"title":"Nits from #84 review: migration comment, test cleanup order, line width","body":"Nits from the code review of PR #86 (#84). All small.\n\n- `supabase/migrations/20261216122917_sweeper_charges_ai_reply_only.sql`header comment says a rerun of a limit-reached run can re-reserve. In fact`check()` skips any message that already has a reply (`already_answered`), so only a race between two runs reaches that path. Fix the comment in a NEW migration only if the comment is part of a function body; otherwise leave the applied file alone and put the correction in `docs`(never edit an applied migration).\n- Web integration tests`afterAll`: `userIdsByEmail`runs before`deleteFixture`. If listing users fails, the fixture tenants are left behind too. Run `deleteFixture`first, or wrap each cleanup so one failure does not skip the other.\n-`packages/dev-stack/src/main.ts`line 2 header comment and one line in the plan-limits cost tracking doc exceed the line width. Wrap them.\n\nAcceptance:`yarn test`, pgTAP and lint pass. No em-dashes. No edits to applied migrations.\n"}`

## Chore Description

Three small follow-ups from the review of PR #86 (issue #84):

1. **Wrong claim in an applied migration header.** The header comment of
   `supabase/migrations/20261216122917_sweeper_charges_ai_reply_only.sql` (lines 1 to 9) says
   "A rerun of a limit-reached or failed run can re-reserve a released event whose guest message
   already holds such a reply". That is not true: `check()` in
   `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` (line 136 to 145) returns
   `skip / already_answered` for any guest message that already has an assistant reply, and
   `guest-reply.ts` runs `check` before it reserves (and `handleGuestReplyFailure` runs `check`
   after `releaseReply`). So a rerun that starts after a reply was saved stops at `check()` and
   never reserves. Only a race reaches that path: two runs of the same guest message both pass
   `check()` before either saves its reply. The comment is a SQL `--` header ABOVE
   `create or replace function` (it is not inside the `$$ ... $$` body, so it is not stored in
   the database and a new migration could not change anything observable). Per the issue, the
   applied migration stays untouched and no new migration is added; the correction goes into the
   docs: `supabase/app_docs/plan-limits-cost-tracking.md` (which repeats the same wrong claim at
   lines 104 to 106) gets corrected text plus a one-line note that the migration header is
   superseded by the doc.
2. **Cleanup order in the web integration tests.** In `apps/web/tests/integration/`
   `login.integration.test.ts`, `guest-messages.integration.test.ts`,
   `host-content.integration.test.ts` and `auth-errors.integration.test.ts`, `afterAll` awaits
   `userIdsByEmail(service, createdEmails)` (which pages `auth.admin.listUsers`) before
   `deleteFixture`. If listing users throws, `deleteFixture` never runs and the fixture tenants
   (and the already-known user ids) are left in the local database. Fix: one shared helper in
   `fixture-tenant.ts` that deletes the tenants and the known users first, then resolves the
   emails and deletes those users, runs both phases even when one throws, and rethrows at the end.
   `billing.integration.test.ts` does not use `userIdsByEmail` and stays as is.
3. **Line width.** Prettier `printWidth` is 100 (`.prettierrc`), and Prettier does not wrap
   comments or Markdown prose. `packages/dev-stack/src/main.ts` line 2 is 142 characters;
   `supabase/app_docs/plan-limits-cost-tracking.md` line 106 (added by #84) is 110 characters.
   Rewrap both to at most 100.

## Relevant Files

Use these files to resolve the chore:

- `supabase/migrations/20261216122917_sweeper_charges_ai_reply_only.sql` - the applied migration
  whose header comment is wrong. Read only: it must NOT be edited (Protected), and no new
  migration is needed because the comment is outside the function body.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `check()` and its
  `already_answered` skip; the source of truth for the corrected wording. Read only.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - shows `check` runs before
  reserve and after `releaseReply` in `handleGuestReplyFailure`. Read only.
- `supabase/app_docs/plan-limits-cost-tracking.md` - section "Stale reservations:
  sweep_stale_reservations and quota_drift" (lines 94 to 112): repeats the wrong rerun claim at
  lines 104 to 106 and holds the over-long line 106. Corrected and rewrapped here.
- `apps/web/tests/integration/fixture-tenant.ts` - `userIdsByEmail` and `deleteFixture`; the new
  `cleanupFixture` helper goes here (the only file allowed to use the service role key).
- `apps/web/tests/integration/login.integration.test.ts` (afterAll around line 65),
  `apps/web/tests/integration/guest-messages.integration.test.ts` (line 92),
  `apps/web/tests/integration/host-content.integration.test.ts` (line 111),
  `apps/web/tests/integration/auth-errors.integration.test.ts` (line 94) - the four `afterAll`
  blocks that call `userIdsByEmail` before `deleteFixture`.
- `apps/web/tests/integration/billing.integration.test.ts` - reference only; already calls
  `deleteFixture` without email lookup, no change.
- `apps/web/app_docs/integration-test-fixture.md` - documents the cleanup recipe (helpers list at
  lines 33 to 36, steps 3 and 4 at lines 96 to 102); update to describe `cleanupFixture`.
- `apps/web/AGENTS.md` - rule "deletes them in `afterAll` with `deleteFixture`, asserting no
  leftovers"; update to name `cleanupFixture`.
- `apps/web/vitest.config.ts` - confirms `tests/**/*.unit.test.ts` runs in the node project, so a
  unit test next to `fixture-tenant.ts` runs without a stack.
- `apps/web/tests/integration/local-supabase.unit.test.ts` - existing unit test in the same
  folder, model for style.
- `packages/dev-stack/src/main.ts` - line 2 header comment to rewrap.
- `packages/dev-stack/AGENTS.md` - workspace rules (no `lint` script in this workspace).
- `docs/conditional-docs.md` - index; `supabase/app_docs/plan-limits-cost-tracking.md` and
  `apps/web/app_docs/integration-test-fixture.md` are already indexed, so no new entry is needed.
- `.prettierrc` - `printWidth: 100`.

### New Files

- `apps/web/tests/integration/fixture-tenant.unit.test.ts` - unit test for `cleanupFixture`
  with a stub service client (no stack needed).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add `cleanupFixture` to `apps/web/tests/integration/fixture-tenant.ts`

- Add, right after `deleteFixture`, an exported helper:
  `export async function cleanupFixture(service: SupabaseClient, { tenantIds, userIds, emails }: { tenantIds: string[]; userIds: string[]; emails: string[] }): Promise<FixtureLeftovers>`.
- Phase 1, in its own `try/catch`: `deleteFixture(service, { tenantIds, userIds })` with the
  ids already known (tenants first, so a later failure never leaves them behind). Keep its result.
- Phase 2, in its own `try/catch`, always run even if phase 1 threw: `userIdsByEmail(service,
emails)`, drop ids already in `userIds` (they are deleted, and `deleteUser` on a deleted id
  would error), and when any remain call `deleteFixture(service, { tenantIds: [], userIds: late })`;
  add its `guest` count to the phase 1 leftovers.
- Collect caught errors; after both phases, rethrow: the single error when there is one, an
  `AggregateError(errors, "[fixture-tenant] cleanup failed")` when there are two. Otherwise return
  the merged `FixtureLeftovers`.
- Add a short comment above it in the file's style (why the order: listing users can fail, and
  that must not leave the fixture tenants behind). Update the `userIdsByEmail` comment (lines 86
  to 89) so it points at `cleanupFixture` instead of "resolves the ids here in afterAll".
- No service role key usage changes; the file's header rules stay true.

### 2. Use `cleanupFixture` in the four `afterAll` blocks

- `login.integration.test.ts`, `guest-messages.integration.test.ts`,
  `host-content.integration.test.ts`: replace the `userIds` build plus `deleteFixture` with
  `const leftovers = await cleanupFixture(service, { tenantIds: createdTenants, userIds: createdUsers, emails: createdEmails });`
  and keep the existing `expect(...).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 })`.
- `auth-errors.integration.test.ts`: same with `tenantIds: []`, `userIds: []`; keep the final
  `expect(await userIdsByEmail(service, createdEmails)).toEqual([])` check.
- Fix the imports: add `cleanupFixture`; drop `deleteFixture` and/or `userIdsByEmail` from a
  file's import list where it is no longer used (knip and lint flag unused imports). Keep
  `deleteFixture` exported (billing still uses it) and `userIdsByEmail` exported (auth-errors and
  `cleanupFixture` use it).
- Update the cleanup comments in those files that say users are "found by the email ... in
  afterAll" only if they become inaccurate; keep them short.

### 3. Add the unit test `apps/web/tests/integration/fixture-tenant.unit.test.ts`

- Build a minimal stub `SupabaseClient` (cast through `unknown`) that records calls:
  `from(table).delete().in(col, vals)` resolves `{ error: null }` and records the tenant delete;
  `from(table).select(...).in(...)` resolves `{ count: 0, error: null }`;
  `auth.admin.deleteUser(id)` resolves `{ error: null }` and records the id;
  `auth.admin.listUsers(...)` is configurable to resolve `{ data: { users: [] }, error: { message: "boom" } }`
  or to return users.
- Case "listing users fails": the tenant delete and the known user deletes were recorded, and
  `cleanupFixture` rejects with an error mentioning "listing the users". This test fails on the
  old order (tenants were never deleted).
- Case "tenant delete fails": stub the tenant delete to return an error; `listUsers` still ran
  and the late user was deleted; the call rejects.
- Case "happy path": an email resolving to a new id gets that id deleted, an email resolving to
  an already-known id is not deleted twice, and the result equals all zeros.
- Importing `fixture-tenant.ts` only pulls `node:crypto`, `@supabase/supabase-js`,
  `../../scripts/local-supabase-env` and `./demo-seed` at top level (no I/O at import), so the
  test runs in the node project without a stack.

### 4. Update the web fixture docs and rules

- `apps/web/app_docs/integration-test-fixture.md`: add `cleanupFixture(service, { tenantIds, userIds, emails })`
  to the helpers list (deletes tenants and known users first, then the users found by email; one
  failure does not skip the other; rethrows at the end). Rewrite recipe steps 3 and 4 to: record
  emails before `loginWithOtp`, then in `afterAll` call `cleanupFixture` with the fixture tenant
  id, `fixture.host.userId` and the emails, and assert the zero leftovers. Keep lines at most 100.
- `apps/web/AGENTS.md`: in the integration-test rule, say they delete them in `afterAll` with
  `cleanupFixture` (or `deleteFixture` when no email lookup is needed), asserting no leftovers.

### 5. Correct the sweeper doc (not the migration)

- In `supabase/app_docs/plan-limits-cost-tracking.md`, replace the sentence at lines 104 to 106
  ("A released event re-reserved by a rerun whose message holds only the limit reply is therefore
  given back by the next sweep, never charged.") with wording equivalent to: "A rerun never gets
  there: `check()` skips a guest message that already has a reply (`already_answered`) before it
  reserves. Only a race, two runs of the same message both passing `check()` before either saves,
  can leave a reserved event whose message holds just a limit or fallback reply; the next sweep
  gives it back, never charges it."
- Add one sentence after the "Migrations ... (issue #84)." paragraph (line 96 to 97): "The header
  comment of `20261216122917_sweeper_charges_ai_reply_only.sql` says a rerun can re-reserve; that
  is wrong (see above). The comment sits outside the function body, so the applied migration is
  left as is and this doc is the correction."
- Rewrap the edited bullet so every line in it is at most 100 characters (this fixes line 106).
  Do not reflow unrelated lines (line 99 is a single code span and stays).
- Do NOT touch `supabase/migrations/20261216122917_sweeper_charges_ai_reply_only.sql` and do NOT
  add a migration.

### 6. Rewrap the dev-stack header comment

- `packages/dev-stack/src/main.ts` lines 1 to 3: rewrap the comment to lines of at most 100
  characters, same words, e.g.
  `// Root \`yarn dev\`: preflight, then local Supabase (status, start if needed, the running stack's`
`// signing key check, then pending migrations), then every service in SERVICES in one prefixed`
`// log stream. The only Supabase commands run here are \`status\`, \`start\` and`
`// \`migration up --local\`; Supabase is never stopped on exit.`

### 7. Check the constraints

- `git diff --name-only origin/develop -- supabase/migrations` prints nothing.
- `grep -rn "\xe2\x80\x94" <changed files>` (em-dash, U+2014) finds nothing in any changed file.
- `awk 'length>100' packages/dev-stack/src/main.ts` prints nothing; the edited section of the
  plan-limits doc has no line over 100.

### 8. Run the Validation Commands

- Run every command below; all must pass.

## Test Coverage

- `apps/web/tests/integration/fixture-tenant.unit.test.ts` (unit, Vitest node project): proves
  that when `auth.admin.listUsers` fails the fixture tenants and known users are still deleted
  and the error still surfaces, and that a failed tenant delete does not skip the email-based user
  cleanup. Nothing catches this today; the old order fails the first case.
- The four integration tests keep their zero-leftover assertions and exercise `cleanupFixture`
  against the local stack (skipped when it is not running).
- No test for the doc correction or the comment rewraps: they are documentation and comment
  whitespace with no behaviour; Prettier and review cover them. No pgTAP change: no SQL changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./packages/dev-stack` - the new helper,
  test and changed imports type-check.
- `yarn turbo run lint --filter=./apps/web --filter=./packages/dev-stack` - lint passes (dev-stack
  has no lint script, turbo skips it).
- `yarn prettier --check .` - formatting, including the edited Markdown and comments.
- `yarn knip` - no unused export or import left after the import changes.
- `yarn turbo run test --filter=./apps/web --filter=./packages/dev-stack` - unit tests, including
  the new `fixture-tenant.unit.test.ts`, plus the web integration tests when the stack runs.
- `yarn turbo run build --filter=./apps/web --filter=./packages/dev-stack` - build still passes.
- `yarn supabase start` - local stack (idempotent), so the integration tests and pgTAP run.
- `yarn supabase db reset` - local only, rebuilds from `supabase/migrations/`.
- `yarn supabase test db` - pgTAP passes (acceptance criterion; the migration is unchanged).
- `yarn turbo run test` - the full `yarn test` the issue names as acceptance, with the stack up so
  the four changed `afterAll` blocks really run.
- `git diff --name-only origin/develop -- supabase/migrations` - must print nothing.

## Notes

- The migration comment is a SQL `--` comment before `create or replace function`, so Postgres
  does not keep it; a new migration would change nothing observable. Hence the issue's own rule
  sends the fix to the docs.
- No UI change, no E2E (profile: none), no screenshots needed.
- Commits: `fix(web): ...` for the fixture helper and tests, `docs` style with scope `db` for
  `supabase/app_docs` (e.g. `docs(db): ...`), `chore(dev-stack): ...` for the comment; or a single
  unscoped commit since the change spans workspaces. No em-dashes anywhere.
