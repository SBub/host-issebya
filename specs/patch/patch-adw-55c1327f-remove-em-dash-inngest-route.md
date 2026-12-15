# Patch: Remove em-dashes from the Inngest route comments

## Metadata

adw_id: `55c1327f`
review_change_request: `Issue #2: The spec's em-dash Validation Command (git diff origin/develop -- . ':!supabase/legacy-migrations' | perl -CSD -ne 'print if /\x{2014}/'), which 'must print nothing', prints one line: ' // Inngest's discovery/execution endpoint (em-dash) the Dev Server (local) and'. It is an unchanged context line in apps/guest-communication-agent/src/app/api/inngest/route.ts, a file this branch edits. No added line contains an em-dash, but the profile says 'No em-dashes in any file' and the spec's own check does not pass as written. Resolution: in apps/guest-communication-agent/src/app/api/inngest/route.ts, replace the em-dash in the comment with a colon or a comma, then re-run the spec's perl grep. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-40-adw-55c1327f-sdlc_planner-kb-embeddings-search-tool.md`
**Issue:** `apps/guest-communication-agent/src/app/api/inngest/route.ts` is edited by this branch and
still holds em-dashes in its comments (line 11, inside the diff context, plus lines 33 and 35 of the
same file, outside the hunks). The profile's Protected section forbids em-dashes in any file, and
the spec's em-dash Validation Command prints the line 11 context line.
**Solution:** Replace every em-dash in `route.ts` with plain punctuation (colon or commas). Comment
text only; no code change. Note: once line 11 is edited, `git diff` shows the old line as a removed
(`-`) line, so the spec's literal command still echoes that removed line; the check that matters is
that no added or context line, and no line of the file itself, contains an em-dash. Validation below
checks exactly that.

## Files to Modify

- `apps/guest-communication-agent/src/app/api/inngest/route.ts`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Fix the discovery-endpoint comment (line 11)

- Change `// Inngest's discovery/execution endpoint <em-dash> the Dev Server (local) and` to
  `// Inngest's discovery/execution endpoint: the Dev Server (local) and`.

### Step 2: Fix the two em-dashes in the POST comment (lines 33 and 35)

- Line 33: change `// schedules the flush to run once the response is sent <em-dash> Vercel keeps the` to
  `// schedules the flush to run once the response is sent (Vercel keeps the`.
- Line 34: change `// function alive until it resolves (see flushTracing's own comment in` to
  `// function alive until it resolves; see flushTracing's own comment in`.
- Line 35: change `// src/instrumentation.ts) <em-dash> instead of blocking the response on it.` to
  `// src/instrumentation.ts), instead of blocking the response on it.`
- The parentheses stay balanced: the one opened on line 33 closes on line 35.
- Do not touch any other line or file.

### Step 3: Confirm no em-dash remains

- `grep -n $'\xe2\x80\x94' apps/guest-communication-agent/src/app/api/inngest/route.ts` prints nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -n $'\xe2\x80\x94' apps/guest-communication-agent/src/app/api/inngest/route.ts` - must print nothing.
- `git diff origin/develop -- . ':!supabase/legacy-migrations' | perl -CSD -ne 'print if /^[^-]/ && /\x{2014}/'` - the spec's em-dash check restricted to added and context lines; must print nothing. (The unfiltered spec command may only echo the removed `-// Inngest's discovery/execution endpoint ...` line that this patch deletes.)
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types still pass.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint still passes.
- `yarn prettier --check .` - formatting unchanged.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - app still builds.

## Patch Scope

**Lines of code to change:** 4 comment lines in one file
**Risk level:** low
**Testing required:** em-dash greps, typecheck, lint, prettier and build for `apps/guest-communication-agent`; no behavior change, so no unit or database tests are needed.
