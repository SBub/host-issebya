# Chore: N-1 check warns, not fails, on known schema-shape assertions

## Metadata

issue_number: `340`
adw_id: `60345228`
issue_json: ``{"body":"## Why\n\nThe `old-code-new-schema` job runs main's pgTAP tests against the pull request's schema. It asks one question: does the code in production still work after the new migrations run? On release PR #333 it fails on three assertions that check the schema's exact shape, not old code's behaviour:\n\n- `\"the service role may execute only these twelve private functions ...\"` (two files): an exact allowlist. Any new function granted to the service role fails it, even though old code never calls the new function. Since #338 (`20261226154905_scheduled_jobs_due.sql` adds `private.waiting_question_reminders_to_queue` and `private.kb_review_emails_to_queue`).\n- `\"a deleted unit gives a null unit name\"` in `host_questions_waiting.test.sql`: compares the whole JSON row. The new RPC adds `guest_message` and `conversation_id`, and main's code ignores extra fields. Since `20261225102233_host_email_message_preview.sql`.\n\nEvery release that adds a function or a field will be red for the same reason, so a real N-1 break would be easy to miss among the false alarms.\n\n## Scope\n\n1. A file on the pull request's side, `supabase/tests/n1-known-schema-checks.txt`: one exact pgTAP test description per line, each followed by a comment that says why it is a schema-shape check and which migration made it fail. Start with the three above.\n2. In the `old-code-new-schema` job, run main's pgTAP with TAP output kept. The step fails only if a failing assertion's description is **not** in that file. Listed failures are printed as a warning (GitHub `::warning::`) with their reason, so they stay visible. If a listed description passes, print a notice that the line can be removed.\n3. Going forward, new tests in `supabase/tests/` that check the exact catalog (allowlists, whole-row JSON) start their description with `[schema]`. The job treats `[schema]` failures like listed ones. Use containment (`@>`) instead of whole-row equality where the test is about content, and change the `host_questions_waiting` test on develop to containment.\n4. A short section in the CI docs (where the N-1 job is described) about the file and the `[schema]` prefix.\n\n## Out of scope\n\nChanging tests on main directly, the agent's integration tests in the N-1 job.\n\n## Acceptance\n\n- A test for the filter script with sample TAP output: an unlisted failure fails, a listed failure warns, a `[schema]` failure warns, all passing succeeds.\n- On release PR #333 the `old-code-new-schema` job is green with three warnings.\n- Typecheck, lint, knip and all tests pass.\n","number":340,"title":"N-1 check: warn, not fail, on known schema-shape assertions"}``

## Chore Description

The CI job `old-code-new-schema` runs `main`'s pgTAP tests on the pull request's schema, to answer one
question: does the code in production still work after the new migrations? On release PR #333 it is
red because of three assertions that compare the schema's exact shape, not old code's behaviour:

| File on `main`                    | Test | Description                                                              | Failing since                                                                                                                        |
| --------------------------------- | ---- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `booking_expiry.test.sql`         | 93   | `the service role may execute only these twelve private functions (...)` | `20261226154905_scheduled_jobs_due.sql` (adds `private.waiting_question_reminders_to_queue` and `private.kb_review_emails_to_queue`) |
| `booking_payment.test.sql`        | 53   | the same text, character for character                                   | the same                                                                                                                             |
| `host_questions_waiting.test.sql` | 29   | `a deleted unit gives a null unit name`                                  | `20261225102233_host_email_message_preview.sql` (adds `guest_message` and `conversation_id` to the JSON row)                         |

Scope:

1. `supabase/tests/n1-known-schema-checks.txt` lists the known descriptions, each with its reason.
2. The job keeps the TAP output and fails only for a failing assertion that is not listed. Listed
   failures become `::warning::` with their reason. A listed description that no longer fails gives a
   `::notice::` that its line can be removed.
3. A description that starts with `[schema]` is treated like a listed one. The
   `host_questions_waiting` test on develop uses containment (`@>`).
4. The CI docs explain the file and the prefix.

Out of scope: changing tests on `main` directly; the agent's integration tests in the N-1 job.

### Facts established while planning

Checked with the pinned CLI 2.116.0 on the local stack, with `main`'s real test files on develop's schema:

- Plain `supabase test db` hides TAP. `supabase test db --debug` runs pg_prove verbosely and writes
  the TAP to **stdout** (`ok 1 - ...`, `not ok 93 - ...`); psql notices and errors go to stderr.
  Exit code is 1 on any failure.
- `#` in a description is **not** escaped (`since #165` appears as written). So `#` cannot separate
  the description from its comment in the list file; this plan uses `<space>--<space>`.
- Each file starts with a line `<path>.test.sql .. ` and the output ends with
  `Files=116, Tests=3019, ...`. `Tests=` equals the number of `ok N` and `not ok N` lines (3019 for
  `main`'s tests, 3070 for develop's), so it can prove that nothing was missed.
- A file that aborts on an SQL error prints `Dubious, test returned 3`, `Non-zero exit status: 3` and
  `Parse errors: Bad plan`, with **no** `not ok` line. The filter must fail on these: this is what a
  real break often looks like (see the "Destructive case" in the docs).
- A prototype of the script below gave exactly three warnings and exit 0 on `main`'s output.
- pg_prove reads only `.pg` and `.sql` files, so a `.txt` file in `supabase/tests/` is not run.

## Relevant Files

Use these files to resolve the chore:

- `.github/workflows/ci.yml` - the step `Database tests of main (pgTAP)` (id `pgtap`) in
  `old-code-new-schema`. The PR tree is in `pr/`, `main` in `main/`.
- `supabase/tests/host_questions_waiting.test.sql` - the whole-row comparison (around line 280).
- `supabase/tests/booking_expiry.test.sql` (around line 788) and
  `supabase/tests/booking_payment.test.sql` (around line 444) - the exact allowlists, "fourteen" on develop.
- `supabase/tests/host_email_message_preview.test.sql` - already covers `conversation_id` and
  `guest_message` of the digest by content, so containment loses no coverage. Read only.
- `packages/dev-stack/src/migration-lint.unit.test.ts` - the pattern for testing a root script with
  Vitest (`spawnSync`, temp directory). `packages/dev-stack/AGENTS.md` and `README.md` - its rules and
  the list of what its tests cover.
- `turbo.json` - `dev-stack#test` `inputs`: a root file the tests read must be listed, or turbo
  replays a stale result.
- `scripts/check-staging-secrets.sh` - the style of a CI script (header comment, `::notice::`).
- `supabase/app_docs/backward-compatible-migrations.md` - where the N-1 job is described.
- `AGENTS.md` (root), "Migration rules (backward compatibility)" - for the `[schema]` rule.
- `docs/conditional-docs.md` - the index entry of that doc.

### New Files

- `scripts/check-n1-pgtap.sh` - the filter.
- `supabase/tests/n1-known-schema-checks.txt` - the list.
- `packages/dev-stack/src/n1-pgtap.unit.test.ts` - the filter's tests.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the list file

- Create `supabase/tests/n1-known-schema-checks.txt`. Lines that start with `#` and blank lines are
  ignored. Every other line is `<exact description> -- <reason>`, split at the first `--`.
- Header comment: what the file is for, the format, that a line is only for a check of the schema's
  shape (never for a behaviour test), that the reason names the migration, and to remove a line when
  the job says so.
- Two entries. They cover the three failing assertions, because the allowlist text is identical in
  both files. Copy the description from `main`, not from develop, which says "fourteen":
  `git show origin/main:supabase/tests/booking_payment.test.sql | sed -n 443p` (reading is allowed;
  never check the file out).
  - `the service role may execute only these twelve private functions (unit_local_today since #165, expire_stale_unit_holds since #205, the conflict helpers since #210, queue_waiting_question_reminders since #264, kb_review_due and queue_kb_review_emails since #279) -- Exact allowlist (booking_expiry, booking_payment): old code never calls a new function. Fails since 20261226154905_scheduled_jobs_due.sql.`
  - `a deleted unit gives a null unit name -- Whole JSON row (host_questions_waiting): old code ignores the added guest_message and conversation_id. Fails since 20261225102233_host_email_message_preview.sql.`

### 2. Add the filter script

- Create `scripts/check-n1-pgtap.sh <tap file> <exit status of supabase test db> <known checks file>`,
  bash with `set -euo pipefail`, the logic in one POSIX `awk` program under `LC_ALL=C` (it must run
  with macOS awk and Ubuntu's mawk: no gawk extensions). Wrong arguments, a missing file or a
  non-numeric status exit 2 with a message.
- Tell the two input files apart with awk variable assignments between file arguments
  (`phase=known "$3" phase=tap "$1"`), not `FNR == NR`, which misreads the TAP when the list is empty.
- Known file: a line without `--`, with an empty description or empty reason, or a duplicate
  description is an error.
- TAP parsing:
  - A line matching `^[^ #].*\.sql \.\.` sets the current file (basename only).
  - `^(not )?ok [0-9]+` is an assertion; strip `^(not )?ok [0-9]+( - )?` to get the description. A
    bare `ok` line is pg_prove's file result, not an assertion.
  - A description with a `# TODO` or `# SKIP` directive counts as an assertion but never as a failure.
  - Compare descriptions as whole strings, never as regular expressions.
- For each failing assertion:
  - listed: `::warning::<file>: <description> (<reason>)`
  - starts with `[schema]` (at position 1 only): `::warning::<file>: <description>` plus a short
    "schema-shape check" reason
  - otherwise: `::error::<file>: <description>`, and the script fails.
- Notices, one per listed description that did not fail: "passes now" when it was seen, "is no longer
  in main's tests" when it was not; both say the line can be removed. No notice for a description that
  still fails in any file.
- Fail closed, with an `::error::` that says why, when:
  - the output has a `Dubious`, `Non-zero exit status`, `Non-zero wait status` or `Parse errors:` line
    (a file did not finish);
  - there is no `Files=N, Tests=M` summary, `M` is 0, or `M` differs from the number of parsed assertions;
  - the exit status is not 0 and no failing assertion was found.
- Escape `%` as `%25` and a carriage return as `%0D` in every `::...::` message.
- End with one plain line: assertions, failures, how many known and how many unexpected.
- Tested core to start from (add argument checks, the notice wording and the counters):

  ```awk
  phase == "tap" && /^[^ #].*\.sql \.\./ { file = $1; sub(/.*\//, "", file) }
  phase == "tap" && /^(not )?ok [0-9]+/ {
    count++
    failing = /^not /
    d = $0
    sub(/^(not )?ok [0-9]+( - )?/, "", d)
    if (d ~ / # (TODO|SKIP)( |$)/) next
    if (!failing) { passed[d] = 1; next }
    failures++
    broke[d] = 1
    if (d in reason) print "::warning::" esc(file ": " d " (" reason[d] ")")
    else if (index(d, "[schema]") == 1) print "::warning::" esc(file ": " d " (schema-shape check)")
    else bad(file ": " d)
  }
  ```

### 3. Test the filter

- Create `packages/dev-stack/src/n1-pgtap.unit.test.ts`. Run the real script with `spawnSync` on TAP
  text written to a temp directory, copying the shape of the real output (file header lines, `1..N`,
  diagnostics with `# Failed test`, the summary report). Cases:
  - all passing, status 0: exit 0, no warning, no error;
  - an unlisted failure: exit 1, `::error::` names the file and the description;
  - a listed failure whose description contains `#165`, parentheses and commas, failing in two files:
    exit 0, two `::warning::` lines with the reason;
  - a `[schema]` failure: exit 0 with a warning; `[schema]` in the middle of a description: exit 1;
  - a listed and an unlisted failure together: exit 1, with both the warning and the error;
  - a description that only starts with a listed one: exit 1 (exact match);
  - a listed description that passes, and one that is absent: exit 0 with a notice each;
  - a listed failure plus a file that aborted (`Dubious`, `Parse errors`): exit 1;
  - status 1 without any `not ok`, a missing summary, and a `Tests=` that differs from the parsed
    count: exit 1 each;
  - a list line without a reason: not 0; an empty list file: an unlisted failure still exits 1;
  - the repository's real `supabase/tests/n1-known-schema-checks.txt` parses, with TAP in which both
    of its descriptions fail (read them from the file): exit 0.
- Add `$TURBO_ROOT$/scripts/check-n1-pgtap.sh` and
  `$TURBO_ROOT$/supabase/tests/n1-known-schema-checks.txt` to `dev-stack#test` `inputs` in `turbo.json`.
- Mention the new test file in the "Tests" section of `packages/dev-stack/README.md`.

### 4. Use the filter in the CI job

- In `.github/workflows/ci.yml`, keep the step name, `id: pgtap`, `if` and
  `working-directory: main` (later steps and the docs refer to them), and change `run` to:

  ```yaml
  # --debug makes pg_prove print the TAP lines. The script decides: a failing assertion fails the
  # step unless it is listed in n1-known-schema-checks.txt or its description starts with [schema].
  run: |
    set -o pipefail
    tap="$RUNNER_TEMP/main-pgtap.tap"
    status=0
    echo "::group::pgTAP output"
    supabase test db --debug | tee "$tap" || status=$?
    echo "::endgroup::"
    bash ../pr/scripts/check-n1-pgtap.sh "$tap" "$status" ../pr/supabase/tests/n1-known-schema-checks.txt
  ```

- `set -o pipefail` is required: the default shell is `bash -e` without it, and `tee` would hide the
  exit status. Do not redirect stderr into the TAP file.
- The step "Explain the failure" keeps working: it depends on the outcome of `pgtap`.
- Leave the `db` job as it is: develop's own tests must all pass there, `[schema]` ones included.
- Run `actionlint .github/workflows/ci.yml`.

### 5. Change the tests on develop

- `host_questions_waiting.test.sql`: replace the `is(<row>, jsonb_build_object(...), ...)` of the
  deleted unit with

  ```sql
  select ok(
    (select questions -> 0 from public.outbox_questions_waiting_email(pg_temp.a()))
      @> jsonb_build_object(
        'question', 'Question 1', 'unit_name', null, 'created_at', now() - interval '3 hours'
      ),
    'a question of a deleted unit has a null unit name'
  );
  ```

  `@>` with a null value needs the key to exist, so a missing `unit_name` still fails. The count in
  `plan(44)` does not change. The description changes on purpose: with the old text, the list entry
  would also excuse a real failure of this new behaviour test once it is on `main`.

- `booking_expiry.test.sql` and `booking_payment.test.sql`: put `[schema] ` in front of the
  allowlist's description ("the service role may execute only these fourteen ..."). Change nothing
  else in the assertion. After the next release `main` has the prefix, and a new function no longer
  needs a line in the list file.
- Do not sweep the other tests; the prefix is for new tests and for these two.

### 6. Document

- `supabase/app_docs/backward-compatible-migrations.md`:
  - add this spec to "Specifications";
  - add a short section "Schema-shape checks in `old-code-new-schema`" after "How it works": why an
    exact catalog check is not an N-1 break; the list file and its format; the `[schema]` prefix; what
    the warning and the notice mean; that an aborted file always fails. State the limit: such a failure
    only warns, so a function or field that old code really uses needs a behaviour test of its own.
    Say when to use which: `@>` when the test is about content, `[schema]` when the exact shape is the
    point, the list file only for a test already on `main`;
  - update the `ci.yml` item in "How it works", the "When a check fails" guidance for this job, and
    "Testing" (new test file).
- Root `AGENTS.md`, "Migration rules (backward compatibility)": one bullet: a new test in
  `supabase/tests/` that checks the exact catalog (allowlist, whole-row JSON) starts its description
  with `[schema]`; a test about content uses `@>`.
- `docs/conditional-docs.md`: add a condition to the entry of `backward-compatible-migrations.md`:
  when writing a pgTAP test that compares an allowlist or a whole JSON row, or changing
  `n1-known-schema-checks.txt`.

### 7. Rehearse the job locally

- GitHub runs this job only on a pull request into `main`, so rehearse it. After the `db reset` of the
  Validation Commands and before `yarn supabase test db`, which puts develop's test helpers back:

  ```sh
  work="$(mktemp -d)"
  git archive origin/main supabase/tests | tar -x -C "$work"
  status=0
  yarn supabase test db --debug "$work/supabase/tests" > "$work/main.tap" || status=$?
  bash scripts/check-n1-pgtap.sh "$work/main.tap" "$status" supabase/tests/n1-known-schema-checks.txt
  ```

- Expected while `main` is at `99bc22a`: `status` 1, three warnings, no error, script exit 0. Then run
  the script again with an empty list file: it must exit 1 with three errors.
- `git archive` only extracts files into a temp directory; it does not touch the branch.

### 8. Run the Validation Commands

- Run every command below and fix what fails.

## Test Coverage

- Unit (Vitest, `packages/dev-stack/src/n1-pgtap.unit.test.ts`): the filter's decisions. Catches a
  filter that lets a real N-1 break through (unlisted failure, aborted file, truncated output) or that
  blocks a known schema-shape check. Nothing tests this today.
- pgTAP (`host_questions_waiting.test.sql`, changed): still catches a deleted unit that gives anything
  but a null `unit_name`, and no longer fails when a field is added.
- The two allowlist tests only change their description; no new test.
- No test for the workflow YAML itself: `actionlint` checks it, and step 7 rehearses its commands.
- No E2E spec: no user-visible flow changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

The checks in the first group do not depend on each other and can run at the same time. The database
commands share one local database, and the E2E suite and the build both write `apps/web/.next`, so
run those one after another.

First group:

- `yarn turbo run typecheck` - types, the new test file included.
- `yarn turbo run lint` - ESLint, every workspace.
- `yarn prettier --check .` - format of the Markdown, YAML, JSON and TypeScript changes.
- `yarn knip` - no dead code.
- `yarn check:em-dash` - profile rule; `git add` the new files first, it reads tracked files only.
- `actionlint .github/workflows/ci.yml` - the changed workflow.

Then, in order:

- `yarn turbo run test` - every unit test, the filter's included (`dev-stack`).
- `yarn turbo run build` - unfiltered, because the change is in the root, `supabase/` and a package.
- `yarn supabase start` - idempotent; the local stack.
- `yarn supabase db reset` - local only; the schema from the migrations.
- The rehearsal of step 7 - three warnings and exit 0 with the list, exit 1 without it.
- `yarn supabase test db` - pgTAP on develop's tests, the changed files included.
- `set -a; . ./.ports.env; set +a; E2E_BASE_URL="http://localhost:$PORT" yarn workspace web e2e` -
  required by the profile because `supabase/` changed.

## Notes

- The acceptance item "PR #333 is green with three warnings" can only be seen after this is merged into
  `develop`, the head branch of #333. Step 7 is the evidence before that.
- After that release, `main` has the new descriptions, so the job prints two "no longer in main's
  tests" notices and both lines can be removed.
- No migration is added, so `yarn lint:migrations` has nothing to check.
- The list and the script come from the pull request (`pr/`), the tests from `main`. A pull request can
  therefore excuse a failure by editing the list; the reviewer checks each new line and its reason.
- No new dependency.
- Commits: no scope for the root and multi-workspace changes, `db` for `supabase/`. No
  `Co-Authored-By` line (repository rule).
