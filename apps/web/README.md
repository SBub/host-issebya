# web

The browser app of host-issebya (Next.js App Router). Hosts and guests log in with their email and
a 6-digit code (Supabase Auth email OTP).

## Pages

- `/login`: email, then the 6-digit code; `?next=` returns to a same-site path after login.
- `/dashboard`: the host's tenants (RLS decides which) and their units, each with a guest
  messages switch (on Free the host answers, on a paid plan the AI assistant answers first); a
  login with no tenant goes to `/host/start`.
- `/host/start`: "List your property", creates the login's one host tenant.
- `/dashboard/plan`: owner only, the plan and usage, "Upgrade to Pro" (Stripe Checkout) and
  "Manage billing" (Customer Portal).
- `/chats`: "My chats", the login's own conversations as a guest.
- `/stay/<unitId>`: public unit and property name; "Chat with us" (only when the host turned
  guest messages on, on any plan) logs the visitor in first, then opens their conversation with the
  property (an empty thread until M1).
- `/privacy`: public privacy note; with a PostHog key it also shows the analytics choice and lets
  anyone change it.
- The account menu on every page (when logged in) switches between hosting and "My chats" and
  logs out.
- Every page has a top bar (the product name and the account menu); dashboard pages also have the
  navigation row (Dashboard, Inbox and, when allowed, Bookings, Payouts, Plan).

## Local setup

1. `yarn supabase start` from the repository root.
2. Copy `.env.example` to `.env.development` and fill in the API URL and the anon (publishable)
   key from `yarn supabase status`.
3. `yarn dev` from the repository root runs the whole app (web, agent, Inngest, local Supabase);
   `yarn dev:web` runs this app alone (port 3011, or `PORT`).
4. Read the login codes in Mailpit at `http://127.0.0.1:54534`.

Billing needs `STRIPE_SECRET_KEY` (a test key), `STRIPE_PRICE_PRO`, `STRIPE_WEBHOOK_SECRET` and
`WEB_APP_URL` in `.env.development`; the steps are in
[`app_docs/host-billing.md`](app_docs/host-billing.md).

Product analytics (PostHog) uses `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST`. An empty
key means analytics is off, with no consent banner; the PostHog setup and the event list are in
[`app_docs/analytics.md`](app_docs/analytics.md).

`yarn supabase db reset` loads a local demo tenant from `supabase/seed.sql`: log in as
`host@test.local`. The fixed UUIDs and a click-through are in
[`app_docs/login.md`](app_docs/login.md).

## Admin script

```sh
yarn workspace web admin:set-plan --tenant <uuid> --plan free|pro
```

Sets a tenant's plan on the local Supabase (on `free` the host answers guests in the Inbox, on
`pro` the AI assistant answers first). Local only: it reads the
service role key from `yarn supabase status -o env` and refuses any non-local URL.

## Tests

`yarn workspace web test` runs the unit tests and an integration test that logs in through OTP
against the local Supabase. Without `.env.development` it reads the local stack from
`yarn supabase status -o env`; it skips when the local stack is not running.

The integration tests that chat run on a fixture tenant they create and delete themselves
(`tests/integration/fixture-tenant.ts`), so a run leaves no rows in the local database. See
`app_docs/integration-test-fixture.md`.

`yarn workspace web e2e` runs the Playwright browser tests against a production build and the local
Supabase. Setup, variables and cleanup: [`app_docs/e2e.md`](app_docs/e2e.md).
