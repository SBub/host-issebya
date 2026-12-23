# Web app: email OTP login, host dashboard and public unit page

**Specifications:**

- specs/issue-8-adw-69444818-sdlc_planner-web-app-email-otp-login.md
- specs/issue-19-adw-47bcedd1-sdlc_planner-open-redirect-profiles-chat-optin.md
- specs/issue-24-adw-20e1288c-sdlc_planner-guest-message-insert-recheck-chat-rules.md
- specs/issue-21-adw-5dbe6c7d-sdlc_planner-handle-auth-errors-jwt-skew.md
- specs/issue-44-adw-d0c8f3fa-sdlc_planner-one-conversation-per-unit.md
- specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md
- specs/issue-270-adw-4eb9e5a1-sdlc_planner-posthog-analytics-consent.md

## Overview

`apps/web` is the M0.3 browser app (Next.js App Router). Hosts and guests log in with an email
one-time code (OTP); there are no passwords. The app talks to Supabase with the anon key and the
logged-in user's session only (`@supabase/ssr`), never the service role key, so RLS decides every
read and write. Design references: D2, D3 and D4 in `docs/design/multi-tenant.md`.

## Pages

- `/login` (`src/app/login/`): asks for an email, then for the 6-digit code from the email. The
  `?next=` value is passed through `safeNextPath` (`src/lib/safe-next.ts`), which keeps only a
  same-origin path and falls back to `/dashboard` for anything that could leave the site.
- `/dashboard` (`src/app/dashboard/`): the host view. Lists the caller's tenants through
  `loadMemberTenants` (`src/lib/profiles.ts`), a `from("tenant").select()` with no tenant filter:
  RLS returns only the tenants the caller belongs to. A login with no tenant is redirected to
  `/host/start` (`hostHomePath(0)`). Each tenant shows its plan and its units, each with a
  guest messages switch (`src/app/dashboard/chat-switch.tsx`) that works on every plan. Its label
  (`chatSwitchLabel`, `src/lib/chat-switch-label.ts`) says who answers: "Guest messages (you answer
  in your Inbox)" on `free`, "AI assistant" on every other plan. The switch calls the server action
  `setChatEnabled` (`src/app/dashboard/actions.ts`), which sends only the unit id and updates `property_unit.chat_enabled` as the logged-in user; RLS
  lets only owners and staff of the unit's tenant change it.
- `/host/start` (`src/app/host/start/`): "List your property". A form takes a business name (1 to
  200 characters) and the server action `listProperty` calls `create_tenant`, then redirects to
  `/dashboard`. A login that already owns a tenant sees "You already have a host profile" with a
  link to the dashboard, both on page load (`ownsTenant`) and when `create_tenant` answers 23505
  "this login already owns a tenant".
- `/chats` (`src/app/chats/page.tsx`): "My chats", the guest inbox in two panes (issue #253). It
  lists the caller's own conversations, filtered by their own `guest_id` (so the threads of a
  tenant they host stay out), with the unit names from `get_public_unit`; a deleted unit shows
  "Unit no longer listed". `/chats` redirects to the newest conversation, `?list=1` shows the list
  alone, and without a guest profile or a conversation it shows "No conversations yet". A
  `get_public_unit` error goes through `failOnDbError`. See `guest-chats-inbox.md`.
- `/stay/[unitId]` (`src/app/stay/[unitId]/`): the public unit page. The unit id is checked with
  `isUuid` (a bad id is a 404) and the unit is read through `get_public_unit`, so it works without
  a session. "Chat with us" shows only when `get_public_unit` returns `chat_available`. It is a
  server action that sends a visitor without a session to `/login?next=/stay/<unitId>`, then
  calls `ensure_guest` and `ensure_conversation`; when `ensure_conversation` answers any 42501
  (matched by code, not by message text: chat not available for the unit, or the caller is a
  member of its tenant) or `PT429` (a 4th new conversation in 24 hours, issue #267) it redirects
  back to the stay page, which reads the unit again and shows no chat, "This is your property" or
  the chat button. A logged-in guest with a conversation sees its messages;
  sending arrives in M1.
- The proxy (`src/proxy.ts`, the Next 16 successor of `middleware.ts`, calling
  `updateSession` in `src/lib/supabase/proxy.ts`): refreshes the session cookies on every request
  and sends a visitor without a session on a protected path to `/login?next=...`
  (`loginRedirectFor` in `src/lib/routes.ts`).

## Host and guest profiles

One login can be both a host and a guest: a host is a login with an owner `tenant_member` row
(at most one owned tenant per login), a guest is a login with a `guest` row. Nothing else marks a
profile.

- `src/lib/routes.ts` holds the pure routing decisions shared by the proxy, the pages and the
  tests: the protected prefixes `/dashboard`, `/host` and `/chats` (`loginRedirectFor`), where a
  host lands (`hostHomePath`: `/dashboard` with a membership, `/host/start` without), and the
  account menu links (`accountMenuItems`).
- `src/lib/profiles.ts` holds the data loaders (`loadMemberTenants`, `isMember`, `ownsTenant`,
  `loadGuestProfile`, `hasGuestProfile`). Every query runs as the logged-in user; the `user_id`
  filters are required because members also see other memberships and guests of their tenant.
- The account menu (`src/app/account-menu.tsx`) is rendered by the root layout on every page and
  renders nothing without a session. It shows, in one wrapping row, the email, "Switch to hosting" (`/dashboard`) for a
  member or "List your property" (`/host/start`) otherwise, "My chats" (`/chats`) when the login
  has a guest profile, and "Log out". Markup: `app_docs/ui-shell.md`.
- Log out is the server action `signOut` in `src/app/account/actions.ts`: it signs out and
  redirects to `/login`.
- Open redirect fix: every `?next=` value goes through `safeNextPath` (`src/lib/safe-next.ts`). It
  refuses anything not starting with a single `/`, any control character, whitespace or
  backslash, and any path that leaves the site once resolved; it then re-checks the normalized
  path, so a dot-segment trick like `/..//evil.com` (which resolves to `//evil.com`) falls back to
  the default too.

## Admin plan script

```sh
yarn workspace web admin:set-plan --tenant <uuid> --plan free|pro
```

- Plans are `free` and `pro`. The plan decides who answers a guest, not whether chat is available: on
  `free` the host answers in the Inbox, on any other plan the AI assistant answers first.
- `scripts/admin-set-plan.ts` is the only place in `apps/web` that uses the service role key. It
  reads it only from `yarn supabase status -o env` (through `scripts/local-supabase-env.ts`),
  never from an env file, and refuses a URL that is not `127.0.0.1` or `localhost`.
- Argument parsing is in `scripts/admin-set-plan-args.ts`. The script lives in `scripts/` and is
  never imported by `src/`. Stripe billing is now the normal path; this is a support tool
  (`app_docs/host-billing.md`).
- When the tenant has a `tenant_subscription` that grants `pro`, the script prints a warning to
  stderr (the next webhook may overwrite the plan) and still applies the update.

## Demo seed and click-through

`supabase/seed.sql` (loaded by `yarn supabase db reset`, local only) creates a clickable demo
tenant with fixed UUIDs, mirrored in `tests/integration/demo-seed.ts`:

| What              | UUID                                   | Details                                   |
| ----------------- | -------------------------------------- | ----------------------------------------- |
| host user         | `5eed0000-0000-4000-8000-0000000000a1` | `host@test.local`, logs in by email OTP   |
| tenant            | `5eed0000-0000-4000-8000-000000000001` | "Demo Host", plan `free`                  |
| property          | `5eed0000-0000-4000-8000-000000000011` | "Demo House", `Europe/Lisbon`             |
| unit with chat    | `5eed0000-0000-4000-8000-000000000021` | "Sea View Apartment", `chat_enabled` true |
| unit without chat | `5eed0000-0000-4000-8000-000000000022` | "Garden Apartment", `chat_enabled` false  |

`guest@test.local` is not seeded: the OTP login creates it.

Click-through:

1. `yarn supabase db reset`.
2. Log in as `host@test.local` with the code from Mailpit (`http://127.0.0.1:54534`).
3. Open `/dashboard`: "Demo Host", plan `free`, both units with their chat toggles.
4. Open `/stay/5eed0000-0000-4000-8000-000000000021` (shows "Chat with us", also on `free`) and
   `/stay/5eed0000-0000-4000-8000-000000000022` (no chat).
5. Log out, log in as `guest@test.local` and press "Chat with us" on the first unit.

## OTP flow

1. `sendCode` (server action) calls `supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } })`.
   Supabase emails a 6-digit code.
2. `verifyCode` (server action) checks the code is six digits, then calls
   `supabase.auth.verifyOtp({ email, token, type: "email" })`, which sets the session cookie.
3. The action redirects to `safeNextPath(next, "/dashboard")`.

Everything runs in server actions; no client component writes to Supabase.

## Analytics consent at login and sign-out

Issue #270; the consent states and the events are in [analytics.md](analytics.md).

- After `verifyOtp` succeeds, `verifyCode` calls `syncConsentAtLogin`
  (`src/lib/analytics-consent-store.ts`): a choice on the profile is copied to the
  `analytics_consent` cookie; without one, the cookie's choice is saved to the profile.
- `signOut` and the proxy's `/auth/session-expired` both delete the `analytics_consent` cookie, so
  the next person on a shared device is asked again and never inherits the choice.
- Failures are logged and never block a login or a sign-out.
- The login card links to `/privacy`.

## Migration and its four functions

`supabase/migrations/20261213161036_web_login_functions.sql`:

- `public.get_public_unit(unit_id)`: granted to `anon` and `authenticated`. Returns ids and names
  only (unit id and name, property id and name) for one unit by id. There is no published flag
  until M1, so every unit is readable by id; M1 adds the flag and the filter.
- `private.unit_location(unit_id)`: the tenant and property of a unit, read without RLS, used only
  by `ensure_conversation`. The `private` schema is not exposed through PostgREST.
- `public.ensure_guest(name)`: authenticated, security invoker. Creates the caller's `guest` row
  once and returns it; idempotent on the D2 UNIQUE `guest (user_id)`, and never overwrites an
  existing name.
- `public.ensure_conversation(property_unit_id)`: authenticated, security invoker. Opens or returns
  the caller's conversation about that unit; idempotent on the D2 UNIQUE
  `conversation (guest_id, property_unit_id)` (migration 20261215104621), so a double click or two tabs never create a second row.

The browser sends only the unit id; `tenant_id` and `property_id` come from the database. The
M0.2 guest policies decide what the caller may insert and read.

`supabase/migrations/20261214081135_host_profiles_chat_opt_in.sql` (issue #19) changes two of
them:

- `get_public_unit` also returns `chat_available` (the unit has `chat_enabled` and its tenant's
  plan was not `free`). The return type changed, so the function was dropped and recreated. Since
  `supabase/migrations/20261223115704_free_plan_guest_messaging.sql` (issue #267) it is the unit's
  `chat_enabled` alone, on every plan.
- `ensure_conversation` refuses a unit without chat available with 42501 "chat is not available
  for this unit".

`supabase/migrations/20261214094327_hosts_no_self_chat_drop_closed_status.sql` (issue #22) changes
`ensure_conversation` again: it no longer reopens (there is no `closed` status) and refuses a
member (owner or staff) of the unit's tenant with 42501 "a host cannot chat on their own
property". `/stay/<unitId>` checks `isOwnUnit` (`src/lib/profiles.ts`: the caller can select the
unit through RLS, which only members can) and skips the guest reads for a member; `stayChatView`
(`src/lib/stay-view.ts`) picks `own`, `none` or `start`, and `own` shows "This is your property"
(`OWN_PROPERTY_TEXT`) instead of the chat. `startChat` redirects to `/chats/<conversationId>` on
success (issue #253) and back to the stay page on any 42501 from `ensure_conversation`, matched by code and not by message text (issue #24), so a
reworded or new 42501 refusal needs no web change. `PT429`, the limit on new conversations (issue
#267), also redirects back to the stay page; see `guest-messages.md`.

`supabase/migrations/20261216225247_availability_quote_follow_ups.sql` (issue #114) recreates
`get_public_unit` adding `timezone` (the property's IANA zone, used by `/stay/<unitId>` for
"today") and `has_calendar_feeds` (whether the unit has any calendar feed, used for the
unconfirmed calendar notice; never a feed URL or id).

Details (`unit_chat_available`, the guest insert policy, the reply trigger, the member refusal)
are in `supabase/app_docs/guest-conversation-agent-rls.md`.

## Why the public read is a function

- RLS limits rows, not columns.
- Guests and members share the `authenticated` role, so a select policy on `property_unit` (or a
  `security_invoker` view over it, which needs that policy underneath) would expose
  `ical_export_token`, prices, embeddings and hashes to every logged-in guest.
- A `security definer` view is ruled out by D4.
- Keyed by id, the function returns one unit and cannot list every tenant's units.

## Email template caveat

`supabase/templates/magic_link.html` and `supabase/templates/confirmation.html` carry
`{{ .Token }}` (the code, no link). They are wired in `supabase/config.toml` under
`[auth.email.template.magic_link]` and `[auth.email.template.confirmation]`.

- A running local stack loads templates only on a fresh start; `yarn supabase start` reuses a
  running one, so restart it to pick up a template change. CI starts fresh.
- The integration test copes with the old template: when the email has no code it logs in through
  the token hash and warns.
- A hosted project would need the same templates configured there. That is not done: this
  repository is never linked to a hosted project.

## Auth errors and a broken session

- `isAuthError` (`src/lib/auth-errors.ts`) is true for HTTP 401 or a PostgREST code `PGRST301`,
  `PGRST302` or `PGRST303` (a rejected JWT: expired, bad signature, issued at future). Such an
  error means the session is unusable, not an application fault.
- `failOnDbError(result, what)` (`src/lib/supabase/db-failure.ts`) is the single way a loader,
  page or server action fails on a Supabase error. On an auth error it reads the current path from
  the `x-current-path` request header and redirects to `sessionExpiredPath(current)`
  (`src/lib/routes.ts`): `/auth/session-expired?next=<path>`, with `next` passed through
  `safeNextPath` (fallback `/dashboard`).
- Every other error still throws `Error("<what>: <message>")`, as before, so real faults reach the
  error boundary and the logs.
- `/auth/session-expired` (`SESSION_EXPIRED_PATH`) has no page: the proxy
  (`src/lib/supabase/proxy.ts`) answers it, signs the session out (`scope: "local"`, which clears
  the auth cookies) and redirects to `/login?next=...`.
- The proxy sets the `x-current-path` header (`CURRENT_PATH_HEADER`) on every request from
  `pathname + search`, overwriting any value the browser sent, because Server Components cannot
  read the path themselves.
- Unchanged: a failed `getUser()` on a protected path in the proxy still redirects to
  `/login?next=...` without clearing the cookie.
- Tests: `src/lib/auth-errors.unit.test.ts`, `src/lib/routes.unit.test.ts`,
  `tests/integration/auth-errors.integration.test.ts`.

## JWT issued at future (PGRST303)

- Local stack: PostgREST 16.1 (from `docker exec supabase_rest_host-issebya postgrest --version`),
  Supabase CLI 2.116.0; CLI 3.6.0 is available.
- No JWT clock skew key exists in `supabase/config.toml` or in the PostgREST configuration, so the
  tolerance cannot be configured locally.
- Source: https://supabase.com/kb/troubleshooting/postgrest-error-pgrst303-jwt-issued-at-future-dc3630.
  The KB says the fix landed in PostgREST 14.18; the error is still seen on 16.1.
- Explanation: PostgREST compares a token's `iat` against a cached clock that only advances once
  per second, so a token minted (for example by a session refresh) and used within the same second
  can look issued in the future and is rejected with 401 `PGRST303` "JWT issued at future". The
  same request a moment later succeeds.
- Decision: the 3.x CLI upgrade is not taken (a major upgrade, out of scope for issue 21); no CLI
  bump at all, and `supabase/config.toml` is not changed.
- Mitigation: `retryIssuedAtFuture` (`src/lib/supabase/retry-fetch.ts`), wired as the
  `global.fetch` of the server client (`src/lib/supabase/server.ts`). It retries a request once,
  and only when the response is 401 with code `PGRST303` and a message matching "issued at
  future" (`isIssuedAtFuture` in `src/lib/auth-errors.ts`). It waits until the second after the
  token's `iat` (decoded from the Bearer token without verification), capped at 1000 ms, then
  sends the same request again. Any other response, a streamed body, or a second `PGRST303` is
  returned untouched; a second failure then goes through `failOnDbError` as an auth error.
- Test: `src/lib/supabase/retry-fetch.unit.test.ts`.

## Tests and how to run them

- Unit: `src/lib/safe-next.unit.test.ts` (the `?next=` sanitiser), `src/lib/routes.unit.test.ts`
  (protected paths, host landing, account menu), `scripts/admin-set-plan.unit.test.ts` (argument
  parsing) and `scripts/local-supabase-env.unit.test.ts` (status parsing, local URL check).
- Integration: `tests/integration/login.integration.test.ts`, with helpers in
  `tests/integration/local-supabase.ts`.
  Covers OTP login end to end, host tenant isolation, the guest flow, routing a new login to
  "List your property", an existing host's login and log out, through the real API and session.
  The host login, the guest flow and the other chat flows run on a fixture tenant created by
  `tests/integration/fixture-tenant.ts` and deleted in `afterAll`; the file reads no seeded row.
- How the integration test finds the stack: it uses `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_ANON_KEY` when both are set (for example from `apps/web/.env.development`);
  otherwise it reads `API_URL`, `ANON_KEY` and the Mailpit URL from `yarn supabase status -o env`
  through `scripts/local-supabase-env.ts`, so no env file is needed. The test code never reads
  the service role key; only `tests/integration/fixture-tenant.ts` reads it from
  `yarn supabase status -o env`, to create and delete the fixture (see
  [integration-test-fixture.md](integration-test-fixture.md)). It runs only when the API and
  Mailpit URLs are local (`127.0.0.1` or `localhost`) and
  `/auth/v1/health` answers; otherwise it skips with "Skipping web integration test: local
  Supabase is not running (yarn supabase start)". Codes are read from Mailpit
  (`http://127.0.0.1:54534` by default, `SUPABASE_MAILPIT_URL` overrides it).
- `turbo.json` sets `web#test` to `cache: false`: the result depends on whether local Supabase is
  running, which Turborepo cannot see, so a cached skip must never stand in for a real run.
- pgTAP: `supabase/tests/ensure_guest.test.sql`, `supabase/tests/ensure_conversation.test.sql`,
  `supabase/tests/get_public_unit.test.sql`, `supabase/tests/chat_availability.test.sql`.

Commands:

- `yarn turbo run test --filter=./apps/web` (unit and integration)
- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` (pgTAP, local stack only)
