# Patch: Complete spec step 9 (documentation) for unit secret codes at the edges

## Metadata

adw_id: `0869f9c7`
review_change_request: `Issue #1: Spec step 9 (Documentation) is missing from the diff. host-content-edits.md, host-inbox.md, supabase/app_docs/unanswered-question-inbox.md, tenant-agent-other-unit-secrets.md and a packages/unit-names entry in docs/conditional-docs.md are unchanged, and the existing docs are now wrong (split drafts "prefilled" with the whole body, no otherUnitsWarning or DELETE_ORIGINAL_NOTICE, no FAQ unit default or faq_secret box, current function still 20261216061402 with no faq_secret). Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md`
**Issue:** Step 9 of the spec was not done. The code changed (`unitDraftBody`, `otherUnitsWarning`,
`DELETE_ORIGINAL_NOTICE` and the "Delete original entry" button in `apps/web/src/lib/kb-warnings.ts`
and `apps/web/src/app/dashboard/kb-form.tsx`; the `faq_secret` box and unit default in
`apps/web/src/app/dashboard/inbox/answer-form.tsx`; migration
`supabase/migrations/20261217202053_answer_question_faq_secret.sql`; the name helpers moved to
`packages/unit-names`), but the four feature docs still describe the old behaviour and
`docs/conditional-docs.md` has no `packages/unit-names` section.
**Solution:** Documentation-only edits to the four app docs and the docs index. No code, test or
migration changes. Wording follows the code comments in `kb-warnings.ts` and the migration header.
No em-dashes (U+2014).

## Files to Modify

- `apps/web/app_docs/host-content-edits.md`
- `apps/web/app_docs/host-inbox.md`
- `supabase/app_docs/unanswered-question-inbox.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: `apps/web/app_docs/host-content-edits.md`

- Append `- specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md` and
  `- specs/patch/patch-adw-0869f9c7-complete-step-9-docs.md` to the `**Specifications:**` list
  (same unquoted style as its existing entries).
- Replace the "**Split into unit entries**" bullet (around lines 94 to 99). Keep: button under the
  split warning, only when `KbForm` gets a `splitAction`; "New unit entries" section with one new
  entry form per named unit; title `<title> (<unit name>)`; "Applies to" that unit; box ticked;
  button `Create entry for <unit name>`; clicking again replaces the drafts. Replace "the whole
  body" and "Nothing is split automatically: the host removes the other units' codes from each
  draft" with the `unitDraftBody(body, unit, units)` rule from `src/lib/kb-warnings.ts`: a line
  naming exactly one unit and not looking like codes is a heading for the lines under it, until a
  blank line or another line naming a unit; a line naming no unit is kept when there is no heading
  or the heading is this unit (shared lines); a line naming only this unit is kept; a line naming
  only other units is dropped; a line naming this unit and another keeps only its sentences naming
  exactly this unit; the draft is empty when nothing kept names this unit, so a draft never starts
  with another unit's code. The host can still edit each draft before saving.
- Add a bullet for `otherUnitsWarning({ body, appliesTo, units })`: for a unit entry whose body
  names another unit, returns "This entry is only for <unit>, but it mentions <others>. Remove
  other units' codes."; shown live in `KbFields` and on the property page
  (`src/app/dashboard/properties/[propertyId]/page.tsx`) for unit entries.
- Add a bullet for `DELETE_ORIGINAL_NOTICE` ("Delete the original whole-property entry so its codes
  are not kept twice."): shown after a split draft saves, on the edit page only
  (`src/app/dashboard/kb/[kbId]/page.tsx`, where the original exists; the new-entry page has
  nothing to delete), with a "Delete original entry" button that is rendered only for owners
  (`deleteKbAction`, owner only under RLS).
- Add one sentence: the name helpers (`normalize`, `isWordChar`, `nameWords`) come from
  `packages/unit-names`, shared with the agent's other-unit secret check.

### Step 2: `apps/web/app_docs/host-inbox.md`

- Append `- \`specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md\``and`- \`specs/patch/patch-adw-0869f9c7-complete-step-9-docs.md\``to`**Specifications:**`.
- In "## FAQ prefill and kb/changed", change the scope sentence (line 89): the scope defaults to the
  conversation's unit when the conversation has one, else the whole property (the database checks
  it again).
- Add a bullet for the `faq_secret` box "Contains codes or passwords": pre-ticked while the FAQ
  answer looks like codes (`looksLikeCodes`) and the scope is the unit; once the host clicks it,
  the host's choice wins. On a whole-property FAQ with the box ticked the form shows
  `TICKED_SHARED_NOTICE` ("A ticked whole-property entry is never sent to guests. The assistant
  will ask you instead."). `parseAnswerForm` reads `faq_secret === "on"` and `src/lib/inbox.ts`
  sends it as the RPC's `faq_secret`.

### Step 3: `supabase/app_docs/unanswered-question-inbox.md`

- Append the two spec paths (backticked) to `**Specifications:**`.
- In the `answer_unanswered_question` bullet: signature gains a last argument
  `faq_secret boolean default false`; add "and again by
  `supabase/migrations/20261217202053_answer_question_faq_secret.sql` (issue #167), which drops the
  seven-argument overload". In item 7 add: the FAQ `kb_document.secret` is `faq_secret`
  (`coalesce(..., false)`), so old seven-argument calls still work through the default.

### Step 4: `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`

- Append `- \`specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md\`` to its specs
  list (after line 13).
- After the "The output check lives in `src/tenant-agent/unit-secrets.ts`" paragraph (line 38),
  add: the name helpers `normalize`, `isWordChar` and `nameWords` now live in
  `packages/unit-names`, shared with the web KB warnings (`apps/web/src/lib/kb-warnings.ts`), so
  both sides match unit names the same way.

### Step 5: `docs/conditional-docs.md`

- After the `## packages/test-utils` section and its `---`, before `## Cross-cutting constraints`,
  add:

  ```md
  ## packages/unit-names

  - `packages/unit-names/AGENTS.md` - always, for any change under that package
  - `packages/unit-names/README.md`
    - Conditions:
      - When changing how unit names are normalised or split into words
      - When changing `kb-warnings.ts` or `unit-secrets.ts` name matching

  ---
  ```

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (if it fails, `yarn prettier --write .` then re-check).
- `yarn knip`
- `git diff origin/develop --name-only | grep -E "host-content-edits|host-inbox|unanswered-question-inbox|tenant-agent-other-unit-secrets|conditional-docs"` - must list all five files.
- `grep -n "unitDraftBody\|otherUnitsWarning\|DELETE_ORIGINAL_NOTICE" apps/web/app_docs/host-content-edits.md && grep -n "faq_secret" apps/web/app_docs/host-inbox.md supabase/app_docs/unanswered-question-inbox.md && grep -n "20261217202053" supabase/app_docs/unanswered-question-inbox.md && grep -n "unit-names" apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md docs/conditional-docs.md` - each must match.
- `grep -rnP "\x{2014}" specs packages/unit-names apps/web/src apps/web/app_docs apps/guest-communication-agent/app_docs supabase/migrations supabase/tests supabase/app_docs docs` - must print nothing.

## Patch Scope

**Lines of code to change:** ~45 lines of Markdown across 5 files, no code.
**Risk level:** low
**Testing required:** formatting and knip only; no code, migration or test changes, so typecheck,
lint, unit and pgTAP results are unchanged.
