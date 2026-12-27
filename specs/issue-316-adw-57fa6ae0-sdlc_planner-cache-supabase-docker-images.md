# Chore: CI: cache the Supabase Docker images between runs

## Metadata

issue_number: `316`
adw_id: `57fa6ae0`
issue_json: `{"number": 316, "title": "CI: cache the Supabase Docker images between runs", "body": "## Why\n\nEvery CI run downloads the same Supabase Docker images again from the public registry ('public.ecr.aws'), although they only change when the Supabase CLI version changes. That wastes about a minute per job and is what hits the registry rate limit (#300 added retries; the owner wants the root cause handled). Several jobs start a local Supabase ('db' today; 'old-code-new-schema' from #313 soon).\n\n## Scope\n\n- Cache the Docker images that 'supabase start' uses (only the services CI starts, after the '-x' exclusions from #300), with 'actions/cache':\n  - key: runner OS + pinned Supabase CLI version + a hash of 'supabase/config.toml' (it can change image versions, for example the Postgres major version);\n  - on a cache hit: 'docker load' the saved images before 'supabase start', so nothing is downloaded;\n  - on a miss: after a successful 'supabase start', 'docker save' the images the stack uses (list them with 'docker ps --format '{{.Image}}'' or the CLI's own list) into the cache path.\n- Put it in a small reusable composite action (for example '.github/actions/supabase-start') holding: restore cache, load, start with the #300 retry loop and exclusions, save on miss. Use it in 'ci.yml' and in any other workflow that starts Supabase, so there is one copy.\n- Keep the #300 retry loop as the fallback for cache misses.\n- Log one line per run: cache hit or miss, and how long start took.\n\n## Out of scope\n\nNo change to the tests. No other registry or mirror.\n\n## Acceptance\n\n- The second CI run after this merges shows a cache hit and no image downloads in the start step, and the step is faster than before (state both timings in the PR or a comment).\n- A change to the CLI version or 'config.toml' gives a miss and a new cache.\n- Workflow lint passes; all CI jobs stay green.\n"}`

## Chore Description

Each CI job that starts a local Supabase downloads the same seven images from `public.ecr.aws`. They
change only with the Supabase CLI version or `supabase/config.toml`. This wastes time and hits the
registry's rate limit.

Put the start of the stack into one composite action, `.github/actions/supabase-start`, used by both
jobs that start Supabase in `.github/workflows/ci.yml` (`db` and `old-code-new-schema`, which is
already on `develop`). The action:

1. restores the image archive from the GitHub Actions cache;
2. on a hit, loads it with `docker load`, so `supabase start` finds every image locally;
3. starts the stack with the existing `scripts/ci-start-supabase.sh` (the #300 retry loop, port
   reservation and exclusions, behaviour unchanged);
4. logs one line: hit or miss, load time and start time;
5. on a miss, saves the images of the running stack and stores them in the cache.

A cache problem never fails a job: a failed load or save is a warning, and `supabase start` downloads
what is missing.

No change to the tests, the CLI version, the exclusions or the registry. `migrations.yml` uses the
CLI but never starts a stack, so it stays as it is.

## Relevant Files

Use these files to resolve the chore:

- `AGENTS.md`, `.adw/project.md`: repository rules (Yarn only, no em-dash, protected actions).
- `.github/workflows/ci.yml`: the `db` step "Start local Supabase" and the `old-code-new-schema` step
  "Start local Supabase with the new schema" (id `stack`) switch to the action.
- `.github/workflows/agent-evals.yml`: read only; it already uses `actions/cache@v4`, so the action
  uses the same major version.
- `.github/workflows/migrations.yml`: read only; it never runs `supabase start`.
- `scripts/ci-start-supabase.sh`: the retry loop and the `-x` list. Only its header comment changes.
- `supabase/config.toml`: read only; part of the cache key.
- `supabase/app_docs/tenant-core-schema.md`: "Running the tests" describes how CI starts the stack.
- `supabase/app_docs/backward-compatible-migrations.md`: "How it works" lists the shared CI scripts.
- `docs/conditional-docs.md`: extend the conditions of the `tenant-core-schema.md` entry.

### New Files

- `.github/actions/supabase-start/action.yml`: the composite action.
- `scripts/ci-supabase-image-cache.sh`: `docker load` and `docker save` with their fallbacks. A
  script, not inline YAML, because `actionlint` does not check the shell code of composite actions and
  `shellcheck` can check a script.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add `scripts/ci-supabase-image-cache.sh`

Create it with this content (tested while planning, see Notes):

```bash
#!/usr/bin/env bash
# CI RUNNER ONLY (.github/actions/supabase-start). Loads or saves the Docker images of the local
# Supabase, so CI does not download them on every run.
#
#   ci-supabase-image-cache.sh load <archive>   load the images, then delete the archive
#   ci-supabase-image-cache.sh save <archive>   save the images of the running Supabase containers
#
# The cache only saves time: when loading or saving fails this prints a warning and exits 0, and
# `supabase start` downloads what is missing. Step outputs: `loaded` and `seconds`, or `saved`.
set -euo pipefail

mode="${1:?usage: ci-supabase-image-cache.sh load|save <archive>}"
archive="${2:?usage: ci-supabase-image-cache.sh load|save <archive>}"
output="${GITHUB_OUTPUT:-/dev/null}"

case "$mode" in
  load)
    SECONDS=0
    if docker load --quiet --input "$archive"; then
      echo "loaded=true" >> "$output"
    else
      echo "::warning::docker load of the cached Supabase images failed; supabase start downloads them"
    fi
    echo "seconds=$SECONDS" >> "$output"
    rm -f "$archive"
    ;;
  save)
    images="$(docker ps --filter label=com.supabase.cli.project --format '{{.Image}}' | sort -u)"
    if [ -z "$images" ]; then
      echo "::warning::no running Supabase containers found; the images are not cached"
      exit 0
    fi
    printf 'Images to cache:\n%s\n' "$images"
    mkdir -p "$(dirname "$archive")"
    # Word splitting is intended: one argument per image name.
    # shellcheck disable=SC2086
    if docker save --output "$archive" $images; then
      echo "saved=true" >> "$output"
    else
      echo "::warning::docker save failed; the images are not cached"
      rm -f "$archive"
    fi
    ;;
  *)
    echo "unknown mode: $mode" >&2
    exit 2
    ;;
esac
```

### Step 2: Add `.github/actions/supabase-start/action.yml`

```yaml
name: Start local Supabase
description: >-
  Starts the local Supabase on the runner's own Docker, with its images kept in the GitHub Actions
  cache. Needs the Supabase CLI and supabase/signing_keys.json to be in place.

inputs:
  working-directory:
    description: The checkout whose supabase/ and scripts/ are used, relative to the workspace.
    required: false
    default: "."

runs:
  using: composite
  steps:
    # The installed version, so the workflow's pin is the only place that names it.
    - name: Read the Supabase CLI version
      id: cli
      shell: bash
      run: |
        version="$(supabase --version 2>/dev/null)"
        echo "version=$version" >> "$GITHUB_OUTPUT"

    # config.toml can change image versions. The start script holds the list of excluded services: a
    # service added back needs a new cache too, because an existing cache is never updated.
    - name: Restore the Supabase images
      id: cache
      uses: actions/cache/restore@v4
      with:
        path: ${{ runner.temp }}/supabase-images
        key: supabase-images-${{ runner.os }}-${{ steps.cli.outputs.version }}-${{ hashFiles(format('{0}/supabase/config.toml', inputs.working-directory)) }}-${{ hashFiles(format('{0}/scripts/ci-start-supabase.sh', inputs.working-directory)) }}

    - name: Load the cached images
      id: load
      if: steps.cache.outputs.cache-hit == 'true'
      shell: bash
      working-directory: ${{ inputs.working-directory }}
      run: bash scripts/ci-supabase-image-cache.sh load "$RUNNER_TEMP/supabase-images/images.tar"

    # Three attempts, without the services the tests never use; see the script.
    - name: Start Supabase
      shell: bash
      working-directory: ${{ inputs.working-directory }}
      env:
        CACHE_HIT: ${{ steps.cache.outputs.cache-hit }}
        LOADED: ${{ steps.load.outputs.loaded }}
        LOAD_SECONDS: ${{ steps.load.outputs.seconds }}
      run: |
        SECONDS=0
        bash scripts/ci-start-supabase.sh
        if [ "$CACHE_HIT" != "true" ]; then
          cache="miss"
        elif [ "$LOADED" = "true" ]; then
          cache="hit, loaded in ${LOAD_SECONDS}s"
        else
          cache="hit, but loading failed"
        fi
        echo "Supabase image cache: $cache; supabase start took ${SECONDS}s"

    - name: Save the images
      id: save
      if: steps.cache.outputs.cache-hit != 'true'
      shell: bash
      working-directory: ${{ inputs.working-directory }}
      run: bash scripts/ci-supabase-image-cache.sh save "$RUNNER_TEMP/supabase-images/images.tar"

    # Right after the start, not at the end of the job, so a failing test does not lose the cache.
    - name: Store the images in the cache
      if: steps.save.outputs.saved == 'true'
      uses: actions/cache/save@v4
      with:
        path: ${{ runner.temp }}/supabase-images
        key: ${{ steps.cache.outputs.cache-primary-key }}
```

- Do not add `restore-keys`: an older archive would load images the stack no longer uses.
- Keep the restore and save `path` identical: the path is part of the cache's identity.

### Step 3: Use the action in the `db` job of `ci.yml`

Replace the step "Start local Supabase" (`run: bash scripts/ci-start-supabase.sh`) and its two-line
comment with:

```yaml
# Everything below acts on the runner's own local Docker database, never a hosted project.
- name: Start local Supabase
  uses: ./.github/actions/supabase-start
```

The CLI setup and signing key steps stay before it, unchanged.

### Step 4: Use the action in the `old-code-new-schema` job of `ci.yml`

Replace the step "Start local Supabase with the new schema" with these two, keeping its comment, the
id `stack` (later steps test `steps.stack.outcome`) and the `if`:

```yaml
# A fresh start applies the pull request's migrations and seed, so no db reset is needed.
- name: Start local Supabase with the new schema
  id: stack
  if: steps.new.outputs.count != '0'
  uses: ./pr/.github/actions/supabase-start
  with:
    working-directory: pr

- name: List the applied migrations
  if: steps.new.outputs.count != '0'
  working-directory: pr
  run: supabase migration list --local
```

The action path starts with `./pr/` because this job checks the pull request out into `pr/`.

### Step 5: Update the script header

In `scripts/ci-start-supabase.sh`, change only the header comment: it is now called by
`.github/actions/supabase-start` (jobs `db` and `old-code-new-schema`), the retry is the fallback when
the images are not cached, and editing this file starts a new image cache. Keep the warning not to run
it on a developer machine, and every command, unchanged.

### Step 6: Update the documentation

- `supabase/app_docs/tenant-core-schema.md`, "Running the tests": add a short paragraph.
  - Both jobs start the stack through `.github/actions/supabase-start`, which keeps the images in the
    GitHub Actions cache.
  - The key is the runner OS, the CLI version, and hashes of `supabase/config.toml` and
    `scripts/ci-start-supabase.sh`. A change to any of them gives a miss, a download and a new cache.
  - The log line starts with "Supabase image cache:".
  - A cache is never overwritten. If loading keeps failing, delete it in GitHub (Actions, Caches, keys
    starting with `supabase-images-`); the next run makes a new one.
- `supabase/app_docs/backward-compatible-migrations.md`, "How it works": name
  `.github/actions/supabase-start` and `scripts/ci-supabase-image-cache.sh` next to the two shared CI
  scripts, still "never run them on a developer machine".
- `docs/conditional-docs.md`, `tenant-core-schema.md` entry: add the condition "When changing
  `.github/actions/supabase-start`, or the CI image cache misses or fails to load".

### Step 7: Run the validation commands

- Run everything under `Validation Commands`.
- In the pull request description, state the "before" timing from Notes and that the "after" timing
  comes from the second CI run (see "After the push").

## Test Coverage

No test needed: this changes only CI configuration, CI-only shell scripts and documentation, and no
test layer in the profile runs GitHub workflows or these scripts. The checks are `actionlint`,
`shellcheck` and the `db` job itself, which runs pgTAP and the integration tests on the stack the
action starts. No E2E spec, journey or screenshots: nothing user-visible changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

The change is repo-root-only, so the turbo commands are unfiltered.

- `actionlint .github/workflows/ci.yml` - workflow lint; it also checks the `db` job's use of the
  local action and its inputs.
- `shellcheck scripts/ci-supabase-image-cache.sh scripts/ci-start-supabase.sh` - shell errors in the
  new and the edited script (skip and say so if it is not installed).
- `yarn turbo run typecheck` - no type regressions.
- `yarn turbo run lint` - no lint regressions.
- `yarn prettier --check .` - formatting of the YAML and Markdown.
- `yarn knip` - no dead code.
- `yarn check:em-dash` - house rule; it sees only tracked files, so `git add` the new files first.
- `yarn turbo run test` - unit, component and integration tests.
- `yarn turbo run build` - every workspace still builds.
- `yarn supabase start` - idempotent, reuses the running local stack.
- `yarn supabase db reset` - rebuilds the local database from migrations and seed.
- `yarn supabase test db` - every pgTAP file passes.

Never run the `ci-*.sh` scripts locally.

After the push (these need GitHub, so they are not local commands):

- First run: the `db` job is green, logs "Supabase image cache: miss", lists seven images and stores
  the cache.
- A second run of the same pull request: logs "hit, loaded in Ns", has no "Pulling from" line in the
  start step, and is faster in total. Post both timings as a pull request comment.
- After the merge: the first `develop` run is a miss again, because a pull request's cache is visible
  only to that pull request. Later runs on `develop` and on pull requests are hits.

## Notes

- Before: in CI run 51771621989 the start step took 76 s, about 42 s of it downloading seven images
  (postgres, realtime, storage-api, postgrest, gotrue, kong, mailpit) and about 33 s starting.
- After: `supabase start` itself should drop to roughly 33 s, but restoring and loading the archive
  also take time, so compare the whole "Start local Supabase" step. The size of the net saving is not
  known until the second run. If the whole step is not faster, report that instead of claiming it;
  the cache still removes the registry downloads that hit the rate limit.
- Size: `docker save` of the seven images gave 818 MB on an arm64 Mac, and zstd barely shrank it. The
  runner's x64 images may differ.
- The repository's caches are already at GitHub's 10 GB limit (41 caches, mostly Yarn), so GitHub
  evicts the least recently used. The image cache is used by every run, so it should stay; each new key
  pushes out about three old Yarn caches.
- The key has one part the issue does not list, the hash of `scripts/ci-start-supabase.sh`. Without
  it, a service removed from the `-x` list would be downloaded on every run and never cached.
- `supabase test db` pulls one more image, `pg_prove` (about 1 s), in its own step. It is not part of
  `supabase start`, so it stays outside this issue and still depends on the registry.
- Two jobs that miss at the same time both try to store the same key. The second gets a warning from
  `actions/cache/save`, not a failure.
- Tested while planning: the script passes `shellcheck`; `load` works with a real image (mailpit) and
  keeps its name and id; with a stub `docker`, a failed load, a failed save and an empty container list
  each warn and exit 0. Not tested: the action on a GitHub runner.
- Commit without a scope (root config), no `Co-Authored-By`:
  `ci: cache the Supabase Docker images between runs`.
