# Chore: Remove the unused `packages/pricing` workspace

## Metadata

issue_number: `284`
adw_id: `5bb880ca`
issue_json: ``{"number":284,"title":"tech debt: packages/pricing has no consumer left. This branch removed its only importer in the repo (the agent'","body":"Blocked by #283\n\nDecision: delete `packages/pricing` (it holds issebya.homes prices in a public repo and nothing uses it).\n\nRaised by the ADW review of https://github.com/SBub/host-issebya/pull/282 (run `66e1e023`), which merged with this finding recorded as `tech_debt` rather than `blocker`.\n\n**Finding**\n\npackages/pricing has no consumer left. This branch removed its only importer in the repo (the agent's getPricing tool), and a grep finds no import or dependency on `pricing` outside the package itself. The branch correctly updated its README and header comment to say so, as the spec asked, but a dead workspace holding issebya.homes' flat room prices stays in a public repo. This remains true on any clone after the merge, and someone still has to delete the package or decide to keep it.\n\n**Suggested resolution**\n\nDecide whether to keep `packages/pricing`. To remove it: delete the `packages/pricing` directory, run `yarn install` to update `yarn.lock`, remove its row from the Workspaces table and its scope from the Commits rule in `.adw/project.md`, and remove any mention in `docs/conditional-docs.md` and the root `README.md`. Then run `yarn knip`, `yarn turbo run typecheck` and `yarn turbo run build`. The alternative is to keep it and state in `packages/pricing/README.md` why an unused package stays. Tenant prices come from the database, so nothing at runtime depends on it.\n\nOriginal issue: #281\nBranch: `chore/issue-281-adw-66e1e023-remove-legacy-whatsapp-telegram-agent`\n"}``

## Chore Description

Delete `packages/pricing`. It exports one constant, `ROOM_PRICING`, with issebya.homes' flat room prices. Its last importer went away in #281, and tenant prices come from the database. The issue records the decision to delete it, so keeping it is not an option to revisit.

Facts established while planning:

- **The blocker is resolved.** #283 is merged into the base branch (`1cf3ea6`).
- **Nothing imports or depends on the package.** No manifest lists `pricing`, no source file imports it, and `knip.json`, `turbo.json`, both Next configs and `.github/` do not name it.
- **Two mentions are missing from the issue's list:** `packages/dev-stack/AGENTS.md` ("No `lint` script, like `packages/pricing`") and the intro line above the table in `docs/design/multi-tenant.md` section 4.
- **`yarn.lock` loses only the `pricing@workspace:packages/pricing` block.** Every other workspace uses the same `typescript` range.

## Relevant Files

Use these files to resolve the chore:

**Read first**

- `AGENTS.md`, `.adw/project.md`, `docs/conditional-docs.md`: rules, commands, docs index.
- `packages/dev-stack/AGENTS.md`: rules of the one other workspace edited here.

**Delete**

- `packages/pricing/`: `AGENTS.md`, `CLAUDE.md`, `README.md`, `package.json`, `tsconfig.json`, `src/index.ts`.

**Edit**

- `yarn.lock`: through `yarn install` only.
- `.adw/project.md`: the Workspaces row and the commit scope.
- `README.md`: the "Repo layout" row.
- `docs/conditional-docs.md`: the `## packages/pricing` section.
- `packages/dev-stack/AGENTS.md`: the comparison to `packages/pricing`.
- `docs/design/multi-tenant.md`: the intro line of section 4.

### New Files

None.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Delete the package

- Confirm nothing new uses it: `git grep -nE "ROOM_PRICING|from ['\"]pricing['\"]|\"pricing\":" -- apps packages ':!packages/pricing'` prints nothing. If it prints a match, stop and report it.
- Run `git rm -r packages/pricing`, then remove any ignored leftovers so the directory is gone (`rm -rf packages/pricing`).
- Run `yarn install`. It updates `yarn.lock` and removes the `node_modules/pricing` link.
- Check `git diff yarn.lock`: only the `pricing@workspace:packages/pricing` block is removed. No version changes.

### 2. Update the ADW profile

In `.adw/project.md`, without renaming or reordering any heading:

- Remove the `pricing` row from the Workspaces table.
- In the Commits rule, remove `pricing` from the scope list, leaving `guest-communication-agent` and `db` for `supabase/`.

### 3. Update the docs

- `README.md`: remove the `packages/pricing` row from "Repo layout".
- `docs/conditional-docs.md`: remove the whole `## packages/pricing` section and one of its `---` separators, so one separator stays between `packages/dev-stack` and `packages/test-utils`. No replacement entry is needed: `supabase/app_docs/seasonal-prices.md` is already indexed for price changes.
- `packages/dev-stack/AGENTS.md`: change "No `lint` script, like `packages/pricing`:" to "No `lint` script, like the other packages:". `test-utils` and `unit-names` have none either.
- `docs/design/multi-tenant.md` section 4: change "removed in issue #281" to "removed in issues #281 and #284". Keep the `ROOM_PRICING` row: the table is a record of the original code, and the row contains no price.
- Leave `specs/` alone. Old specs are history.

### 4. Validate

- Run every command under `Validation Commands`.

## Test Coverage

No test needed: this deletes an unused constant and edits docs, so no behaviour changes, and the package has no tests of its own. A leftover import would already fail typecheck and build, and a leftover dependency would fail `yarn install --immutable`.

No E2E spec or screenshots either: no UI changes.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions. They are unfiltered because the deleted workspace can no longer be a filter target and the lockfile is shared by every workspace.

- `yarn install --immutable`: the lockfile matches the remaining manifests.
- `yarn turbo run typecheck`: no workspace still resolves `pricing`.
- `yarn turbo run lint`: no lint regression.
- `yarn prettier --check .`: format, including the edited Markdown tables.
- `yarn knip`: no unlisted dependency or dead code.
- `yarn check:em-dash`: house rule on tracked files.
- `yarn turbo run test`: unit tests, and integration tests when the local stack runs.
- `yarn turbo run build`: both apps build without the package.
- `test ! -e packages/pricing && test ! -e node_modules/pricing`: the directory and its workspace link are gone.
- `! git grep -nE "packages/pricing|ROOM_PRICING|touristTaxNights" -- . ':!specs' ':!docs/design/multi-tenant.md'`: no mention remains outside history. It must print nothing.
- `! git grep -nE '^\| pricing |^ *.pricing., .db.' -- .adw/project.md`: the profile row and commit scope are gone. It must print nothing.

No database command is needed: `supabase/` does not change.

## Notes

- **The prices stay in git history.** Deleting the package removes them from the current tree only. Rewriting the history of a public repo is out of scope.
- Commit with no scope, because the change spans several workspaces and root files: `chore: remove unused pricing package`. No `Co-Authored-By` trailer.
