# Guest Communication Agent (GCA)

A WhatsApp agent for issebya.homes, a real short-term rental business. It talks
to guests directly: pricing, availability, property Q&A, and booking-link
handoff, with a human owner kept in the loop (via `apps/telegram-router`) for
anything that touches money or needs a judgment call the model shouldn't make
alone. Live in production since 2026-07-21, and on a real WhatsApp Business
number (`+351968011894`) since 2026-09-21; the Twilio WhatsApp Sandbox is now
dev-only.

Stack: Next.js (API routes) + TypeScript, Vercel AI SDK for the model loop,
OpenRouter as the model gateway, Inngest for durable execution,
Supabase/Postgres + pgvector for storage and retrieval, Braintrust for
evals/prompt management/tracing, Vercel Sandbox for isolated code execution,
Twilio for WhatsApp transport, Telegram for owner notifications and approvals.

See `ENGINEERING.md` for the full technical walkthrough: the tool-calling
loop, the durability model, where and why humans intercept the agent, how
generated code is sandboxed, and how the whole thing is evaluated before it
ships.

`src/tenant-agent/` is the multi-tenant guest reply agent (agent token, `guest-reply` and its sweeper); see `app_docs/tenant-agent-guest-reply.md`.

## Setup and running

See the repo root `README.md` for install, environment variables, and how to
run this app alongside the rest of the monorepo. `.env.example` documents
every variable this app reads and which value each environment uses.

`yarn dev` at the root runs this app with the web app, Inngest and Supabase;
`yarn dev:whatsapp` adds the WhatsApp tooling (webhook gateway, ngrok).

Twilio: dev talks to the WhatsApp Sandbox through the ngrok webhook gateway
(`docs/ngrok-webhook-gateway-sop.md`); production uses the real WhatsApp
Business sender on the Vercel domain. How that sender was provisioned, and
the gotchas along the way, are in `docs/twilio-whatsapp-sender-sop.md`.

Vercel previews: a preview deployment runs with `NODE_ENV=production`, so the
boot checks that guard production apply to it too. Set these in the Vercel
**Preview** environment, not only Production: `EMAIL_PROVIDER=resend`,
`RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL` (the preview's own web URL or
a staging one), and the Axiom config (`AXIOM_TOKEN`, `AXIOM_DATASET`).
Otherwise the preview fails at startup. See
`app_docs/outbox-email-notifications.md` and `ENGINEERING.md` section 8.

`yarn embed` (from this directory) chunks and embeds `knowledge-base/*.md`
into the `documents` table. It loads `.env.development`, so it targets the
local Supabase stack.

`yarn eval` (from this directory) runs the tenant agent's offline eval suite against the real
model (costs money); see `app_docs/tenant-agent-offline-evals.md`.

The online evals score a sample of real guest replies every hour (see
`app_docs/tenant-agent-online-evals.md`). `yarn eval:online-report [--days <1-90>]` prints the
per-tenant scores, `yarn eval:export-candidates` writes the redacted candidate cases of consenting
tenants as fixture JSON for a human to review, and `yarn eval:consent --tenant <uuid> --on|--off`
sets a tenant's eval consent. All three use the service role key.
