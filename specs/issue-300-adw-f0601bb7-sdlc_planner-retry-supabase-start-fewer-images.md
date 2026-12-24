# Chore: Retry "Start local Supabase" in CI and pull fewer images

## Metadata

issue_number: `300`
adw_id: `f0601bb7`
issue_json: ``{"number": 300, "title": "CI: retry 'Start local Supabase' and pull fewer images, to survive registry rate limits", "body": "## Why\n\nThe `db` CI job fails about once a day at the \"Start local Supabase\" step because the image registry refuses downloads:\n\n```\nfailed to resolve reference \"public.ecr.aws/supabase/postgres-meta:v0.98.0\": ... 429 Too Many Requests\nerror from registry: Rate exceeded\n```\n\nIt happened on PR #294 (run 51543881351) and twice on PR #297 (run 51611663803). Each time the code was fine and a re-run passed, but the failure stopped the ADW run (#295 was held) and needed a manual re-run.\n\n## Scope\n\n- In `.github/workflows/ci.yml`, make the \"Start local Supabase\" step retry: up to 3 attempts with a growing wait (for example 20 s, then 60 s), running `supabase stop --no-backup || true` between attempts. Fail with a clear message after the last attempt.\n- Do not start services the tests do not use, so fewer images are pulled: use `supabase start -x` to exclude the services the CI jobs never touch (check which ones: for example studio, imgproxy, edge-runtime, logflare/vector, postgres-meta if nothing needs it). Keep what pgTAP, `db reset`, auth OTP and the integration tests need.\n- If simple and reliable, cache the pulled Docker images between runs (keyed on the Supabase CLI version and `supabase/config.toml`). Skip this if it adds more than a few lines or slows the job down.\n\n## Out of scope\n\nNo change to the tests themselves, no hosted database.\n\n## Acceptance\n\n- The workflow still passes on a normal run, and the step log shows the retry loop and the excluded services.\n- A deliberately failing first attempt (checked locally with `act` or by reasoning in the PR description) retries instead of failing the job.\n"}``

## Chore Description

The `db` job in `.github/workflows/ci.yml` fails about once a day at "Start local Supabase". The code
is fine, a re-run passes, but the failure holds the ADW run. The step must survive a failed start,
and must stop pulling images the job never uses.

What the logs of the two failed jobs show (read while planning):

- The registry does answer `429 Too Many Requests` / `Rate exceeded`, but the Supabase CLI retries
  each pull itself ("Retrying after 4s"). Successful runs contain the same lines.
- The error that ended both jobs was a port collision:
  - Run 51543881351, attempt 1: `failed to bind host port 0.0.0.0:54532/tcp: address already in use`
  - Run 51611663803, attempt 1: `failed to bind host port 0.0.0.0:54534/tcp: address already in use`
- Likely cause (inferred, not proven): 54530 to 54539 lie inside Linux's default ephemeral port range
  (32768 to 60999), so an outgoing connection, such as an image download, can be holding one of
  our ports when Docker binds it. The profile forbids moving the ports, so the fix is to reserve them
  on the runner with `net.ipv4.ip_local_reserved_ports`, which stops automatic assignment and still
  allows Docker's explicit bind.

So the step gets three small changes: reserve the ports, exclude unused services, retry the start.

### Which services the job needs

| Service               | Decision | Reason                                                                  |
| --------------------- | -------- | ----------------------------------------------------------------------- |
| postgres              | keep     | migrations, seed, pgTAP                                                 |
| gotrue, mailpit       | keep     | OTP login and email tests                                               |
| kong, postgrest       | keep     | the API every integration test calls                                    |
| realtime              | keep     | `guest-messages.integration.test.ts` subscribes to a channel            |
| storage-api           | keep     | `unit-photos.integration.test.ts`, and migrations use `storage.buckets` |
| studio, postgres-meta | exclude  | a UI and its helper; no test uses them                                  |
| edge-runtime          | exclude  | the repository has no edge functions                                    |
| logflare, vector      | exclude  | log collection only                                                     |
| imgproxy, supavisor   | exclude  | already not started under this config; listed so they stay out          |

This takes the images pulled by the step from 12 to 7.

### Image cache: skipped

The issue makes it optional. The remaining images still take several GB on disk, so `docker save`,
cache upload, download and `docker load` would add steps and time, and press on the repository's
cache quota.

## Relevant Files

Use these files to resolve the chore:

- `.github/workflows/ci.yml` - the `db` job; its "Start local Supabase" step is the only code to change.
- `supabase/app_docs/tenant-core-schema.md` - "Running the tests" says the `db` job runs the same three
  commands as a developer; that needs one more sentence.
- `supabase/config.toml` - read only: ports and enabled services. Do not change it; local development
  keeps Studio and the rest.
- `.adw/project.md`, `AGENTS.md`, `docs/conditional-docs.md` - read only: rules. No fact in them
  changes and no new document is added, so none needs an edit.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the "Start local Supabase" step

In `.github/workflows/ci.yml`, job `db`, keep the comment "Everything below acts on the runner's own
local Docker database, never a hosted project." and replace the step below it with:

```yaml
# The job failed here when a port in 54530-54539 was already in use: the range is inside Linux's
# ephemeral ports, so an outgoing connection can take one. Reserving it prevents that. The
# retry covers the registry's rate limit (429) and any other failed start. The excluded services
# are not used by db reset, pgTAP or the integration tests, so their images are not pulled.
- name: Start local Supabase
  run: |
    sudo sysctl -w net.ipv4.ip_local_reserved_ports=54530-54539
    excluded=studio,postgres-meta,imgproxy,edge-runtime,logflare,vector,supavisor
    echo "Services not started: $excluded"
    for attempt in 1 2 3; do
      echo "supabase start, attempt $attempt of 3"
      if supabase start -x "$excluded"; then
        exit 0
      fi
      if [ "$attempt" -lt 3 ]; then
        wait_seconds=$((attempt * 40 - 20)) # 20 s, then 60 s
        echo "::warning::supabase start failed (attempt $attempt of 3), retrying in ${wait_seconds}s"
        supabase stop --no-backup || true
        sleep "$wait_seconds"
      fi
    done
    echo "::error::supabase start failed after 3 attempts"
    exit 1
```

- `supabase start` must stay inside the `if`: GitHub runs the script with `bash -e`, which would
  otherwise end the step at the first failure.
- Change no other step and do not touch the CLI version.

### Step 2: Update the database doc

- In `supabase/app_docs/tenant-core-schema.md`, after the sentence about the `db` job, add that CI
  starts the stack without the services the tests never use (Studio, postgres-meta, edge-runtime,
  logflare, vector), retries the start up to three times, and that a test which needs one of them
  must remove it from the `-x` list in `ci.yml`.

### Step 3: Write the retry reasoning for the pull request

- The pull request description must explain why a failed first attempt retries (the `if` guard, then
  stop, wait, next attempt) and quote the probe results in Notes.

### Step 4: Run the validation commands

- Run everything under `Validation Commands`.

## Test Coverage

No test needed: this changes only a CI workflow step and one documentation paragraph, and no layer in
the profile runs GitHub workflows. The `db` job of the pull request is the real check: it runs
`db reset`, pgTAP and the integration tests with `REQUIRE_LOCAL_STACK=1` on the reduced stack, so a
wrongly excluded service makes it fail. The retry path was exercised while planning (see Notes).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

The change is repo-root-only, so the turbo commands are unfiltered.

- `yarn turbo run typecheck` - no type regressions.
- `yarn turbo run lint` - no lint regressions.
- `yarn prettier --check .` - checks the YAML and Markdown formatting, and that the workflow parses.
- `yarn knip` - no dead code.
- `yarn check:em-dash` - house rule, also run by CI.
- `yarn turbo run test` - unit, component and integration tests.
- `yarn turbo run build` - every workspace still builds.
- `yarn supabase start` - idempotent, reuses the running local stack.
- `yarn supabase db reset` - rebuilds the local database from migrations and seed.
- `yarn supabase test db` - every pgTAP file passes.

After the push, in the pull request's `db` job: the job is green, and the "Start local Supabase" log
shows "Services not started: ...", "attempt 1 of 3", and no pull of studio, postgres-meta,
edge-runtime, logflare or vector.

## Notes

- Probe run while planning, on a throwaway local stack (separate project id and ports, since removed)
  with exactly this `-x` list:
  - `db reset` succeeded; pgTAP passed 3019 tests in 116 files, the same count as CI.
  - Integration tests passed: web 40 of 40, agent 44 of 44, with `REQUIRE_LOCAL_STACK=1`.
  - `supabase status -o env` still printed `API_URL`, `ANON_KEY` and `MAILPIT_URL`, which the export
    step needs.
  - With the database port deliberately occupied, attempt 1 failed, the loop stopped the stack, and
    attempt 2 succeeded (exit 0). With a CLI that always fails, it ended after 3 attempts (exit 1).
    The waits were shortened for the probe.
- Not testable on macOS: the `sysctl` line. The first CI run confirms it is accepted.
- The `sysctl` line is not in the issue. It is included because the port collision, not the 429, is
  what ended both jobs; a retry alone would only recover from it after the fact.
- `supabase test db` pulls one more image (`pg_prove`) in its own step, outside this retry. It has not
  been the cause of either failure, so it is left alone.
- No browser review, E2E spec or screenshots: nothing user-visible changes.
- Commit without a scope (root config): `ci: retry supabase start and pull fewer images`.
