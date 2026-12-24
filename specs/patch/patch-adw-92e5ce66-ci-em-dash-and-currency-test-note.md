# Patch: Clear the CI em-dash failure and correct the issue #151 currency test note

## Metadata

adw_id: `92e5ce66`
review_change_request: `Triage: run_defect: the CI check job failed on the "No em-dashes" step because specs/patch/patch-adw-92e5ce66-document-seasonal-currency-fkey.md line 98 held a literal em-dash (U+2014) as a grep pattern. Rewrite that line so the file no longer holds the character, and apply review issue 1 in supabase/app_docs/seasonal-prices.md (Testing, the issue #151 bullet).`

## Issue Summary

**Original Spec:** `specs/issue-151-adw-92e5ce66-sdlc_planner-enforce-seasonal-currency-foreign-key.md`
**Issue:** The CI `check` job runs `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` and failed on the
grep pattern in the earlier patch plan (line 98 of
`specs/patch/patch-adw-92e5ce66-document-seasonal-currency-fkey.md`). Commit `3541e51` already
replaced that line with `grep -nP "\x{2014}" ...`, and the repo-wide check prints nothing on the
current HEAD, so this part only needs re-verification. Review issue 1 is still open: the issue
#151 Testing bullet in `supabase/app_docs/seasonal-prices.md` says "the trigger sets the currency
and ignores a client value", which is wrong: a client insert that lists `currency` is refused with
`42501` because the column has no insert privilege.
**Solution:** Confirm the em-dash is gone (rewrite line 98 only if it is not), then replace the
wrong phrase in the Testing bullet with the accurate one and re-run prettier on the doc.

## Files to Modify

- `supabase/app_docs/seasonal-prices.md` (Testing section, the `Issue #151:` bullet, around lines 133 to 135)
- `specs/patch/patch-adw-92e5ce66-document-seasonal-currency-fkey.md` (line 98, only if it still holds U+2014)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Verify the em-dash in the earlier patch plan is gone

- Run `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .`. Expected: no output (fixed by `3541e51`).
- Only if it still reports `specs/patch/patch-adw-92e5ce66-document-seasonal-currency-fkey.md:98`,
  rewrite that line to:
  `` - `grep -nP '\x{2014}' supabase/app_docs/seasonal-prices.md docs/design/multi-tenant.md docs/conditional-docs.md` ``
  (escape sequence only, never the literal character).

### Step 2: Correct the issue #151 Testing bullet

- In `supabase/app_docs/seasonal-prices.md`, in the `- Issue #151:` bullet of the Testing section,
  replace the phrase `the trigger sets the currency and ignores a client value` (it wraps across
  lines 133 and 134) with
  `the trigger sets the currency; a client insert that lists currency is refused with 42501 (no column privilege)`.
- Keep the rest of the bullet unchanged; write `42501` in backticks to match the `23503` style of
  the same bullet.
- Run `yarn prettier --write supabase/app_docs/seasonal-prices.md` to rewrap the paragraph.

### Step 3: Commit

- Conventional Commit without a scope (docs and specs only), for example
  `docs: #151 - correct seasonal currency test note and keep specs em-dash free`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` (must print nothing)
- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run typecheck --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/web`
- `yarn turbo run test --filter=./apps/web`
- `yarn turbo run build`

## Patch Scope

**Lines of code to change:** about 3 (one documentation sentence; line 98 only if still needed)
**Risk level:** low
**Testing required:** em-dash check, prettier, knip, then the apps/web typecheck, lint and unit tests and the unfiltered build as regression checks; no code or schema change.
