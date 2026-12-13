# Web app: email OTP login, host dashboard and public unit page

**Specifications:**

- specs/issue-8-adw-69444818-sdlc_planner-web-app-email-otp-login.md

## Overview

`apps/web` is the M0.3 browser app (Next.js App Router). Hosts and guests log in with an email
one-time code (OTP); there are no passwords. The app talks to Supabase with the anon key and the
logged-in user's session only (`@supabase/ssr`), never the service role key, so RLS decides every
read and write. Design references: D2, D3 and D4 in `docs/design/multi-tenant.md`.

## Pages

- `/login` (`src/app/login/`): asks for an email, then for the 6-digit code from the email. The
  `?next=` value is passed through `safeNextPath` (`src/lib/safe-next.ts`), which keeps only a
  same-origin path and falls back to `/dashboard` for anything that could leave the site.
- `/dashboard` (`src/app/dashboard/`): the host view. Lists the caller's tenants with
  `from("tenant").select()` and no tenant filter: RLS returns only the tenants the caller belongs
  to. With no tenant yet, it offers a form that calls `create_tenant`. A sign-out action is on the
  page.
- `/stay/[unitId]` (`src/app/stay/[unitId]/`): the public unit page. The unit id is checked with
  `isUuid` (a bad id is a 404) and the unit is read through `get_public_unit`, so it works without
  a session. "Chat with us" is a server action that sends a visitor without a session to
  `/login?next=/stay/<unitId>`, then calls `ensure_guest` and `ensure_conversation`. A logged-in
  guest with a conversation sees its messages; sending arrives in M1.
- The proxy (`src/proxy.ts`, the Next 16 successor of `middleware.ts`, calling
  `updateSession` in `src/lib/supabase/proxy.ts`): refreshes the session cookies on every request
  and redirects a visitor without a session away from `/dashboard` to `/login?next=...`.

## OTP flow

1. `sendCode` (server action) calls `supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true } })`.
   Supabase emails a 6-digit code.
2. `verifyCode` (server action) checks the code is six digits, then calls
   `supabase.auth.verifyOtp({ email, token, type: "email" })`, which sets the session cookie.
3. The action redirects to `safeNextPath(next, "/dashboard")`.

Everything runs in server actions; no client component writes to Supabase.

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
  the caller's conversation with the unit's property; idempotent on the D2 UNIQUE
  `conversation (guest_id, property_id)`, so a double click or two tabs never create a second row.

The browser sends only the unit id; `tenant_id` and `property_id` come from the database. The
M0.2 guest policies decide what the caller may insert and read.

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

## Tests and how to run them

- Unit: `src/lib/safe-next.unit.test.ts` (the `?next=` sanitiser).
- Integration: `tests/integration/login.integration.test.ts`, with helpers in
  `tests/integration/local-supabase.ts`. Covers OTP login end to end, host tenant isolation and the
  guest flow through the real API and session. Codes are read from Mailpit at
  `http://127.0.0.1:54534` (`SUPABASE_MAILPIT_URL` overrides it). It runs only against a local
  stack (`127.0.0.1` or `localhost`) and skips with a message when local Supabase is down or
  `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` are unset (values from
  `yarn supabase status`).
- pgTAP: `supabase/tests/ensure_guest.test.sql`, `supabase/tests/ensure_conversation.test.sql`,
  `supabase/tests/get_public_unit.test.sql`.

Commands:

- `yarn turbo run test --filter=./apps/web` (unit and integration)
- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` (pgTAP, local stack only)
