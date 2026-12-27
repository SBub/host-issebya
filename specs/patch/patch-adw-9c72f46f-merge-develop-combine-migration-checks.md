# Patch: Merge develop and combine the two migration check features

## Metadata

adw_id: `9c72f46f`
review_change_request: `Issue #1: The spec's Notes say that if #312 (PR #315) merges first, this branch must merge the base branch, combine the two dev-stack#test inputs lists and mention both checks in the README's "Releasing" section. PR #315 is now on origin/develop (dad3a9a) and none of this is done. PR #317 is CONFLICTING, with text conflicts in .adw/project.md, README.md and docs/conditional-docs.md. git merges turbo.json without a conflict, but the result has two dev-stack#test keys and the later one wins, so .squawk.toml and the three lint scripts are lost from its inputs and turbo could replay a cached pass after they change. Resolution: merge origin/develop and resolve it as the spec's Notes describe: (1) one dev-stack#test task with all six inputs, checked by hand; (2) keep both sides in .adw/project.md; (3) keep both entries in docs/conditional-docs.md; (4) combine the README Gates paragraph and add migration-lint and old-code-new-schema to "Releasing", saying they are not required checks until the owner adds them to the rulesets. Then re-run the spec's validation commands. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-313-adw-9c72f46f-sdlc_planner-enforce-backward-compatible-migrations.md`
**Issue:** `origin/develop` now contains #312 (PR #315). This branch conflicts with it in three files,
and `turbo.json` merges silently into a file with two `dev-stack#test` keys, which drops this
feature's inputs from the test cache key.
**Solution:** Merge the base branch once, keep both sides in every conflict, join the two
`dev-stack#test` tasks into one, and add the two new checks to the README's "Releasing" section.

## Files to Modify

Use these files to implement the patch:

- `turbo.json` (no conflict reported; needs a manual fix)
- `.adw/project.md` (conflict)
- `docs/conditional-docs.md` (conflict)
- `README.md` (conflict, plus the "Releasing" section)

Every other file comes from the merge unchanged.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Merge the base branch without committing

- The working tree must be clean except for this plan file. Run `git fetch origin develop`, then
  `git merge --no-commit --no-ff origin/develop`. It exits 1 because of the conflicts; that is expected.
- Merge only `origin/develop`. Do not rebase, and do not take a whole file with `--ours` or `--theirs`.
- Expect conflicts in exactly `.adw/project.md`, `README.md` and `docs/conditional-docs.md`. If
  `develop` has moved and there are others, resolve them by keeping both sides' intent.

### Step 2: Join the `dev-stack#test` tasks in `turbo.json`

- Git does not flag this file. Delete the second `dev-stack#test` block (after `website#test`) and
  extend the first one, so that exactly one remains:

  ```json
  "dev-stack#test": {
    "outputs": [],
    "inputs": [
      "$TURBO_DEFAULT$",
      "$TURBO_ROOT$/.squawk.toml",
      "$TURBO_ROOT$/scripts/list-new-migrations.sh",
      "$TURBO_ROOT$/scripts/lint-migrations.sh",
      "$TURBO_ROOT$/scripts/lint-new-migrations.sh",
      "$TURBO_ROOT$/scripts/check-prod-migrations.sh",
      "$TURBO_ROOT$/scripts/mask-db-url.sh"
    ]
  },
  ```

### Step 3: Resolve `.adw/project.md` and `docs/conditional-docs.md`

- `.adw/project.md`, Protected: the `develop` lines come first, because they continue the bullet
  above the conflict. The result is:

  ```md
  - Never edit an applied migration in `supabase/migrations/`; add a new one
    (`yarn supabase migration new <name>`). Never apply anything from `supabase/legacy-migrations/`.
    A migration whose `migrate` run failed is not applied and is repaired in place (`README.md`,
    Releasing).
  - Every new migration follows "Migration rules (backward compatibility)" in root `AGENTS.md`. Never
    add a `squawk-ignore` comment only to make the lint pass, and never add an exclusion to
    `.squawk.toml` for a single migration. A plan that needs a destructive change splits it: this
    issue expands, a follow-up issue in a later release contracts.
  ```

- `docs/conditional-docs.md`, end of the `supabase` section: keep both complete entries,
  `backward-compatible-migrations.md` and then `production-migrations.md`, with no blank line between them.

### Step 4: Resolve `README.md` and extend "Releasing"

- Gates paragraph: replace the conflict with one text that keeps both facts:

  ```md
  tests). A change merges only when CI is green. A pull request into `main` also needs
  `prod-migration-sync`, which compares the production migration history with the repository (see
  [Releasing](#releasing)). `migration-lint` also runs on every pull request, and
  `old-code-new-schema` on pull requests into `main`; neither blocks a merge until the owner adds it
  to the required checks of the branch rulesets.
  ```

- "Releasing", item 2 of the numbered list: keep its text and add that two more checks run on the
  release pull request. `migration-lint` refuses a new migration that would break the code in
  production, and `old-code-new-schema` runs the tests of `main` against the new schema. They are not
  required checks until the owner adds them to the rulesets, so look at their result before merging.
  Link to `supabase/app_docs/backward-compatible-migrations.md` for a failure.
- "One-time setup (repository owner)", the GitHub bullet: keep the required checks it lists and add
  that `migration-lint` (in `protect-develop` and `protect-main`) and `old-code-new-schema` (in
  `protect-main`) are to be added after each has run once, and that they do not block a merge until then.
- Change no ruleset or other GitHub setting.

### Step 5: Check the result and commit the merge

- Run the first three commands under Validation, then `yarn prettier --check` on the four files.
- `git add` the four files and commit with `git commit --no-edit`, so the commit keeps both parents.
  Hooks must run (no `--no-verify`) and no `Co-Authored-By` line is added.
- Run the remaining validation commands and fix what fails.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -c '"dev-stack#test"' turbo.json` prints `1`, and
  `node -p 'JSON.parse(require("fs").readFileSync("turbo.json","utf8")).tasks["dev-stack#test"].inputs.join("\n")'`
  prints exactly the seven entries of Step 2 (the default plus six files)
- `git grep -nE '^(<<<<<<<|=======|>>>>>>>)' -- turbo.json .adw/project.md README.md docs/conditional-docs.md` prints nothing
- `grep -n 'migration-lint\|old-code-new-schema\|prod-migration-sync' README.md` shows all three in the
  Gates paragraph and in "Releasing"
- `git merge-base --is-ancestor origin/develop HEAD` exits 0 after the commit
- The spec's validation commands, in order:
  - `yarn turbo run typecheck`
  - `yarn turbo run lint`
  - `yarn prettier --check .`
  - `yarn knip`
  - `yarn check:em-dash`
  - `yarn turbo run test --filter=./packages/dev-stack` (both `migration-lint.unit.test.ts` and
    `prod-migrations.unit.test.ts` run)
  - `yarn turbo run test`
  - `yarn turbo run build`
  - `yarn lint:migrations`
  - `actionlint .github/workflows/ci.yml .github/workflows/migrations.yml` (syntax check only; never
    run the commands of `migrations.yml`)
  - `shellcheck scripts/*.sh` (report findings in scripts this branch did not add, do not fix them)
  - `git diff --exit-code origin/develop...HEAD -- supabase/migrations CLAUDE.md`
  - `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` (local database only;
    first check that no other ADW run is using it)

## Patch Scope

**Lines of code to change:** about 30 lines by hand in 4 files; the rest comes from the merge
**Risk level:** low
**Testing required:** the `turbo.json` check by hand, then the full validation suite of the spec; no new tests
