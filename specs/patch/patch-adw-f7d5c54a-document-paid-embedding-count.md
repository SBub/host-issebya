# Patch: Document the paid embedding count and shared in-flight request (spec step 5)

## Metadata

adw_id: `f7d5c54a`
review_change_request: `Issue #1: Spec step 5 (Documentation) is not in the diff. apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md never mentions the bracketed paid count in "Reading the report"; the last paragraph of "Cost" still says warm-cache KB embeddings "count as calls at $0", does not say the paid count is what costs money, does not mention the shared in-flight request, and does not say the baseline figures predate the paid count; the issue-107 spec link is missing from the Specification list. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-107-adw-f7d5c54a-sdlc_planner-dblink-vars-embedding-followups.md`
**Issue:** Step 5 (Documentation) of the spec was never applied. The code now prints
`N embedding calls (M paid)` (`evals/tenant-agent/report.ts`) and shares in-flight embedding
requests (`evals/tenant-agent/embedding.ts`), but the feature doc still describes the old
behaviour and does not link the issue-107 spec.
**Solution:** Edit only `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`:
add the spec link, extend the usage bullet in "Reading the report", and replace the last
paragraph of "Cost". No code change, no `docs/conditional-docs.md` change (no new doc).

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the issue-107 spec link at the top

- After the issue-100 line under `**Specification:**`, add one line in the same format:
  ``[`specs/issue-107-adw-f7d5c54a-sdlc_planner-dblink-vars-embedding-followups.md`](../../../specs/issue-107-adw-f7d5c54a-sdlc_planner-dblink-vars-embedding-followups.md)``

### Step 2: Mention the bracketed paid count in "Reading the report"

- In the "Usage and cost totals" bullet, after the existing two lines that start
  `Embedding calls include the guest-query embeddings ...` and end
  `... once per searching case run).`, append (same two-space continuation indent):
  `The usage line gives the embedding calls and, in brackets, the paid ones (calls with input`
  `tokens above 0); disk-cache hits, shared in-flight waiters and offline keyword embeddings are`
  `not paid.`

### Step 3: Replace the last paragraph of "Cost"

- Replace the paragraph starting `KB-entry embeddings are included in the embedding-call count`
  (ending `count as calls at $0.`) with:
  `KB-entry embeddings are recorded once per searching case run, so the embedding-call count`
  `grows with \`--repeat\`. The paid count is what costs money: a cold cache pays once per distinct`
`text and concurrent case runs share one in-flight request, while a warm cache`
`(\`evals/.cache/embeddings/\`) pays nothing.`
- Keep the baseline-run paragraph above it unchanged except for one clause after
  `536 embedding calls`: `536 embedding calls (this run predates the paid count)`.
- Use no em-dashes anywhere (commas, colons or parentheses only).

### Step 4: Format

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
  if `--check` reports the file, then re-check.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff origin/develop...HEAD -- apps/guest-communication-agent/app_docs` (after commit) or
  `git diff -- apps/guest-communication-agent/app_docs`: shows the three edits.
- `grep -n "paid\|in-flight\|issue-107\|predates" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`:
  each item from Steps 1 to 3 is present; `grep -n 'calls at \$0'` on the same file prints nothing.
- `grep -rn $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md specs/patch/patch-adw-f7d5c54a-document-paid-embedding-count.md`:
  no output.
- `yarn prettier --check .`: format passes.
- `yarn knip`: unchanged, still passes (docs only; typecheck, lint, test and build are unaffected).

## Patch Scope

**Lines of code to change:** about 10 lines of Markdown, no code
**Risk level:** low
**Testing required:** prettier check, grep checks for content and em-dashes
