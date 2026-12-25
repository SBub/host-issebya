# Chore: Apply Supabase migrations in CI on merge to main, plus a production drift check

## Metadata

issue_number: `312`
adw_id: `fd5f1b28`
issue_json: ``{"body":"## Why\n\nProduction migrations are still applied by hand: before each release the owner runs `supabase db push` in their own terminal (v0.2.0 needed it for `20261224163359_host_send_message.sql`). That is slow, easy to forget, and the code can go live before its migration. Migrations must be part of the release, in CI, with no manual step. Decided with the owner (see the release design: migrations in CI, ported from the owner's other project).\n\nThe repo secret `SUPABASE_DB_URL` already exists: a session pooler URL (`aws-1-eu-west-1.pooler.supabase.com:5432`, port 5432 session mode, password percent-encoded). Use it only through `--db-url`; never `supabase link` (it depends on Management API privileges that can be revoked upstream, which broke the same pipeline in the other project).\n\n## Scope\n\nNew workflow `.github/workflows/migrations.yml` (separate from `ci.yml`):\n\n1. **`migrate`** on `push` to `main` (every push, no path filter, so the check always exists on every main commit) and on `workflow_dispatch`:\n   - `supabase db push --db-url \"$SUPABASE_DB_URL\" --include-all` is NOT used; plain `supabase db push --db-url \"$SUPABASE_DB_URL\"`, non-interactive (`--yes` or equivalent for the pinned CLI version).\n   - When nothing is pending it succeeds as a no-op.\n   - `concurrency: { group: prod-migrations, cancel-in-progress: false }` so two pushes never migrate at once.\n   - Print only migration names and results, never the URL. Mask anything derived from the secret.\n   - The job name must be exactly `migrate`: Vercel Deployment Checks will wait for it (step 4).\n2. **`prod-migration-sync`** on every pull request into `main`, read-only (`supabase migration list --db-url ...`):\n   - Fails if production holds a migration version that has no file in the PR's tree (someone changed prod by hand, or history diverged).\n   - Fails if a migration already on `main` is missing from production (a previous `migrate` failed silently).\n   - Passes when the only differences are the new migrations this PR brings.\n   - Prints a short table: version, in repo, in prod.\n3. Pin the Supabase CLI version, the same way `ci.yml` does.\n4. **Docs, and the Vercel step for the owner.** In the README's deploy/release section, describe the release flow: merge the release PR, `migrate` runs, Vercel promotes the build only after `migrate` passes. Add the exact Vercel setting the owner turns on (both projects: Settings, Deployment Checks, add the GitHub check `migrate`), and what to do if `migrate` fails (the old code stays live; fix the migration in a new PR; re-run with workflow_dispatch).\n5. Add `prod-migration-sync` to the required checks note in the README (the owner adds it to the `protect-main` ruleset).\n\n## Out of scope\n\n- Backward compatibility checks (separate issue: lint plus old-code-new-schema test).\n- Any change to `ci.yml`'s `db` job (it already applies the full migration history to a fresh local database on every PR).\n- Running anything against production from a pull request except the read-only `migration list`.\n\n## Acceptance\n\n- `actionlint` (or the repo's workflow lint, if any) passes on the new file.\n- The PR description shows a dry reasoning of each job's trigger and that no PR job can write to production.\n- After the next release merge, the `migrate` run on `main` succeeds (a no-op if nothing is pending) and the owner never runs `db push` by hand again (checked by Claude after the release).\n","number":312,"title":"Release: apply Supabase migrations in CI on merge to main, plus a prod migration drift check"}``

## Chore Description

Production migrations are applied by hand before each release. Move this into CI with one new workflow, `.github/workflows/migrations.yml`:

- `migrate`: on every push to `main` and on `workflow_dispatch`, applies pending migrations with `supabase db push --db-url`. No-op when nothing is pending. Vercel waits for this check before promoting a build.
- `prod-migration-sync`: on every pull request into `main`, reads the production migration history and fails on drift.

The README gets the release flow and the owner's one-time settings. The rule files (`AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md`) say "never `db push` or `--db-url`"; they get one narrow exception for this workflow. Agents and developers still never run those commands.

### Behaviour worth knowing (Supabase CLI 2.116.0, read from its source)

- `db push --yes` answers the prompt, prints migration file names, and exits 0 when up to date.
- It exits 1 when production has a version with no local file, and when a pending migration is older than production's last one (no `--include-all`).
- `migration list --output-format json` prints `{"migrations":[{"local","remote","time"}],"message"}` on stdout; `remote` is empty when production lacks the version. On failure the error JSON also goes to stdout.
- `supabase/config.toml` points at the gitignored `supabase/signing_keys.json`, so both jobs generate a throwaway key first, like the `db` job.

### Decisions beyond the issue text

1. **`workflow_dispatch` only works from `main`.** It can be started from any branch, which would push `develop`'s migrations to production. A first step fails the job otherwise.
2. **A pull request that repairs a failed migration passes the drift check.** Read literally, "fail if a migration on `main` is missing from production" would also block the fix the issue prescribes, because the failed migration is on `main` and missing. So the missing versions are accepted only when the pull request changes or removes the earliest missing file, the one that blocks the rest. Otherwise the check fails as asked.
3. **A new migration older than production's last one gives a warning, not a failure.** The issue says new migrations pass, but `db push` will refuse this one after the merge, so the log says to rename it.

## Relevant Files

Use these files to resolve the chore:

- `.github/workflows/ci.yml` - read only. Source of the CLI pin (`supabase/setup-cli@v1`, `2.116.0`) and the signing key step. Do not change it.
- `README.md` - has no release section yet; "How quality is ensured" has the gates paragraph.
- `AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md` - hold the "never `db push`" rules and must stay in step.
- `turbo.json` - the `dev-stack` test must rerun when the scripts at the root change.
- `packages/dev-stack/AGENTS.md`, `packages/dev-stack/vitest.config.ts` - read only. This package hosts the script test: it is the only Node tooling package with Vitest, and its config picks up `src/**/*.unit.test.ts`.
- `scripts/check-no-em-dash.sh` - read only, style reference for shell scripts.
- `supabase/app_docs/tenant-core-schema.md` - read only, how CI runs the database tests.

### New Files

- `.github/workflows/migrations.yml`
- `scripts/mask-db-url.sh` - masks the parts of the database URL in the job log.
- `scripts/check-prod-migrations.sh` - the drift comparison; no network and no secret.
- `packages/dev-stack/src/prod-migrations.unit.test.ts` - tests of both scripts.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

Never run `supabase db push`, `supabase migration list` or anything with `--db-url` while implementing. The scripts are tested with fixtures only.

### Step 1: Add `scripts/mask-db-url.sh`

GitHub masks the whole secret, not its parts, and a connection error can print the host or user. Create the file with:

```bash
#!/usr/bin/env bash
set -euo pipefail
if [ -z "${SUPABASE_DB_URL:-}" ]; then
  echo "::error::The SUPABASE_DB_URL secret is empty (pull requests from forks never receive it)."
  exit 1
fi
rest="${SUPABASE_DB_URL#*://}"
credentials="${rest%@*}"
address="${rest##*@}"
user="${credentials%%:*}"
password="${credentials#*:}"
decoded="$(printf '%b' "${password//%/\\x}")"
for value in "$password" "$decoded" "$user" "${user#*.}" "${address%%[:/?]*}"; do
  if [ -n "$value" ]; then
    # The runner decodes %25 in command values, so a literal % must be escaped.
    echo "::add-mask::${value//%/%25}"
  fi
done
```

- Add a short header comment saying why it exists and that it reads `SUPABASE_DB_URL` from the environment.

### Step 2: Add `scripts/check-prod-migrations.sh`

Arguments: the pull request tree, the `main` tree, the JSON file from `supabase migration list`. Create the file with:

```bash
#!/usr/bin/env bash
set -euo pipefail
pr_dir="$1" main_dir="$2" list_json="$3"
migrations="supabase/migrations"
versions() { (cd "$1/$migrations" && ls) | sed -n 's/^\([0-9]\{1,\}\)_.*\.sql$/\1/p' | LC_ALL=C sort -u; }
file_of() { find "$1/$migrations" -maxdepth 1 -name "$2_*.sql" | head -n 1; }
has() { grep -qxF -- "$2" <<<"$1"; }

if ! jq -e '.migrations | arrays' "$list_json" >/dev/null 2>&1; then
  echo "::error::Unexpected output of supabase migration list; cannot compare."
  exit 1
fi
prod="$(jq -r '.migrations[].remote | select(. != "")' "$list_json" | LC_ALL=C sort -u)"
repo="$(versions "$pr_dir")"
main="$(versions "$main_dir")"
if [ -z "$repo" ] || [ -z "$main" ]; then
  echo "::error::No migration files found in the pull request or in main; cannot compare."
  exit 1
fi

last_prod="$(tail -n 1 <<<"$prod")"
failed=0 repairing=0 first_missing=1
printf '%-16s %-8s %-8s %s\n' version "in repo" "in prod" note
while IFS= read -r v; do
  in_repo=no in_prod=no note=""
  if has "$repo" "$v"; then in_repo=yes; fi
  if has "$prod" "$v"; then in_prod=yes; fi
  if [ "$in_prod" = yes ] && [ "$in_repo" = no ]; then
    note="FAIL: in production, no file in this pull request"
    failed=1
  elif [ "$in_prod" = no ] && has "$main" "$v"; then
    if [ "$first_missing" = 1 ]; then
      first_missing=0
      pr_file="$(file_of "$pr_dir" "$v")"
      if [ -z "$pr_file" ] || ! cmp -s "$pr_file" "$(file_of "$main_dir" "$v")"; then repairing=1; fi
    fi
    if [ "$repairing" = 1 ]; then
      note="on main, not in production: repaired by this pull request"
    else
      note="FAIL: on main, missing from production"
      failed=1
    fi
  elif [ "$in_prod" = no ]; then
    note="new in this pull request"
    if [[ -n "$last_prod" && "$v" < "$last_prod" ]]; then
      note="$note; OLDER than the last one in production"
      echo "::warning::Migration $v is older than production's last one, so db push will refuse it. Rename it to a newer version before merging."
    fi
  fi
  printf '%-16s %-8s %-8s %s\n' "$v" "$in_repo" "$in_prod" "$note"
done < <(printf '%s\n' "$repo" "$main" "$prod" | sed '/^$/d' | LC_ALL=C sort -u)

if [ "$failed" = 1 ]; then
  echo "::error::Production migrations and the repository differ. See the FAIL rows above."
  exit 1
fi
echo "No unexpected difference between production and the repository."
```

- Add a short header comment with the arguments and the three rules (production-only fails; on `main` but missing fails unless this pull request repairs the earliest one; new ones pass).

### Step 3: Test the scripts

Create `packages/dev-stack/src/prod-migrations.unit.test.ts`. Run each script with `execFileSync` or `spawnSync("bash", [script, ...])`, resolving the path from `import.meta.url`, with fixture trees in a temporary directory removed after each test.

`check-prod-migrations.sh` (exit code, and the row or message named):

- production equals `main`, the pull request adds one: 0, "new in this pull request"
- nothing differs: 0
- production has a version with no file: 1
- a `main` migration missing from production, untouched by the pull request: 1
- the same, with the earliest missing file changed: 0; with it removed and replaced by a newer version: 0
- two missing and only the later one changed: 1
- a new version older than production's last one: 0, with `::warning::`
- `{}` as the list JSON: 1
- empty production history while `main` has migrations: 1

`mask-db-url.sh`, with a made-up URL such as `postgresql://postgres.ref:p%40s@db.example.com:5432/postgres`:

- emits `::add-mask::` for the encoded password (`p%2540s`), the decoded one (`p@s`), the user, the ref and the host
- every output line starts with `::add-mask::`
- an empty variable exits 1

If `eslint-plugin-no-secrets` or a secret scanner objects to the fixture, build the URL from parts; do not disable a rule.

In `turbo.json`, next to the other `<workspace>#test` tasks, add:

```json
"dev-stack#test": {
  "outputs": [],
  "inputs": [
    "$TURBO_DEFAULT$",
    "$TURBO_ROOT$/scripts/check-prod-migrations.sh",
    "$TURBO_ROOT$/scripts/mask-db-url.sh"
  ]
}
```

### Step 4: Add `.github/workflows/migrations.yml`

```yaml
# Production database migrations. This is the only place that touches the production database:
# `migrate` applies pending migrations after a merge to main, `prod-migration-sync` only reads the
# migration history on a pull request into main. Never `supabase link`: it needs Management API
# rights. The secret is given only to the steps that need it.
name: Migrations

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  # Vercel Deployment Checks wait for a check with exactly this name. Do not rename the job.
  migrate:
    if: github.event_name != 'pull_request'
    runs-on: ubuntu-latest
    timeout-minutes: 15
    concurrency:
      group: prod-migrations
      cancel-in-progress: false
    steps:
      # workflow_dispatch can be started from any branch; only main may migrate production.
      - name: Require main
        if: github.ref != 'refs/heads/main'
        run: |
          echo "::error::Run this workflow from main."
          exit 1

      - uses: actions/checkout@v4

      - name: Set up Supabase CLI
        uses: supabase/setup-cli@v1
        with:
          version: 2.116.0

      # supabase/config.toml needs this gitignored file, see the db job in ci.yml.
      - name: Generate throwaway JWT signing key
        run: |
          echo '[]' > supabase/signing_keys.json
          supabase gen signing-key --algorithm ES256 --yes

      - name: Mask the parts of the database URL
        env:
          SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}
        run: bash scripts/mask-db-url.sh

      # Without --include-all: a migration older than production's last one fails instead of being
      # applied out of order. With nothing pending this prints "up to date" and succeeds.
      - name: Apply pending migrations
        env:
          SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}
        run: supabase db push --db-url "$SUPABASE_DB_URL" --yes

  prod-migration-sync:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      # The pull request merged into main.
      - uses: actions/checkout@v4

      # The current main, to tell its migrations from the new ones.
      - uses: actions/checkout@v4
        with:
          ref: main
          path: main-tree

      - name: Set up Supabase CLI
        uses: supabase/setup-cli@v1
        with:
          version: 2.116.0

      # supabase/config.toml needs this gitignored file, see the db job in ci.yml.
      - name: Generate throwaway JWT signing key
        run: |
          echo '[]' > supabase/signing_keys.json
          supabase gen signing-key --algorithm ES256 --yes

      - name: Mask the parts of the database URL
        env:
          SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}
        run: bash scripts/mask-db-url.sh

      # Read-only. In json mode a failure is reported on stdout, so print it from the file.
      - name: Read the production migration history
        env:
          SUPABASE_DB_URL: ${{ secrets.SUPABASE_DB_URL }}
        run: |
          list="$RUNNER_TEMP/prod-migrations.json"
          if ! supabase migration list --db-url "$SUPABASE_DB_URL" --output-format json > "$list"; then
            jq -r '.error.message // "no details"' "$list" || true
            echo "::error::Could not read the production migration history."
            exit 1
          fi

      - name: Compare production with the repository
        run: bash scripts/check-prod-migrations.sh . main-tree "$RUNNER_TEMP/prod-migrations.json"
```

- The job names are a contract: `migrate` with Vercel, `prod-migration-sync` with the `protect-main` ruleset. Give neither a `name:`.
- The secret stays in the `env` of the steps that use it, never at job or workflow level, and is never echoed. No `set -x`, no `--debug`.

### Step 5: Document the release flow in `README.md`

Add a `## Releasing` section between "How to test" and "Repo layout":

- **Flow:** open the release pull request from `develop` into `main`; `check`, `db` and `prod-migration-sync` pass; merge; `migrate` applies pending migrations while Vercel builds; Vercel promotes the build only after `migrate` passes. Nobody runs `supabase db push` by hand.
- **One-time setup for the owner:**
  - Vercel, in both projects (web and guest-communication-agent): Settings, Deployment Checks (in the Build and Deployment settings), Add Checks, provider GitHub, select `migrate`. Automatic aliasing for production must be on (Settings, Environments, Production). `migrate` may be selectable only after its first run on `main`.
  - GitHub, `protect-main` ruleset, required status checks: `check`, `db` and `prod-migration-sync`. Add the last one after it has run once.
  - The `SUPABASE_DB_URL` repository secret: session pooler, port 5432, percent-encoded password. Never write its value.
- **If `migrate` fails:** the old code stays live. Read the log.
  - Temporary cause (network, database unavailable): run the "Migrations" workflow again from `main` (Actions, Run workflow).
  - Bad SQL: fix the failed migration file itself in a new pull request and release it. It is not in production's history, so editing it is allowed; a new file alone does not help, because the failed one still runs first. `prod-migration-sync` accepts such a repair. Merging it runs `migrate` again.
  - Migrations with statements that cannot run in a transaction (such as `CREATE INDEX CONCURRENTLY`) can be left half applied; check the database before the retry.
  - Do not use Vercel's Force Promote: it skips the check.
- **If `prod-migration-sync` fails:** what each FAIL row means, and that it also fails while a `migrate` run is still in progress (re-run it afterwards).

In "How quality is ensured", extend the Gates paragraph with one sentence: a pull request into `main` also needs `prod-migration-sync`, with a link to the new section.

### Step 6: Bring the rule files in step

- `.adw/project.md`, Protected: after the ban on hosted Supabase commands, add that the only exception is `.github/workflows/migrations.yml`, which GitHub runs; never run its commands by hand, never start it with `gh workflow run`, and never add another place that uses `SUPABASE_DB_URL`. In the "never edit an applied migration" rule, add that a migration whose `migrate` run failed is not applied and is repaired in place (README, Releasing). Keep the nine headings.
- `.adw/project.md`, Tests: one line saying `actionlint` checks a changed workflow, when it is installed.
- `AGENTS.md`, Ports: add the same exception to the sentence about `supabase db push`.
- `docs/conditional-docs.md`: add the exception to the `supabase/config.toml` entry, and at the end of "Cross-cutting constraints" an entry for `.github/workflows/migrations.yml` with README "Releasing": read when changing a workflow that touches production, when a `migrate` or `prod-migration-sync` run fails, or when renaming either job.

### Step 7: Prepare the pull request description

It must contain this reasoning (acceptance criterion):

| Job                   | Trigger                             | Access to production                                              |
| --------------------- | ----------------------------------- | ----------------------------------------------------------------- |
| `migrate`             | push to `main`; `workflow_dispatch` | writes with `db push`; skipped on pull requests, fails off `main` |
| `prod-migration-sync` | pull request into `main`            | only `migration list`, which reads the history                    |
| `check`, `db`         | unchanged                           | none; they never receive the secret                               |

State the limit honestly: this is what the workflow does. The secret itself can write, so someone with push access could change the workflow in a branch. Pull requests from forks never receive the secret.

### Step 8: Run the validation commands

- Run everything under `Validation Commands`.

## Test Coverage

- `packages/dev-stack/src/prod-migrations.unit.test.ts` (Vitest, `*.unit.test.ts`): catches a drift check that passes when production differs, one that blocks a legitimate release or repair, and a mask script that leaves the password or host unmasked. Nothing covers these today.
- The workflow YAML has no test layer in this repository; `actionlint` checks it. The real runs are the acceptance check: `prod-migration-sync` on the next release pull request and `migrate` after its merge.
- No pgTAP, E2E or screenshots: no schema or user-visible change.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

The change is mostly at the repository root, so the turbo commands are unfiltered.

- `actionlint .github/workflows/migrations.yml` - the acceptance criterion; also runs shellcheck on the inline scripts when it is installed.
- `shellcheck scripts/mask-db-url.sh scripts/check-prod-migrations.sh` - the two new scripts.
- `yarn turbo run typecheck` - the new test file type-checks.
- `yarn turbo run lint` - no lint regressions.
- `yarn prettier --check .` - formatting of YAML, JSON and Markdown.
- `yarn knip` - no dead code.
- `yarn check:em-dash` - house rule; run it after `git add`, it reads tracked files only.
- `yarn turbo run test` - the new unit tests and every existing one.
- `yarn turbo run build` - every workspace still builds.
- `yarn supabase start` - idempotent, for the profile's database checks.
- `yarn supabase db reset` - rebuilds the local database from the migrations and seed.
- `yarn supabase test db` - every pgTAP file passes.
- `git diff --exit-code origin/develop -- .github/workflows/ci.yml supabase/migrations` - neither changed.

## Notes

- Checked while planning: the workflow above passes `actionlint` and Prettier, both scripts pass `shellcheck`, and both gave the expected results under macOS bash 3.2 on most of the Step 3 cases. Nothing was run against production, and the CLI behaviour comes from its source, not from a live run.
- `actionlint` and `shellcheck` are not project dependencies; they are installed on the owner's machine. If one is missing, report it instead of adding a dependency.
- GitHub keeps one running and one waiting run per concurrency group. With three quick merges the middle `migrate` is cancelled and its build is not promoted; the newest run applies every migration, so nothing is lost.
- `migrate` shows as skipped on pull requests, and `prod-migration-sync` as skipped on `main`. The skipped `migrate` sits on the pull request's commit, not on the merge commit Vercel builds, provided releases use a merge commit as today.
- This pull request targets `develop`, so neither job really runs on it. The first real run is the next release.
- Possible follow-up, out of scope: a read-only database role with its own secret for `prod-migration-sync`, which would remove the limit named in Step 7.
- The CLI version now lives in `ci.yml` and twice in `migrations.yml`; upgrade them together.
- Commit without a scope: `ci: apply migrations on merge to main and check production drift`.
