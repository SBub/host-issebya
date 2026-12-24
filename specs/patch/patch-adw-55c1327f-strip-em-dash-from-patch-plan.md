# Patch: Strip em-dash characters from the inngest route patch plan

## Metadata

adw_id: `55c1327f`
review_change_request: `Issue #1: specs/patch/patch-adw-55c1327f-remove-em-dash-inngest-route.md contains literal U+2014 characters on lines 31, 36 and 40 (quoting the old route.ts comments), which breaks the profile rule "No em-dashes in any file". Rewrite those lines without the character and confirm the grep over specs/patch/patch-adw-55c1327f-*.md prints nothing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-40-adw-55c1327f-sdlc_planner-kb-embeddings-search-tool.md`
**Issue:** The untracked patch plan `specs/patch/patch-adw-55c1327f-remove-em-dash-inngest-route.md` quotes the old `route.ts` comments verbatim, so lines 31, 36 and 40 contain the U+2014 character. `.adw/project.md` (Protected) forbids em-dashes in any file, and this plan is due to be committed with the run.
**Solution:** Replace the quoted U+2014 character on those three lines with the literal text `<em-dash>`, leaving all other content unchanged. No code, test or doc file other than this one plan changes.

## Files to Modify

- `specs/patch/patch-adw-55c1327f-remove-em-dash-inngest-route.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the U+2014 characters

- In `specs/patch/patch-adw-55c1327f-remove-em-dash-inngest-route.md`, replace every U+2014 character with the plain text `<em-dash>` (only lines 31, 36 and 40 contain it), for example:
  `LC_ALL=C sed -i '' $'s/\xe2\x80\x94/<em-dash>/g' specs/patch/patch-adw-55c1327f-remove-em-dash-inngest-route.md`
- Line 31 becomes ``- Change `// Inngest's discovery/execution endpoint <em-dash> the Dev Server (local) and` to``; lines 36 and 40 change the same way. Touch nothing else in the file.

### Step 2: Confirm no em-dash remains

- Run `LC_ALL=C grep -n $'\xe2\x80\x94' specs/patch/patch-adw-55c1327f-*.md` and confirm it prints nothing (exit status 1). This also covers this plan file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `LC_ALL=C grep -rn $'\xe2\x80\x94' specs/patch/patch-adw-55c1327f-*.md apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md apps/guest-communication-agent/src/app/api/inngest/route.ts` prints nothing.
2. `yarn prettier --check .`
3. `yarn knip`

(Only a Markdown file under `specs/` changes, so typecheck, lint, unit tests, build and the database tests are unaffected and need not be rerun for this patch.)

## Patch Scope

**Lines of code to change:** 3 (Markdown only)
**Risk level:** low
**Testing required:** the em-dash grep prints nothing and `yarn prettier --check .` passes.
