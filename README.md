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
- `packages/pricing`: pricing helpers (single-property today).

## Setup

```bash
corepack enable
yarn install
```
