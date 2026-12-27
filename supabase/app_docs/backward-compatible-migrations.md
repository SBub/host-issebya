# Backward compatible migrations

**Specifications:**

- specs/issue-313-adw-9c72f46f-sdlc_planner-enforce-backward-compatible-migrations.md
- specs/issue-340-adw-60345228-sdlc_planner-n1-warn-known-schema-checks.md

## Overview

A release runs the migration before the new build is live, and a rollback runs old code on the new
schema. Both are safe only when the code in production keeps working on the new schema. The rules are
in root `AGENTS.md`, "Migration rules (backward compatibility)". This page explains how they are
enforced and what to do when a check fails.

## The three layers

| Layer                                                                 | Catches                                                                                                                                                    | Misses                                                                                                                       |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Rules in `AGENTS.md`, checked by the reviewer                         | Everything a person or agent can see in the diff                                                                                                           | What the reviewer overlooks                                                                                                  |
| `migration-lint` (squawk), every pull request                         | Drop of a column, table, function, view or type; rename; column type change; `SET NOT NULL`; a volatile default; a new `NOT NULL` column without a default | SQL inside `do $$ ... $$`; a stricter `CHECK` or new `UNIQUE`; revoked grants; narrower policies; changed function behaviour |
| `old-code-new-schema`, pull requests into `main` that add a migration | Anything that breaks a pgTAP or integration test of `main`, whatever the SQL looks like                                                                    | Production code that no test covers                                                                                          |

`migration-lint` checks only files the pull request adds. Run the same check locally with
`yarn lint:migrations` (new files compared with `origin/develop`, uncommitted ones included).

Neither job uses a secret or a hosted database. Until the owner adds them to the required checks of
the branch rulesets, neither blocks a merge, so look at their result before merging.

The release pull request also applies the same migrations to the hosted staging database
(`staging-migrate`), which keeps its data between runs, before production gets them. This catches a
migration that works only on an empty or seeded database. See [`docs/staging.md`](../../docs/staging.md).

## How it works

- `.squawk.toml`: the squawk settings and the excluded rules.
- `scripts/list-new-migrations.sh`: lists the migrations added since the merge base, untracked files
  included. An unknown base is an error, never an empty list.
- `scripts/lint-migrations.sh`: checks the ignore comments of the given files and runs squawk on them.
- `scripts/lint-new-migrations.sh`: runs the two above; used by `yarn lint:migrations` and by CI.
- `.github/workflows/ci.yml`: the jobs `migration-lint` and `old-code-new-schema`. The second checks
  out the pull request into `pr/` and `main` into `main/`, starts the stack with the new schema from
  `pr/`, then runs pgTAP and the `web` and agent integration tests from `main/`. With no new
  migration it skips the rest and passes.
- `scripts/check-n1-pgtap.sh`: reads the pgTAP output of `old-code-new-schema` and decides whether the
  step fails. See the next section.
- `.github/actions/supabase-start` (which runs `scripts/ci-start-supabase.sh` and
  `scripts/ci-supabase-image-cache.sh`) and `scripts/ci-export-supabase-env.sh`: CI runner only,
  shared by the `db` and `old-code-new-schema` jobs. Never run them on a developer machine.

## Schema-shape checks in `old-code-new-schema`

Some tests compare the exact catalog: the full list of functions a role may execute, or a whole JSON
row. On `main` such a test fails as soon as a migration adds a function or a field, although old code
never calls the function and ignores the field. That is not an N-1 break, so the job only warns:

- **`supabase/tests/n1-known-schema-checks.txt`** lists descriptions of tests on `main`, one per line:
  `<exact description> -- <reason>`. The reason names the migration that made the test fail. The job
  reads the pull request's copy of the file.
- **`[schema]`** at the start of a description has the same effect without a line in the file.

What the job prints for the pgTAP step:

| Line          | Meaning                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `::warning::` | A listed or `[schema]` assertion failed. The step still passes.                                                      |
| `::notice::`  | A listed description passes, or is no longer in `main`'s tests. Remove its line.                                     |
| `::error::`   | Any other assertion failed, a test file did not finish, or the output does not prove that all tests ran. Step fails. |

A file that aborts on an SQL error always fails the step, whatever is listed: a dropped column often
looks like this. So does a bad line in the list file: no `--` separator, an empty description or
reason, or a description listed twice.

Which one to use:

- `@>` (containment) when the test is about content. An added field then does not matter.
- `[schema]` when the exact shape is the point, for example an allowlist of grants.
- The list file only for a test that is already on `main`, where the description cannot change before
  the next release.

The limit: these failures only warn, also when the changed function or field is one that old code
really uses. That case needs a behaviour test of its own. The reviewer checks each new line in the
list and its reason, because a pull request can excuse a real failure there. The `db` job is not
affected: develop's own tests must all pass, `[schema]` ones included.

## Splitting a destructive change

Example: replace column `a` with column `b`.

1. **Release 1, expand.** Add `b` (nullable or with a constant default). The code writes both and
   reads `b`, falling back to `a`. Backfill `b`.
2. **Release 2.** The code no longer reads or writes `a`. No migration touches `a` yet, because the
   code of release 1 is still live while release 2 is deployed, and a rollback returns to it.
3. **Release 3, contract.** Drop `a`, with a comment naming release 2:

   ```sql
   -- squawk-ignore ban-drop-column -- unused since v0.3.0
   alter table public.t drop column a;
   ```

`SET NOT NULL` follows the same order: backfill and always write the column first, tighten in a later
release.

## The ignore comment

- It goes on the line directly above the statement. Another comment line in between breaks it.
- The second `--` is required; without it squawk reads the reason as a rule name.
- It must name a release (`v0.3.0`). `scripts/lint-migrations.sh` refuses one without it, and refuses
  `squawk-ignore-file`, which would hide later statements too.
- The lint cannot tell whether the named release really stopped using the old shape. The reviewer
  checks that.

Rules excluded for the whole repository are in `.squawk.toml`, each with its reason. Do not add an
exclusion for one migration.

## When `old-code-new-schema` fails

1. The error lines name the suite: pgTAP, integration tests or both. Open that step's log for the
   names of the failing tests. The tests are `main`'s, not the pull request's. For pgTAP, the
   `::error::` lines name the file and the description; warnings are not the cause.
2. If the start step failed instead, a migration did not apply; the log shows the SQL error.
3. If the test fails because production code needs the old shape, split the change as above.
4. If the test only pins an internal value that the migration changes on purpose (for example the
   platform fee percentage), deployed code may still work. Read the test and let the owner decide.
   Only a check of the schema's exact shape may go into `n1-known-schema-checks.txt`; there is no
   bypass for a test of behaviour.

## Testing

`yarn turbo run test --filter=./packages/dev-stack` runs
`packages/dev-stack/src/migration-lint.unit.test.ts`, which covers the lint scripts and
`.squawk.toml`. Those files are inputs of the `dev-stack#test` task in `turbo.json`, so changing one
reruns the tests; add a new lint script there too.

The same command runs `packages/dev-stack/src/n1-pgtap.unit.test.ts`, which covers
`scripts/check-n1-pgtap.sh` with sample pgTAP output and checks that the real list file parses.

## Rehearsal

GitHub runs `old-code-new-schema` only on a pull request into `main`, so its logic was rehearsed on a
developer machine on 2026-12-25, against the local database. The old code and the new schema were
separate trees extracted with `git archive`. For each case: `scripts/lint-migrations.sh <file>`, then
`yarn supabase db reset` in the new tree, then in the old tree `yarn supabase test db` and

```sh
REQUIRE_LOCAL_STACK=1 REQUIRE_OTP_CODE=1 yarn turbo run test \
  --filter=./apps/web --filter=./apps/guest-communication-agent --force --continue
```

**Destructive case.** Old code: `f58bc2b`, whose tree equals `main`'s. New schema: the same tree plus
one migration, never committed: `alter table public.user_profile drop column analytics_consent;`.

| Command                      | Exit | Result                                                                                                                                                                                                                    |
| ---------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/lint-migrations.sh` | 1    | `ban-drop-column`                                                                                                                                                                                                         |
| `yarn supabase db reset`     | 0    | the migration applies                                                                                                                                                                                                     |
| `yarn supabase test db`      | 1    | `user_profile.test.sql`: tests 1, 3, 4, 5 and 7 fail, then the file aborts                                                                                                                                                |
| integration tests            | 1    | `web`: `analytics-consent.integration.test.ts`, "is saved, changed and read only by its own login"; agent: `stripe-booking-event.integration.test.ts`, "names the guest's login for analytics only with a stored consent" |

**Compatible case.** Old code: `c043eb9`, the parent of the commit that added
`20261224163359_host_send_message.sql`. New schema: this repository with that migration.

| Command                      | Exit | Result                               |
| ---------------------------- | ---- | ------------------------------------ |
| `scripts/lint-migrations.sh` | 0    | no issues                            |
| `yarn supabase db reset`     | 0    | the migration applies                |
| `yarn supabase test db`      | 0    | 114 files, 2944 tests pass           |
| integration tests            | 0    | `web` 1374 and agent 1051 tests pass |

The first run of the destructive case had no `--continue`. Turbo then stopped the `web` tests when
the agent's tests failed, and the log did not name the failing `web` test. The CI job therefore uses
the flag.
