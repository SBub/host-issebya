# Bug: Web: handle auth errors without crashing, fix "JWT issued at future" right after login

## Metadata

issue_number: `21`
adw_id: `5dbe6c7d`
issue_json: `{"number":21,"title":"Web: handle auth errors without crashing, fix 'JWT issued at future' right after login","body":"Blocked by #28 (merged on develop as 823bf40). Two related problems in apps/web: (1) a bad or expired session crashes every page because every loader throws on any Supabase error and AccountMenu runs on every page; expected: detect auth errors (HTTP 401, PGRST301, PGRST302, PGRST303), sign the user out, redirect to /login?next=<current path> through safe-next, in one place; other errors still throw. (2) 'JWT issued at future' (PGRST303) on requests sent in the same second the token was issued, right after OTP login; investigate PostgREST clock skew, config.toml, newer CLI; else retry once only on PGRST303 'issued at future'; document in apps/web/app_docs/login.md."}`

## Bug Description

Two related failures in `apps/web`, both seen by hand while testing M0.3b (#19):

1. **A bad session crashes the page.** Every loader in `apps/web/src/lib/profiles.ts` (and the
   other read paths: `src/lib/host-content.ts`, `src/app/dashboard/page.tsx`,
   `src/app/chats/page.tsx`, `src/app/stay/[unitId]/page.tsx`) does
   `if (error) throw new Error(...)` on any PostgREST error. When PostgREST rejects the session's
   JWT (HTTP 401: expired, revoked, tampered, signed by an old local stack, or "JWT issued at
   future"), that throw reaches the Next.js error boundary. `AccountMenu`
   (`src/app/account-menu.tsx`) is rendered by the root layout on every page and calls `isMember`
   and `hasGuestProfile`, so a single rejected token turns every page, public ones included, into
   the error overlay. Expected: the user is signed out (session cookies cleared) and redirected to
   `/login?next=<current path>`, the `next` value going through `safeNextPath`. Any other
   database error still throws.
2. **"JWT issued at future" right after login.** Right after a successful OTP login, the first page
   load (`/dashboard`: proxy `getUser`, `AccountMenu` x2, `loadMemberTenants`, ...) sends several
   PostgREST requests in the same second the access token was issued. The same token gets 200 on
   one and 401 `PGRST303` "JWT issued at future" on others. Clocks of host, Auth and database
   agree to the second (verified again while planning: host, Kong, Auth and Postgres all report
   the same second). Not reproducible with curl, where a human-paced request is always more than
   one second after issue.

Actual: error page after login and with any broken session. Expected: login always lands on
`/dashboard`; a broken session lands on `/login?next=...`.

## Problem Statement

- There is no classification of auth failures: an auth error and a real database error are both
  turned into an uncaught exception.
- Server Components cannot write cookies (`src/lib/supabase/server.ts` swallows `setAll`), so a
  loader cannot sign the user out where it detects the error; the sign out must happen where
  cookies can be written (the proxy).
- Server Components do not know the current path, so they cannot build `next` without help.
- PostgREST rejects a freshly minted token for a short window after issue, and nothing absorbs it.

## Solution Statement

One classifier, one failure helper, one sign-out point, one retrying fetch:

1. `src/lib/auth-errors.ts` (pure, unit tested): `isAuthError({ status, error })` is true for HTTP
   401 or `error.code` in `PGRST301`, `PGRST302`, `PGRST303`; `isIssuedAtFuture(status, body)` is
   true only for status 401 with body `code === "PGRST303"` and a message containing
   `issued at future` (case-insensitive).
2. The proxy (`src/lib/supabase/proxy.ts`) does two new things:
   - forwards the current path (`pathname + search`) to the app in a request header
     (`CURRENT_PATH_HEADER` in `src/lib/routes.ts`), overwriting any value the browser sent;
   - handles one path, `SESSION_EXPIRED_PATH = "/auth/session-expired"`: after the existing
     `getUser()` call it runs `supabase.auth.signOut({ scope: "local" })` (which clears the
     `sb-*-auth-token` cookies through `setAll` on the response, and works without a valid token)
     and redirects to `/login?next=<safeNextPath(next, "/dashboard")>`, copying the cleared
     cookies onto the redirect. No page exists at that path; the proxy always answers it.
3. `src/lib/supabase/db-failure.ts` (server only): `failOnDbError(result, what): Promise<never>`.
   For an auth error it reads `CURRENT_PATH_HEADER` from `headers()` and calls
   `redirect(sessionExpiredPath(currentPath))`; otherwise it throws
   `new Error(\`${what}: ${error.message}\`)`exactly as today. Every read site that throws on a
Supabase error calls it instead (the loaders, the page queries and the server actions listed
below), so the handling lives in one helper, not per page.`headers()`is touched only on the
auth branch, so the existing unit tests with`fakeSupabase`(no request scope, no`status`)
   keep passing.
4. The server Supabase client (`src/lib/supabase/server.ts`) gets
   `global: { fetch: retryIssuedAtFuture(fetch) }` from `src/lib/supabase/retry-fetch.ts`: when a
   response is exactly `isIssuedAtFuture`, the request is sent once more, after waiting until the
   second after the token's `iat` has started (decoded, not verified, from the request's
   `Authorization: Bearer` JWT; capped at 1000 ms; no wait when `iat` is already in the past).
   Any other response, including a second `PGRST303`, is returned untouched, so a still-failing
   request then flows into rule 3 (sign out and `/login`). This is applied only if the
   investigation task (below) finds no configuration or CLI fix.

## Steps to Reproduce

Part 1 (crash):

1. `yarn supabase start`, `yarn supabase db reset`.
2. Log in as `host@test.local` in the browser (code from Mailpit `http://127.0.0.1:54534`).
3. In the browser's devtools, edit the `sb-127-auth-token` cookie: change one character of the
   `access_token` signature inside the base64 JSON (or carry the cookie over from a reset stack).
4. Open `/` or `/stay/5eed0000-0000-4000-8000-000000000021`: the Next.js error overlay shows
   "Could not load memberships: ..." thrown from `isMember` in `AccountMenu`.
   Without a browser: `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:54531/rest/v1/tenant -H "apikey: <anon>" -H "Authorization: Bearer <tampered jwt>"`
   answers 401 with a `PGRST30x` code, which `profiles.ts` turns into a throw.

Part 2 (issued at future):

1. Log in by OTP and land on `/dashboard` (several PostgREST calls in the same second as `iat`).
2. Intermittently the page errors; Kong logs (`docker logs supabase_kong_host-issebya`) show a
   401 next to 200s for the same token, PostgREST answering `PGRST303` "JWT issued at future".

## Root Cause Analysis

Part 1: the loaders treat every `error` the same way. A 401 from PostgREST means "this session is
unusable", which is a navigation decision (sign out, go to login), not an application fault.
Because `AccountMenu` runs in the root layout, the throw is on every page. The proxy does not
catch it either: `getUser()` asks the Auth server, which can accept a token that PostgREST
rejects (PostgREST checks `iat`/`exp` and the signing keys itself), and when `getUser()` fails the
proxy only redirects on protected paths, leaving the stale cookie in place.

Part 2: findings while planning, to be confirmed and written down by the investigation task:

- The local stack runs PostgREST `16.1` (`docker exec supabase_rest_host-issebya postgrest --version`)
  under Supabase CLI `2.116.0` (root `package.json` devDependency `supabase`); the CLI reports
  `v3.6.0` available.
- Supabase's knowledge base attributes intermittent `PGRST303` "JWT issued at future" to "a known
  clock skew validation bug in older PostgREST releases when evaluating newly minted JWTs", fixed
  in PostgREST 14.18 (https://supabase.com/kb/troubleshooting/postgrest-error-pgrst303-jwt-issued-at-future-dc3630).
  Our local 16.1 is newer and still shows it, so the upgrade the KB recommends is already in place
  and does not cover this case.
- The container env (`docker inspect supabase_rest_host-issebya`) sets only `PGRST_DB_*` and
  `PGRST_JWT_SECRET`/JWKS; `supabase/config.toml` has no `[api]` key for JWT clock skew, and
  PostgREST documents no skew setting.
- Most likely mechanism: PostgREST compares `iat` against a cached clock that is refreshed about
  once a second, with no tolerance on `iat`; a token whose `iat` is the current second can be
  "in the future" against a clock that has not ticked yet. This explains why it hits only
  requests in the issue second and never a human-paced curl. Not provable from outside the
  container; the plan does not depend on it, but the retry waits for the next second after `iat`
  for exactly this reason.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `apps/web/AGENTS.md` - conventions: anon key only, `@/` imports,
  `safeNextPath` for every `next`, env through `supabaseEnv()` at call time, integration tests
  skip without local Supabase and never use the service role key.
- `docs/conditional-docs.md` - index; `apps/web/app_docs/login.md` matches ("When changing login,
  the session or the proxy").
- `apps/web/app_docs/login.md` - the feature doc to extend with the auth error handling and the
  "issued at future" finding.
- `docs/design/multi-tenant.md` - D3/D4 (login, session); context only, nothing changes there.
- `apps/web/src/lib/profiles.ts` - the loaders named by the issue; every `throw` becomes
  `failOnDbError`.
- `apps/web/src/lib/host-content.ts` - same pattern in `loadMemberships`, `loadPropertyForEdit`,
  `loadUnitForEdit`, `loadKbForEdit` and the parent property read after line 170.
- `apps/web/src/app/account-menu.tsx` - runs on every page; benefits without change.
- `apps/web/src/app/dashboard/page.tsx` (lines 33, 42), `apps/web/src/app/chats/page.tsx`
  (line 41), `apps/web/src/app/stay/[unitId]/page.tsx` (line 37) - page-level read throws.
- `apps/web/src/app/dashboard/actions.ts` (21), `apps/web/src/app/dashboard/units/actions.ts`
  (133), `apps/web/src/app/dashboard/kb/actions.ts` (144), `apps/web/src/app/stay/[unitId]/actions.ts`
  (26, 35), `apps/web/src/lib/guest-messages.ts` (39) - server action throws on Supabase errors;
  `redirect()` works from server actions too, so they use the same helper.
- `apps/web/src/lib/supabase/proxy.ts`, `apps/web/src/proxy.ts` - the session refresh; gains the
  current path header and the sign-out path.
- `apps/web/src/lib/supabase/server.ts` - the server client; gains the retrying fetch.
- `apps/web/src/lib/routes.ts` - shared paths; gains `SESSION_EXPIRED_PATH`,
  `CURRENT_PATH_HEADER`, `sessionExpiredPath(next)`.
- `apps/web/src/lib/safe-next.ts` - every `next` goes through it.
- `apps/web/src/lib/db-errors.ts` - existing PostgREST error mapping (style reference; `DbError`
  type).
- `apps/web/src/testing/fake-supabase.ts` - unit test fake; results carry no `status`, which the
  classifier must treat as "not an auth error".
- `apps/web/tests/integration/local-supabase.ts`, `apps/web/tests/integration/login.integration.test.ts`
  - helpers (`localSupabase`, `loginWithOtp`, `anonClient`) and the style of integration tests.
- `apps/web/vitest.config.ts` - test env keys (anon URL and key only).
- `supabase/config.toml` - checked for a skew setting; not changed (ports 5453x stay).
- root `package.json` - `supabase` CLI devDependency `^2.116.0`.

### New Files

- `apps/web/src/lib/auth-errors.ts` - pure classifiers `isAuthError`, `isIssuedAtFuture`.
- `apps/web/src/lib/auth-errors.unit.test.ts` - classifier unit tests.
- `apps/web/src/lib/supabase/db-failure.ts` - `failOnDbError` (server only).
- `apps/web/src/lib/supabase/retry-fetch.ts` - `retryIssuedAtFuture(fetchImpl, wait?)`.
- `apps/web/src/lib/supabase/retry-fetch.unit.test.ts` - retry unit tests.
- `apps/web/tests/integration/auth-errors.integration.test.ts` - tampered token against the real
  API and the proxy.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Investigate the "issued at future" root cause and record the decision

- Confirm the running versions: `docker exec supabase_rest_host-issebya postgrest --version` and
  `yarn supabase --version`.
- Check `supabase/config.toml` and the Supabase CLI config reference for any key that sets
  PostgREST JWT clock skew or `iat` leeway (expected: none), and the PostgREST configuration docs
  for a `jwt-*` skew option (expected: none).
- Check the Supabase CLI release notes between 2.116.0 and the latest (3.6.0) for a PostgREST image
  change that mentions `iat`, clock skew or PGRST303. Only if one exists and the bump is a minor
  version inside `^2`, upgrade with `yarn add -D supabase@<version>` at the root, restart the
  local stack (`yarn supabase stop` is not needed: `yarn supabase start` reuses; restart only if
  the image changed), and still keep the retry (step 4): the retry is harmless and protects
  hosted projects on older PostgREST. Do not take a major CLI upgrade (3.x) in this bug fix; note
  it in the doc instead.
- Write the outcome (versions, what was checked, the KB link, the cached-clock explanation, the
  decision) for step 9.

### 2. Add the pure classifiers

- Create `apps/web/src/lib/auth-errors.ts`:
  - `export const AUTH_ERROR_CODES = ["PGRST301", "PGRST302", "PGRST303"] as const;` (only if
    used outside the file, else keep it unexported so knip stays clean).
  - `export function isAuthError(result: { status?: number; error: { code?: string } | null }): boolean`:
    true when `result.status === 401` or `result.error?.code` is one of the codes. False for a
    500, for a `42501`, for `error: null` with empty data (an RLS empty result), and when
    `status` is undefined and the code is not one of them.
  - `export function isIssuedAtFuture(status: number, body: unknown): boolean`: true only for
    status 401, an object body with `code === "PGRST303"` and a string `message` matching
    `/issued at future/i`.
  - Comment each with one line on why (PostgREST answers 401 with `PGRST30x` for JWT problems).
- Create `apps/web/src/lib/auth-errors.unit.test.ts` covering: status 401 with any code is an
  auth error; each of `PGRST301`, `PGRST302`, `PGRST303` without a status is an auth error; status
  500 with `XX000` is not; `42501` with status 403 is not; `{ status: 200, error: null }` (RLS empty
  result) is not; `isIssuedAtFuture` true for 401 + `PGRST303` + "JWT issued at future", false
  for 401 + `PGRST303` + "JWT expired", false for 401 + `PGRST301`, false for status 200 with the
  same body, false for a non-object body.

### 3. Add the shared route constants

- In `apps/web/src/lib/routes.ts` add:
  - `export const SESSION_EXPIRED_PATH = "/auth/session-expired";`
  - `export const CURRENT_PATH_HEADER = "x-current-path";`
  - `export function sessionExpiredPath(currentPath: string | null): string` returning
    `${SESSION_EXPIRED_PATH}?next=${encodeURIComponent(safeNextPath(currentPath, "/dashboard"))}`.
- Extend `apps/web/src/lib/routes.unit.test.ts`: `sessionExpiredPath("/stay/x?a=1")` encodes the
  path; `sessionExpiredPath(null)` and `sessionExpiredPath("//evil.com")` fall back to
  `/dashboard`.

### 4. Add the retrying fetch and wire it into the server client

- Create `apps/web/src/lib/supabase/retry-fetch.ts`:
  - `export function retryIssuedAtFuture(fetchImpl: typeof fetch, wait = defaultWait): typeof fetch`.
  - Calls `fetchImpl(input, init)`. If `response.status !== 401`, return it. Otherwise read
    `await response.clone().json().catch(() => null)`; if not `isIssuedAtFuture(401, body)` return
    the original response. Do not retry when `init?.body` is a `ReadableStream` (cannot be
    re-sent).
  - Otherwise compute the delay: decode the payload of the `Authorization: Bearer` JWT (base64url
    middle part, `JSON.parse`, no verification; any failure means delay 0), take
    `(iat + 1) * 1000 - Date.now()`, clamp to `[0, 1000]`; `await wait(delay)`; return
    `fetchImpl(input, init)` once. Never loop.
  - Comment: why it exists (PostgREST rejects a token in its issue second, see
    `app_docs/login.md`), and that it is not a general retry.
- In `apps/web/src/lib/supabase/server.ts`, pass `global: { fetch: retryIssuedAtFuture(fetch) }`
  to `createServerClient`. The proxy client and the browser client are unchanged (the proxy only
  talks to Auth; the browser client is Realtime only).
- Create `apps/web/src/lib/supabase/retry-fetch.unit.test.ts` with a scripted fake fetch and a
  recording `wait`: 200 → one call, no wait; 401 `PGRST303` "JWT issued at future" then 200 → two
  calls, returns the 200; 401 issued-at-future twice → exactly two calls, returns the second 401;
  401 `PGRST303` "JWT expired" → one call; 401 `PGRST301` → one call; a 500 → one call; the wait
  is at most 1000 and 0 when `iat` is in the past or the header is missing.

### 5. Add the failure helper

- Create `apps/web/src/lib/supabase/db-failure.ts`:
  - `export async function failOnDbError(result: { status?: number; error: DbError }, what: string): Promise<never>`
    (`DbError` from `@/lib/db-errors`).
  - If `isAuthError(result)`: `const current = (await headers()).get(CURRENT_PATH_HEADER);`
    then `redirect(sessionExpiredPath(current))`.
  - Else `throw new Error(\`${what}: ${result.error.message}\`)` (same messages as today).
  - `headers()` and `redirect` from `next/headers` / `next/navigation`; nothing else in it.

### 6. Use the helper at every Supabase read and write throw

- `apps/web/src/lib/profiles.ts`: destructure `status` too
  (`const { data, error, status } = await ...`) and replace each `throw new Error(...)` with
  `return failOnDbError({ status, error }, "Could not load tenants")` (same text as the current
  message prefix). Update the header comment: an auth error signs the user out.
- `apps/web/src/lib/host-content.ts`: same for the five read throws.
- `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/app/chats/page.tsx`,
  `apps/web/src/app/stay/[unitId]/page.tsx`: same for their Supabase throws.
- `apps/web/src/app/dashboard/actions.ts`, `apps/web/src/app/dashboard/units/actions.ts`,
  `apps/web/src/app/dashboard/kb/actions.ts`, `apps/web/src/app/stay/[unitId]/actions.ts`,
  `apps/web/src/lib/guest-messages.ts`: same for their final `throw` on a Supabase error, after
  the existing code-specific branches (`42501`, `23505`, etc.) which stay first and unchanged.
- Leave `src/lib/env.ts` and `src/lib/chat-thread.ts:153` alone (not Supabase errors).
- Run the existing unit tests (`fakeSupabase` results have no `status`): the throw messages and
  behaviour for non-auth errors are unchanged, so they must pass untouched. If a test asserts on a
  thrown message, the message is the same; do not edit tests to make them pass.

### 7. Teach the proxy the current path and the sign-out path

- In `apps/web/src/lib/supabase/proxy.ts`:
  - Before creating the first response, build
    `const requestHeaders = new Headers(request.headers); requestHeaders.set(CURRENT_PATH_HEADER, \`${pathname}${search}\`);`and use`NextResponse.next({ request: { headers: requestHeaders } })`both at the start and in`setAll` (so the header survives a cookie refresh). This overwrites any value the browser sent.
  - Keep `getUser()` directly after client creation (existing comment).
  - After `getUser()`, when `pathname === SESSION_EXPIRED_PATH`: `await supabase.auth.signOut({ scope: "local" })`
    (it clears the session cookies through `setAll` even when the token is rejected), then
    redirect to `/login?next=${encodeURIComponent(safeNextPath(request.nextUrl.searchParams.get("next"), "/dashboard"))}`
    and copy `response.cookies.getAll()` onto the redirect, as the existing login redirect does.
  - Logging out through a GET here only clears this browser's local session (`scope: "local"`),
    the same as an expired cookie; say so in a comment.
- `apps/web/src/proxy.ts` matcher already covers `/auth/session-expired`; no change.

### 8. Integration test against the local stack

- Create `apps/web/tests/integration/auth-errors.integration.test.ts`, modelled on
  `login.integration.test.ts` (`const env = await localSupabase()`, `describe.skipIf(!env)`,
  anon URL and key only):
  - Set `process.env.NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` from `env` in
    `beforeAll` when unset (so `supabaseEnv()` works in `updateSession`).
  - Log in a fresh user with `loginWithOtp`, take its session, and build a tampered access token
    (flip a character in the signature) and an "expired" one (payload `exp` set in the past,
    re-encoded without re-signing).
  - Real API: `anonClient(env)` with `global.headers.Authorization = \`Bearer ${tampered}\``,
`from("tenant").select("id")`returns an error; assert`isAuthError({ status, error })` is
    true for both tokens (this proves the classifier matches what PostgREST really sends).
  - Proxy: build the `@supabase/ssr` cookie for the tampered session
    (`sb-<first label of the API hostname>-auth-token`, value `base64-` + base64url of the session
    JSON with the tampered access token and a bogus refresh token) and call
    `updateSession(new NextRequest(\`http://localhost:3011${sessionExpiredPath("/dashboard")}\`, { headers: { cookie } }))`.
Assert a 307 whose `location`is`/login?next=%2Fdashboard`(path and query only; compare via`new URL(location).pathname`and`searchParams.get("next") === "/dashboard"`) and a
`set-cookie`that clears the auth token cookie (empty value or`Max-Age=0`).
  - Same call with `next=//evil.com` lands on `/login?next=%2Fdashboard`.
  - Proxy on `/stay/<demo unit>` with the tampered cookie forwards `x-current-path` (assert the
    `x-middleware-request-x-current-path` header on the `NextResponse.next` result equals the
    path) so `failOnDbError` can build `next`.
- This test fails before the fix (no `isAuthError`, no `/auth/session-expired` handling, no
  header) and passes after.

### 9. Document

- In `apps/web/app_docs/login.md` add a section "Auth errors and a broken session": the classifier,
  `failOnDbError`, the `/auth/session-expired` proxy path, the `x-current-path` header, and that
  other errors still throw. Add a section "JWT issued at future (PGRST303)" with the findings from
  step 1 (versions, no config key, KB link, cached clock explanation, decision on the CLI, the
  one-time retry in `src/lib/supabase/retry-fetch.ts` and when it fires). Add this spec to its
  **Specifications** list.
- In `docs/conditional-docs.md`, extend the existing `apps/web/app_docs/login.md` entry under
  `## apps/web` with a condition: "When handling a Supabase auth error (401, `PGRST301` to
  `PGRST303`), `failOnDbError`, `/auth/session-expired` or the issued-at-future retry".
- In `apps/web/AGENTS.md` add one rule: a Supabase error in a loader, page or action goes through
  `failOnDbError` (`src/lib/supabase/db-failure.ts`), never a bare `throw`.
- No em-dashes anywhere.

### 10. Browser check for the review phase (E2E is `none`)

- The reviewer reviews from the diff, the plan and test output (profile Review section). If a
  browser is used: desktop viewport 1280x800, log in as `host@test.local` and land on `/dashboard`
  with no error page; then tamper the `sb-127-auth-token` cookie and open `/` and `/dashboard`:
  both land on `/login?next=...` (`/` gives `next=%2F`, `/dashboard` gives `next=%2Fdashboard`),
  and the cookie is gone. No E2E spec is added because the project has no E2E suite; the
  integration test in step 8 covers the proxy behaviour.

### 11. Run the validation commands

- Run every command in `Validation Commands` and fix anything that fails without weakening a rule,
  type or test.

## Test Coverage

- Unit (`apps/web/src/lib/auth-errors.unit.test.ts`): 401 and each of `PGRST301`/`302`/`303` are
  auth errors, a 500, a `42501` and an RLS empty result are not; catches a classifier that turns
  real database errors into logouts or misses an auth error.
- Unit (`apps/web/src/lib/supabase/retry-fetch.unit.test.ts`): retries exactly once and only on 401
  `PGRST303` "issued at future", with a bounded wait; catches a retry loop or a retry on other
  401s.
- Unit (`apps/web/src/lib/routes.unit.test.ts`): `sessionExpiredPath` encodes and sanitizes `next`.
- Integration (`apps/web/tests/integration/auth-errors.integration.test.ts`): a tampered or
  "expired" token is classified as an auth error by the real PostgREST answer, and the proxy turns
  `/auth/session-expired?next=/dashboard` with that cookie into a redirect to
  `/login?next=%2Fdashboard` with the cookie cleared (and refuses an off-site `next`). Fails on
  the unfixed code, which has no classifier and no sign-out path.
- The "issued at future" race itself is not reproducible on demand (it depends on PostgREST's
  internal clock tick); it is covered by the retry unit tests, not by an integration test.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local stack for the integration test (idempotent, reuses a running one).
- `yarn supabase db reset` - loads the demo seed the integration tests require (local only).
- `docker exec supabase_rest_host-issebya postgrest --version` - records the PostgREST version for
  the doc (read only).
- `yarn turbo run typecheck --filter=./apps/web` - types of the new helpers and changed loaders.
- `yarn turbo run lint --filter=./apps/web` - `@/` imports and security rules.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused exports from the new files.
- `yarn turbo run test --filter=./apps/web` - unit tests plus the new and existing integration
  tests against local Supabase (before the fix the new tests fail; after, all pass).
- `yarn turbo run build --filter=./apps/web` - `next build` still passes without env.

## Notes

- No new dependency. A Supabase CLI bump is only taken under the conditions in step 1 (minor
  version within `^2`, with a changelog entry for the fix); a 3.x upgrade is out of scope and is
  noted in the doc.
- Never the service role key: the integration test uses the anon key and an OTP session only.
- `supabase/config.toml` and its ports are not changed; no migration is needed.
- The proxy's existing behaviour for a failed `getUser()` on a protected path (redirect to
  `/login?next=...`) stays; it does not clear the cookie, but every app-side auth error now does
  via `/auth/session-expired`.
- Commit scope: `web` changes are a single workspace; per the profile, commits use the workspace
  name as scope (`fix(web): ...`), and `docs/conditional-docs.md` with them is fine in the same
  commit series.
- Source for the PostgREST finding: https://supabase.com/kb/troubleshooting/postgrest-error-pgrst303-jwt-issued-at-future-dc3630
