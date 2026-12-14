# Feature: M0.3b open redirect fix, host and guest profiles, chat opt-in per unit, demo seed

## Metadata

issue_number: `19`
adw_id: `47bcedd1`
issue_json: `{"number":19,"title":"M0.3b Open redirect fix, host and guest profiles, chat opt-in per unit, demo seed"}` (full body in the GitHub issue #19; every numbered item below refers to its "Fixes" list)

## Feature Description

Follow-up to M0.3 (#8, PR #13) and M0.2b (#11, PR #12), implementing the "Hosts and guests" decision
recorded under the build plan in `docs/design/multi-tenant.md`: one login, two profiles (host and
guest), an open "List your property" flow, one owned tenant per login, and AI chat that is opt-in
per unit and only available on a plan that includes it. It also closes an open redirect in the
login flow, makes the web integration test actually run against local Supabase, enforces that
replies point at guest messages, reopens closed threads when the guest comes back, adds a
local-only admin script to set a tenant's plan, and seeds a clickable demo tenant.

Nine items, in the issue's numbering:

1. Open redirect in `safeNextPath` (blocker).
2. Host and guest profiles: `/host/start`, `/dashboard` redirect, account menu (Switch to hosting /
   List your property, My chats, Log out).
3. One owned tenant per login (partial UNIQUE plus a clear `create_tenant` error).
4. `property_unit.chat_enabled`, `public.unit_chat_available`, `get_public_unit.chat_available`,
   `ensure_conversation` refuses unavailable units.
5. `yarn workspace web admin:set-plan --tenant <id> --plan <plan>` (local service role only).
6. `supabase/seed.sql` demo tenant, property and two units, owner `host@test.local`.
7. The integration test reads the local stack from `yarn supabase status -o env` and runs when it is up.
8. `reply_to_message_id` must point at a `role = 'guest'` row.
9. `ensure_conversation` reopens a `closed` conversation.

## User Story

As a person with one login
I want to list my property as a host, chat with other hosts as a guest, switch between the two and
log out from anywhere
So that I never need a second account, and as a host I decide per unit whether the AI chat is on,
while the platform makes sure only a paying plan can spend model budget.

## Problem Statement

- `safeNextPath` returns the URL-normalized path, so `next=/..//evil.com` or `/.//evil.com`
  normalizes to `//evil.com`, a protocol-relative URL: after login the browser goes to evil.com.
- The create-tenant form lives on `/dashboard`; a guest has no host entry point, no list of their
  chats and no way to log out (`signOut` exists only on `/dashboard`).
- A login can own any number of tenants, contrary to the design.
- Any unit of any tenant, including a free-plan stranger who just listed a property, can open a
  conversation: nothing gates the model budget.
- `tenant.plan` can only be changed with raw SQL; there is no local tool and no demo data to click
  through.
- `tests/integration/login.integration.test.ts` silently skips under `yarn turbo run test` because it
  only reads `apps/web/.env.development`, which normally does not exist.
- An assistant or host reply may point at another assistant or host row.
- With UNIQUE (`guest_id`, `property_id`) and the closed-conversation insert rule, a guest whose
  thread was closed can never post to that property again.

## Solution Statement

- **Web (items 1, 2, 7):** harden `safeNextPath` with a final check on the normalized result;
  extract the routing decisions (protected paths, host home, account menu items) into small pure
  functions in `src/lib/` that pages, the proxy and tests share; add `/host/start` and `/chats`;
  render an account menu from the root layout for logged-in users; move `signOut` into a shared
  account action; teach the integration helper to read `yarn supabase status -o env`.
- **Database (items 3, 4, 8, 9):** one new migration (never edit an applied one) adding the partial
  UNIQUE, a stricter `create_tenant`, `property_unit.chat_enabled`, `public.unit_chat_available`, a
  recreated `get_public_unit` with `chat_available`, a guest conversation insert policy that also
  requires chat availability (so the check cannot be bypassed with a direct PostgREST insert), a
  replaced `ensure_conversation` that checks availability and reopens closed threads, and a
  security invoker trigger that refuses a reply to a non-guest row. pgTAP covers each.
- **Tooling (items 5, 6):** `apps/web/scripts/admin-set-plan.ts` (run by `tsx`, reads the URL and
  service role key only from `yarn supabase status -o env`, refuses a non-local host, never imported
  by app code); `supabase/seed.sql` with fixed UUIDs, documented in `apps/web/app_docs/login.md`.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repo conventions (yarn only, Conventional Commits, lefthook, four-file docs).
- `.adw/project.md` - profile. Its Protected line "Never use the service role key in apps/web" must
  be narrowed (same PR) to app code, with the single local-only exception of
  `apps/web/scripts/admin-set-plan.ts` that the issue asks for.
- `docs/design/multi-tenant.md` - "Hosts and guests" paragraph under section 9, D2 (UNIQUE table),
  D3, D4, D8 (plan), section 7 (testing plan). Add the new UNIQUE to the D2 table.
- `docs/conditional-docs.md` - index; update the `apps/web/app_docs/login.md` and
  `supabase/app_docs/*` conditions.
- `apps/web/AGENTS.md` - web rules (anon key only, server actions, `safeNextPath`, `isUuid`,
  `supabaseEnv()` at call time, integration tests local only). Add the admin script exception and
  the shared-routing-helpers rule.
- `apps/web/README.md` - mention `/host/start`, `/chats`, the admin script and the demo seed.
- `apps/web/app_docs/login.md` - feature doc to extend (item list in the issue's Docs section).
- `apps/web/package.json` - add `admin:set-plan` script and `tsx` devDependency.
- `apps/web/vitest.config.ts` - include `scripts/**/*.unit.test.ts`; keep the env key allow-list.
- `apps/web/src/lib/safe-next.ts`, `apps/web/src/lib/safe-next.unit.test.ts` - item 1.
- `apps/web/src/lib/supabase/proxy.ts` - protected prefixes; switch to the shared helper.
- `apps/web/src/lib/supabase/server.ts`, `apps/web/src/lib/env.ts`, `apps/web/src/lib/uuid.ts` - reused as is.
- `apps/web/src/app/layout.tsx` - renders the account menu.
- `apps/web/src/app/page.tsx` - home links (add "List your property").
- `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/app/dashboard/actions.ts` - remove the
  create-tenant form and `signOut`, redirect without membership, list units with a chat toggle.
- `apps/web/src/app/login/page.tsx`, `apps/web/src/app/login/actions.ts` - both call `safeNextPath`
  (no code change needed beyond the helper, but they are what the redirect test protects).
- `apps/web/src/app/stay/[unitId]/page.tsx`, `apps/web/src/app/stay/[unitId]/actions.ts` - show
  chat UI only when `chat_available`; handle the refusal.
- `apps/web/tests/integration/local-supabase.ts`, `apps/web/tests/integration/login.integration.test.ts` - item 7.
- `knip.json` - add `apps/web` `scripts/**/*.ts` to entry and project.
- `turbo.json` - `web#test` must not be cached (its result depends on whether local Supabase runs).
- `supabase/migrations/20261210140110_create_tenant_function.sql`,
  `supabase/migrations/20261210174336_tenant_core_invariants.sql`,
  `supabase/migrations/20261210205600_guest_conversation_schema.sql`,
  `supabase/migrations/20261210205602_guest_conversation_rls.sql`,
  `supabase/migrations/20261213154207_close_guest_side_holes.sql`,
  `supabase/migrations/20261213161036_web_login_functions.sql` - read only: the functions, policies
  and constraints the new migration replaces or builds on. Never edit them.
- `supabase/seed.sql` - item 6 (currently an empty placeholder).
- `supabase/config.toml` - `[db.seed]` already points at `./seed.sql`; Mailpit on 54534. Do not change ports.
- `supabase/tests/00000-test-helpers.sql` - fixture `tests.seed_two_tenants()` (tenants on `free`,
  units now `chat_enabled = false` by default). Update its header comment only if the fixture changes.
- `supabase/tests/create_tenant.test.sql`, `supabase/tests/tenant_member.test.sql`,
  `supabase/tests/tenant_invariants.test.sql` - item 3. `tenant_invariants.test.sql` makes owner A an
  owner of tenant B too, which the new UNIQUE forbids: it must be reworked (see tasks).
- `supabase/tests/ensure_conversation.test.sql` - items 4 and 9; it uses units of tenant A, which
  now need `plan = 'pro'` and `chat_enabled = true` set at the top of the file.
- `supabase/tests/conversation.test.sql` - its "guest X opens a conversation on property B" case
  inserts without a unit on a free tenant and must be adapted to the stricter insert policy.
- `supabase/tests/get_public_unit.test.sql` - new `chat_available` column.
- `supabase/tests/message.test.sql` - item 8.
- `supabase/tests/property_unit.test.sql`, `supabase/tests/tenant.test.sql` - existing `plan` and unit
  update tests to stay green.
- `supabase/app_docs/tenant-core-schema.md` - item 3 (`create_tenant`, owner rules).
- `supabase/app_docs/guest-conversation-agent-rls.md` - guest policies doc, items 3, 4, 8, 9.

### New Files

- `supabase/migrations/<timestamp>_host_profiles_chat_opt_in.sql` - created with
  `yarn supabase migration new host_profiles_chat_opt_in`.
- `supabase/tests/one_owned_tenant.test.sql` - item 3.
- `supabase/tests/chat_availability.test.sql` - item 4.
- `apps/web/src/app/host/start/page.tsx`, `apps/web/src/app/host/start/actions.ts`,
  `apps/web/src/app/host/start/list-property-form.tsx` - "List your property".
- `apps/web/src/app/chats/page.tsx` - "My chats".
- `apps/web/src/app/account/actions.ts` - `signOut` server action.
- `apps/web/src/app/account-menu.tsx` - server component rendered by the root layout.
- `apps/web/src/lib/routes.ts` + `apps/web/src/lib/routes.unit.test.ts` - pure routing decisions:
  `loginRedirectFor(pathname, search, hasUser)`, `PROTECTED_PREFIXES`, `hostHomePath(tenantCount)`,
  `accountMenuItems({ isMember, hasGuest })`.
- `apps/web/src/lib/profiles.ts` - data loaders shared by pages and the integration test:
  `loadMemberTenants(supabase)`, `ownsTenant(supabase, userId)`, `hasGuestProfile(supabase, userId)`,
  `isMember(supabase, userId)`; typed against `SupabaseClient` from `@supabase/supabase-js`.
- `apps/web/scripts/local-supabase-env.ts` - `parseSupabaseStatusEnv(text)`, `isLocalUrl(raw)`,
  `readSupabaseStatusEnv()` (runs `yarn supabase status -o env` from the repo root with a timeout,
  returns null when it fails).
- `apps/web/scripts/admin-set-plan.ts` - the CLI.
- `apps/web/scripts/admin-set-plan-args.ts` - `parseSetPlanArgs(argv)` and `KNOWN_PLANS`.
- `apps/web/scripts/admin-set-plan.unit.test.ts` - args parsing and local URL refusal.
- `apps/web/scripts/local-supabase-env.unit.test.ts` - status output parsing.
- `apps/web/tests/integration/demo-seed.ts` - the seed's fixed UUIDs, shared by the integration test.

## Implementation Plan

### Phase 1: Foundation

- The migration: UNIQUE, `create_tenant`, `chat_enabled`, `unit_chat_available`,
  `get_public_unit`, insert policy, `ensure_conversation` with reopen, reply trigger.
- pgTAP: new files for items 3 and 4, extensions for items 8 and 9, adaptations of existing tests
  that the new rules break by design.
- The seed and its fixed UUIDs.

### Phase 2: Core Implementation

- `safeNextPath` hardening and tests.
- Pure routing helpers and profile loaders.
- `/host/start`, `/dashboard` redirect and unit chat toggle, `/chats`, account menu, `signOut`
  move, stay page gating.
- Admin script and its local-env helper.

### Phase 3: Integration

- Integration test reads `yarn supabase status -o env`; new cases; uses the demo seed for chat.
- `turbo.json` (no cache for `web#test`), `knip.json`, `vitest.config.ts`.
- Docs: `login.md`, `guest-conversation-agent-rls.md`, `tenant-core-schema.md`, design doc D2
  table, `apps/web/AGENTS.md`, `apps/web/README.md`, `.adw/project.md` Protected line,
  `docs/conditional-docs.md`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before coding

- Read `AGENTS.md`, `apps/web/AGENTS.md`, `docs/design/multi-tenant.md` (section 9 "Hosts and
  guests", D2, D3, D4, D8, section 7), `apps/web/app_docs/login.md`,
  `supabase/app_docs/tenant-core-schema.md`, `supabase/app_docs/guest-conversation-agent-rls.md`,
  and every migration listed under Relevant Files.

### 2. Create the migration

- `yarn supabase migration new host_profiles_chat_opt_in`. Header comment in the style of the
  existing migrations: issue #19, the design paragraph, one numbered line per item (3, 4, 8, 9).
  No em-dashes.
- **Item 3, one owned tenant:**
  - `create unique index tenant_member_one_owned_tenant_per_user_key on public.tenant_member (user_id) where role = 'owner';`
    with a comment: a login owns at most one tenant; staff rows are unconstrained.
  - `create or replace function public.create_tenant(name text)` (same signature, security
    definer, `set search_path = ''`): after the `auth.uid()` check, if
    `exists (select 1 from public.tenant_member where user_id = v_user and role = 'owner')` raise
    `'this login already owns a tenant' using errcode = '23505'`. The UNIQUE still backs it under a
    race (same errcode, and the whole call rolls back, so no orphan tenant). Re-state
    `revoke all ... from public, anon; grant execute ... to authenticated;`.
- **Item 4, chat opt-in:**
  - `alter table public.property_unit add column chat_enabled boolean not null default false;` plus
    a column comment. No grant change: `property_unit_update_member` and the table-wide UPDATE
    already let owners and staff change it (verify `property_unit` has no column-level UPDATE
    revoke; it has none today).
  - `create or replace function public.unit_chat_available(p_unit_id uuid) returns boolean
language sql stable security definer set search_path = ''` returning
    `coalesce((select pu.chat_enabled and t.plan <> 'free' from public.property_unit pu join public.tenant t on t.id = pu.tenant_id where pu.id = p_unit_id), false)`.
    Security definer because a guest cannot read `property_unit` or `tenant`; it returns one
    boolean for one id and lists nothing. `revoke all ... from public; grant execute ... to anon, authenticated;`.
  - `drop function public.get_public_unit(uuid);` then recreate it (the return type changes, so
    `create or replace` is not enough) returning
    `table (id uuid, name text, property_id uuid, property_name text, chat_available boolean)`, the
    last column computed as `pu.chat_enabled and t.plan <> 'free'` (join `public.tenant t`), keeping
    `stable security definer set search_path = ''` and re-granting to `anon, authenticated`.
  - Replace the guest conversation insert policy so a direct PostgREST insert cannot bypass the
    check: `drop policy conversation_insert_guest on public.conversation;` and recreate with
    `with check (guest_id in (select private.current_guest_ids()) and status = 'open' and property_unit_id is not null and public.unit_chat_available(property_unit_id))`.
- **Item 9, reopen:**
  - `create or replace function private.reopen_closed_conversation(p_conversation_id uuid) returns void language sql security definer set search_path = ''`:
    `update public.conversation set status = 'open' where id = p_conversation_id and status = 'closed' and guest_id in (select private.current_guest_ids());`
    Security definer because guests have no conversation UPDATE policy (and must not get one: it
    would let them set `human` or `waiting_for_host`). `revoke all ... from public; grant execute ... to authenticated;`
    (`private` is not exposed through PostgREST).
- **Items 4 and 9, `ensure_conversation`:** `create or replace function public.ensure_conversation(property_unit_id uuid) returns public.conversation`
  (same signature and return type, still security invoker). Order: user check, guest check,
  `private.unit_location` (unknown unit stays `P0002 'unit not found'`), then
  `if not public.unit_chat_available(ensure_conversation.property_unit_id) then raise exception 'chat is not available for this unit' using errcode = '42501'; end if;`,
  then the existing insert `on conflict (guest_id, property_id) do nothing` and select, then
  `if v_row.status = 'closed' then perform private.reopen_closed_conversation(v_row.id); select * into v_row ... ; end if;`.
  `human` and `waiting_for_host` are returned unchanged. Re-state the grants.
- **Item 8, reply target:**
  - `create or replace function private.ensure_reply_to_guest_message() returns trigger language plpgsql set search_path = ''`
    (security **invoker** on purpose: under RLS a caller only sees rows of its own tenant, so the
    trigger never reveals another tenant's rows and cross-tenant attempts still fail with the RLS
    42501). Body: when `new.reply_to_message_id is not null` and
    `exists (select 1 from public.message m where m.tenant_id = new.tenant_id and m.conversation_id = new.conversation_id and m.id = new.reply_to_message_id and m.role <> 'guest')`,
    raise `'a reply must point at a guest message' using errcode = '23514'`. When the target does
    not exist in that conversation, do nothing and let the composite foreign key raise 23503 (keeps
    the existing "another conversation" test meaning). `revoke all ... from public;`.
  - `create trigger message_reply_to_guest_message before insert or update of reply_to_message_id on public.message for each row execute function private.ensure_reply_to_guest_message();`

### 3. pgTAP for item 3 (`supabase/tests/one_owned_tenant.test.sql`)

- `begin; select plan(n); select tests.seed_two_tenants();`
- Owner A calling `create_tenant('Second')` throws `23505`, `'this login already owns a tenant'`;
  as postgres, no tenant named `Second` exists and owner A still owns exactly one tenant.
- Staff A (no owned tenant) calls `create_tenant` successfully (staff elsewhere may become owner of one).
- Owner B inserts owner A into tenant B as `staff`: lives (a login can be staff in another tenant).
- Owner B promotes owner A to `owner` in tenant B: throws `23505`.
- As postgres, inserting a second `owner` row for the same user throws `23505` (the index, not
  only the function).
- `has_index` / `index_is_unique` on `tenant_member_one_owned_tenant_per_user_key`.

### 4. Adapt existing tests broken by item 3

- `supabase/tests/tenant_invariants.test.sql`: owner A can no longer own tenant B. Make owner A
  **staff** of tenant B (member policies on property and property_unit still let the move through
  RLS, so the immutability trigger is still what refuses it; for tenant_member the BEFORE trigger
  fires before the WITH CHECK, so the `'tenant_id is immutable'` expectation still holds; confirm
  each case still fails for the trigger's reason). For the "tenant B has two owners" section,
  create a second owner of B with `tests.create_user('00000000-0000-0000-0000-0000000000b2', 'owner-b2@test.local')`
  and use it in place of owner A. Update the file header and test names to match. Keep every
  assertion's intent; do not drop any.
- `supabase/tests/create_tenant.test.sql`, `supabase/tests/tenant_member.test.sql`,
  `supabase/tests/agent_token.test.sql`: run and fix only if a case makes a user own two tenants.

### 5. pgTAP for item 4 (`supabase/tests/chat_availability.test.sql`)

- Setup as postgres: unit A2 (second unit of tenant A), tenant A stays `free` at first.
- `unit_chat_available` truth table on unit A: (`free`, false) false; (`free`, true) false;
  (`pro`, false) false; (`pro`, true) true. Toggle `plan` as postgres and `chat_enabled` as owner A.
  Unknown unit id returns false. Anon and a guest can call it.
- `get_public_unit` returns `chat_available` matching each combination.
- Owner A sets `chat_enabled` on unit A: lives; staff A sets it on unit A2: lives; owner B setting
  it on unit A changes nothing (0 rows, verify as postgres); guest X cannot change it.
- Owner A `update public.tenant set plan = 'pro'` throws `42501` (owner cannot change `plan`).
- Tenant A on `free`, unit A `chat_enabled = true`: guest (stranger with `ensure_guest`)
  `ensure_conversation(unit A)` throws `42501`, `'chat is not available for this unit'`; no row added.
- Tenant A on `pro`, unit A2 `chat_enabled = false`: refused the same way.
- Direct insert into `public.conversation` by a guest on an unavailable unit, and with
  `property_unit_id` null, throws `42501`; on an available unit it lives.
- `col_not_null`, `col_default_is` for `property_unit.chat_enabled`.

### 6. Adapt existing tests broken by item 4

- `supabase/tests/ensure_conversation.test.sql`: at the top, as postgres,
  `update public.tenant set plan = 'pro' where id = <A>` and
  `update public.property_unit set chat_enabled = true where tenant_id = <A>` (A and A2), so the
  existing idempotency cases keep testing what they did.
- `supabase/tests/conversation.test.sql`: the "guest X opens a conversation on property B" case now
  needs tenant B on `pro` and unit B `chat_enabled = true`, and `property_unit_id` set to unit B. Set
  that up as postgres at the top; keep the refusals.
- `supabase/tests/get_public_unit.test.sql`: expected rows gain `chat_available` (false for the
  fixture); the `proargnames` assertion becomes
  `array['unit_id', 'id', 'name', 'property_id', 'property_name', 'chat_available']`; add one case
  where it is true.
- `supabase/tests/00000-test-helpers.sql`: only touch it if a shared change is needed; prefer local
  setup in each file so `tenant.test.sql` keeps proving the service role plan change from `free`.

### 7. pgTAP for items 8 and 9

- `supabase/tests/message.test.sql`: agent A replying to assistant reply A (`...0005-0000000000aa`)
  throws `23514`, `'a reply must point at a guest message'`; a host reply to an assistant row throws
  `23514`; a host reply to a host row throws `23514`; the existing agent and host replies to guest
  messages still live; the cross-conversation case still throws `23503`. Bump `plan(n)`.
- `supabase/tests/ensure_conversation.test.sql`: as postgres close the stranger's conversation;
  as the stranger `ensure_conversation(unit A)` returns the same id with status `open`; then a guest
  message insert into it lives. Set status `human`, call again: still `human`. Set
  `waiting_for_host`, call again: still `waiting_for_host`. Bump `plan(n)`.

### 8. Seed (`supabase/seed.sql`)

- Local only, no secrets. Fixed UUIDs (documented in the file header and in `login.md`):
  - host user `5eed0000-0000-4000-8000-0000000000a1`, `host@test.local`;
  - tenant `5eed0000-0000-4000-8000-000000000001` "Demo Host", `plan = 'pro'`;
  - property `5eed0000-0000-4000-8000-000000000011` "Demo House", `Europe/Lisbon`;
  - unit with chat `5eed0000-0000-4000-8000-000000000021` "Sea View Apartment", `type = 'apartment'`, `chat_enabled = true`;
  - unit without chat `5eed0000-0000-4000-8000-000000000022` "Garden Apartment", `type = 'apartment'`, `chat_enabled = false`.
- Insert `auth.users` (instance_id `00000000-0000-0000-0000-000000000000`, `aud`/`role`
  `authenticated`, `email_confirmed_at = now()`, `raw_app_meta_data` email provider, and the token
  columns `confirmation_token`, `recovery_token`, `email_change_token_new`, `email_change` as `''`,
  not null, or GoTrue fails to load the user) and the matching `auth.identities` row
  (`provider = 'email'`, `provider_id` = user id text, `identity_data` with `sub`, `email`,
  `email_verified`). Then tenant, `tenant_member` owner row, property, units.
- `guest@test.local` is not seeded: OTP login with `shouldCreateUser` creates it.
- Seed rows stay in the database while `yarn supabase test db` runs (CI runs reset then tests).
  Any pgTAP assertion that counts rows globally as postgres must be scoped to fixture ids; fix such
  assertions if they fail, without weakening them.

### 9. Item 1, `safeNextPath`

- In `apps/web/src/lib/safe-next.ts`, after building `const path = resolved.pathname + resolved.search + resolved.hash`,
  return the fallback when `path.startsWith("//")`, `path.startsWith("/\\")`, or
  `new URL(path, PROBE_ORIGIN).origin !== PROBE_ORIGIN` (re-resolve the normalized result, which is
  what the browser will do).
- `safe-next.unit.test.ts`: add `/..//evil.com`, `/.//evil.com`, `/%2F%2Fevil.com`,
  `/a/..//evil.com`, `/..//evil.com/path?x=1` to the fallback cases (or, for `/%2F%2Fevil.com`, assert
  the result is a same-site path that does not start with `//`, whichever the implementation
  yields; it must never resolve to another origin). Keep every existing case. These fail today.

### 10. Pure routing helpers (`apps/web/src/lib/routes.ts`) and unit tests

- `PROTECTED_PREFIXES = ["/dashboard", "/host", "/chats"]`.
- `loginRedirectFor(pathname: string, search: string, hasUser: boolean): string | null` returning
  `/login?next=<encoded pathname+search>` for a protected path without a user, else null.
- `hostHomePath(memberTenantCount: number): "/dashboard" | "/host/start"`.
- `accountMenuItems({ isMember, hasGuest }): { label: string; href: string }[]`: "Switch to hosting"
  `/dashboard` when member, else "List your property" `/host/start`; "My chats" `/chats` when guest.
  ("Log out" is a form, rendered by the menu itself.)
- `routes.unit.test.ts`: `/dashboard`, `/dashboard/x`, `/host/start`, `/chats` without user redirect
  to login with the encoded `next`; `/`, `/stay/<id>`, `/login`, `/dashboardx` do not; with a user
  nothing redirects (this is the "after logging out `/dashboard` redirects to `/login`" rule); every
  combination of `accountMenuItems`; `hostHomePath(0)` and `hostHomePath(1)`.
- Refactor `src/lib/supabase/proxy.ts` to use `loginRedirectFor` (behaviour for `/dashboard` unchanged).

### 11. Profile loaders (`apps/web/src/lib/profiles.ts`)

- `loadMemberTenants(supabase)`: `from("tenant").select("id, name, plan").order("name")` with no
  tenant filter (RLS decides); throws on error.
- `isMember(supabase, userId)`: `from("tenant_member").select("tenant_id").eq("user_id", userId).limit(1)`
  (the `user_id` filter is required: members see every membership of their tenants).
- `ownsTenant(supabase, userId)`: same with `.eq("role", "owner")`.
- `hasGuestProfile(supabase, userId)`: `from("guest").select("id").eq("user_id", userId).maybeSingle()`
  (filter required: members see guests of their tenant's conversations).
- Typed with `SupabaseClient` from `@supabase/supabase-js` so the integration test can pass a plain client.

### 12. Account menu and log out

- `src/app/account/actions.ts`: `signOut` (moved from `dashboard/actions.ts`): `auth.signOut()`, `redirect("/login")`.
- `src/app/account-menu.tsx`: async server component; `createClient()`, `getUser()`; renders nothing
  without a user; otherwise the user's email, the `accountMenuItems` links and a
  `<form action={signOut}><button>Log out</button></form>`. Plain `<nav aria-label="Account">`.
- `src/app/layout.tsx`: render `<AccountMenu />` above `{children}`. `createClient()` calls
  `cookies()` first, so routes stay dynamic and `next build` without env still passes; verify with
  the build command.

### 13. `/host/start` ("List your property")

- `src/app/host/start/actions.ts`: `listProperty(prev, formData)` server action returning
  `{ error?: "already-owner" | string }`: trim the business name (1 to 200 chars), `rpc("create_tenant", { name })`;
  on `error.code === "23505"` return `{ error: "already-owner" }`; other errors return the message;
  on success `revalidatePath("/dashboard")` and `redirect("/dashboard")`.
- `src/app/host/start/list-property-form.tsx`: client component with `useActionState`; label
  "Business name"; button "List your property"; on `already-owner` shows "You already have a host
  profile" with a link to `/dashboard`.
- `src/app/host/start/page.tsx`: requires a user (redirect to `/login?next=/host/start`); if
  `ownsTenant` shows "You already have a host profile" and a link to `/dashboard` instead of the
  form; otherwise heading "List your property" and the form.

### 14. `/dashboard`

- Remove the create-tenant form and the sign-out form. `loadMemberTenants`; when empty,
  `redirect(hostHomePath(0))`.
- For each tenant show name and plan (and "AI chat needs a paid plan" when `plan === "free"`), and
  its units (`from("property_unit").select("id, name, property_id, chat_enabled").order("name")`,
  RLS-scoped) each with a link to `/stay/<id>` and a toggle form.
- `dashboard/actions.ts`: delete `createTenant` and `signOut`; add `setChatEnabled(unitId: string, enabled: boolean)`
  (bound server action): `isUuid` check, `from("property_unit").update({ chat_enabled: enabled }).eq("id", unitId)`,
  throw on error, `revalidatePath("/dashboard")`. Never sends `tenant_id`.

### 15. `/chats` ("My chats")

- `src/app/chats/page.tsx`: requires a user; finds the guest row with `hasGuestProfile`-style
  query; with none, "No chats yet". Otherwise
  `from("conversation").select("id, status, property_unit_id, created_at").eq("guest_id", guest.id).order("created_at", { ascending: false })`
  (the `guest_id` filter keeps a host's tenant threads out). For each row with a unit, name it
  through `rpc("get_public_unit", { unit_id })` and link to `/stay/<unit id>`; a null unit shows
  "Unit no longer listed". Show the status.

### 16. `/stay/[unitId]`

- `PublicUnit` gains `chat_available: boolean`. When false, render no chat UI at all (no button,
  no thread). When true, keep the current behaviour.
- `startChat`: if `ensure_conversation` fails with code `42501` and message
  `chat is not available for this unit`, `redirect(stayPath)` (the page then shows no chat); other
  errors still throw.

### 17. Home page

- `src/app/page.tsx`: add a "List your property" link to `/host/start`.

### 18. Admin script (item 5)

- `yarn workspace web add -D tsx` (same pattern as `apps/guest-communication-agent`).
- `apps/web/scripts/local-supabase-env.ts`: `parseSupabaseStatusEnv(text): Record<string, string>`
  (lines `KEY="value"` or `KEY=value`, ignores others); `isLocalUrl(raw)` (host `127.0.0.1` or
  `localhost`, false on parse errors); `readSupabaseStatusEnv(): Promise<Record<string,string> | null>`
  running `execFile("yarn", ["supabase", "status", "-o", "env"], { cwd: <repo root>, timeout: 20000 })`
  and returning null on any failure. No secret is ever logged.
- `apps/web/scripts/admin-set-plan-args.ts`: `KNOWN_PLANS = ["free", "pro"] as const`;
  `parseSetPlanArgs(argv)` requires `--tenant <uuid>` (validate with `isUuid` logic, copied or
  imported from `src/lib/uuid.ts`) and `--plan <one of KNOWN_PLANS>`, throws a usage error otherwise.
- `apps/web/scripts/admin-set-plan.ts`: parse args; `readSupabaseStatusEnv()`; exit 1 with "local
  Supabase is not running" when null; take `API_URL` and `SERVICE_ROLE_KEY`; refuse (exit 1) when
  `!isLocalUrl(API_URL)`; `createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })`;
  `from("tenant").update({ plan }).eq("id", tenant).select("id, plan")`; exit 1 when no row
  (unknown tenant); print `tenant <id> plan <plan>`. Never reads any `.env` file or other env var for
  the key.
- `apps/web/package.json`: `"admin:set-plan": "tsx scripts/admin-set-plan.ts"`.
- Nothing under `src/` imports `scripts/`.
- `apps/web/scripts/admin-set-plan.unit.test.ts`: valid args parse; missing/unknown plan, bad uuid,
  missing flag throw; `isLocalUrl` true for `http://127.0.0.1:54531` and `http://localhost:54531`,
  false for `https://abc.supabase.co`, `http://127.0.0.1.evil.com`, garbage.
- `apps/web/scripts/local-supabase-env.unit.test.ts`: parses a sample status output (quoted and
  unquoted values, blank and noise lines).
- If `eslint-plugin-security` flags `execFile`, use literal arguments; do not disable the rule.

### 19. Integration test (item 7)

- `tests/integration/local-supabase.ts`: `localSupabase()` uses `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_ANON_KEY` when both are set, otherwise `readSupabaseStatusEnv()` and takes
  `API_URL`, `ANON_KEY` and `MAILPIT_URL` (or `INBUCKET_URL`) only (never `SERVICE_ROLE_KEY`). Keep
  the local-host check and the health probe. Returns null only when the stack is not reachable.
- `login.integration.test.ts`: skip message becomes "Skipping web integration test: local Supabase
  is not running (yarn supabase start)". Keep the existing isolation flow, adapted:
  - `get_public_unit` expectation includes `chat_available: false` for host A's unit (free plan).
  - Host A sets `chat_enabled = true` on their unit; `get_public_unit` still says false and a
    guest's `ensure_conversation` on it errors (free plan).
  - Guests open conversations on the seeded chat unit (`tests/integration/demo-seed.ts`); the
    tenant id expectation becomes the demo tenant. If the seeded unit is missing, fail with "run
    yarn supabase db reset to load supabase/seed.sql".
  - New case: a fresh login has `loadMemberTenants` empty and `hostHomePath(0) === "/host/start"`;
    after `create_tenant`, `loadMemberTenants` contains it (what `/dashboard` shows) and
    `hostHomePath(1) === "/dashboard"`; a second `create_tenant` errors with code `23505`.
  - New case: the demo owner `host@test.local` logs in by OTP and `loadMemberTenants` returns the
    demo tenant (the seed is clickable).
  - New case: after `client.auth.signOut()`, `getUser()` has no user and
    `loginRedirectFor("/dashboard", "", false)` is `/login?next=%2Fdashboard`.
  - New case: closed thread reopen is pgTAP-only (guests cannot close), no integration case needed.
- `turbo.json`: add `"web#test": { "outputs": [], "cache": false }` so a cached skip never hides a
  run with Supabase up.
- `vitest.config.ts`: include `scripts/**/*.unit.test.ts`; keep the env allow-list (it never loads
  the service role key).
- `knip.json`, `apps/web`: add `scripts/**/*.ts` to `entry` and `project`.

### 20. Documentation

- `apps/web/app_docs/login.md`: add the spec path; host and guest profiles, `/host/start`, `/chats`,
  the account menu and log out, `/dashboard` redirect and chat toggle, `chat_available` on the unit
  page, the admin plan script (usage, local-only guard, plans `free` and `pro`), the demo seed with
  its fixed UUIDs and a click-through: `yarn supabase db reset`, log in as `host@test.local` with
  the OTP from Mailpit (`http://127.0.0.1:54534`), `/dashboard`, `/stay/5eed0000-0000-4000-8000-000000000021`
  (chat) and `/stay/5eed0000-0000-4000-8000-000000000022` (no chat), then as `guest@test.local`
  "Chat with us" on the first. How the integration test finds the stack.
- `supabase/app_docs/guest-conversation-agent-rls.md`: items 3 (cross-reference), 4 (chat
  availability, stricter `conversation_insert_guest`, `unit_chat_available`), 8 (reply trigger,
  why invoker), 9 (reopen helper, why definer, statuses kept).
- `supabase/app_docs/tenant-core-schema.md`: the one-owned-tenant UNIQUE and the `create_tenant` error.
- `docs/design/multi-tenant.md`: add `tenant_member (user_id) where role = 'owner'` to the D2
  UNIQUE table. Do not change any decision.
- `apps/web/AGENTS.md`: service role key never in `src/`; the only exception is
  `scripts/admin-set-plan.ts`, local only, never imported by app code; protected paths and menu
  logic live in `src/lib/routes.ts`.
- `apps/web/README.md`: pages, admin script, seed.
- `.adw/project.md` Protected: "Never use the service role key in `apps/web` app code (`src/`):
  anon key and the user's session only. The single exception is the local-only
  `scripts/admin-set-plan.ts`, which reads it from `yarn supabase status -o env` and refuses a
  non-local URL." Keep the nine headings and their order.
- `docs/conditional-docs.md`: extend the `apps/web/app_docs/login.md` conditions (host or guest
  profile routing, `admin:set-plan`, the demo seed) and the supabase entries (chat availability,
  reply trigger, reopen).

### 21. Browser review (no E2E suite exists)

- The profile has no E2E and the review is from the diff, plan and test output; `web` is not
  started by ADW. No `e2e/*.md` journey is added: every behaviour is covered by Vitest unit tests,
  the integration test and pgTAP. If a reviewer runs the app by hand at 1280x800: `/host/start`
  shows "List your property" with a business name field; `/dashboard` for the demo owner lists
  "Demo Host" (plan pro) and both units with a chat toggle; `/stay/5eed0000-0000-4000-8000-000000000021`
  shows "Chat with us"; `/stay/5eed0000-0000-4000-8000-000000000022` shows no chat UI; the account
  menu shows "Switch to hosting", "My chats" (after a chat) and "Log out".

### 22. Validation

- Run every command under `Validation Commands`; all must pass with zero regressions.

## Testing Strategy

### Unit Tests

- `src/lib/safe-next.unit.test.ts`: the three issue cases plus variants, all existing cases.
- `src/lib/routes.unit.test.ts`: protected paths, login redirect after logout, host home path,
  account menu items for each profile combination.
- `scripts/admin-set-plan.unit.test.ts`: argument parsing, plan allow-list, local URL guard.
- `scripts/local-supabase-env.unit.test.ts`: status output parsing.

### Test Coverage

- Vitest unit `safe-next.unit.test.ts` (`/..//evil.com`, `/.//evil.com`, `/%2F%2Fevil.com`): catches the open redirect; fails today because `//evil.com` is returned.
- Vitest unit `routes.unit.test.ts`: catches `/host` and `/chats` left unprotected, a logged-out `/dashboard` not sent to `/login`, and wrong menu items; fails without the new module.
- Vitest unit `admin-set-plan.unit.test.ts`: catches the admin script accepting a hosted Supabase URL or an unknown plan.
- Vitest unit `local-supabase-env.unit.test.ts`: catches a parser that misses quoted values (which would silently skip the integration test again).
- Vitest integration `login.integration.test.ts` (runs whenever local Supabase is up, no env file needed): catches a no-membership login not routed to `/host/start`, a listed property missing from `/dashboard`, `chat_available` wrong for a free plan, the seed not loginnable, and the silent skip itself.
- pgTAP `one_owned_tenant.test.sql`: second `create_tenant` refused, staff elsewhere allowed, promotion to a second owner refused; fails without the index.
- pgTAP `chat_availability.test.sql`: the four flag combinations, free-plan refusal even with `chat_enabled`, direct-insert bypass refused, owner cannot change `plan`, owners and staff can toggle `chat_enabled`.
- pgTAP `message.test.sql` additions: a reply to an assistant or host row is refused; fails today (accepted).
- pgTAP `ensure_conversation.test.sql` additions: closed thread reopens and accepts a guest post; `human` and `waiting_for_host` keep their status; fails today (closed row returned, post refused).
- pgTAP `get_public_unit.test.sql` update: `chat_available` column and values.

### Edge Cases

- `next` values: `/..//evil.com`, `/.//evil.com`, `/%2F%2Fevil.com`, `/a/..//evil.com`, `/./\evil.com`, with query and hash; legitimate `/stay/<id>?chat=1` still accepted.
- `create_tenant` race: two concurrent calls by one login; the UNIQUE makes the second fail with 23505 and roll back its tenant.
- Owner steps down to staff in their tenant (allowed while another owner remains), then may own a new tenant.
- `unit_chat_available` on an unknown or deleted unit is false; anon can call it.
- A conversation whose unit was deleted (`property_unit_id` null) is listed under My chats without a link.
- Plan changed back to `free` after a conversation exists: `ensure_conversation` refuses; the stay page hides chat (the agent's own check lands in M1).
- A reply whose target is in another conversation still fails with 23503, not 23514.
- `/dashboard` for staff-only members shows their tenant (membership, not ownership, decides).
- A user who is both host and guest: My chats lists only their own guest threads, never their tenant's guests' threads.
- Admin script with Supabase stopped, an unknown tenant id, a non-local `API_URL`.

## Acceptance Criteria

- `safeNextPath` never returns a value that resolves to another origin or starts with `//` or `/\`; the three issue cases fall back to `/dashboard`.
- `/dashboard` without membership redirects to `/host/start`; `/host/start` creates the tenant and lands on `/dashboard`; a second attempt shows "You already have a host profile" with a link to `/dashboard`.
- Every logged-in page shows the account menu with the right items and a working "Log out"; after logging out `/dashboard` redirects to `/login`.
- `/chats` lists only the caller's own guest conversations.
- `tenant_member` has the partial UNIQUE; `create_tenant` raises `23505 'this login already owns a tenant'`; staff in other tenants still works.
- `property_unit.chat_enabled` exists (default false), owners and staff may change it; `unit_chat_available` and `get_public_unit.chat_available` are true only for `chat_enabled` and a non-free plan; `ensure_conversation` and direct guest inserts refuse otherwise; the unit page shows chat only when available.
- `yarn workspace web admin:set-plan --tenant <id> --plan pro` works against local Supabase and refuses any non-local URL; nothing in `src/` imports it.
- After `yarn supabase db reset`, the demo tenant (plan `pro`), property and two apartment units exist with the documented UUIDs, and `host@test.local` can log in by OTP.
- With local Supabase up, `yarn turbo run test --filter=./apps/web` runs the integration test (no skip message) without `apps/web/.env.development`.
- A reply to a non-guest message is refused with 23514.
- `ensure_conversation` reopens a closed thread and leaves `human` and `waiting_for_host` alone.
- Docs updated as listed; no em-dashes anywhere; `yarn supabase test db` passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - types of pages, helpers, scripts and tests.
- `yarn turbo run lint --filter=./apps/web` - ESLint including the security plugin on the admin script.
- `yarn prettier --check .` - formatting across the repo (SQL, Markdown, TS, JSON).
- `yarn knip` - no dead files or exports after moving `createTenant` and `signOut`; scripts registered.
- `yarn supabase start` - local stack for the database tests and the integration test (idempotent).
- `yarn supabase db reset` - rebuilds the local database from the migrations and the new seed.
- `yarn turbo run test --filter=./apps/web` - unit tests plus the integration test, which must run (not print the skip message) now that the stack is up.
- `yarn supabase test db` - every pgTAP file, including the two new ones, with the seed loaded.
- `yarn turbo run build --filter=./apps/web` - `next build` passes with the layout menu and new routes.
- `yarn turbo run build` - unfiltered build, since `supabase/`, `turbo.json` and `knip.json` changed.
- `yarn workspace web admin:set-plan --tenant 5eed0000-0000-4000-8000-000000000001 --plan pro` - the admin script works against the local stack (idempotent on the seeded value).
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'` - must print nothing (no em-dashes, CI rule).

## Notes

- New dev dependency: `tsx` in `apps/web` (`yarn workspace web add -D tsx`), same version range as the root and the agent app; needed to run the TypeScript admin script.
- Profile change: `.adw/project.md` Protected and `apps/web/AGENTS.md` narrow "never the service role key in apps/web" to app code, because the issue places `admin:set-plan` in the `web` workspace. The script reads the key only from `yarn supabase status -o env` and refuses non-local URLs. Billing (M2) replaces it.
- Beyond the letter of item 4, the guest `conversation_insert_guest` policy also requires chat availability; without it the `ensure_conversation` check is bypassable with a direct PostgREST insert, which defeats the design's "a stranger who lists a property cannot spend model budget". It also now requires `property_unit_id`. The agent's own check (the third of "agent, `ensure_conversation` and the unit page") lands with the agent in M1.
- Plan values: the schema has no CHECK on `tenant.plan`; this work treats anything but `free` as including chat and the admin script accepts `free` and `pro`. A CHECK or a plan table belongs to M2 billing.
- The reply trigger is security invoker on purpose (no cross-tenant probing, RLS errors keep precedence); the reopen helper is security definer on purpose (guests get no conversation UPDATE policy).
- `turbo.json` disables caching only for `web#test`; its outcome depends on whether local Supabase runs, which is not a file input.
- No E2E suite exists; no `e2e/*.md` journey is added because unit, integration and pgTAP tests cover every behaviour deterministically.
