# Patch: Add the apps/web login feature doc and its conditional-docs entries

## Metadata

adw_id: `69444818`
review_change_request: `Issue #2: Spec step 14 and the issue require apps/web/app_docs/login.md, a new "## apps/web" section in docs/conditional-docs.md (apps/web/AGENTS.md plus login.md with its when-to-read conditions), and a pointer from the "## supabase" section. None of these are in the diff: apps/web/app_docs/ does not exist, and docs/conditional-docs.md is unchanged. Resolution: Create apps/web/app_docs/login.md as step 14 describes: overview, pages, OTP flow, the migration and its four functions, why the public read is a function, the email template caveat, and the tests and how to run them. Add the "## apps/web" section and the supabase pointer to docs/conditional-docs.md, with no em-dashes, then run yarn prettier --write .. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-8-adw-69444818-sdlc_planner-web-app-email-otp-login.md`
**Issue:** Step 14 of the spec requires the feature doc `apps/web/app_docs/login.md` and its index
entries in `docs/conditional-docs.md`. Neither exists: `apps/web/app_docs/` is missing and
`docs/conditional-docs.md` has no `## apps/web` section and no pointer from `## supabase`.
**Solution:** Write `apps/web/app_docs/login.md` from the code already on this branch, add a
`## apps/web` section and a `## supabase` pointer to `docs/conditional-docs.md`, then format. Docs
only: no code, migration or test changes.

## Files to Modify

- `apps/web/app_docs/login.md` (new)
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Read the sources the doc describes

- `apps/web/AGENTS.md`, `apps/web/README.md`, `apps/web/src/app/login/{page.tsx,login-form.tsx,actions.ts}`,
  `apps/web/src/app/dashboard/{page.tsx,actions.ts}`, `apps/web/src/app/stay/[unitId]/{page.tsx,actions.ts}`,
  `apps/web/src/proxy.ts`, `apps/web/src/lib/supabase/{proxy.ts,server.ts}`, `apps/web/src/lib/safe-next.ts`.
- `supabase/migrations/20261213161036_web_login_functions.sql` (header comment explains every
  function), `supabase/templates/magic_link.html`, `supabase/templates/confirmation.html`, the
  `[auth.email.template.*]` blocks in `supabase/config.toml`.
- Tests: `apps/web/src/lib/safe-next.unit.test.ts`,
  `apps/web/tests/integration/{login.integration.test.ts,local-supabase.ts}`,
  `supabase/tests/{ensure_guest,ensure_conversation,get_public_unit}.test.sql`.
- Describe only what the code does; do not change any of these files.

### Step 2: Create `apps/web/app_docs/login.md`

Sections, plain prose and short lists, no em-dashes (use `:`, `,` or `-`):

- **Overview**: M0.3 web app (Next.js App Router), email OTP login for hosts and guests, anon key
  plus the user's session only, never the service role key; design refs D2, D3, D4 in
  `docs/design/multi-tenant.md`.
- **Pages**: `/login` (email, then 6-digit code; `?next=` sanitised by `safeNextPath`),
  `/dashboard` (host view, tenant data read under RLS), `/stay/[unitId]` (public unit page via
  `get_public_unit`; "Chat with us" calls `ensure_guest` then `ensure_conversation`), and the
  proxy (`src/proxy.ts`, `src/lib/supabase/proxy.ts`) that refreshes the session and guards
  protected routes.
- **OTP flow**: `signInWithOtp` sends the code, `verifyOtp` (type `email`) sets the session cookie,
  redirect to the sanitised `next`; server actions only, nothing writes from the browser.
- **Migration and its four functions** (`20261213161036_web_login_functions.sql`):
  `public.get_public_unit(unit_id)` (anon and authenticated, ids and names only, one unit by id,
  no published flag until M1), `private.unit_location(unit_id)` (tenant and property of a unit
  without RLS, for `ensure_conversation` only, not exposed through PostgREST),
  `public.ensure_guest(name)` and `public.ensure_conversation(property_unit_id)` (authenticated,
  security invoker, idempotent on the D2 UNIQUEs `guest (user_id)` and
  `conversation (guest_id, property_id)`; the browser sends only the unit id, `tenant_id` and
  `property_id` come from the database).
- **Why the public read is a function**: RLS limits rows, not columns; guests and members share the
  `authenticated` role, so a select policy on `property_unit` (or a `security_invoker` view over
  it) would expose `ical_export_token`, prices, embeddings and hashes; a `security definer` view
  is ruled out by D4; keyed by id it cannot list every tenant's units.
- **Email template caveat**: `supabase/templates/magic_link.html` and `confirmation.html` carry
  `{{ .Token }}` (no link), wired in `supabase/config.toml`. A running local stack loads templates
  only on a fresh start (`yarn supabase start` reuses a running one), CI starts fresh; the
  integration test copes with the old template. A hosted project would need the same templates
  configured there (not done: this repo is never linked).
- **Tests and how to run them**: unit `safe-next.unit.test.ts`; integration
  `login.integration.test.ts` (OTP login end to end, host tenant isolation, guest flow; reads codes
  from Mailpit at `http://127.0.0.1:54534`; skips with a message when local Supabase is down or
  `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` are unset, values from
  `yarn supabase status`); pgTAP `ensure_guest`, `ensure_conversation`, `get_public_unit`.
  Commands: `yarn turbo run test --filter=./apps/web`; `yarn supabase start`,
  `yarn supabase db reset`, `yarn supabase test db`.

### Step 3: Update `docs/conditional-docs.md`

- In `## supabase`, append after the `guest-conversation-agent-rls.md` entry:
  ```
  - `apps/web/app_docs/login.md` - when calling or changing `get_public_unit`, `ensure_guest`,
    `ensure_conversation` or `private.unit_location` (migration `20261213161036_web_login_functions.sql`).
  ```
- Add a new section between `## supabase` and `## apps/guest-communication-agent`:
  ```
  ## apps/web

  - `apps/web/AGENTS.md` - always, for any change under that app
  - `apps/web/app_docs/login.md`
    - Conditions:
      - When changing login, the session or the proxy (`src/proxy.ts`, `src/lib/supabase/`)
      - When calling `ensure_guest`, `ensure_conversation` or `get_public_unit`
      - When adding a public read path for unit or property data
  ```
- No em-dashes; leave every other entry untouched.

### Step 4: Format

- `yarn prettier --write .` then confirm `git diff --stat` shows only the two files above (plus the
  already-modified files of this branch).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `LC_ALL=C grep -rn $'\xe2\x80\x94' apps/web/app_docs/login.md docs/conditional-docs.md` - must print nothing (no em-dashes).
- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run typecheck --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/web`
- `yarn turbo run test --filter=./apps/web`
- `yarn turbo run build --filter=./apps/web`

## Patch Scope

**Lines of code to change:** ~110 (about 95 in the new doc, about 15 in the index)
**Risk level:** low
**Testing required:** Docs only: formatting, no em-dashes, and the standard apps/web checks to
confirm nothing regressed.
