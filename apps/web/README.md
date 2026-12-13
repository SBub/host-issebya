# web

The browser app of host-issebya (Next.js App Router). Hosts and guests log in with their email and
a 6-digit code (Supabase Auth email OTP).

## Pages

- `/login`: email, then the 6-digit code; `?next=` returns to a same-site path after login.
- `/dashboard`: the host's tenants (RLS decides which); a form to create the first tenant.
- `/stay/<unitId>`: public unit and property name; "Chat with us" logs the visitor in first, then
  opens their conversation with the property (an empty thread until M1).

## Local setup

1. `yarn supabase start` from the repository root.
2. Copy `.env.example` to `.env.development` and fill in the API URL and the anon (publishable)
   key from `yarn supabase status`.
3. `yarn workspace web dev` (port 3011, or `PORT`).
4. Read the login codes in Mailpit at `http://127.0.0.1:54534`.

## Tests

`yarn workspace web test` runs the unit tests and an integration test that logs in through OTP
against the local Supabase; the integration test skips when the local stack is not running or
`.env.development` is missing.
