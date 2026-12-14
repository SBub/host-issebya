# Patch: Generate a per-run local signing key in the CI db job

## Metadata

adw_id: `4f931f8c`
review_change_request: `supabase/config.toml now sets signing_keys_path = "./signing_keys.json" (spec step 1), and that file is gitignored, so it never exists on a fresh checkout. Every Supabase CLI command then fails ('failed to read signing keys: ENOENT'). The db job of .github/workflows/ci.yml runs supabase start straight after checkout, and CI run 49390761733 on PR #38 fails at 'Start local Supabase'. Add a step between 'Set up Supabase CLI' and 'Start local Supabase' that creates a throwaway local key (echo '[]' > supabase/signing_keys.json, then supabase gen signing-key --algorithm ES256 non-interactively), with a comment that it is a per-run key for the runner's local Docker database, never committed. Do not remove signing_keys_path and do not commit a key. Then confirm the db job passes on the PR. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-32-adw-4f931f8c-sdlc_planner-guest-reply-agent-token.md`
**Issue:** Step 1 of the spec points `[auth] signing_keys_path` in `supabase/config.toml` at `./signing_keys.json`, which is gitignored (`.gitignore` line 23). On a fresh CI checkout the file is missing, so `supabase start` in the `db` job of `.github/workflows/ci.yml` exits 1 with `failed to read signing keys: ENOENT`, and pgTAP never runs. The branch diff does not touch `ci.yml`, so every CI database run stays red after merge.
**Solution:** Add one step to the `db` job, between `Set up Supabase CLI` and `Start local Supabase`, that writes `[]` to `supabase/signing_keys.json` and then runs `supabase gen signing-key --algorithm ES256 --yes`. Verified locally with CLI 2.116.0 against a temp copy of `supabase/config.toml`: with an existing `[]` file the CLI asks `Do you want to overwrite the existing supabase/signing_keys.json file? [Y/n]`; the global `--yes` flag answers it non-interactively and the file ends with exactly one ES256 key. No `yes |` pipe is needed. `signing_keys_path` stays as is and no key is committed.

## Files to Modify

Use these files to implement the patch:

- `.github/workflows/ci.yml` (job `db` only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the key generation step to the `db` job

- In `.github/workflows/ci.yml`, job `db`, insert this step directly after `Set up Supabase CLI` and before the existing comment `# Everything below acts on the runner's own local Docker database, never a hosted project.`:
  ```yaml
  # supabase/config.toml points [auth] signing_keys_path at supabase/signing_keys.json, which is
  # gitignored and never committed, so a fresh checkout has none and every supabase command fails.
  # This makes a throwaway per-run ES256 key for the runner's local Docker database only; it is
  # discarded with the runner and never committed. --yes answers the overwrite prompt.
  - name: Generate local JWT signing key
    run: |
      echo '[]' > supabase/signing_keys.json
      supabase gen signing-key --algorithm ES256 --yes
  ```
- Use hyphens only, never an em-dash (profile rule and the `No em-dashes` CI step).
- Do not change `supabase/config.toml`, `.gitignore` or any other job, and do not add `supabase/signing_keys.json` to git.

### Step 2: Simulate the step locally on a fresh copy

- Reproduce a fresh checkout without touching this worktree's own key: from the worktree root, `T=$(mktemp -d) && mkdir -p $T/supabase && cp supabase/config.toml $T/supabase/ && echo '[]' > $T/supabase/signing_keys.json && yarn supabase --workdir $T gen signing-key --algorithm ES256 --yes </dev/null`, then confirm `$T/supabase/signing_keys.json` holds one key with `"alg": "ES256"` (do not print the private `d` value), then `rm -rf $T`.

### Step 3: Confirm the `db` job passes on PR #38

- After the branch is pushed by the pipeline, run `gh pr checks 38` (or `gh run list --branch feat/issue-32-adw-4f931f8c-guest-reply-agent-token --workflow CI`) and confirm the `db` job passes the steps `Generate local JWT signing key`, `Start local Supabase`, `Rebuild the database from migrations and seed` and `Database tests (pgTAP)`. If it fails, read the log with `gh run view <run-id> --log-failed` and fix the root cause in `ci.yml` without removing `signing_keys_path` or committing a key.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git check-ignore supabase/signing_keys.json` - the key file is still ignored and cannot be committed.
- `git status --porcelain supabase/signing_keys.json` - prints nothing (no key staged or tracked).
- `yarn prettier --check .` - the edited workflow YAML is formatted.
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .github/workflows/ci.yml` - prints nothing (no em-dash).
- `yarn supabase start && yarn supabase db reset && yarn supabase test db` - the local stack (this worktree's own key) still starts, rebuilds and passes every pgTAP file, as the profile's Tests section requires because `supabase/` changed on this branch.
- `gh pr checks 38` - after push, the `db` and `check` jobs pass.

## Patch Scope

**Lines of code to change:** about 9 added lines in `.github/workflows/ci.yml`
**Risk level:** low
**Testing required:** local simulation of the new step on a temp copy of `supabase/config.toml`, local pgTAP run, format check, then the `db` job green on PR #38 in CI.
