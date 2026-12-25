# Production migrations in CI

**Specifications:**

- specs/issue-312-adw-fd5f1b28-sdlc_planner-apply-migrations-ci-drift-check.md

## Overview

GitHub Actions applies Supabase migrations to the production database after a merge to `main`, so
nobody runs `supabase db push` by hand. A read-only check on every pull request into `main` fails
when the production migration history and the repository do not match.

## How it works

| Job                   | Trigger                             | Access to production                 |
| --------------------- | ----------------------------------- | ------------------------------------ |
| `migrate`             | push to `main`; `workflow_dispatch` | writes with `supabase db push`       |
| `prod-migration-sync` | pull request into `main`            | reads with `supabase migration list` |

- `.github/workflows/migrations.yml`: both jobs. They reach production only through
  `--db-url "$SUPABASE_DB_URL"`, never `supabase link`. The secret is in the `env` of the steps that
  use it, not of the whole job. The CLI is pinned to the version `ci.yml` uses, and each job first
  generates a throwaway signing key, because `supabase/config.toml` points at a gitignored file.
- `migrate` fails when started from a branch other than `main`. Its concurrency group
  `prod-migrations` never cancels a running migration. It runs `db push` without `--include-all`, so
  a migration older than production's last one is refused.
- `scripts/mask-db-url.sh`: masks the password (encoded and decoded), user, project ref and host in
  the job log. It fails when the secret is empty. Its optional argument names the variable to read:
  `SUPABASE_DB_URL` (the default) or `STAGING_SUPABASE_DB_URL`, which `staging-e2e.yml` passes.
- `scripts/check-prod-migrations.sh`: compares the pull request tree, the `main` tree and the JSON
  of `migration list`, and prints one row per version.
  - A version in production with no file in the pull request fails.
  - A version on `main` but missing from production fails, unless the pull request changes or
    removes the earliest missing file. This lets the repair of a failed `migrate` pass.
  - A new version passes, with a warning if it is older than production's last one.

## How to Use

1. Open the release pull request from `develop` into `main` and wait for its checks.
2. Merge it. `migrate` applies the pending migrations; with nothing pending it does nothing.
3. Vercel promotes the build after `migrate` passes, once the owner's settings are in place.

The owner's one-time settings and what to do when either job fails are in the root
[`README.md`, Releasing](../../README.md#releasing).

## Configuration

- `SUPABASE_DB_URL` repository secret: the session pooler URL, port 5432, with a percent-encoded
  password. Pull requests from forks do not receive it.
- Vercel Deployment Checks wait for a check named `migrate`, and the `protect-main` ruleset is to
  require `prod-migration-sync`. Renaming a job breaks these.
- The Supabase CLI version is written in `ci.yml`, twice in `migrations.yml` and in
  `staging-e2e.yml`; upgrade them together.

## Testing

`packages/dev-stack/src/prod-migrations.unit.test.ts` runs both scripts against fixture trees and a
made-up URL, with no network. `turbo.json` reruns the `dev-stack` tests when a script changes. Run
`yarn turbo run test --filter=./packages/dev-stack`, and `actionlint` on the workflow when it is
installed.

## Notes

- Agents and developers never run the workflow's commands by hand or start it with
  `gh workflow run`.
- The read-only limit of `prod-migration-sync` is a property of the workflow, not of the secret:
  the URL can write, so someone with push access could change the workflow in a branch.
- GitHub keeps one running and one waiting run per concurrency group. After quick merges a waiting
  `migrate` can be cancelled and its build is not promoted; the newest run applies every migration.
- The change also touches the repository root and `packages/dev-stack` (the test). It is documented
  here because it is database work.
