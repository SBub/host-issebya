# Feature: M0.3 web app with tenant and guest login (email OTP)

## Metadata

issue_number: `8`
adw_id: `69444818`
issue_json: `{"number":8,"title":"M0.3 Web app with tenant and guest login (email OTP)","body":"Blocked by #11. Milestone M0 part 3 of 3: tenant and guest login. New Next.js (App Router) workspace apps/web (bare UI, anon key and user session only via @supabase/ssr, never the service role key) with /login (email then 6-digit code, ?next= redirect), /dashboard (host: tenants through RLS, create_tenant form when none), /stay/[unitId] (public unit and property name; Chat with us: login redirect or ensure guest and conversation then an empty disabled thread), middleware refreshing the session. New migration: ensure_guest(name) with ON CONFLICT (user_id) DO NOTHING, ensure_conversation(property_unit_id) reading tenant_id and property_id from the database with ON CONFLICT (guest_id, property_id) DO NOTHING, public unit read path exposing only names and ids. Tests: pgTAP for both functions, anon refusal and the public read; Vitest integration test against local Supabase reading the OTP from the local mail catcher, skipped without Docker; unit tests for the next redirect (no open redirect). Profile row for apps/web, apps/web/app_docs/login.md indexed in docs/conditional-docs.md, apps/web/.env.example with names only."}`

## Feature Description

The first browser app of host-issebya: a new Next.js (App Router) workspace `apps/web`. Hosts and
guests both log in with their email and a 6-digit code (Supabase Auth email OTP). A host lands on
`/dashboard`, sees the tenants they belong to (RLS decides, the code does not filter) and creates
their first tenant through `create_tenant(name)` when they have none. A guest opens a public unit
page `/stay/<unitId>`, sees the unit and property name without logging in, and on "Chat with us"
is sent to log in first (design section 3: no anonymous chat); once logged in the click creates
their single guest profile and their single conversation with that property and shows an empty,
disabled thread ("chat arrives in M1").

Database side, a new migration adds two idempotent RPCs (`ensure_guest`, `ensure_conversation`)
that lean on the UNIQUEs from M0.2 so a double click or two tabs never create a second row, plus
a public read function for a unit page that exposes only ids and names. The app uses only the anon
key and the user's session; the service role key never enters `apps/web`.

## User Story

As a host or a guest of a host
I want to log in with my email and a 6-digit code and land on the right page
So that hosts reach their tenant dashboard and guests can open a chat thread with a property, with
the database (not the browser) deciding which tenant, property and rows they can touch.

## Problem Statement

M0.1 and M0.2 built the tenant, guest, conversation and message tables with RLS, but nothing can
log a person in, and nothing creates a guest profile or a conversation in a way that is safe under
double submits. A guest also cannot read `property_unit` at all (RLS lets only members and the
agent read it), so there is no public unit page, and a conversation insert today would have to
trust a `tenant_id` and `property_id` sent by the browser. M0 is not done until a host and a guest
can each log in.

## Solution Statement

- **Database (one new migration, applied ones untouched):**
  - `public.get_public_unit(unit_id uuid)` returns `(id, name, property_id, property_name)` of one
    unit, `security definer`, `stable`, `set search_path = ''`, executable by `anon` and
    `authenticated`. Chosen over a policy or a view on purpose: RLS limits rows, not columns, and
    guests and members share the role `authenticated`, so a select policy (or a
    `security_invoker` view, which needs that policy underneath) would expose `ical_export_token`,
    embeddings, prices and hashes to every logged-in guest; a `security definer` view is forbidden
    by D4 ("views are security_invoker"). A function keyed by id also returns one unit, never a
    listing of every tenant's units. There is no `published` column yet, so every unit is readable
    by id; M1 adds the flag and the function filters on it.
  - `private.unit_location(unit_id uuid)` returns `(tenant_id, property_id)`, `security definer`,
    `set search_path = ''`, execute granted to `authenticated` only. The `private` schema is not
    exposed through PostgREST, so only other SQL functions can call it.
  - `public.ensure_guest(name text default null) returns public.guest`, `security invoker`
    (RLS `guest_insert_own` and `guest_select_own` already allow it): refuses a null
    `auth.uid()` (`42501`, which also refuses agent tokens), then
    `insert ... (user_id, name) values ((select auth.uid()), name) on conflict (user_id) do nothing`,
    then selects and returns the caller's row. An existing name is never overwritten.
  - `public.ensure_conversation(property_unit_id uuid) returns public.conversation`,
    `security invoker`: refuses a null `auth.uid()`; reads the caller's guest id from
    `private.current_guest_ids()` (raise `P0002` "call ensure_guest first" when none); reads
    `tenant_id` and `property_id` from `private.unit_location` (raise `P0002` "unit not found");
    `insert ... on conflict (guest_id, property_id) do nothing` (the insert passes the existing
    `conversation_insert_guest` policy), then selects the row by `(guest_id, property_id)` through
    `conversation_select_guest`. The browser sends only the unit id.
  - All three public functions: `revoke all ... from public, anon`, then grant execute to
    `authenticated` (plus `anon` for `get_public_unit` only).
  - Email template with the 6-digit code (`{{ .Token }}`): the local default template only carries
    a link (verified against the running Mailpit), so OTP login is impossible without it.
- **App `apps/web`:** Next.js 16 App Router, React 19, `@supabase/ssr` + `@supabase/supabase-js`,
  server actions for every Supabase write, `src/proxy.ts` (Next 16's name for middleware) that
  refreshes the session and redirects `/dashboard` to `/login?next=/dashboard` without one. A pure
  `safeNextPath` helper is the only way `?next=` reaches a redirect.
- **Tests:** pgTAP for the functions and the public read, Vitest unit tests for `safeNextPath`, and
  a Vitest integration test that logs in through OTP against the local stack and skips with a clear
  message when it is not running.

## Relevant Files

Use these files to implement the feature:

- `README.md` - repository layout; gains the `apps/web` line.
- `AGENTS.md` - repo rules (yarn only, four-file doc convention, ports section gains `apps/web`).
- `.adw/project.md` - Workspaces table gains the `apps/web` row; Install copies
  `apps/web/.env.development`; Ports and Review mention `apps/web`. Never rename or reorder its
  nine headings.
- `docs/conditional-docs.md` - gains an `apps/web` section with `apps/web/AGENTS.md` and
  `apps/web/app_docs/login.md`, and a pointer from the `supabase` section.
- `docs/design/multi-tenant.md` - section 3 (guests log in before chatting), D2 UNIQUE table
  (`guest.user_id`, `conversation (guest_id, property_id)`), D4 (public read: public columns only,
  views `security_invoker`), section 7 testing plan, section 9 M0.
- `supabase/app_docs/tenant-core-schema.md` - `create_tenant` and the test helpers this work reuses.
- `supabase/app_docs/guest-conversation-agent-rls.md` - guest policies, `private.current_guest_ids()`,
  idempotency UNIQUEs.
- `supabase/migrations/20261210140110_create_tenant_function.sql` - the `security definer` RPC
  pattern (`search_path = ''`, `auth.uid()` null check with `42501`, revoke from `public, anon`).
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - `guest_user_id_key`,
  `conversation_guest_id_property_id_key`, composite foreign keys.
- `supabase/migrations/20261210205602_guest_conversation_rls.sql` - `guest_insert_own`,
  `guest_select_own`, `conversation_insert_guest`, `conversation_select_guest`,
  `private.current_guest_ids()`.
- `supabase/migrations/20261213154207_close_guest_side_holes.sql` - latest applied migration; the new
  one must sort after it.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants()`, `tests.authenticate_as*`,
  `tests.create_user`; the fixed UUIDs the new tests use.
- `supabase/tests/create_tenant.test.sql`, `supabase/tests/conversation.test.sql` - style models for
  the new pgTAP files.
- `supabase/tests/rls_enabled.test.sql` - catalog checks that must keep passing (no policy for
  anon; the new migration adds no policy).
- `supabase/config.toml` - `[inbucket]` (Mailpit on 54534), `[auth.email]` `otp_length = 6`; gains
  the email templates. Never change a port.
- `supabase/seed.sql` - stays empty; tests seed their own rows.
- `apps/guest-communication-agent/package.json`, `tsconfig.json`, `eslint.config.mjs`,
  `vitest.config.ts`, `next.config.ts`, `AGENTS.md` - conventions to copy for a Next app here
  (versions, eslint base config, `@/*` alias).
- `eslint.config.base.mjs` - `securityAndFormatConfig` every Next app spreads.
- `knip.json` - gains an `apps/web` workspace entry.
- `turbo.json` - `build` env for `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- `lefthook.yml`, `.github/workflows/ci.yml` - checks the tree must pass (CI `check` job has no
  Supabase, so the integration test must skip there; `db` job runs pgTAP).
- `scripts/dev-webhook-gateway.ts` - holds port 3010 (`GATEWAY_PORT`); the reason `apps/web`
  defaults to 3011, see Notes.

### New Files

- `supabase/migrations/<timestamp>_web_login_functions.sql` - created with
  `yarn supabase migration new web_login_functions`; the four functions above.
- `supabase/templates/magic_link.html`, `supabase/templates/confirmation.html` - emails carrying
  `{{ .Token }}`.
- `supabase/tests/ensure_guest.test.sql` - `ensure_guest` tests.
- `supabase/tests/ensure_conversation.test.sql` - `ensure_conversation` tests.
- `supabase/tests/get_public_unit.test.sql` - public unit read tests.
- `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/next.config.ts`,
  `apps/web/eslint.config.mjs`, `apps/web/vitest.config.ts`, `apps/web/.gitignore`,
  `apps/web/.env.example`.
- `apps/web/src/app/layout.tsx`, `apps/web/src/app/page.tsx` (health URL `/`).
- `apps/web/src/app/login/page.tsx`, `apps/web/src/app/login/login-form.tsx`,
  `apps/web/src/app/login/actions.ts`.
- `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/app/dashboard/actions.ts`.
- `apps/web/src/app/stay/[unitId]/page.tsx`, `apps/web/src/app/stay/[unitId]/actions.ts`.
- `apps/web/src/proxy.ts`.
- `apps/web/src/lib/env.ts`, `apps/web/src/lib/supabase/server.ts`,
  `apps/web/src/lib/supabase/proxy.ts`, `apps/web/src/lib/safe-next.ts`,
  `apps/web/src/lib/uuid.ts`.
- `apps/web/src/lib/safe-next.unit.test.ts`.
- `apps/web/tests/integration/local-supabase.ts` (availability probe, OTP login via Mailpit).
- `apps/web/tests/integration/login.integration.test.ts`.
- `apps/web/README.md`, `apps/web/AGENTS.md`, `apps/web/CLAUDE.md` (`@AGENTS.md` only).
- `apps/web/app_docs/login.md`.

## Implementation Plan

### Phase 1: Foundation

Database first, because the app calls these functions: the migration with `get_public_unit`,
`private.unit_location`, `ensure_guest` and `ensure_conversation`, the email templates in
`config.toml`, and the three pgTAP files. Run `yarn supabase db reset` and `yarn supabase test db`
until green before touching the app.

### Phase 2: Core Implementation

Scaffold `apps/web` in the shape of `guest-communication-agent` (same Next, React, TypeScript,
ESLint, Vitest versions), then: env reader, Supabase server client, `safeNextPath` with its unit
tests, the proxy, then the three pages and their server actions.

### Phase 3: Integration

Wire the workspace into knip, turbo and the ADW profile; write the integration test against the
local stack; write the four docs files and index them; run every validation command.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration

- `yarn supabase migration new web_login_functions` (never edit an applied migration). Header
  comment in the style of the existing ones: M0.3, design section 3, D2, D3, D4, and why the public
  read is a function, not a policy or view (rows vs columns, shared `authenticated` role).
- `public.get_public_unit(unit_id uuid) returns table (id uuid, name text, property_id uuid, property_name text)`:
  `language sql stable security definer set search_path = ''`, body
  `select pu.id, pu.name, p.id, p.name from public.property_unit pu join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id where pu.id = get_public_unit.unit_id`.
  Comment: no `published` column yet; M1 adds it and this function filters on it.
  `revoke all on function public.get_public_unit(uuid) from public;`
  `grant execute on function public.get_public_unit(uuid) to anon, authenticated;`
- `private.unit_location(unit_id uuid) returns table (tenant_id uuid, property_id uuid)`:
  `language sql stable security definer set search_path = ''`; `revoke all ... from public;`
  `grant execute ... to authenticated;` (schema usage on `private` is already granted to
  `authenticated`).
- `public.ensure_guest(name text default null) returns public.guest`: `language plpgsql`,
  `security invoker`, `set search_path = ''`. `v_user := (select auth.uid())`; null raises
  `'ensure_guest requires a logged-in user' using errcode = '42501'`. Then
  `insert into public.guest (user_id, name) values (v_user, ensure_guest.name) on conflict (user_id) do nothing;`
  then `select * into v_row from public.guest where user_id = v_user; return v_row;`.
  `revoke all on function public.ensure_guest(text) from public, anon;`
  `grant execute on function public.ensure_guest(text) to authenticated;`
- `public.ensure_conversation(property_unit_id uuid) returns public.conversation`: `language plpgsql`,
  `security invoker`, `set search_path = ''`. Null `auth.uid()` raises `42501`. `v_guest` from
  `(select id from private.current_guest_ids() limit 1)`; null raises
  `'no guest profile, call ensure_guest first' using errcode = 'P0002'`. `select tenant_id, property_id into v_tenant, v_property from private.unit_location(ensure_conversation.property_unit_id)`;
  not found raises `'unit not found' using errcode = 'P0002'`. Then
  `insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id) values (v_tenant, v_guest, v_property, ensure_conversation.property_unit_id) on conflict (guest_id, property_id) do nothing;`
  then select the row by `guest_id = v_guest and property_id = v_property` and return it.
  Comment: the first unit asked about stays on the thread; a later unit of the same property
  returns the same conversation unchanged. Same revoke/grant as `ensure_guest`.
- Do not add any policy, view or table: `rls_enabled.test.sql` stays green unchanged.

### 2. Email templates with the 6-digit code

- `supabase/templates/magic_link.html` and `supabase/templates/confirmation.html`: one short
  paragraph each, "Your sign-in code is {{ .Token }}. It expires in one hour.", no link.
- `supabase/config.toml`: add `[auth.email.template.magic_link]` and
  `[auth.email.template.confirmation]` with `subject = "Your sign-in code"` and
  `content_path = "./supabase/templates/<file>.html"`. Touch nothing else in the file (no port,
  no rate limit).
- A running local stack only loads templates on a fresh start, and a run may only use
  `yarn supabase start` (which reuses the running instance). Never stop it. CI starts fresh and
  picks the templates up; the integration test handles the old template (step 12).

### 3. pgTAP: `supabase/tests/ensure_guest.test.sql`

`begin; select plan(n); select tests.seed_two_tenants();` then:

- as the stranger (`...0000000000c1`, no guest row): `ensure_guest('Stranger')` twice; as postgres,
  `count(*) from guest where user_id = stranger` is 1; both calls return the same id.
- as guest X (existing row named 'Guest X'): `ensure_guest('Other name')` returns X's existing id
  (`00000000-0000-0000-0003-0000000000d1`) and the name stays 'Guest X'.
- `ensure_guest()` with no argument works (name null) for a fresh `tests.create_user` user.
- as anon: `throws_ok('select public.ensure_guest(null)', '42501', ...)`; and
  `ok(not has_function_privilege('anon', 'public.ensure_guest(text)', 'execute'))`.
- as an agent token (`tests.authenticate_as_agent(A)`): throws `42501` (no `sub`).
- `col_is_unique('public', 'guest', array['user_id'])`.
  `select * from finish(); rollback;`

### 4. pgTAP: `supabase/tests/ensure_conversation.test.sql`

Seed; as postgres add a second unit `...0002-0000000000aa` of property A (tenant A) and a guest row
for the stranger `...0000000000c1`. Then:

- as the stranger: `ensure_conversation(unit A)` twice returns the same id; as postgres exactly one
  conversation for `(stranger guest, property A)`.
- as the stranger: `ensure_conversation(second unit of property A)` returns that same id; still one
  row; its `property_unit_id` is still unit A.
- returned row has `tenant_id = A` and `property_id = property A`, status `open`.
- owner B (`...0000000000b1`, member of tenant B only): `ensure_guest(null)` then
  `ensure_conversation(unit A)`; as postgres its `tenant_id` is tenant A, not B.
- a random uuid that is no unit: `throws_ok(..., 'P0002', 'unit not found', ...)` and no row added.
- a logged-in user with no guest row (owner A2/staff A `...0000000000a2`): throws `P0002`.
- as guest X: the result for unit A is the existing seeded conversation `...0004-00000000000a`
  (proves find, not create).
- as guest X, `select id from conversation` (RLS) shows only X's conversations, never the
  stranger's new one.
- as anon: throws `42501`; `has_function_privilege('anon', 'public.ensure_conversation(uuid)', 'execute')`
  is false.
- `has_function_privilege('anon', 'private.unit_location(uuid)', 'execute')` is false.
- `col_is_unique('public', 'conversation', array['guest_id', 'property_id'])`.

### 5. pgTAP: `supabase/tests/get_public_unit.test.sql`

Seed; then:

- as anon: `results_eq('select * from public.get_public_unit(unit A)', $$values (unit A id, 'Unit A', property A id, 'Property A')$$)`.
  `results_eq` on `select *` fails if any column is added.
- the function's declared output is exactly `id, name, property_id, property_name`: compare
  `proargnames` / `proargmodes` from `pg_catalog.pg_proc` (only the `in` argument `unit_id` and the
  four `t` columns), so `ical_export_token`, prices, embeddings, hashes, `tenant_id` and `address`
  can never appear.
- as anon: an unknown uuid returns no row (`is_empty`).
- as anon, after calling it: `property`, `property_unit`, `tenant` still read 0 rows (no other
  table is opened).
- as guest X (authenticated, not a member): same single row; `property_unit` direct select still
  0 rows.
- `prosecdef` is true and `proconfig` contains `search_path=""`.

### 6. Run the database tests

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix until green.

### 7. Scaffold `apps/web`

- `apps/web/package.json`: `"name": "web"`, `private`, `"type": "module"`, scripts
  `dev: "next dev --port ${PORT:-3011}"`, `build: "next build"`, `start: "next start --port ${PORT:-3011}"`,
  `typecheck: "tsc --noEmit"`, `test: "vitest run"`, `lint: "eslint ."`, `lint:fix: "eslint . --fix"`.
- Dependencies through the profile's command only:
  `yarn workspace web add next@^16.2.1 react@^19.2.3 react-dom@^19.2.3 @supabase/ssr @supabase/supabase-js`
  and `yarn workspace web add -D typescript@^5.9.3 @types/node @types/react @types/react-dom eslint@^9 eslint-config-next@^16.2.1 eslint-config-prettier eslint-plugin-no-secrets eslint-plugin-security vitest@^4.1.10`
  (match the versions `guest-communication-agent` uses).
- `tsconfig.json` copied from `guest-communication-agent` (`@/*` -> `./src/*`, Next plugin).
- `next.config.ts`: only `turbopack.root` set to the repo root, as in the agent app.
- `eslint.config.mjs`: `eslint-config-next` + `securityAndFormatConfig` from
  `../../eslint.config.base.mjs`.
- `.gitignore` mirroring the agent app's (`.next`, `.env.development`, `.env.production`).
- `.env.example`: comments plus `NEXT_PUBLIC_SUPABASE_URL=` and `NEXT_PUBLIC_SUPABASE_ANON_KEY=`
  with no values; the comment says the local values come from `yarn supabase status`
  (API URL, publishable/anon key) and that no service role key belongs in this app.
- `src/app/layout.tsx` (bare html/body), `src/app/page.tsx` (one line and links to `/login` and
  `/dashboard`; the profile's health URL `/`).
- `yarn install` so the lockfile updates.

### 8. Shared helpers

- `src/lib/env.ts`: `supabaseEnv()` reads the two `NEXT_PUBLIC_` variables at call time and throws
  a clear error naming the missing variable. Never called at module top level, so `next build`
  in CI without env does not throw.
- `src/lib/supabase/server.ts`: `createClient()` with `createServerClient` from `@supabase/ssr`,
  `cookies()` from `next/headers` (`getAll`/`setAll`, `setAll` wrapped in try/catch for Server
  Components).
- `src/lib/supabase/proxy.ts`: `updateSession(request)` per the `@supabase/ssr` Next guide:
  builds a response, a server client bound to request/response cookies, calls
  `supabase.auth.getUser()` (validates with the auth server), and if there is no user and the path
  starts with `/dashboard`, redirects to `/login?next=<path+search>`. Returns the response with
  refreshed cookies.
- `src/lib/safe-next.ts`: `safeNextPath(raw: string | null | undefined, fallback: string): string`.
  Accept only strings that start with exactly one `/`, contain no backslash, no ASCII control
  character or whitespace, and do not start with `//` or `/\`; then resolve with
  `new URL(raw, "http://safe-next.invalid")` and require the origin to be unchanged; return
  `pathname + search + hash`. Anything else returns `fallback`. Pure, no Next imports.
- `src/lib/uuid.ts`: `isUuid(value)` (one regex literal) so `/stay/not-a-uuid` is a 404, not a
  Postgres `22P02` error.

### 9. Unit tests for the redirect: `src/lib/safe-next.unit.test.ts`

- accepted: `/dashboard`, `/stay/00000000-0000-0000-0002-00000000000a`, `/stay/x?chat=1`,
  `/a#b`.
- rejected (returns the fallback): `null`, `undefined`, `""`, `dashboard`, `https://other.site`,
  `http://other.site/stay`, `//other.site`, `//other.site/stay`, `/\other.site`, `\\other.site`,
  `/%5Cother.site` is accepted only as a path on this origin (assert the result stays same-origin),
  `javascript:alert(1)`, `/\t/other.site`, `/ /other.site`, `\n/stay`.
- `vitest.config.ts`: node environment, `@` alias as in the agent app, `include` of
  `src/**/*.unit.test.ts` and `tests/**/*.integration.test.ts`, `testTimeout` 30000, and
  `env: loadEnv("development", __dirname, "")` from `vite` restricted to the two
  `NEXT_PUBLIC_SUPABASE_*` keys plus optional `SUPABASE_MAILPIT_URL`, so a local
  `apps/web/.env.development` feeds the integration test and CI simply has none.

### 10. Proxy and login

- `src/proxy.ts`: `export async function proxy(request: NextRequest) { return updateSession(request); }`
  and a `config.matcher` that skips `_next/static`, `_next/image`, `favicon.ico` and image files
  (Next 16 renamed `middleware.ts` to `proxy.ts`; same role).
- `src/app/login/actions.ts` (`"use server"`):
  - `sendCode(prev, formData)`: trims and lowercases the email, rejects an empty one,
    `supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } })`; returns
    `{ step: "code", email, next, error? }`.
  - `verifyCode(prev, formData)`: `supabase.auth.verifyOtp({ email, token, type: "email" })`
    with a 6-digit check first; on success `redirect(safeNextPath(next, "/dashboard"))`; on error
    returns the message and stays on the code step.
- `src/app/login/login-form.tsx` (`"use client"`): `useActionState` for the two steps, an email
  form then a code form (`inputMode="numeric"`, `autoComplete="one-time-code"`, `maxLength=6`),
  `next` carried in a hidden input.
- `src/app/login/page.tsx`: reads `searchParams.next` (await the promise, Next 16), passes it to the
  form. If already logged in, redirect straight to `safeNextPath(next, "/dashboard")`.

### 11. Dashboard and stay pages

- `src/app/dashboard/page.tsx`: server component, `getUser()`; none redirects to
  `/login?next=/dashboard` (defence in depth behind the proxy). `supabase.from("tenant").select("id, name").order("name")`
  with no tenant filter (RLS decides). Lists them; with none, renders a form bound to
  `createTenant`. Shows the email and a sign-out form.
- `src/app/dashboard/actions.ts`: `createTenant(formData)` trims the name,
  `supabase.rpc("create_tenant", { name })`, `revalidatePath("/dashboard")`; `signOut()` calls
  `supabase.auth.signOut()` and redirects to `/login`.
- `src/app/stay/[unitId]/page.tsx`: public. `isUuid` else `notFound()`.
  `supabase.rpc("get_public_unit", { unit_id })`; no row is `notFound()`. Renders property name and
  unit name. If logged in: read the caller's guest (`guest` select where `user_id = user.id`,
  `maybeSingle`) and, if any, their conversation for this property (`conversation` select
  `id` where `guest_id` and `property_id`, `maybeSingle`; the `guest_id` filter picks the caller's
  own thread when the caller is also a host member). With a conversation: render the empty thread
  (messages selected by `conversation_id`, empty today) and a disabled textarea and button with
  "chat arrives in M1". Otherwise render the "Chat with us" form bound to `startChat`.
- `src/app/stay/[unitId]/actions.ts`: `startChat(unitId)` (bound with `.bind`): validates
  `isUuid`; no user redirects to `/login?next=` + `encodeURIComponent("/stay/" + unitId)`;
  otherwise `rpc("ensure_guest", { name: null })`, then
  `rpc("ensure_conversation", { property_unit_id: unitId })`, then `revalidatePath` and redirect to
  `/stay/<unitId>`. Only the unit id ever leaves the browser.
- No service role key anywhere in `apps/web` (grep for `SERVICE_ROLE` must find nothing).

### 12. Integration test against local Supabase

- `tests/integration/local-supabase.ts`:
  - `localSupabase()`: returns `{ url, anonKey, mailpitUrl }` when both `NEXT_PUBLIC_*` vars are set
    and `GET <url>/auth/v1/health` (with `apikey`, 2 s `AbortSignal.timeout`) answers 200, else
    `null`. `mailpitUrl` defaults to `http://127.0.0.1:54534` (the `[inbucket]` port), overridable
    by `SUPABASE_MAILPIT_URL`. Refuse any `url` whose host is not `127.0.0.1` or `localhost`
    (never a hosted project).
  - `loginWithOtp(env, email)`: a `createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })`,
    `signInWithOtp({ email })`, poll Mailpit `GET /api/v1/search?query=to:"<email>"` for up to 10 s,
    `GET /api/v1/message/<ID>`, extract `\b(\d{6})\b` from `Text` and `verifyOtp({ email, token, type: "email" })`.
    If the email has no code (an instance started before step 2's template), extract the
    `token=<hex>` from the link and `verifyOtp({ token_hash, type: "email" })`, logging a
    `console.warn` that the 6-digit template is not loaded until the local stack restarts. Returns
    the logged-in client.
- `tests/integration/login.integration.test.ts`: top-level `const env = await localSupabase()`; if
  null, `console.warn("Skipping login integration test: local Supabase is not running (yarn supabase start) or apps/web/.env.development is missing")`
  and `describe.skipIf(!env)`. Each run uses fresh emails `<role>-<random>@test.local`.
  - host A and host B log in by OTP; each calls `create_tenant`; host A's
    `from("tenant").select("id")` returns exactly A's id (not B's).
  - host A (owner) inserts a property and a unit for tenant A with its own session (owner policies),
    so no service role is needed.
  - guest 1 logs in; `rpc("get_public_unit")` returns the unit names; `ensure_guest` twice returns
    the same id; `ensure_conversation(unit)` twice returns the same id with `tenant_id` A.
  - guest 2 logs in and opens their own conversation on the same unit; guest 1's
    `from("conversation").select("id")` returns only guest 1's conversation.
  - anon client: `rpc("ensure_guest")` errors.

### 13. Wire the workspace into tooling

- `knip.json`: `"apps/web": { "next": true, "entry": ["tests/**/*.ts", "src/**/*.test.ts"], "project": ["src/**/*.{ts,tsx}", "tests/**/*.ts"], "ignoreDependencies": ["eslint-config-prettier", "eslint-plugin-no-secrets", "eslint-plugin-security"] }`.
- `turbo.json` `build.env`: add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (inlined
  at build, so they belong in the hash).
- `.prettierignore`: nothing needed unless prettier trips on the HTML templates (then format them,
  do not ignore them).

### 14. Profile and repository docs

- `.adw/project.md`: Workspaces row
  `| web | apps/web | yarn workspace web dev | PORT (from .ports.env) | 3011 | / | no (build and test only, until E2E) |`;
  replace the "No browser-facing app exists yet" sentence; Install step 1 also copies
  `apps/web/.env.development`; Ports gains "3011 (`apps/web`) is its default dev port; ADW never
  starts it until E2E exists; 3010 belongs to the webhook gateway"; Protected gains "never use the
  service role key in `apps/web`"; Review says `apps/web` is reviewed from the diff and test output
  until E2E is added. Headings unchanged.
- Root `AGENTS.md` Ports section and root `README.md` Layout: add `apps/web`.
- `apps/web/README.md` (what it is, pages, local setup: `yarn supabase start`, copy
  `.env.example` to `.env.development` with values from `yarn supabase status`, read codes in
  Mailpit at `http://127.0.0.1:54534`), `apps/web/AGENTS.md` (rules: anon key and user session only,
  never the service role key; every write through a server action calling an RPC or an RLS-checked
  table; never send `tenant_id` or `property_id` from the browser; every `?next=` goes through
  `safeNextPath`; no filtering in code that RLS should do), `apps/web/CLAUDE.md` = `@AGENTS.md`.
- `apps/web/app_docs/login.md`: overview, pages, OTP flow, the migration and its four functions,
  why the public read is a function, the email template caveat, tests and how to run them.
- `docs/conditional-docs.md`: new `## apps/web` section (`apps/web/AGENTS.md` always;
  `apps/web/app_docs/login.md` with conditions: changing login, session or the proxy; calling
  `ensure_guest`, `ensure_conversation` or `get_public_unit`; adding a public read path for unit or
  property data), and in `## supabase` a line pointing at the same doc for the RPCs.
- No em-dashes in any file.

### 15. Browser coverage

- The profile says E2E is `none` and that `apps/web`'s dev server stays off until E2E is added, so
  no spec and no screenshots in this run. The reviewer reviews from the diff, this plan and the test
  output (profile Review section). For a human check locally: `/login` (email then 6-digit code
  read in Mailpit), `/dashboard` (tenant list or create form), `/stay/<unitId>` logged out (names
  and "Chat with us") and logged in after the click (empty thread, disabled input, "chat arrives
  in M1"), any desktop viewport; the UI is deliberately bare.

### 16. Validate

- Run every command in `Validation Commands`, in order, and fix until all pass.

## Testing Strategy

### Unit Tests

- `apps/web/src/lib/safe-next.unit.test.ts`: the accepted and rejected `next` values in step 9.
  Pure function, Vitest, no network.

### Test Coverage

- `supabase/tests/ensure_guest.test.sql` (pgTAP): catches a second guest row on a double call, a
  name overwrite, and `anon` or an agent token being able to create a guest. Fails today: the
  function does not exist.
- `supabase/tests/ensure_conversation.test.sql` (pgTAP): catches a second conversation for the same
  guest and property (same unit twice, two units of one property), a `tenant_id` taken from the
  caller's membership instead of the unit, conversations for non-existent units, and `anon` access.
- `supabase/tests/get_public_unit.test.sql` (pgTAP): catches any extra column (secret columns,
  `tenant_id`) or any other table becoming readable through the public unit path.
- `apps/web/src/lib/safe-next.unit.test.ts` (Vitest unit): catches an open redirect through
  `?next=` (`https://other.site`, `//other.site`, backslash variants).
- `apps/web/tests/integration/login.integration.test.ts` (Vitest, local Supabase, skipped without
  it): catches a broken OTP login end to end, a host seeing another tenant, and a guest seeing
  another guest's conversation through the real API and session.

### Edge Cases

- Double click on "Chat with us" or two tabs: one guest, one conversation (UNIQUE + ON CONFLICT).
- Guest asks about unit 1, then unit 2 of the same property: same thread, `property_unit_id` stays
  unit 1.
- Caller who is a host of tenant B opens a chat on tenant A's unit: conversation is tenant A's.
- Unknown unit id: page 404, `ensure_conversation` raises `P0002`, no row.
- Malformed unit id in the URL: 404 without a database error.
- `ensure_conversation` before `ensure_guest`: `P0002` with a clear message.
- Agent token (no `sub`) calling either RPC: `42501`.
- `?next=` with an absolute URL, protocol-relative URL, backslashes or control characters: falls
  back to `/dashboard`.
- Already logged in user opening `/login?next=/stay/<id>`: sent straight to the stay page.
- Wrong or expired code: error shown, stays on the code step.
- `next build` without Supabase env (CI): build passes because env is read at request time.
- Local stack started before the template change: integration test still logs in via the token
  hash and warns.

## Acceptance Criteria

- `apps/web` exists, builds, typechecks, lints and passes knip; it never references the service
  role key.
- `/login` sends a 6-digit code and verifies it; `?next=` returns to a same-site path only.
- `/dashboard` redirects to `/login?next=/dashboard` without a session; lists only the caller's
  tenants via RLS; with none, creating a tenant through `create_tenant` shows it.
- `/stay/<unitId>` shows the unit and property name without login; "Chat with us" sends a
  logged-out visitor to `/login?next=/stay/<unitId>`, and for a logged-in one creates one guest and
  one conversation and shows the disabled empty thread.
- The new migration adds `get_public_unit`, `private.unit_location`, `ensure_guest`,
  `ensure_conversation`; `anon` can execute only `get_public_unit`.
- Every UNIQUE named in the issue (`guest.user_id`, `conversation (guest_id, property_id)`) has a
  pgTAP test that a repeat call does not create a second row.
- `yarn supabase test db` passes; `yarn turbo run test` passes with and without local Supabase.
- `.adw/project.md`, `docs/conditional-docs.md`, `apps/web/app_docs/login.md`,
  `apps/web/.env.example` (names only) are in place.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn install --immutable` - lockfile is consistent after adding `apps/web` dependencies.
- `yarn turbo run typecheck --filter=./apps/web` - types of the new app.
- `yarn turbo run lint --filter=./apps/web` - ESLint (security and next rules) on the new app.
- `yarn prettier --check .` - formatting across the repo (docs, SQL-adjacent files, templates).
- `yarn knip` - no unused files, exports or dependencies, including the new workspace entry.
- `yarn turbo run test --filter=./apps/web` - `safeNextPath` unit tests and the OTP integration
  test (runs when local Supabase is up, skips with a message otherwise).
- `yarn turbo run build --filter=./apps/web` - the Next app builds.
- `yarn turbo run build` - unfiltered, because root config (`turbo.json`, `knip.json`) and
  `supabase/` changed.
- `yarn turbo run test` - the whole test suite, as the pre-push hook and CI run it.
- `yarn supabase start` - local stack up (idempotent; reuses a running instance).
- `yarn supabase db reset` - rebuild the local database with the new migration.
- `yarn supabase test db` - all pgTAP files, including the three new ones and `rls_enabled`.

## Notes

- **Port deviation from the issue:** the issue asks for default port 3010, but 3010 is already
  `GATEWAY_PORT` in `scripts/dev-webhook-gateway.ts` (the ngrok webhook gateway fronting 3005 and
  3003, see `docs/conditional-docs.md`). Running both would collide, so `apps/web` defaults to
  3011 and reads `PORT` from `.ports.env` under ADW. Flag this in the pull request so the issue
  author can confirm.
- **Public read path:** the issue allows a policy or a view; this plan uses a `security definer`
  function because a policy or a `security_invoker` view would leak every column to every logged-in
  guest (shared `authenticated` role), and D4 forbids `security definer` views. It also cannot be
  used to list all units of all tenants.
- **"Published" units:** the schema has no publish flag; every unit is readable by id until M1 adds
  one (with property editing) and `get_public_unit` filters on it.
- **Email template:** verified locally that the default template only carries a magic link, no
  code. The new templates take effect when the local stack is started fresh (CI always is); this
  run must not stop the running instance, hence the token-hash fallback in the integration test.
- **Next 16:** `middleware.ts` is now `proxy.ts` with an exported `proxy` function; behaviour is the
  same as the issue's "middleware".
- **New dependencies** (added with `yarn workspace web add ...`): `next`, `react`, `react-dom`,
  `@supabase/ssr`, `@supabase/supabase-js`; dev: `typescript`, `@types/node`, `@types/react`,
  `@types/react-dom`, `eslint`, `eslint-config-next`, `eslint-config-prettier`,
  `eslint-plugin-no-secrets`, `eslint-plugin-security`, `vitest`. `vite`'s `loadEnv` comes with
  Vitest; if knip flags `vite` as unlisted, add it as a dev dependency with the same command.
- The integration test leaves throwaway users, tenants and a property in the local database (no
  real data; `db reset` clears them). Fresh random emails per run avoid the 1 s per-address OTP
  frequency limit.
- CI's `check` job has no Supabase, so the integration test skips there; the `db` job runs the
  pgTAP files. Running the integration test in CI would need the `check` job to start Supabase and
  write `apps/web/.env.development`; left for M1 with E2E.
- Commits: `feat(db): ...` for the migration, templates and pgTAP; `feat(web): ...` for `apps/web`;
  no scope for `.adw/`, `docs/`, root config.
