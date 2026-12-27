# Chore: guest-reply.unit.test.ts times out at 5000ms in the pre-push hook on a loaded machine

## Metadata

issue_number: `326`
adw_id: `8ceef875`
issue_json: `{"number": 326, "title": "guest-reply.unit.test.ts times out at 5000ms in the pre-push hook on a loaded machine", "body": "## Why\n\n'apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts' failed in the pre-push hook ('yarn turbo run test') of a run that did not touch it, so the run's branch could not be pushed.\n\n- Failing test: 'runGuestReply > saves one reply to the event's message with the model text and turn' (line 238)\n- Failing run: adw_id '7070363a', issue #324, phase 'adw_plan_iso'. Its only change against 'develop' is a plan file under 'specs/'.\n- First failure line: 'Error: Test timed out in 5000ms.'\n- Rest of the suite: 1027 passed, 38 skipped, 1 failed.\n\nThe test uses a fake database and mocked model and embedding clients, so it does not wait on a real service. Vitest reported 'Duration 158.93s (transform 135.84s, import 901.00s, tests 30.82s)', which points to a heavily loaded machine. This cause is inferred from the timings, not reproduced. CI on 'develop' is green at '38de1db', so the failure is intermittent. The push was tried twice and the hook failed both times; the log does not establish that the first attempt failed on this same test.\n\n'apps/guest-communication-agent/vitest.config.ts' sets no 'testTimeout', so Vitest's default of 5000ms applies. 'apps/web/vitest.config.ts' already sets 'testTimeout: 30000'.\n\n## Scope\n\n- In 'apps/guest-communication-agent/vitest.config.ts', add 'testTimeout: 30000' under 'test', the same value as 'apps/web', with a short comment on why (parallel runs load the machine).\n- Before settling on that, run the failing file alone and check how long the test takes. If it is slow on an idle machine too, find and fix the slow part instead of only raising the limit.\n- Do not change, skip or remove any assertion, and do not add retries.\n\n## Out of scope\n\nThe lefthook configuration, the application code in 'src/', and the inbox badge work of #324.\n\n## Acceptance\n\n- 'yarn workspace guest-communication-agent test tests/tenant-agent/guest-reply.unit.test.ts' passes, and the duration of the named test on its own is reported.\n- 'yarn turbo run test --filter=./apps/guest-communication-agent' passes.\n- Typecheck, lint, 'yarn prettier --check .' and 'yarn knip' pass."}` (backticks inside the body are shown as single quotes)

## Chore Description

A unit test of `apps/guest-communication-agent` hit Vitest's default 5000 ms limit in the pre-push hook and blocked a push that did not touch the app. The workspace's Vitest config sets no `testTimeout`; `apps/web` already uses 30000.

Set `testTimeout: 30000` in `apps/guest-communication-agent/vitest.config.ts`, with a short comment saying why. The issue makes this conditional on the test not being slow by itself, so that was measured during planning, on this branch without any change (8 cores, 1-minute load average between 10 and 13, so not an idle machine):

| Run                                               | Named test | Whole file                                      |
| ------------------------------------------------- | ---------- | ----------------------------------------------- |
| Named test alone (`-t`, the other 80 skipped)     | 47 ms      | 5.64 s, of which import 5.19 s and tests 49 ms  |
| File alone, all 81 tests (JSON reporter)          | 106 ms     | not recorded                                    |
| File alone, all 81 tests (the acceptance command) | not listed | 5.35 s, of which import 3.69 s and tests 665 ms |

The test needs about 0.1 s at most, about 50 times below the limit, even with other work on the machine. The slowest test seen in two full runs of the file took 189 ms. There is no slow part to fix in the test. Most of the file's time is module import, which happens before the tests and does not count against `testTimeout`. The timeout itself was not reproduced; machine load remains the inferred cause.

The change affects only how long a test may run before it fails. No assertion, test, retry setting or application code changes.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/vitest.config.ts` - the only file to change. Its `test` block has `env` and no `testTimeout`.
- `apps/web/vitest.config.ts` - reference for the value (`testTimeout: 30000`). Do not change it.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - the test that timed out (line 238). Run it, do not edit it.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules. Its Comments section applies here: state the fact, no history and no issue narrative in the comment.
- `AGENTS.md` and `.adw/project.md` - repository rules, validation commands and commit conventions.
- `docs/conditional-docs.md` - read for this plan. No feature doc covers the Vitest config, so there is no doc to update.
- `lefthook.yml` - context only: pre-push runs `yarn turbo run test`. Out of scope.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the test is fast on its own

- Run the named test alone, with nothing else running from this worktree, and note its duration for the final report:
  `yarn workspace guest-communication-agent test tests/tenant-agent/guest-reply.unit.test.ts -t "saves one reply to the event's message with the model text and turn" --reporter=verbose`
- Expect well under 1 second for the test itself (planning measured 47 ms). Read the duration on the test's own line, not the file's `Duration`, which is mostly import.
- If it takes several seconds, repeat it once. If it is still slow, stop and report the numbers: the premise of this plan is then wrong.

### 2. Raise the test timeout

- In `apps/guest-communication-agent/vitest.config.ts`, add this as the first entry of the `test` block, above the comment on `env`:

  ```ts
  // Same limit as apps/web: parallel test runs load the machine enough to pass the 5 s default.
  testTimeout: 30000,
  ```

- Change nothing else: no `retry`, no `hookTimeout`, no worker or pool setting, no per-test timeout.

### 3. Validate

- Run every command under `Validation Commands`.
- Check with `git diff --stat origin/develop` that the only files changed on the branch are the Vitest config and this plan.
- Report the duration of the named test from step 1, as the issue's acceptance asks.

## Test Coverage

No test needed: this is a one-line test runner setting with no application behaviour behind it. A test that proves it would have to run for more than 5 seconds on purpose, which slows every push, or assert the config's own literal. The existing suite passing under the new config is the proof that it loads and is valid.

No E2E spec or screenshots either: the profile has no E2E suite and nothing user-visible changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

Run the first two one at a time, with nothing else running: the first reports a duration, and the second is the suite that is sensitive to load. The other checks do not depend on each other, so typecheck, lint, prettier, knip and the em-dash check may run at the same time. Run the build last.

- `yarn workspace guest-communication-agent test tests/tenant-agent/guest-reply.unit.test.ts` - the file that failed passes (81 tests).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the workspace's whole suite passes under the new config. Integration tests skip when the local Supabase is not running; that is expected.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the config still type-checks.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - no lint errors.
- `yarn prettier --check .` - formatting, this plan included.
- `yarn knip` - no dead code or unused dependency reported.
- `yarn check:em-dash` - no em-dash in tracked files (stage new files first, it reads tracked files only).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app still builds.

No database command is needed: `supabase/` does not change.

## Notes

- Trade-off: a test that really hangs now fails after 30 seconds instead of 5. `apps/web` already accepts this.
- `testTimeout` does not cover hooks. `beforeEach` and `beforeAll` keep Vitest's 10 second default. The reported failure was a test timeout, so hooks stay out of scope; if a hook times out under load later, that is a separate issue.
- The limit lowers the chance of a false failure on a loaded machine; it does not reduce the load. The lefthook configuration is out of scope.
- Suggested commit: `test(guest-communication-agent): raise the vitest timeout to 30 s`. No `Co-Authored-By` line, per the repository rules.
