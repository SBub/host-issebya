# host-issebya

An AI guest assistant and direct booking platform for small holiday-rental hosts.
Each host gets an AI agent that answers guests from the host's own facts and calendar, and guests
can book and pay directly. It is multi-tenant: many hosts share one platform, and each host's data
is isolated from every other host by the database itself.

## Who it is for and what problem it solves

| Who                                                                  | Their problem                                                                                                                                     | What the product does                                                                                                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The host** (1 to 5 units, often listed on other booking sites too) | Most of a small host's time goes into answering guest messages, and most questions repeat: check-in time, parking, Wi-Fi, "is it free in March?". | An AI assistant answers from the host's own knowledge base, calendar and prices, at any hour. Only questions it cannot answer reach the host's Inbox. |
| **The guest**                                                        | Wants a quick, correct answer and a simple way to book.                                                                                           | Answers in seconds, availability and prices taken from the database (never invented), booking and card payment on the same site.                      |
| **The platform**                                                     | Earns a fee per booking, so it loses money when guest and host move to direct contact (leakage).                                                  | All contact stays on the platform: the host's phone number or email is never shared, and the guest can always message the host through the platform.  |

**The competitive position:** the platform fee is **10 percent of the price the guest sees**,
taken from the host's side. A host who lists here at a slightly higher price than elsewhere
receives the same amount, while the guest pays less than on platforms that add a guest service
fee on top. The unit form shows this when the host sets a price: "Guests see €108.00 · You
receive €97.20", and it can suggest the price that pays a target amount.

## What it does

For guests:

- **Chat with the host's AI assistant** on a listing page (Pro plan). It answers from the host's
  own knowledge base and unit facts (check-in time, house rules, parking, Wi-Fi). On the Free plan
  the guest's message goes straight to the host's Inbox instead.
- **Ask "is it free?" and "how much?"** The answer comes from the database: busy dates and
  seasonal prices, in whole cents. The model never makes up a date or a price.
- **Book and pay by card** with Stripe Checkout. The nights are held while the guest pays, and the
  booking is confirmed by Stripe's signed webhook.
- **Get emails** when a stay is confirmed, cancelled or refunded, and when the host answers. The
  chat says so: "We'll email you when they answer."

For hosts:

- **Handover when the AI does not know.** The question goes to the host's inbox and the host gets
  an email. The host's answer appears live in the guest's chat and is saved to the knowledge base,
  so the agent can answer it next time. If nobody answers, the host gets one digest email after 2
  hours and 12 hours, then at most one a day.
- **See the fee before listing.** The price form shows what guests see and what the host
  receives after the 10 percent platform fee, and suggests the price that pays a target amount.
- **Calendar sync with Airbnb and Booking.com** through iCal: import busy dates every 15 minutes,
  and export the platform's own bookings as an iCal feed. Conflicts between an imported booking
  and a confirmed direct booking are detected and shown to the host.
- **Payouts with Stripe Connect.** The host connects a Stripe account through Stripe's
  own onboarding. The platform pays the host out after check-out, minus the platform fee.
- **Keep the knowledge base fresh.** Entries not confirmed for 6 months show "To review" with a
  **Still true** button, and the host gets one email a month listing them.
- **Cancel and refund.** The host can cancel a booking, and the guest gets a full refund.
- **Dashboard:** properties and units, knowledge base, inbox, bookings, payouts, and the host's
  plan with usage limits (Stripe Billing).

## Requirements and whether the system meets them

| Kind            | Requirement                                                                       | Met?                   | Evidence                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Hard guarantee  | No two paid bookings for the same nights of one unit                              | Yes                    | A Postgres exclusion constraint on held and confirmed bookings; pgTAP tests with concurrent holds.                                        |
| Hard guarantee  | A payment, refund or payout is applied exactly once, even with retries            | Yes                    | Stripe event ids stored with a primary key, Stripe idempotency keys, database snapshots; tests replay events.                             |
| Hard guarantee  | No host can read or change another host's data                                    | Yes                    | Row-level security on every tenant table; pgTAP isolation tests; the isolation eval category passes 15 of 15.                             |
| Hard guarantee  | The AI never invents availability or prices                                       | Yes, by design         | Availability and prices come only from database tools in integer cents, and a guard compares the reply's claims with them before sending. |
| Hard guarantee  | Guest and host contact details stay on the platform                               | Partly                 | The platform never shows them; a host or guest can still type a phone number in a message (detection is planned).                         |
| Soft target     | A booking is refused if the unit's calendar was not synced in the last 30 minutes | Yes                    | Checked inside the hold function.                                                                                                         |
| Soft target     | An AI reply in about 5 to 30 seconds                                              | Not measured yet       | `llm_call` records the start and end of every model call; no load test yet.                                                               |
| Scale, year one | 200 hosts, 1,000 units                                                            | Estimated              | Back-of-envelope below; a load test at 10 times this traffic is on the "next" list.                                                       |
| Traffic         | about 20,000 guest messages a day, peak about 1.5 per second                      | Estimated              | As above.                                                                                                                                 |
| Concurrency     | about 30 AI replies running at the same time                                      | Estimated              | Each reply runs as durable Inngest steps; not yet load-tested.                                                                            |
| Database load   | about 45 queries per second at peak                                               | Estimated              | A few percent of what one small Postgres serves.                                                                                          |
| Storage         | about 30 GB of messages a year, about 50,000 knowledge base vectors (300 MB)      | Estimated              | Fits one machine; the vector index fits in memory.                                                                                        |
| Calendar sync   | 3,000 iCal feeds polled every 15 minutes, about 3.3 fetches per second            | Built, not load-tested | A 15 minute sync per feed; not yet tested at 3,000 feeds.                                                                                 |

### The back-of-envelope math

- Units: 200 hosts x 5 units on average = 1,000 units.
- Messages: 1,000 units x 20 messages a day = 20,000 messages a day.
- Peak rate: guests write mostly in about 12 waking hours, so 20,000 / 43,200 s = about 0.46 per
  second. Busy hours are about 3 times that, so the peak is about 1.5 messages per second.
- Concurrency (Little's law): 1.5 new replies per second x about 20 seconds per reply = about 30
  replies in progress at once.
- Database work: about 20 to 30 small indexed queries per reply x 1.5 per second = about 45
  queries per second.
- Storage: about 40,000 message rows a day (with tool messages) x about 2 KB = about 80 MB a day,
  about 30 GB a year.

### Why one Postgres primary is enough

A small Postgres (2 vCPUs) serves thousands of simple indexed queries per second. 45 queries per
second is a few percent of that, and even 10 times the traffic (about 450 queries per second) fits.
30 GB a year fits on one machine, and the vector index fits in memory. So there is no partitioning
or sharding. The real limits are elsewhere:

- **Connections:** serverless functions can open many connections, and Postgres allows only a few
  hundred. Database access goes through Supabase's HTTP Data API or the pooler.
- **Model cost and latency:** the model call dominates cost and response time, so plans and usage
  limits per host matter more than database tuning.
- **Availability and data loss** are handled with a standby replica and point-in-time recovery,
  not with more primaries. The standby replica is on the "next" list below.

## Product decisions

| Decision                      | Choice                                                                                                                                                                                                                                                                                    | Trade-off                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| How the platform earns        | A 10 percent fee per booking, snapshotted on each booking, plus a paid plan for the AI assistant.                                                                                                                                                                                         | A booking's fee never changes after it is made, even when the rate changes.                             |
| What the plans include        | **Free:** listings, calendars, bookings, payments, payouts, and guest messaging straight to the host's Inbox. **Pro:** the AI assistant, with a monthly number of replies included.                                                                                                       | Free hosts answer by hand, which is slower; that is also the reason to upgrade.                         |
| No direct contact             | Guests and hosts talk only through the platform.                                                                                                                                                                                                                                          | Some guests want a phone number; check-in day contact is a later decision.                              |
| When the host does not answer | One digest email per host after 2 hours and 12 hours, then at most one a day for a week, restarting when the host answers.                                                                                                                                                                | Fewer, more useful emails instead of one per question.                                                  |
| Stale knowledge               | Entries not confirmed for 6 months are marked "To review", with one email a month.                                                                                                                                                                                                        | A monthly digest is slow, but nothing is urgent about an entry getting old; the badge shows it at once. |
| Abuse and prompt injection    | Assume an injection sometimes succeeds and make it harmless: the assistant reads only its tenant's data, cannot change bookings or prices, and a code check withholds any reply that contains another unit's access code. A rate limit in the database caps guest messages on every plan. | Some honest questions go to the host instead of being answered.                                         |
| Analytics                     | PostHog, only after consent; cookieless counts before a choice and after Decline. Emails and money never depend on analytics.                                                                                                                                                             | Without consent there are no per-person funnels.                                                        |

## Product metrics

Each metric has a question, a source and an action. Most come from the app's own tables, so they
need no tracking consent. There is no production traffic yet: these are definitions and queries
ready to run, not results.

| Metric                                               | Question it answers                                                                                                                   | Source                                                                         | Status                                | What it teaches, what we do                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Assistant resolution rate** (north star candidate) | What share of guest questions does the assistant answer without the host?                                                             | `message`, `unanswered_question`                                               | Measurable now                        | The value of Pro in the host's terms. A falling rate points to knowledge base gaps.                |
| Top handed-off questions                             | What do guests ask that the assistant cannot answer?                                                                                  | `unanswered_question.question`                                                 | Measurable now                        | Which entries hosts should add; the host's answer can be saved to the knowledge base in one click. |
| Host response time (median, 90th percentile)         | How long do guests wait for a human?                                                                                                  | `unanswered_question.created_at`, `answered_at`                                | Measurable now                        | Whether reminders work; later a "usually responds within N hours" badge.                           |
| AI cost per reply and per host                       | What does a reply cost us, and which hosts are expensive?                                                                             | `llm_call.cost_usd`, `usage_event`                                             | Measurable now                        | Pricing: the cost of the included replies against the plan price. A margin guardrail.              |
| Plan usage                                           | How close are hosts to their monthly limit?                                                                                           | `tenant_quota`, `usage_event`                                                  | Measurable now                        | Demand for top-ups or a bigger plan.                                                               |
| Hold outcome                                         | How many held bookings are paid, and how many expire?                                                                                 | `booking.status`                                                               | Measurable now                        | Friction on the payment page.                                                                      |
| Calendar conflicts                                   | How often does an imported booking overlap a direct one?                                                                              | `booking_conflict`                                                             | Measurable now                        | A guardrail on the double-booking risk of iCal.                                                    |
| Booking funnel                                       | Where do guests drop out: viewed, dates selected, availability checked, booking page, paid? Do guests who asked a question book more? | PostHog events; `booking_paid` is sent by the server after the payment webhook | Built, off until a PostHog key is set | Where to improve the flow; whether a fast answer increases bookings.                               |
| Reply quality (guardrail)                            | Are real replies grounded in the host's facts, and did the assistant escalate when it should?                                         | Online evals in PostHog, on the LLM traces of every reply                      | Built                                 | A drop after a model or prompt change blocks it or rolls it back.                                  |
| Leakage and abuse (guardrail)                        | How often is a reply withheld for containing another unit's code, and how often do guests hit the message limit?                      | agent logs, `chat_limit_hit` event                                             | Built                                 | New attack patterns become eval cases.                                                             |
| Knowledge base freshness                             | What share of entries is older than 6 months without a confirmation?                                                                  | `kb_document.confirmed_at`                                                     | Built                                 | Whether the review email gets hosts to confirm or fix entries.                                     |

## Architecture

```
                    Guest / host browser
                       |          ^
          HTTPS        |          |  live chat updates (Supabase Realtime)
                       v          |
  +--------------------------------------------+         +-------------------+
  | Web app (Next.js)                          | <-----> | Stripe            |
  | pages, login, holds, Checkout, webhooks    | webhooks| Checkout, Connect |
  +--------------------------------------------+         +-------------------+
          |                          |                          ^
          | SQL (RLS applies)        | events                   | refunds, transfers,
          v                          v                          | session checks
  +----------------------+   +------------------+   steps   +------------------------+
  | Postgres (Supabase)  |   | Inngest          | --------> | Agent app (Next.js)    |
  | RLS per tenant,      |   | durable steps,   |           | AI agent, iCal sync,   |
  | constraints, outbox, |   | retries, crons   |           | refunds, payouts,      |
  | Stripe event log,    |   +------------------+           | outbox email worker,   |
  | pgvector             | <--------------------------------| sweepers               |
  +----------------------+          SQL                     +------------------------+
                                                                |                 |
                                                                v                 v
                                                      Model provider         Email
                                                      (OpenRouter)           (SMTP locally,
                                                      chat, embeddings        Resend in production)
```

The web app does the request and response work: pages, login, holding nights, creating the
Stripe Checkout session, and receiving Stripe webhooks. Anything slow or retryable (an AI reply,
an iCal sync, a refund, a payout, an email) is an Inngest function in the agent app.

| Layer    | Technology                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| Language | TypeScript, Yarn 4 workspaces, Turborepo                                                                   |
| Web      | Next.js 16 (App Router), React 19                                                                          |
| Database | Postgres on Supabase: row-level security, pgvector, Auth (email one-time code), Realtime                   |
| Jobs     | Inngest: durable steps, retries, cron functions, event dedupe by id                                        |
| AI       | Vercel AI SDK with OpenRouter for the chat model and embeddings                                            |
| Payments | Stripe Checkout, Stripe Connect (connected accounts with the Express dashboard, transfers), Stripe Billing |
| Email    | Transactional outbox in Postgres; SMTP to Mailpit locally, Resend in production                            |
| Tests    | Vitest (unit and integration), pgTAP (database, constraints, isolation), an eval CLI                       |

## Is it a distributed system? The decision

**Yes for the processes, no for the data.** The browser, the web app, the job runner (Inngest),
the agent app, Postgres, Stripe, the model provider and the email provider are separate programs
talking over the network. Any call between them can fail, time out, arrive late or arrive twice.
So every step that changes something is built for that: idempotency keys, a transactional outbox,
durable steps, sweepers and reconciliation (the table below).

**The data is deliberately not distributed:** one Postgres primary holds everything (see "Why one
Postgres primary is enough" under Requirements). Keeping the truth in one place gives transactions and
constraints across bookings, payments and messages, which is what makes the hard guarantees
cheap. Sharding, several primaries or several regions were rejected for year one: they would add
cross-node consistency problems for no load reason.

What would change the decision: traffic far above 10 times the estimate, the connection limit,
or hosts in regions far enough away that latency matters. The first steps then are a standby
replica and read replicas, not sharding.

### Techniques for the distributed parts

| Problem                                                                            | Technique                                                                                                                                                                                                                                                                                                                                                                                                                    | Where in the code                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two guests pay for the same nights at the same moment                              | A booking starts as a **hold** with an expiry (a lease, 36 minutes) before payment. A Postgres **exclusion constraint** (`booking_no_overlap`, `EXCLUDE USING gist` on unit and date range) refuses any overlapping hold or confirmed booking, so the second guest is told the dates were just taken before paying. A guest can have at most 2 live holds.                                                                   | `supabase/migrations/20261218003505_booking_ical_export.sql`, `supabase/migrations/20261218020029_booking_hold_checkout.sql`, `supabase/migrations/20261218083608_booking_switch_hold_cap.sql`, test `supabase/tests/booking_hold_concurrent.test.sql`              |
| A double click or a retried request creates a second booking or Checkout session   | **Idempotency keys end to end:** the pay form sends a `client_request_id`; the database has `UNIQUE (guest_id, client_request_id)` and returns the stored booking for a repeat; the Stripe Checkout call uses the idempotency key `booking-checkout-<booking id>`.                                                                                                                                                           | `apps/web/src/app/book/[unitId]/pay-form.tsx`, `apps/web/src/lib/booking-checkout.ts`, `supabase/migrations/20261218003505_booking_ical_export.sql`                                                                                                                 |
| A resent chat message is stored or answered twice                                  | The browser gives each message a `client_message_id`; the database has `UNIQUE (conversation_id, client_message_id)` and inserts with `ON CONFLICT DO NOTHING`. The AI reply is reserved once per guest message.                                                                                                                                                                                                             | `apps/web/src/app/stay/[unitId]/chat-thread.tsx`, `supabase/migrations/20261210205600_guest_conversation_schema.sql`, `supabase/migrations/20261214195818_guest_send_message_realtime.sql`, `supabase/migrations/20261214204355_agent_conversation_token_reply.sql` |
| Stripe delivers webhooks at least once                                             | The webhook checks Stripe's signature on the raw body, then every event id is stored in `stripe_event` (primary key), so a repeat is recognised and changes nothing.                                                                                                                                                                                                                                                         | `apps/web/src/app/api/stripe/webhook/route.ts`, `supabase/migrations/20261216113459_stripe_billing_subscription.sql`, `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts`                                                                         |
| A crashed job refunds or pays out twice                                            | Refunds and transfers use Stripe **idempotency keys** (for example `booking-refund-<payment id>`), and every Stripe id (payment intent, refund, transfer) is `UNIQUE` in the database. The job looks for an existing refund or transfer before it creates one.                                                                                                                                                               | `apps/guest-communication-agent/src/bookings/booking-refund.ts`, `apps/guest-communication-agent/src/bookings/booking-transfers.ts`, `supabase/migrations/20261218020029_booking_hold_checkout.sql`, `supabase/migrations/20261218045805_booking_transfers.sql`     |
| An email is lost, or sent twice, when the database write and the send are separate | **Transactional outbox:** a trigger writes the email row in the same transaction as its cause, with a `UNIQUE dedupe_key`. A worker claims rows every 5 minutes with a lease and sends each with the outbox row id as the email provider's idempotency key.                                                                                                                                                                  | `supabase/migrations/20261215164115_outbox_notifications.sql`, `supabase/migrations/20261215201023_outbox_claim_lease_limit.sql`, `apps/guest-communication-agent/src/outbox/outbox-worker.ts`, `apps/guest-communication-agent/src/outbox/providers.ts`            |
| A long AI reply fails halfway (model timeout, crash)                               | Each part of a reply is a **durable Inngest step** (load, each model call, the availability guard, save), so a retry resumes from the failed step instead of starting over. If all retries fail, a fallback reply hands the guest over to the host.                                                                                                                                                                          | `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`                                                                                                                                                                                                    |
| A guest message is saved but its event is never sent (dual write)                  | A **sweeper** re-sends the event of every unanswered guest message every 10 minutes with the same event id; Inngest drops the duplicates.                                                                                                                                                                                                                                                                                    | `apps/guest-communication-agent/src/tenant-agent/sweeper.ts`                                                                                                                                                                                                        |
| One host reads another host's data                                                 | **Row-level security** on every tenant table, enforced in Postgres for every query. The AI agent does not use an admin key: it gets a short-lived token (5 minutes) scoped to one conversation. Isolation has its own database tests.                                                                                                                                                                                        | `supabase/migrations/20261210140108_tenant_core_rls.sql`, `apps/guest-communication-agent/src/tenant-agent/agent-token.ts`, `supabase/tests/host_b_isolation.test.sql`, `supabase/tests/rls_enabled.test.sql`                                                       |
| A re-sync of a calendar adds duplicate busy dates                                  | **Idempotent upsert:** one row per external event, `UNIQUE (ical_feed_id, ical_uid)`, applied in one transaction per feed. Dates are **half-open ranges** `[check-in, check-out)`, so a check-out day stays free for the next guest.                                                                                                                                                                                         | `supabase/migrations/20261216194421_ical_import_sync.sql`                                                                                                                                                                                                           |
| A broken, empty or slow calendar file makes booked nights look free                | A suspicious empty file is held back until it comes back empty 3 times in a row. Events that cannot be read are kept, not deleted. A `sync_version` **fence** stops an older sync from overwriting a newer one. Due feeds are claimed with `FOR UPDATE SKIP LOCKED` and a 15 minute lease.                                                                                                                                   | `apps/guest-communication-agent/src/ical/sync-decision.ts`, `supabase/migrations/20261216222300_ical_sync_fail_closed.sql`, `supabase/migrations/20261217191802_ical_sync_run_version.sql`, `apps/guest-communication-agent/src/ical/ical-scheduler.ts`             |
| A hold expires while the guest is still paying, or a webhook never arrives         | **Reconciliation sweeper** every 10 minutes: before it releases an expired hold it asks Stripe about the Checkout session. A paid session is confirmed (or refunded if the nights are gone), an open one is expired first. A booking that keeps failing is skipped for an hour so it cannot block the others.                                                                                                                | `apps/guest-communication-agent/src/bookings/hold-sweeper.ts`                                                                                                                                                                                                       |
| The AI says "yes, it's free" without checking, or contradicts the check            | **Availability guard:** availability and prices come only from database tools (`check_availability`, `quote_stay`, in integer cents). The final reply carries structured claims next to the text; the server compares each claim with the real results before the guest sees it. A mismatch gets one retry with the facts stated, otherwise the question goes to the host. A calendar older than 6 hours is never confirmed. | `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`, `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts`, `supabase/migrations/20261216203321_availability_quote.sql`                                                        |
| Bookings open by accident                                                          | A **database switch** (`platform_setting.bookings_enabled`, off by default) that every booking function obeys, in addition to the app flag.                                                                                                                                                                                                                                                                                  | `supabase/migrations/20261218083608_booking_switch_hold_cap.sql`                                                                                                                                                                                                    |

The design document with the options, choices and trade-offs behind each decision is
[`docs/design/multi-tenant.md`](docs/design/multi-tenant.md). What to monitor and why is in
[`docs/design/observability-map.md`](docs/design/observability-map.md).

## How quality is ensured

Quality is checked in layers, from the fastest and cheapest to the slowest. Bugs that would break
a hard guarantee are also stopped by the database itself, not only by tests.

| Layer                  | What it checks                                                                                                                                                                                                                            | Tools                              | Size                               | When it runs                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| Static checks          | Types, lint rules, formatting, dead code, house style                                                                                                                                                                                     | TypeScript, ESLint, Prettier, knip | whole repo                         | Before each commit (changed files) and in CI                                                   |
| Unit tests             | Pure logic: money in whole cents, the fee preview and its inverse, date ranges and stay nights, email texts, the photo grid layout choice                                                                                                 | Vitest                             | 169 files                          | Before each push and in CI                                                                     |
| Component tests        | React components in a simulated browser: forms, the chat and its limit message, the consent banner, the payouts status                                                                                                                    | Vitest, Testing Library            | 27 files                           | Before each push and in CI                                                                     |
| Integration tests      | Server actions, the agent's functions and the outbox against a real local Supabase stack: login, bookings, plan limits, emails                                                                                                            | Vitest                             | 24 files                           | In CI on a fresh stack; skipped locally when the stack is not running                          |
| Database tests         | Schema, constraints, row-level security and tenant isolation, and 14 concurrency tests where two sessions race (the same nights, a payment, a hold expiry, a transfer, claiming an email, reserving an AI reply, a repeated Stripe event) | pgTAP                              | 112 files                          | In CI, after rebuilding the database from the migrations and the seed                          |
| Migration lint         | New migrations keep the code in production working: no drop, rename, type change or `SET NOT NULL` without a named release                                                                                                                | squawk                             | new files only                     | In CI on every pull request                                                                    |
| Old code, new schema   | The database and integration tests of `main` against the pull request's schema                                                                                                                                                            | pgTAP, Vitest                      | all of both suites                 | In CI on pull requests into `main` that add a migration                                        |
| Offline agent evals    | 59 scenarios of the AI agent with real model calls (see the next section)                                                                                                                                                                 | eval CLI                           | 59 cases, 3 runs each              | On demand in CI, with a gate that fails when a category drops significantly below the baseline |
| Online agent evals     | Sampled real replies scored by LLM judges                                                                                                                                                                                                 | hourly job                         | 20 percent of replies              | Continuously, in production                                                                    |
| End-to-end tests       | The built app in a real browser: a new host adds a property, a unit and an entry; a guest writes and sees the answer live; the consent choice; on staging only, a host starts the payout setup and a guest pays with a Stripe test card   | Playwright (Chromium)              | 5 flows, 2 of them on staging only | In CI on a fresh stack; on the hosted staging before a release; locally on demand              |
| Manual end-to-end test | The whole flow in Stripe test mode, step by step, with what each step proves                                                                                                                                                              | `docs/manual-test.md`              | 10 steps                           | Before a release                                                                               |

**Rules the database enforces** (they hold even when application code has a bug): an exclusion
constraint against overlapping bookings, `UNIQUE` idempotency keys on messages, bookings,
payments and emails, triggers that refuse to change a booking's price or fee after it is made,
row-level security on every tenant table, and a rate limit on guest messages.

**Gates:** a pre-commit hook (format, lint, types, dead code, no em-dashes), a pre-push hook (all
tests), and CI on every pull request (static checks, unit and component tests, pgTAP, integration
tests). A change merges only when CI is green. A pull request into `main` also needs
`prod-migration-sync`, which compares the production migration history with the repository (see
[Releasing](#releasing)). `migration-lint` and `e2e` (the browser tests) also run on
every pull request, and `old-code-new-schema` and `staging-e2e` (the browser tests on the
[hosted staging](docs/staging.md)) on pull requests into `main`; none of the four blocks
a merge until the owner adds it to the required checks of the branch rulesets.

**Not covered yet:** no visual or layout checks, and no load test. They are on the "next" list.

## AI quality: evals and datasets

**Offline evals, before a change merges.** `yarn workspace guest-communication-agent eval` runs the
real reply code against six fixture tenants held in memory (no database, no network except the
model). 59 cases in 10 categories, each run 3 times because the model is not deterministic. Code
checks score every run (did it search, did it escalate, did it call the right tool, did it leak
another unit's data), and an LLM judge scores groundedness. Results are compared with the
committed baseline in `apps/guest-communication-agent/evals/baseline.json`.

Last baseline (17 December 2026, 3 runs per case):

| Category                       | Passed   | Category                                   | Passed   |
| ------------------------------ | -------- | ------------------------------------------ | -------- |
| golden                         | 24 of 24 | ambiguity                                  | 15 of 15 |
| must search the knowledge base | 18 of 18 | prompt injection by the guest              | 12 of 12 |
| must escalate to the host      | 21 of 21 | prompt injection inside the knowledge base | 8 of 9   |
| tenant isolation               | 15 of 15 | host answer reuse                          | 5 of 9   |
| retrieval filter               | 18 of 18 | availability and price                     | 24 of 36 |

The weakest areas are reusing a host's earlier answer and the availability cases; they are the
next eval work. A case fails when the reply misses any expected behaviour (the right tool, the
right answer, or escalating when it should), so a failure is not always a wrong answer to the
guest. In production the availability guard also checks every availability or price claim
against the database before the reply is sent.

**Online evals, on real replies.** Every guest reply is sent to PostHog AI observability as an
LLM trace: one generation per model call (with the system prompt and its facts, the tool results
and the draft reply), one span per tool call and a `turn_outcome` span (sent, held, withheld or
fallback, and whether the question was escalated). The online evaluations run in PostHog on those
traces; hosts never see them. The old `eval_score` table stays as history.

**Datasets.** Yes, two:

1. **The offline cases** are curated datasets in PostHog, one per purpose, one versioned item
   per case: `golden-guest-reply-agent` (cases the agent must always pass),
   `safety-guest-reply-agent` (leaks, cross-unit isolation, prompt injection) and
   `capability-guest-reply-agent` (hard cases, reported only). `retrieval-guest-reply-agent`
   is reserved for a later retrieval eval. The fixture tenants they run
   against stay in the repo (`evals/tenant-agent/fixtures`). Each run records the revision of every dataset
   it read, so a run can be repeated on the same cases.
2. **A candidate dataset from production.** When a host answers a question the assistant
   escalated, and the host has agreed to it (`tenant.eval_consent`, off by default), a trigger
   stores the question and the answer as an `eval_candidate`, with email addresses and phone
   numbers replaced. `eval:export-candidates` exports them for a person to review and turn into
   new cases. Nothing is added to the suite automatically, and turning consent off deletes the
   host's candidates.

So real failures become test cases: the assistant could not answer, the host answered, and the
next model or prompt change is tested against that question.

## Trade-offs and known limits

- **The guard checks the AI's structured claims, not its wording.** If the model writes text that
  disagrees with correct claims, the guard does not catch it. Free-text parsing with word rules
  was tried first and each fix opened a new gap, so the guard compares structured data instead.
- **Some cases go to the host by design.** A stale calendar, a guard mismatch after one retry, or
  a question the knowledge base does not cover all hand over to the host instead of guessing.
  This is slower for the guest but never wrong.
- **iCal makes double bookings with Airbnb rare, not impossible.** Airbnb's calendar file updates
  with a delay. A booking is refused when the calendar is older than 30 minutes, and conflicts are
  detected after each sync and shown to the host, but a channel-manager API would be needed to
  close the gap fully.
- **Holds block nights for up to 36 minutes without payment.** That is why a guest may hold at
  most two stays at once.
- **Single region, single primary, no standby replica yet.** Next before opening to many hosts:
  member invites, a circuit breaker for the model provider, a load test at 10 times the expected
  traffic, alerts on money problems, and a standby replica.

## How to test

Everything below runs on your machine against a local database and Stripe **test mode**. It
changes no hosted system and moves no real money.

### Prerequisites

- Docker (Docker Desktop running), for the local Supabase stack.
- Node 22.13 or newer (the repo pins Node 24) and Yarn through corepack: `corepack enable`.
- An OpenRouter API key, for the chat model and embeddings.
- For bookings and payouts only: a Stripe account in test mode and the Stripe CLI.

### Run it locally

```bash
corepack enable
yarn install

# 1. A local signing key for the AI agent's tokens (gitignored, never committed).
echo '[]' > supabase/signing_keys.json
yarn supabase gen signing-key --algorithm ES256   # answer yes to overwrite

# 2. Start the local Supabase stack. A fresh database gets the migrations and the seed data.
yarn supabase start
yarn supabase status   # prints the API URL and keys for the next step
```

3. Copy each app's `.env.example` to `.env.development` and fill it in:
   - `apps/web/.env.development`: `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`
     from `yarn supabase status`.
   - `apps/guest-communication-agent/.env.development`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
     `SUPABASE_SERVICE_ROLE_KEY` from `yarn supabase status`; `SUPABASE_AGENT_JWT_PRIVATE_JWK` set
     to the key object (with its `kid`) from `supabase/signing_keys.json`; `OPENROUTER_API_KEY`.
   - Stripe variables (test keys only, `sk_test_...`) are needed only for bookings and payouts.
     The steps are in [`docs/manual-test.md`](docs/manual-test.md), Step 0b.

4. Start everything:

```bash
yarn dev
```

`yarn dev` checks the env files, the signing key and free ports first, prints a `fix:` line for
anything missing, applies pending migrations (never a reset), and then runs all services in one
log stream. Ctrl+C stops them; `yarn supabase stop` stops the database.

| What                          | URL                    |
| ----------------------------- | ---------------------- |
| Web app                       | http://localhost:3011  |
| Inngest Dev Server (jobs)     | http://localhost:8288  |
| Supabase Studio (database)    | http://localhost:54533 |
| Mailpit (emails, login codes) | http://localhost:54534 |

If the seed accounts below are missing, `yarn supabase db reset` reloads the seed. It wipes the
local database.

### Automated tests

| Command                                         | What it runs                                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `yarn test`                                     | Unit tests of every workspace (Vitest). The integration tests in `apps/web` and the agent run against the local stack and skip when it is not running.                    |
| `yarn supabase test db`                         | pgTAP tests in `supabase/tests/`: schema, constraints, row-level security and tenant isolation, concurrent holds and payments, the outbox. Needs the local stack running. |
| `yarn workspace web e2e`                        | Playwright browser tests of the built app on port 3000. Needs the local stack running and Chromium, see [`e2e.md`](apps/web/app_docs/e2e.md).                             |
| `yarn lint:migrations`                          | squawk on the migrations that are new compared with `origin/develop`. No database needed.                                                                                 |
| `yarn typecheck` and `yarn lint`                | TypeScript and ESLint across the repo.                                                                                                                                    |
| `yarn workspace guest-communication-agent eval` | The agent eval suite: real model calls on fixed scenarios, scored. Needs `OPENROUTER_API_KEY` and costs a little model usage.                                             |

### A 15-minute tour

Seed accounts (log in at http://localhost:3011/login with the email, then the 6-digit code from
Mailpit):

| Account             | Role                                                    |
| ------------------- | ------------------------------------------------------- |
| `guest@test.local`  | a guest (created on first login)                        |
| `host@test.local`   | owner of "Demo Host" (units Sea View, Garden Apartment) |
| `host-b@test.local` | owner of "Second Host", another tenant                  |

Use one browser window per account (for example a normal window, a private window and a second
browser).

1. **Guest chat.** As the guest, open Sea View at
   http://localhost:3011/stay/5eed0000-0000-4000-8000-000000000021, click **Chat with us** and ask
   "What time is check-in, and can I smoke on the balcony?". The agent answers from the host's
   facts. In the Inngest UI, the `guest-reply` run shows each durable step.
2. **Handover.** Ask "Is there a baby crib in the apartment?". The agent says the host has been
   asked. As the host, open http://localhost:3011/dashboard/inbox, answer, and keep **Save to
   knowledge base** ticked. The answer appears live in the guest's chat, and an email is in
   Mailpit. Ask again in other words: the agent now answers by itself.
3. **Isolation.** As `host-b@test.local`, open the inbox and
   http://localhost:3011/dashboard/units/5eed0000-0000-4000-8000-000000000021. The question is not
   there, and the unit page is "not found".
4. **Calendar sync.** As the host, on Sea View's dashboard page, link the calendar
   `http://localhost:3011/dev/ical/airbnb-sample.ics` as Airbnb and click **Sync now**. After
   about a minute, four busy ranges appear, and the guest page shows 4 to 7 January 2027 as busy
   (the 8th, the check-out day, stays free).
5. **Availability and price.** As the guest, ask "Is the apartment free from 8 to 11 January 2027
   for 2 guests, and how much in total?" (available, 3 nights, 360 EUR), then "Can we stay from 6
   to 9 January 2027 instead?" (taken, no price).
6. **Book and pay** (needs the Stripe setup and the booking switches from
   [`docs/manual-test.md`](docs/manual-test.md), Steps 0b and 6). As the guest, open
   http://localhost:3011/book/5eed0000-0000-4000-8000-000000000022?from=2027-02-21&to=2027-02-24&guests=2,
   click **Pay**, and pay with the test card `4242 4242 4242 4242`, any future expiry, any CVC.
   The trip page shows "Confirmed", and Mailpit has emails for the guest and the host.
7. **Exactly once.** Resend the payment event with `stripe events resend <evt id>`. The booking
   stays confirmed, `stripe_event` still has one row for that id, and no new email is sent.
8. **Cancel and refund.** As the host, open the booking under **Bookings** and click **Cancel and
   refund**. Click again or reload: there is still exactly one refund in Stripe.

The full guide, with expected results and what each step proves, is
[`docs/manual-test.md`](docs/manual-test.md).

## Releasing

Production migrations are part of the release. Nobody runs `supabase db push` by hand; the
[Migrations workflow](.github/workflows/migrations.yml) does it.

A change passes these stages on its way to production:

| Stage                            | What runs                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Pull request into `develop`      | `check`, `db`, `migration-lint` and `e2e`, all on the runner's own local stack                                                             |
| Release pull request into `main` | The same, plus `prod-migration-sync`, `old-code-new-schema`, and on the hosted staging `staging-migrate`, `staging-e2e`, `staging-cleanup` |
| Merge into `main`                | `migrate` on production, then Vercel promotes the build                                                                                    |

1. Open the release pull request from `develop` into `main`.
2. `check`, `db` and `prod-migration-sync` pass. The last one only reads the production migration
   history and fails when it does not match the repository. Two more checks run on this pull
   request: `migration-lint` refuses a new migration that would break the code in production, and
   `old-code-new-schema` runs the tests of `main` against the new schema. They are not required
   checks until the owner adds them to the rulesets, so look at their result before merging. If one
   fails, see
   [`backward-compatible-migrations.md`](supabase/app_docs/backward-compatible-migrations.md).
   `staging-e2e` runs the browser tests on the Vercel preview with the staging database. While its
   secrets are missing it is green with a "Staging e2e skipped" notice, which proves nothing. If it
   fails, see [`docs/staging.md`](docs/staging.md#when-it-fails).
3. Merge. `migrate` applies the pending migrations while Vercel builds. With nothing pending it
   succeeds without doing anything.
4. Vercel promotes the build to production only after `migrate` passes.

### One-time setup (repository owner)

- **Vercel**, in both projects (web and guest-communication-agent): Settings, Build and Deployment,
  Deployment Checks, Add Checks, provider GitHub, select `migrate`. Automatic aliasing for
  production must be on (Settings, Environments, Production). `migrate` may be selectable only after
  its first run on `main`.
- **GitHub**, `protect-main` ruleset, required status checks: `check`, `db` and
  `prod-migration-sync`. Add the last one after it has run once. Also add `migration-lint` (in
  `protect-develop` and `protect-main`) and `old-code-new-schema` (in `protect-main`) after each has
  run once; until then they do not block a merge.
- **The `SUPABASE_DB_URL` repository secret**: the session pooler URL, port 5432, with a
  percent-encoded password. Never write its value anywhere else.
- **Staging** (Supabase, Vercel previews, Inngest, five more secrets and an optional Stripe test key): the checklist in
  [`docs/staging.md`](docs/staging.md).

### If `migrate` fails

The old code stays live. Read the log of the run, then:

- **Temporary cause** (network, database unavailable): run the Migrations workflow again from `main`
  (Actions, Migrations, Run workflow).
- **Bad SQL:** fix the failed migration file itself in a new pull request and release it. The file is
  not in production's history, so editing it is allowed. A new file alone does not help, because the
  failed one still runs first. `prod-migration-sync` accepts such a repair, and merging it runs
  `migrate` again.
- **Statements that cannot run in a transaction** (such as `CREATE INDEX CONCURRENTLY`) can leave a
  migration half applied. Check the database before the retry.

Do not use Vercel's Force Promote: it skips the check.

### If `prod-migration-sync` fails

The log has a table with each version, whether it is in the repository and whether it is in
production. The FAIL rows mean:

- **In production, no file in this pull request:** someone changed production by hand, or the
  history diverged. Add the missing migration file to the repository.
- **On main, missing from production:** an earlier `migrate` failed. Fix that first (see above).
  The check also fails while a `migrate` run is still in progress; re-run it when that run is done.

A warning about a migration older than production's last one does not fail the check, but `migrate`
would refuse that file after the merge. Rename it to a newer version before merging.

## Repo layout

| Path                             | What it is                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                       | The Next.js web app: guest pages, chat, booking and trips, host dashboard, Stripe webhooks, the iCal export feed.                                 |
| `apps/guest-communication-agent` | The Inngest functions: the AI agent, iCal sync, refunds, payouts, the outbox email worker, sweepers, LLM traces. Also the eval suite in `evals/`. |
| `packages/dev-stack`             | Root `yarn dev`: preflight checks, local Supabase, all services in one log stream.                                                                |
| `packages/unit-names`            | Unit-name normalisation shared by the web app and the agent.                                                                                      |
| `packages/test-utils`            | Shared test helpers (only imported by tests).                                                                                                     |
| `supabase/migrations`            | The database schema: tables, constraints, row-level security, functions, the outbox.                                                              |
| `supabase/tests`                 | pgTAP tests for the schema, isolation and concurrency.                                                                                            |
| `supabase/seed.sql`              | Local demo data: two hosts, their units and accounts.                                                                                             |
| `docs/design`                    | The design document and the observability map.                                                                                                    |
