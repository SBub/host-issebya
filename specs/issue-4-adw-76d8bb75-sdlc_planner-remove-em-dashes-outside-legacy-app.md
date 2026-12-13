# Chore: Remove the remaining em-dashes outside the legacy agent app and guard against new ones

## Metadata

issue_number: `4`
adw_id: `76d8bb75`
issue_json: `{"number":4,"title":"tech debt: The spec's last Validation Command (LC_ALL=C grep -rn $'\\xe2\\x80\\x94' supabase/migrations supabase/","body":"Raised by the ADW review of PR #3 (run b827ac78). docs/conditional-docs.md lines 14, 53 and 87 contain em-dashes, breaking the profile's Protected rule 'No em-dashes in any file'. Suggested resolution: replace them with ' - ', run yarn prettier --write docs/conditional-docs.md, confirm LC_ALL=C grep -rn $'\\xe2\\x80\\x94' docs/ supabase/ specs/ .github/ prints nothing. Optionally add that grep to lefthook or CI so the profile rule is enforced automatically. Original issue: #1"}`

## Chore Description

The profile's Protected section says "No em-dashes in any file". The issue reports three em-dashes in
`docs/conditional-docs.md`. It asks for them to be replaced with `-`, and then for
`LC_ALL=C grep -rn $'\xe2\x80\x94' docs/ supabase/ specs/ .github/` to print nothing. It also
suggests enforcing the rule automatically.

State of `develop` at `9049289` (this branch's base), measured during planning:

- `docs/conditional-docs.md` is already clean. Commit `bdc7bf8` (web app login docs) rewrote the
  three lines, which now read ` - always, ...`. No change is needed there.
- The issue's confirmation grep still fails. Em-dashes remain in:
  - `supabase/config.toml`: 2, lines 366 and 367 (comments in `[edge_runtime]`).
  - `supabase/legacy-migrations/*.sql`: 139 occurrences across about 45 files. Most are
    space, em-dash, space inside `--` comments. 12 lines end with space then em-dash (a comment continued on the next line), and 9
    occurrences sit inside string literals of seed/update statements (message templates, reminder
    texts). These files are reference only and never applied, so changing their text has no runtime
    effect. The Protected rule against editing applied migrations covers `supabase/migrations/` only,
    and that directory has no em-dashes.
- Outside the directories the issue names, the only tracked file with em-dashes that is not part of
  `apps/guest-communication-agent` is the root `.gitignore`: 2, lines 35 and 45 (comments).
- `apps/guest-communication-agent` has about 900 em-dashes across about 90 files. That includes test
  files whose assertions may compare against strings that contain em-dashes, and the knowledge base
  that the agent uses. This is the single-tenant code copied in to be refactored. Rewriting it is
  out of scope for this chore because it changes runtime strings and test expectations. It is
  excluded from the guard, and a Note records it as follow-up debt.

So this chore:

1. Replaces every em-dash in `supabase/config.toml`, `supabase/legacy-migrations/` and `.gitignore`
   with a hyphen.
2. Adds a CI step that fails when any tracked file outside `apps/guest-communication-agent` contains
   an em-dash. This enforces the profile rule automatically for `docs/`, `supabase/`, `specs/`,
   `.github/`, `apps/web`, `packages/pricing` and root files, so the debt cannot come back.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md`: the profile. Its Protected section holds the "No em-dashes in any file" rule,
  forbids editing applied migrations in `supabase/migrations/` (untouched here), and forbids
  `--no-verify`.
- `AGENTS.md`: repo-wide conventions (Yarn only, conventional commits, lefthook).
- `docs/conditional-docs.md`: the file the issue names. It is already clean, so it is listed only
  so the implementer can confirm that and leave it alone. None of its "when to read" conditions
  cover a whitespace/punctuation chore, so no feature doc applies.
- `supabase/config.toml`: lines 366 and 367 hold em-dashes in comments. Only those two comment lines
  change. Ports (54530 to 54539) and `project_id` must not change.
- `supabase/legacy-migrations/*.sql`: 139 em-dashes in comments and string literals. These files are
  reference only and never applied.
- `.gitignore`: lines 35 and 45 hold em-dashes in comments.
- `.github/workflows/ci.yml`: the CI workflow. The new guard step goes into the `check` job.
- `.prettierignore`: confirms that `config.toml`, `legacy-migrations` and `.gitignore` are outside
  Prettier, so no formatter run is involved for those files.
- `lefthook.yml`: shows what runs on commit (prettier, lint, typecheck, knip) and on push
  (`yarn turbo run test`). Nothing in it needs to change.

### New Files

- None.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the starting state

- Run `LC_ALL=C git grep -c $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'`. Expect exactly
  `.gitignore:2`, `supabase/config.toml:2` and the `supabase/legacy-migrations/*.sql` files (139 in
  total). If any other file appears (for example something new in `apps/web`, `packages/pricing`,
  `docs/` or `specs/`), add it to the replacement in step 2.
- Confirm that `LC_ALL=C grep -n $'\xe2\x80\x94' docs/conditional-docs.md` prints nothing. Do not
  edit that file.

### 2. Replace the em-dashes

- On each file from step 1 (and only those), apply these substitutions in this order, so spacing
  stays consistent with the rest of the repo:
  1. space, em-dash, space becomes `-`.
  2. space then em-dash at end of line becomes ` -`.
  3. Any remaining em-dash (U+2014) becomes `-`.
- Use a byte-safe edit with `perl` so BSD/GNU `sed` differences do not matter:
  `LC_ALL=C git grep -l $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent' | xargs perl -pi -e 's/ \xe2\x80\x94 / - /g; s/ \xe2\x80\x94$/ -/; s/\xe2\x80\x94/-/g'`
- In `supabase/legacy-migrations/`, the string literals that change (for example in
  `20260724110000_campaigns_data_driven_targeting.sql` and
  `20260724120000_seed_returning_guest_and_winter_campaigns.sql`) are never applied, so this is a
  text-only change. Do not touch quote doubling (`''`) or anything else on those lines.
- Do not touch `supabase/migrations/`, `supabase/seed.sql` or `supabase/tests/` (they have no
  em-dashes), or anything under `apps/guest-communication-agent`.

### 3. Review the diff

- Run `git diff --stat` and confirm that only `.gitignore`, `supabase/config.toml` and files under
  `supabase/legacy-migrations/` changed.
- Read `git diff` and confirm that every change is an em-dash becoming a hyphen. No other
  characters may change.
- In `supabase/config.toml`, confirm that only the two comment lines in `[edge_runtime]` changed.

### 4. Add the CI guard

- In `.github/workflows/ci.yml`, job `check`, add a step right after `Install dependencies` and
  before `Lint (ESLint)`:
  ```yaml
  # Profile rule: no em-dashes in any file. apps/guest-communication-agent is the copied
  # single-tenant code awaiting its refactor and is excluded until it is cleaned.
  - name: No em-dashes
    run: |
      if LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'; then
        echo "Em-dash found in the files above; replace each with a hyphen."
        exit 1
      fi
  ```
- `git grep` searches tracked content only, so it skips `node_modules`, `.turbo` and `.next`. It
  treats the `.claude/commands` symlink as a blob (its link text) rather than following it into the
  shared toolkit. It exits 1 when nothing matches, so the `if` passes on a clean tree. The default
  shell for `run` on `ubuntu-latest` is bash, so `$'...'` is supported.
- Do not use an em-dash anywhere in the new step or its comment.
- Do not change the `db` job or any other existing step.

### 5. Commit

- Commit with a Conventional Commit and no scope, because this is a multi-workspace and root-config
  change, for example `chore: replace remaining em-dashes and guard them in CI`. Do not add a
  `Co-Authored-By`, "Generated with" or "Authored by" line. Let lefthook run; never pass
  `--no-verify`.

### 6. Run the Validation Commands

- Run every command below and confirm that each succeeds.

## Test Coverage

No unit, integration or pgTAP test is needed. The change replaces punctuation in comments, in a
local-only config comment, and in reference-only SQL that is never applied, so no runtime behaviour
changes and no Vitest or pgTAP layer can observe it.

The regression check is the new `No em-dashes` CI step (`.github/workflows/ci.yml`, job `check`),
which runs the same `git grep` as the first Validation Command. It fails on `develop` today
(`.gitignore`, `supabase/config.toml`, `supabase/legacy-migrations/`) and passes after this chore.
From then on it catches any em-dash added to `docs/`, `supabase/`, `specs/`, `.github/`, `apps/web`,
`packages/pricing` or root files. Today nothing catches that, because the rule exists only as prose
in the profile.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'; test $? -eq 1`:
  the CI guard's check. It must print nothing and exit 0 (git grep exits 1 when nothing matches).
- `LC_ALL=C grep -rn $'\xe2\x80\x94' docs/ supabase/ specs/ .github/; test $? -eq 1`: the issue's
  own confirmation command. It must print nothing.
- `git diff origin/develop --stat`: only `.gitignore`, `.github/workflows/ci.yml`,
  `supabase/config.toml`, `supabase/legacy-migrations/*.sql` and this plan under `specs/` changed.
- `yarn turbo run typecheck`: unfiltered, because the change is repo-root, `supabase/` and CI only.
  It must stay green.
- `yarn turbo run lint`: unfiltered, for the same reason. It must stay green.
- `yarn prettier --check .`: the format check. It covers the edited `ci.yml` and this plan.
- `yarn knip`: the dead-code check. It must stay green.
- `yarn turbo run test`: the unit tests (Vitest). Untouched code must stay green; this is also the
  pre-push hook.
- `yarn turbo run build`: unfiltered build, as the Build section prescribes for a repo-root or
  `supabase/`-only change.
- `yarn supabase start`, then `yarn supabase db reset`, then `yarn supabase test db`: required
  because `supabase/` changed (and `supabase/tests/` exists). These prove that the `config.toml`
  comment edit leaves the local stack and every pgTAP test working. They act only on the local
  Docker database (`project_id = "host-issebya"`, ports 5453x). Leave it running.

## Notes

- The issue's literal target (three em-dashes in `docs/conditional-docs.md`) was already fixed on
  `develop` by `bdc7bf8`. This chore finishes the issue's stated acceptance check (`docs/ supabase/
specs/ .github/` prints nothing) and its optional enforcement.
- Follow-up debt, out of scope here: `apps/guest-communication-agent` still has about 900 em-dashes,
  including in test assertions, agent prompts and the knowledge base. Cleaning it should be its own
  issue, ideally as part of the multi-tenant refactor of that app. That issue should then remove the
  `':!apps/guest-communication-agent'` exclusion from the CI guard.
- A lefthook pre-commit variant of the guard was considered. CI was chosen because it checks the
  whole tracked tree on every PR without slowing each commit, and lefthook already runs four
  commands in parallel. If a local check is wanted later, the same `git grep` can go into
  `lefthook.yml` under `pre-commit`.
- Never run `supabase link`, `db push` or anything with `--linked` or `--db-url`. Only the local
  commands above are used.
