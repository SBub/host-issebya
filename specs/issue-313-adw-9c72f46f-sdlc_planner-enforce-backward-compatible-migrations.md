# Feature: Enforce backward compatible migrations

## Metadata

issue_number: `313`
adw_id: `9c72f46f`
issue_json: ``{"number": 313, "title": "Release: enforce backward compatible migrations (agent rules, squawk lint, old-code-new-schema test)", "body": "## Why\n\nWith migrations applied automatically on release (#312), a migration and its code can briefly disagree: the migration runs first, and the old code is still live until Vercel promotes the new build; and a rollback runs old code on the new schema. Both are only safe when every migration is **backward compatible**: the code currently in production must keep working against the new schema (\"expand, then contract\"). ADW does not know this rule, and the Vercel preview only proves the code builds. Decided with the owner: enforce it in three layers.\n\n## Scope\n\n1. **Rule in the agent docs.** Add a \"Migration rules (backward compatibility)\" section to the repo's agent instructions (`CLAUDE.md` and the ADW project doc under `.adw/`, whichever the planner and reviewer read): new columns nullable or with a default; no `DROP`, `RENAME` or column type change in the same release as the code that stops using the old shape; destructive changes go in a later release, after no deployed code uses the old shape; `NOT NULL` only after a backfill in an earlier release. The reviewer phase checks new migrations against it.\n2. **Migration lint in CI.** A job (in `ci.yml` or `migrations.yml`) that runs `squawk` on the migration files a pull request adds (only new files: applied migrations are never edited). It fails on the dangerous patterns (drop column, rename, alter column type, set not null, adding a column with a volatile default, non-concurrent index on a large table where that applies). Configure the exclusions that do not apply to Supabase (for example rules about `CONCURRENTLY` inside the CLI's transaction) and document each exclusion in the config. An intentional destructive migration can be allowed with a squawk ignore comment that names the release which stopped using the old shape.\n3. **Old code, new schema test (N-1).** On pull requests into `main` that add migrations: start a fresh local Supabase, apply the migrations of the PR (the new schema), then check out `main` (the code in production) and run `main`'s database tests (pgTAP) and integration tests against that database. If they pass, production code works with the new schema. If not, the job fails and names the failing tests. Name the job `old-code-new-schema`. Skip quickly (success) when the PR adds no migration.\n\n## Out of scope\n\nNo change to existing migrations. No hosted database.\n\n## Acceptance\n\n- A test PR (described in the PR body, not merged) that drops a column used by `main` fails both the lint and `old-code-new-schema`.\n- The current `develop` passes both.\n- Typecheck, lint, knip and all tests pass.\n"}``

## Feature Description

On a release the migration runs before the new build is live, and a rollback runs old code on the new
schema. Both are safe only when the code in production keeps working on the new schema ("expand, then
contract"). This feature enforces that in three layers:

1. A written rule that the planner, implementer and reviewer phases read.
2. `migration-lint`: a CI job that runs `squawk` on the migration files a pull request adds.
3. `old-code-new-schema`: a CI job on pull requests into `main` that runs `main`'s pgTAP and
   integration tests against a database built from the pull request's migrations.

## User Story

As the owner of host-issebya
I want CI to refuse a migration that would break the code now in production
So that automatic migrations and rollbacks never take the live site down

## Problem Statement

Nothing checks compatibility between a new migration and the deployed code. The `db` job proves only
that new code works with the new schema, a Vercel preview proves only that the code builds, and the
agent docs do not mention the rule, so ADW can plan a `DROP COLUMN` next to the code that stops using
the column.

## Solution Statement

- **Rule:** the full text goes in root `AGENTS.md` (`CLAUDE.md` is only `@AGENTS.md` and stays that
  way). `.adw/project.md` gets short entries under its existing headings that point to it, including
  the reviewer's check under Review.
- **Lint:** `squawk-cli` as an exact-version root dev dependency (the lockfile pins its checksum),
  `.squawk.toml` with each exclusion explained, and small bash scripts in `scripts/`. The same command,
  `yarn lint:migrations`, runs locally and in CI.
- **Old code, new schema:** two checkouts side by side, `pr/` and `main/`. The stack starts from `pr/`,
  the tests run from `main/`.
- Both jobs go in `.github/workflows/ci.yml`. `migrations.yml` belongs to #312 and is not on the base
  branch; this plan does not need it and must not create it.

### Findings the implementation relies on

Checked with squawk 2.77.0 while planning:

- Any reported warning gives exit code 1, so no severity setting is needed.
- These are reported by default: `ban-drop-column`, `ban-drop-table`, `ban-drop-function`,
  `ban-drop-view`, `ban-drop-type`, `ban-drop-schema`, `renaming-column`, `renaming-table`,
  `renaming-object`, `changing-column-type`, `adding-not-nullable-field` (`SET NOT NULL`),
  `adding-required-field` (new `NOT NULL` column without a default) and `adding-field-with-default`
  (volatile default). A nullable column and a constant default pass.
- `-- squawk-ignore ban-drop-column -- unused since v0.3.0` on the line above the statement works.
  Without the second `--` the text is read as a rule name and the ignore fails. An ignore separated
  from its statement by another comment line does not work either.
- SQL inside a `do $$ ... $$` block is **not** linted. Only the second job and the reviewer cover it.
- With the exclusions below, the existing 74 migrations report only real compatibility findings
  (31 dropped functions, 4 dropped columns, 2 `SET NOT NULL`, 1 dropped default, 1 dropped foreign
  key). They are never linted, because only added files are. The newest migration
  (`20261224163359_host_send_message.sql`) passes.
- `origin/main` and `origin/develop` have the same tree today, so the current `develop` adds no
  migration relative to `main`.

## Relevant Files

Use these files to implement the feature:

- `.github/workflows/ci.yml` - gets both jobs. The `db` job holds the start-with-retry and env export
  steps the new job also needs.
- `AGENTS.md` - rule book read by every phase; gets the rule section.
- `.adw/project.md` - the profile; Tests, Protected and Review get entries. Never rename or reorder its
  nine `##` headings.
- `package.json`, `yarn.lock` - the dev dependency and two scripts.
- `knip.json` - only if knip reports a false positive for the new dependency.
- `turbo.json` - `dev-stack#test` must hash the scripts and config its tests read.
- `scripts/check-no-em-dash.sh` - the style to follow for repository scripts (header comment, plain
  error message).
- `packages/dev-stack/package.json`, `packages/dev-stack/vitest.config.ts`,
  `packages/dev-stack/AGENTS.md`, `packages/dev-stack/README.md` - where the script tests go
  (`src/**/*.unit.test.ts`), and the workspace's rules.
- `README.md` - "How quality is ensured" (layers table, gates) and "Automated tests" table.
- `docs/conditional-docs.md` - the documentation index; also matches this task for `.adw/project.md`,
  `supabase/config.toml` and CI changes.
- `supabase/app_docs/tenant-core-schema.md` - its section on the `db` job says the `-x` list is in
  `ci.yml`; that moves to a script.
- `apps/web/app_docs/integration-test-fixture.md` - its CI section describes the integration test flags.
- `supabase/migrations/20261223124849_user_profile_analytics_consent.sql`,
  `supabase/tests/user_profile.test.sql`,
  `apps/web/tests/integration/analytics-consent.integration.test.ts` - read only, used by the rehearsal.

### New Files

- `.squawk.toml` - squawk configuration, each exclusion documented.
- `scripts/list-new-migrations.sh` - prints the migration files added since a base commit.
- `scripts/lint-migrations.sh` - lints the given files and checks the ignore comments.
- `scripts/lint-new-migrations.sh` - the two above combined; what CI and developers run.
- `scripts/ci-start-supabase.sh` - the `db` job's start-with-retry step, moved without changes.
- `scripts/ci-export-supabase-env.sh` - the `db` job's env export step, moved without changes.
- `packages/dev-stack/src/migration-lint.unit.test.ts` - tests of the first three scripts and the config.
- `supabase/app_docs/backward-compatible-migrations.md` - the feature doc.

## Implementation Plan

### Phase 1: Foundation

Write the rule. Add squawk, its configuration and the scripts, with tests.

### Phase 2: Core Implementation

Move the shared CI steps into scripts, then add `migration-lint` and `old-code-new-schema`.

### Phase 3: Integration

Update the docs and rehearse both jobs locally: once with a destructive migration, once with a
compatible one.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the rule in `AGENTS.md`

Add a section `## Migration rules (backward compatibility)`. Content, in short bullets:

- Why: the migration runs before the new build is live, and a rollback runs old code on the new
  schema. Every migration must work with the code now in production.
- A new column is nullable or has a constant default. No volatile default.
- No `DROP`, `RENAME` or column type change in the same release as the code that stops using the old
  shape. Expand first (add the new shape, write both), contract in a later release, after no deployed
  code uses the old shape.
- `SET NOT NULL` only after an earlier release backfilled the column and its code always writes it.
- Functions are part of the shape, because the apps call them by name through RPC. Prefer
  `create or replace` with the same arguments, or a new function next to the old one. Dropping and
  recreating one is allowed only when every call from the production code still works (added
  arguments have defaults, the result keeps its existing fields).
- Tightening counts too, and the lint does not see it: a stricter `CHECK`, a new `UNIQUE`, a revoked
  grant or a narrower RLS policy must accept everything the production code does.
- Do not hide such statements in a `do` block; squawk does not read inside it.
- An intentional exception is one comment on the line above the statement, naming the release:
  `-- squawk-ignore ban-drop-column -- unused since v0.3.0`. For a compatible drop and recreate:
  `-- squawk-ignore ban-drop-function -- recreated below, callers from v0.3.0 still work`.
- Check with `yarn lint:migrations`.

### 2. Point the ADW profile at the rule

In `.adw/project.md`, under the existing headings only:

- **Tests:** `yarn lint:migrations` whenever `supabase/migrations/` changed (new files compared with
  `origin/develop`; no database needed).
- **Protected:** every new migration follows "Migration rules (backward compatibility)" in `AGENTS.md`.
  Never add a `squawk-ignore` comment only to make the lint pass, and never add an exclusion to
  `.squawk.toml` for a single migration. A plan that needs a destructive change splits it: this issue
  expands, a follow-up issue in a later release contracts.
- **Review:** for each new file in `supabase/migrations/`, the reviewer checks it against the rules,
  including what the lint cannot see (`do` blocks, tighter constraints, grants and policies, function
  signatures, and whether the release named in an ignore comment really stopped using the old shape).
  A violation is a `blocker`.

### 3. Add squawk

- `yarn add -D squawk-cli@2.77.0 --exact` at the root.
- Create `.squawk.toml` with `pg_version = "17"` (matches `major_version` in `supabase/config.toml`),
  `assume_in_transaction = true` and `excluded_rules`. Put a comment with the reason above each entry:
  - `require-concurrent-index-creation`, `disallowed-unique-constraint`: both ask for
    `CREATE INDEX CONCURRENTLY`, which cannot run inside the transaction the Supabase CLI uses.
    Tables are small today. Revisit when a table is large enough for a blocked write to matter.
  - `constraint-missing-not-valid`, `adding-foreign-key-constraint`: ask for `NOT VALID` plus a later
    `VALIDATE`, which concerns lock time on large tables, not compatibility.
  - `ban-drop-constraint`: the repository widens a `CHECK` list by dropping and re-adding the
    constraint, which old code accepts. `old-code-new-schema` covers a constraint old code relies on.
  - `require-lock-timeout`, `require-statement-timeout`: operational settings, not compatibility.
  - `prefer-bigint-over-int`: a style preference; integer cents and counters are deliberate.
- Exclude nothing else. Before writing the reasons, check each rule's page on `squawkhq.com/docs`.
- Root `package.json` scripts: `"squawk": "squawk --config .squawk.toml"` (this also lets knip see the
  binary in use) and `"lint:migrations": "bash scripts/lint-new-migrations.sh"`. If knip still reports
  `squawk-cli`, add it to root `ignoreDependencies` rather than dropping the dependency.

### 4. Write the lint scripts

Use `set -euo pipefail` and stay compatible with bash 3.2, the macOS default (no `mapfile`; expanding
an empty array under `set -u` fails). Migration file names contain no spaces, but quote them anyway.

- `scripts/list-new-migrations.sh <base>`: runs in the current git repository. Finds the merge base of
  `<base>` and `HEAD`, then prints, sorted and one per line, files matching
  `supabase/migrations/*.sql` that are added since then
  (`git diff --name-only --no-renames --diff-filter=A <merge-base>`) plus untracked ones
  (`git ls-files --others --exclude-standard`), so it also works before a commit. An unknown base is an
  error, never an empty list: an empty list would pass both jobs without checking anything.
- `scripts/lint-migrations.sh <file>...`: takes absolute paths or paths from the repository root, and
  changes to the repository root found from its own location.
  1. Every line containing `squawk-ignore` must also contain a release (`v` followed by three numbers
     separated by dots), and `squawk-ignore-file` is refused because it would hide later statements.
     Print `file:line` and the expected form.
  2. Run `yarn squawk <files>`.
  3. Run both checks even when the first one fails, then exit 1 if either failed.
- `scripts/lint-new-migrations.sh [base]`: base defaults to `origin/develop`. Prints the files it will
  lint, or `No new migrations.` and exits 0.

### 5. Test the lint scripts

Create `packages/dev-stack/src/migration-lint.unit.test.ts`. Run the scripts with `spawnSync("bash", ...)`
on files in a temporary directory, which `afterEach` removes.

- `lint-migrations.sh` fails and names the rule for each of: drop column, drop table, drop function,
  rename column, rename table, column type change, `SET NOT NULL`, volatile default, new `NOT NULL`
  column without a default. Put all of these files in one run and check the output per file, to keep
  the test fast.
- It passes a nullable column, a constant default, a new table with its index, a plain index on an
  existing table, and a widened `CHECK` (drop and re-add). This protects the exclusions.
- It passes a dropped column whose ignore comment names a release, fails the same comment without a
  release, and fails `squawk-ignore-file`.
- `list-new-migrations.sh`, in a temporary git repository: lists an added and an untracked migration;
  does not list an edited migration or a new file outside `supabase/migrations/`; fails on an unknown
  base. Set the git identity with `-c user.name=... -c user.email=...` and remove inherited `GIT_*`
  variables from the environment, because the pre-push hook sets them.

In `turbo.json` add a `dev-stack#test` task with `outputs: []` and `inputs`: `$TURBO_DEFAULT$`,
`$TURBO_ROOT$/.squawk.toml` and `$TURBO_ROOT$/scripts/` for each of the three lint scripts. Without it
turbo would replay a cached pass after a script changes.

### 6. Share the CI stack steps

- Move the body of "Start local Supabase" in the `db` job to `scripts/ci-start-supabase.sh`, and of
  "Export the local Supabase env for the integration tests" to `scripts/ci-export-supabase-env.sh`,
  with their comments. Keep the behaviour identical: the same port reservation, `-x` list, three
  attempts and waits, and values written only to `GITHUB_ENV`, never echoed.
- Each header says it is for the CI runner only (it uses `sudo sysctl` and `supabase stop --no-backup`)
  and must never be run on a developer machine.
- The `db` job calls them with `bash scripts/<name>.sh`. Change nothing else in that job, step names
  included.

### 7. Add the `migration-lint` job

- `if: github.event_name == 'pull_request'`, `runs-on: ubuntu-latest`, `permissions: contents: read`.
- Check out with `fetch-depth: 2`. On a pull request `HEAD` is the merge commit and `HEAD^1` is the
  current tip of the target branch, so the difference is exactly what the pull request adds.
- Corepack, Node and `yarn install --immutable` as in `check`, then
  `bash scripts/lint-new-migrations.sh HEAD^1`.

### 8. Add the `old-code-new-schema` job

- `if: github.event_name == 'pull_request' && github.base_ref == 'main'`,
  `permissions: contents: read`, `timeout-minutes: 20`. The job key is exactly `old-code-new-schema`.
- Steps:
  1. Check out the pull request into `pr/` with `fetch-depth: 2`.
  2. Step `new`, in `pr/`: run `scripts/list-new-migrations.sh HEAD^1`, print the list, and write
     `count` and `base` (`git rev-parse HEAD^1`) to `GITHUB_OUTPUT`. A script failure must fail the
     step, so assign its output to a variable instead of piping it. With count 0, print
     `No new migrations, nothing to check.`
  3. Every later step has `if: steps.new.outputs.count != '0'`, so the job succeeds in seconds without
     new migrations.
  4. Check out `ref: ${{ steps.new.outputs.base }}` into `main/`.
  5. Set up Supabase CLI 2.116.0 and generate the signing key in `pr/`, as in `db`. Copy
     `pr/supabase/signing_keys.json` to `main/supabase/`: the agent's integration tests compare the
     running stack's `kid` with that file.
  6. In `pr/`: `bash scripts/ci-start-supabase.sh`. A fresh start applies the pull request's migrations
     and seed, so no `db reset` is needed. Then `supabase migration list --local`, so the log shows
     the new schema.
  7. In `main/`: `supabase test db`, with step id `pgtap`.
  8. In `main/`: Corepack, Node 24 and `yarn install --immutable`. Leave out the yarn cache, because
     there is no lockfile at the workspace root.
  9. In `pr/`: `bash scripts/ci-export-supabase-env.sh`.
  10. In `main/`: the integration test command of the `db` job with the same two flags, with step id
      `integration`.
  11. On failure, a last step prints one `::error::` line for each failed suite saying that the code
      in production does not work with the new schema, that the failing tests are named in that step's
      log, and that the rules are in `AGENTS.md`.
- Steps 8 to 10 must also run when only `pgtap` failed, so that one run reports both suites. Use
  `!cancelled()` with the count check and the outcome of the step each one needs (for example,
  integration tests need a successful stack start and install). The failed `pgtap` step still fails
  the job.
- Do not add `continue-on-error`.
- A comment above the job explains why it exists, why the trees are side by side (yarn and turbo must
  not find the pull request's root above `main`'s), and that it uses only the runner's local database.
- Run `actionlint .github/workflows/ci.yml` and `shellcheck` on the new scripts. Both are installed on
  this machine; do not add them as dependencies.

### 9. Rehearse both jobs locally

This stands in for the unmerged test pull request of the acceptance criteria. It uses the shared local
database, so first check that no other ADW run is using it.

- Use only commits already in this branch's history, extracted with `git archive <commit> | tar -x`
  into new directories under `mktemp -d`. Never check out, merge or fetch files from another branch.
- **Destructive case.** Old code is the commit this branch started from (its tree equals `main`'s).
  The new tree is a copy of it plus one migration:
  `alter table public.user_profile drop column analytics_consent;`. Production code, pgTAP and an
  integration test use this column, and the seed does not.
  1. Lint that file with `scripts/lint-migrations.sh`. Expect exit 1 and `ban-drop-column`.
  2. Copy `supabase/signing_keys.json` into both trees and run `yarn install --immutable` in both.
     Run `yarn supabase db reset` in the new tree, then `yarn supabase test db` and the integration
     test command in the old tree. Expect `user_profile.test.sql` and
     `analytics-consent.integration.test.ts` to fail.
- **Compatible case.** Old code is the parent of the commit that added
  `20261224163359_host_send_message.sql`; the new tree is this branch. Lint the file and run the same
  commands. Expect both to pass. If an old test fails, find out why and record it; do not hide it.
- Finish with `yarn supabase db reset` from this worktree, so the shared database matches this branch
  again, and remove the temporary directories.
- Record commands, exit codes and failing test names in the feature doc. The pull request body
  describes the destructive test and its result. Never commit the rehearsal migration.

### 10. Update the docs

- `supabase/app_docs/backward-compatible-migrations.md`: what each layer catches and misses, how to
  split a destructive change over two releases, the ignore comment, how to read a failed
  `old-code-new-schema`, and the rehearsal result.
- `README.md`: add both checks to the layers table and the gates paragraph (when they run, and that
  they are not required until the owner adds them to the rulesets), and `yarn lint:migrations` to
  "Automated tests".
- `docs/conditional-docs.md`: an entry for the new doc at the end of the `supabase` section (when
  adding a migration; when `migration-lint` or `old-code-new-schema` fails; when changing
  `.squawk.toml`).
- `supabase/app_docs/tenant-core-schema.md`: the `-x` list and the retry are now in
  `scripts/ci-start-supabase.sh`.
- `apps/web/app_docs/integration-test-fixture.md`: `old-code-new-schema` runs the same tests from
  `main`.
- `packages/dev-stack/README.md`: one line saying its tests also cover the migration lint scripts.

### 11. Browser coverage

None: no workspace with a browser surface changes, and the profile has no E2E suite.

### 12. Run the validation commands

Run every command in `Validation Commands` and fix what fails.

## Testing Strategy

### Unit Tests

`packages/dev-stack/src/migration-lint.unit.test.ts` runs the real scripts and the real squawk binary
with the real `.squawk.toml`, so a wrong exclusion or a squawk upgrade that changes a rule is caught.

### Test Coverage

- **`*.unit.test.ts` (Vitest), `migration-lint.unit.test.ts`:** catches a dangerous pattern that stops
  being reported, an exclusion that is removed or too wide, an ignore comment without a release, and a
  base commit problem that would silently lint nothing. It fails without this feature, because the
  scripts and config do not exist.
- **Workflow wiring:** no automated test. A GitHub Actions job can only be proved by running it;
  `actionlint` checks the syntax and the local rehearsal proves the logic. `migration-lint` runs on
  this feature's own pull request; `old-code-new-schema` first runs on the next pull request into
  `main`.
- **pgTAP and integration tests:** no new ones, because the schema and the app code do not change.
- **Moved CI scripts:** no new test; the `db` job on this pull request runs both.

### Edge Cases

- No new migration: both jobs pass quickly.
- Unknown or missing base commit: an error, not a pass.
- A migration renamed in the pull request counts as added.
- A migration edited on `develop` before its first release is not linted there, but the release pull
  request lints it, because relative to `main` it is new.
- An ignore comment with no release, or a file-wide ignore.
- pgTAP fails: the integration tests still run and both suites are reported.
- The new migration fails to apply: the start step fails and shows the SQL error.
- `main` moves while the pull request is open: `HEAD^1` is the tip the merge commit was built on.

## Acceptance Criteria

- `AGENTS.md` has "Migration rules (backward compatibility)"; `.adw/project.md` refers to it under
  Tests, Protected and Review and keeps its nine headings in order; `CLAUDE.md` is unchanged.
- `migration-lint` runs on every pull request and lints only added migration files.
- The lint fails on drop column, rename, column type change, `SET NOT NULL` and a volatile default.
- Every exclusion in `.squawk.toml` has a written reason.
- A destructive statement passes only with an ignore comment that names a release.
- `old-code-new-schema` exists with exactly that name, runs only on pull requests into `main`, and
  succeeds quickly when there is no new migration.
- In the rehearsal the dropped column fails both checks, with the failing tests named, and the
  compatible case passes both. The results are in the feature doc and the pull request body.
- The current `develop` passes both checks.
- The `db` job behaves as before, and no file in `supabase/migrations/` changes.
- No job uses a secret or a hosted database.
- Typecheck, lint, knip, format and all tests pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck` - the new test file compiles; unfiltered because root files change
- `yarn turbo run lint` - no lint regressions
- `yarn prettier --check .` - formatting, this spec and the docs included
- `yarn knip` - `squawk-cli` is seen as used and nothing is dead
- `yarn check:em-dash` - no em-dash in a tracked file
- `yarn turbo run test --filter=./packages/dev-stack` - the migration lint tests
- `yarn turbo run test` - all unit tests
- `yarn turbo run build` - unfiltered, as the profile asks for a root change
- `yarn lint:migrations` - passes on this branch, which adds no migration
- `actionlint .github/workflows/ci.yml` - the workflow is valid
- `shellcheck scripts/*.sh` - the scripts are sound; report findings in older scripts, do not fix them
- `git diff --exit-code origin/develop...HEAD -- supabase/migrations CLAUDE.md` - neither changed
- `yarn supabase start` - local stack for the next commands
- `yarn supabase db reset` - restores the shared database after the rehearsal
- `yarn supabase test db` - pgTAP still passes

## Notes

- **New dependency:** `squawk-cli` 2.77.0, root dev dependency. It has no install script; the binary
  comes from an optional package per platform.
- **Overlap with #312 (pull request #315, open):** it also edits `AGENTS.md`, `.adw/project.md`,
  `README.md`, `docs/conditional-docs.md` and `turbo.json`, where it adds the same `dev-stack#test`
  task. If it merges first, merge the base branch, combine the two `inputs` lists and mention both
  checks in its "Releasing" section. It does not touch `ci.yml`.
- **For the owner after the merge:** both rulesets require only `check` and `db` today, so the new jobs
  do not block a merge yet. Add `migration-lint` to `protect-develop` and `protect-main`, and
  `old-code-new-schema` to `protect-main`, each after its first run. This is a repository setting; the
  implementation must not change it.
- **Known limit of `old-code-new-schema`:** `main`'s pgTAP tests also pin internal behaviour. A
  migration that changes such behaviour on purpose (for example, the platform fee percentage) can fail
  an old test although deployed code still works. The issue defines no bypass, so none is built. The
  feature doc says to read the failing test and let the owner decide. If this happens often, a
  reviewed skip list is a possible follow-up.
- **Rules left out on purpose:** squawk's opt-in rules `ban-revoke` and `ban-new-write-restriction` fit
  the topic, but on the migrations since 2026-12-17 they report 159 and 40 findings, mostly the normal
  revoke-then-grant pattern. The second job and the reviewer cover these cases instead.
