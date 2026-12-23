# Guest Communication Agent (GCA)

The backend service of the multi-tenant guest agent. It has no pages of its own: `apps/web` stores
guest messages and sends events, and this app does the work as Inngest functions behind one route,
`/api/inngest`.

- **Tenant agent** (`src/tenant-agent/`): answers each guest message in the web chat from the
  unit's facts and the host's knowledge base, checks availability, quotes prices, links to the
  booking page and hands what it cannot answer to the host. See
  `app_docs/tenant-agent-guest-reply.md`.
- **Outbox emails** (`src/outbox/`): sends the queued host and guest emails and the daily and
  waiting-question reminders. See `app_docs/outbox-email-notifications.md`.
- **Bookings** (`src/bookings/`): payment events, expired holds, refunds and host transfers. See
  `app_docs/booking-hold-expiry-refund.md` and `app_docs/booking-transfers.md`.
- **Billing and Connect** (`src/billing/`, `src/connect/`): host subscriptions and payout accounts
  from Stripe events.
- **iCal import** (`src/ical/`): syncs the hosts' calendar feeds. See
  `app_docs/ical-import-sync.md`.
- **Online evals** (`src/online-evals/`, `src/judges/`): scores a sample of real replies. See
  `app_docs/tenant-agent-online-evals.md`.

Stack: Next.js (one API route) + TypeScript, Vercel AI SDK for the model calls, OpenRouter as the
model gateway, Inngest for durable execution, Supabase/Postgres + pgvector for storage and
retrieval, Stripe for payments, Resend for email, OpenTelemetry to Axiom and (optionally)
Braintrust for tracing, Sentry for errors, PostHog for product analytics.

See `ENGINEERING.md` for the technical walkthrough: the reply flow, the durability model, database
access, evaluation and observability.

## Setup and running

See the repo root `README.md` for install, environment variables, and how to
run this app alongside the rest of the monorepo. `.env.example` documents
every variable this app reads and which value each environment uses.

`yarn dev` at the root runs this app with the web app, Inngest and Supabase.

Vercel previews: a preview deployment runs with `NODE_ENV=production`, so the
boot checks that guard production apply to it too. Set these in the Vercel
**Preview** environment, not only Production: `EMAIL_PROVIDER=resend`,
`RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL` (the preview's own web URL or
a staging one), and the Axiom config (`AXIOM_TOKEN`, `AXIOM_DATASET`).
Otherwise the preview fails at startup. See
`app_docs/outbox-email-notifications.md` and `ENGINEERING.md` section 6.

`yarn eval` (from this directory) runs the tenant agent's offline eval suite against the real
model (costs money); see `app_docs/tenant-agent-offline-evals.md`.

The online evals score a sample of real guest replies every hour (see
`app_docs/tenant-agent-online-evals.md`). `yarn eval:online-report [--days <1-90>]` prints the
per-tenant scores, `yarn eval:export-candidates` writes the redacted candidate cases of consenting
tenants as fixture JSON for a human to review, and `yarn eval:consent --tenant <uuid> --on|--off`
sets a tenant's eval consent. All three use the service role key.
