# Patch: Document auth error handling and the JWT issued-at-future finding (spec step 9)

## Metadata

adw_id: `5dbe6c7d`
review_change_request: `Issue #1: Spec step 9 (Document) was not done, and the step 1 investigation outcome it depends on is not recorded anywhere. apps/web/app_docs/login.md, docs/conditional-docs.md and apps/web/AGENTS.md are untouched; code comments in auth-errors.ts and retry-fetch.ts point to an app_docs/login.md explanation that does not exist. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-21-adw-5dbe6c7d-sdlc_planner-handle-auth-errors-jwt-skew.md`
**Issue:** Step 9 of the spec (Document) was skipped. `git diff --stat origin/develop` touches only code, tests and the spec. `apps/web/app_docs/login.md` has no "Auth errors and a broken session" or "JWT issued at future (PGRST303)" section and does not list this spec; `docs/conditional-docs.md` has no condition for auth errors; `apps/web/AGENTS.md` has no `failOnDbError` rule. The step 1 findings (versions, config, KB link, CLI decision) are recorded nowhere, and the comments in `apps/web/src/lib/auth-errors.ts:17` and `apps/web/src/lib/supabase/retry-fetch.ts:42` reference a missing explanation.
**Solution:** Docs only, no code change. Add the two sections and the spec entry to `apps/web/app_docs/login.md`, one condition to the login.md entry in `docs/conditional-docs.md`, and one rule to `apps/web/AGENTS.md`. Content is taken from the code already on this branch and the review's stated step 1 findings. No em-dashes (use a plain hyphen, comma or colon).

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/login.md`
- `docs/conditional-docs.md`
- `apps/web/AGENTS.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add this spec to login.md's Specifications list

- In `apps/web/app_docs/login.md`, append after the line
  `- specs/issue-24-adw-20e1288c-sdlc_planner-guest-message-insert-recheck-chat-rules.md` (line 7):
  `- specs/issue-21-adw-5dbe6c7d-sdlc_planner-handle-auth-errors-jwt-skew.md`

### Step 2: Add section "Auth errors and a broken session" to login.md

- Insert a new `## Auth errors and a broken session` section immediately before `## Tests and how to run them`.
- Cover, in short bullets, matching the code on this branch:
  - The classifier `isAuthError` in `src/lib/auth-errors.ts`: true for HTTP 401 or a PostgREST code `PGRST301`, `PGRST302` or `PGRST303` (a rejected JWT: expired, bad signature, issued at future). Such an error means the session is unusable, not an application fault.
  - `failOnDbError(result, what)` in `src/lib/supabase/db-failure.ts` is the single way a loader, page or server action fails on a Supabase error. On an auth error it reads the current path from the `x-current-path` request header and redirects to `sessionExpiredPath(current)` (`src/lib/routes.ts`), which is `/auth/session-expired?next=<path>` with `next` passed through `safeNextPath` (fallback `/dashboard`).
  - Every other error still throws `Error("<what>: <message>")`, as before, so real faults reach the error boundary and logs.
  - `/auth/session-expired` (`SESSION_EXPIRED_PATH`) has no page: the proxy (`src/lib/supabase/proxy.ts`) answers it, signs the session out (clears the auth cookies) and redirects to `/login?next=...`.
  - The `x-current-path` header (`CURRENT_PATH_HEADER`) is set by the proxy on every request from `pathname + search`, overwriting any value the browser sent, because Server Components cannot read the path themselves.
  - Unchanged: a failed `getUser()` on a protected path in the proxy still redirects to `/login?next=...` without clearing the cookie.
  - Tests: `src/lib/auth-errors.unit.test.ts`, `src/lib/routes.unit.test.ts`, `tests/integration/auth-errors.integration.test.ts`.

### Step 3: Add section "JWT issued at future (PGRST303)" to login.md

- Insert `## JWT issued at future (PGRST303)` directly after the section from Step 2 (still before `## Tests and how to run them`).
- Record the step 1 findings as plain facts:
  - Local stack: PostgREST 16.1 (from `docker exec supabase_rest_host-issebya postgrest --version`), Supabase CLI 2.116.0; CLI 3.6.0 is available.
  - No JWT clock skew key exists in `supabase/config.toml` or in the PostgREST configuration, so the tolerance cannot be configured locally.
  - Source: https://supabase.com/kb/troubleshooting/postgrest-error-pgrst303-jwt-issued-at-future-dc3630 . The KB claims the fix landed in PostgREST 14.18; the error is still seen on 16.1.
  - Explanation: PostgREST compares a token's `iat` against a cached clock that only advances once per second, so a token minted (for example by a session refresh) and used within the same second can look issued in the future and is rejected with 401 `PGRST303` "JWT issued at future". The same request a moment later succeeds.
  - Decision: the 3.x CLI upgrade is not taken (a major upgrade, out of scope for this issue); no CLI bump at all, and `supabase/config.toml` is not changed.
  - Mitigation: `retryIssuedAtFuture` in `src/lib/supabase/retry-fetch.ts`, wired as the `global.fetch` of the server client (`src/lib/supabase/server.ts`). It retries a request once, and only when the response is 401 with code `PGRST303` and a message matching "issued at future" (`isIssuedAtFuture` in `src/lib/auth-errors.ts`). It waits until the second after the token's `iat` (decoded from the Bearer token without verification), capped at 1000 ms, then sends the same request again. Any other response, a streamed body, or a second `PGRST303` is returned untouched; a second failure then goes through `failOnDbError` as an auth error.
  - Test: `src/lib/supabase/retry-fetch.unit.test.ts`.

### Step 4: Extend the login.md entry in conditional-docs.md

- In `docs/conditional-docs.md`, under `## apps/web`, in the `apps/web/app_docs/login.md` entry, append after its last condition (`- When using or changing the demo seed (\`supabase/seed.sql\`)`), at the same indent:
` - When handling a Supabase auth error (401, \`PGRST301\` to \`PGRST303\`), \`failOnDbError\`, \`/auth/session-expired\` or the issued-at-future retry`

### Step 5: Add the failOnDbError rule to apps/web/AGENTS.md

- In `apps/web/AGENTS.md`, add one bullet after the `isUuid` rule:
  `- A Supabase error in a loader, page or server action goes through \`failOnDbError\` (\`src/lib/supabase/db-failure.ts\`), never a bare \`throw\`, so an auth error signs the user out instead of crashing the page.`
- Then run `yarn prettier --write apps/web/app_docs/login.md docs/conditional-docs.md apps/web/AGENTS.md` and confirm no em-dash: `grep -n $'\xe2\x80\x94' apps/web/app_docs/login.md docs/conditional-docs.md apps/web/AGENTS.md specs/patch/patch-adw-5dbe6c7d-complete-step-9-docs.md` prints nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -nE "failOnDbError|session-expired|PGRST303|x-current-path|issue-21-adw-5dbe6c7d" apps/web/app_docs/login.md docs/conditional-docs.md apps/web/AGENTS.md` - every file matches.
- `yarn prettier --check .` - formatting of the edited Markdown.
- `yarn turbo run lint --filter=./apps/web` and `yarn turbo run typecheck --filter=./apps/web` - unchanged code still passes.
- `yarn knip` - no dead code introduced.
- `yarn turbo run test --filter=./apps/web` and `yarn turbo run build --filter=./apps/web` - no regressions (docs only).

## Patch Scope

**Lines of code to change:** about 45 lines of Markdown across 3 files, no code
**Risk level:** low
**Testing required:** prettier check and the standard apps/web checks; content verified by grep against the code on this branch
