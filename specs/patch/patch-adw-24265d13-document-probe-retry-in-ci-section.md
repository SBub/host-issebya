# Patch: Document the stack probe retry in the integration test fixture CI section

## Metadata

adw_id: `24265d13`
review_change_request: `Issue #1: Spec step 7, third bullet, is not implemented. apps/web/app_docs/integration-test-fixture.md "## CI" must say that the stack probes in both apps retry (3 attempts, 5 s each), so a slow answer from the shared runner's stack is not read as a missing stack. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-79-adw-24265d13-sdlc_planner-harden-local-stack-health-probe.md`
**Issue:** Spec step 7 asks for one added sentence in the "CI" section of
`apps/web/app_docs/integration-test-fixture.md`. The file is not in the diff; its CI section
(lines 79 to 85) still describes only `REQUIRE_LOCAL_STACK=1` and `REQUIRE_OTP_CODE=1`, with no
mention of the probe retry. The other two step 7 bullets (both `AGENTS.md` lines) are done.
**Solution:** Append one sentence to the CI paragraph naming both `probeFetch` helpers and the
retry budget (3 attempts of 5 s each, matching `PROBE_ATTEMPTS = 3` and `PROBE_TIMEOUT_MS = 5_000`
in both files), then run prettier on the file.

## Files to Modify

- `apps/web/app_docs/integration-test-fixture.md` (the "## CI" section only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the retry sentence to the CI section

- In `apps/web/app_docs/integration-test-fixture.md`, under `## CI`, directly after the sentence
  `Both flags are \`passThroughEnv\` of the test tasks in \`turbo.json\`.`(same paragraph), add:`The stack probes in both apps (\`probeFetch\` in \`tests/integration/local-supabase.ts\` and
  \`apps/guest-communication-agent/tests/tenant-agent/probe-fetch.ts\`) retry, 3 attempts of 5 s
  each, so a slow answer from the shared runner's stack is not read as a missing stack.`
- No em-dashes. Touch nothing else in the file.

### Step 2: Format the file

- Run `yarn prettier --write apps/web/app_docs/integration-test-fixture.md` to rewrap the paragraph.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -n "probeFetch" apps/web/app_docs/integration-test-fixture.md` - the new sentence is present in the CI section.
- Search the doc for the em-dash character (U+2014) - finds nothing (no em-dashes).
- `yarn prettier --check .` - formatting holds.
- `yarn knip` - no change expected (markdown only), confirms the tree still passes the commit hook.

## Patch Scope

**Lines of code to change:** 2 to 4 (one sentence, rewrapped)
**Risk level:** low
**Testing required:** Documentation only; prettier check and a grep for the sentence. No code,
type or test changes, so typecheck, lint and unit tests are unaffected.
