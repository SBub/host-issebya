# host-issebya

Multi-tenant guest agent for hosts: each host (tenant) runs an AI agent for their own listings,
with their own knowledge base, calendars and prices. Guests chat in the app and book through it.

Started 2026-12-09 as a copy of the guest communication agent from `issebya-homes-ai-system`
(that repo keeps running issebya.homes unchanged).

## Status

Design phase. The copied code still assumes a single property and is being reshaped.

- Design: `docs/design/multi-tenant.md`
- What to monitor and why: `docs/design/observability-map.md`
- Old single-tenant schema, kept for reference only (not applied):
  `supabase/legacy-migrations/`

## Layout

- `apps/guest-communication-agent`: the agent (Next.js API routes, Inngest, Vercel AI SDK,
  Supabase with pgvector, Braintrust evals). See its `ENGINEERING.md`.
- `apps/web`: the web app (Next.js App Router): tenant and guest login by email OTP, host
  dashboard, public unit pages. See its `README.md`.
- `packages/dev-stack`: root `yarn dev` (preflight, local Supabase, every dev service in one log
  stream). See its `README.md`.
- `packages/pricing`: pricing helpers (single-property today).
- `packages/test-utils`: shared test helpers for the apps (the stack probe's `probeFetch`). See its
  `README.md`.

## Setup

```bash
corepack enable
yarn install
```

## Run locally

Prerequisites: Docker running, `supabase/signing_keys.json` (see `.adw/project.md`, Install), and
`apps/web/.env.development` and `apps/guest-communication-agent/.env.development` (each copied
from that app's `.env.example` and filled in).

```bash
yarn dev
```

It runs preflight checks (env files, required variables, the agent signing key `kid`, free ports),
starts local Supabase if it is not running, checks the running stack's signing key and applies
pending migrations, then starts in one log
stream:

- web: http://localhost:3011
- agent: port 3005
- Inngest Dev Server: http://localhost:8288

Ctrl+C stops all of it except Supabase; `yarn supabase stop` stops the database.

- One app alone: `yarn dev:web`, `yarn dev:agent` or `yarn dev:inngest` (Inngest Dev Server
  alone, 8288). Run them in separate terminals to stop one service alone (see
  `packages/dev-stack/README.md`).
- WhatsApp tooling (ngrok, webhook gateway, Twilio): `yarn dev:whatsapp`.
- Adding a service (iCal sync worker, Stripe CLI forwarding): one entry in `SERVICES` in
  `packages/dev-stack/src/services.ts`.
