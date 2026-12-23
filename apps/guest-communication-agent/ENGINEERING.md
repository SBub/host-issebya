# Guest Communication Agent: Engineering Overview

The multi-tenant guest agent and the background jobs around it. The design and its decisions
(D1 to D10) are in `docs/design/multi-tenant.md`; the details of each feature are in `app_docs/`.
This document is the map: how a reply is made, what makes it safe to retry, who may read which
rows, and how quality and health are watched.

## 1. Overview

The app exposes one route, `/api/inngest`. `src/app/api/inngest/route.ts` registers every
function; `tests/app/inngest-route.unit.test.ts` pins the list, because a function missing there
simply never runs.

| Area         | Functions                                                        | Detail                                                      |
| ------------ | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Tenant agent | `guest-reply`, `guest-reply-sweeper`, `reservation-sweeper`      | [guest reply](app_docs/tenant-agent-guest-reply.md)         |
| Knowledge    | `embed-kb-entry`, `kb-embedding-sweeper`                         | [KB search](app_docs/tenant-agent-kb-search.md)             |
| Emails       | `outbox-worker`, `waiting-questions-reminder`, `kb-review-email` | [outbox](app_docs/outbox-email-notifications.md)            |
| Bookings     | `stripe-booking-event`, `booking-hold-sweeper`, `booking-refund` | [holds and refunds](app_docs/booking-hold-expiry-refund.md) |
| Payouts      | `booking-transfers`                                              | [transfers](app_docs/booking-transfers.md)                  |
| Billing      | `stripe-billing-event`                                           | [host billing](../web/app_docs/host-billing.md)             |
| Connect      | `stripe-connect-account`, `stripe-connect-event`                 | [host payouts](../web/app_docs/host-payouts-connect.md)     |
| iCal         | `ical-scheduler`, `ical-feed-sync`                               | [iCal sync](app_docs/ical-import-sync.md)                   |
| Online evals | `online-eval-sampler`, `online-eval-score`                       | [online evals](app_docs/tenant-agent-online-evals.md)       |

## 2. The guest reply

`apps/web` stores the guest's message, then sends `tenant-agent/guest-message.sent`. The
`guest-reply` function (`src/tenant-agent/guest-reply.ts`) writes one reply to it:

1. **Check and reserve.** Skip when chat is off, a newer message exists, a reply exists or the
   message is for the host. Then reserve one reply of the tenant's monthly allowance, before any
   model call. At the limit the guest gets a fixed text and the question goes to the host.
2. **Load.** The facts of the conversation's own unit and property, and the last 20 messages.
3. **Tool loop.** Up to three rounds of tool calls. Every model call must call a tool, and the
   last one is forced to answer through `send_reply`, so the final reply is always structured: a
   text plus the availability claims it makes.
4. **Availability guard.** Every stay the reply calls free or busy, and every stay it quotes, needs
   a definite `check_availability` result from this run. A missing check is made by the server and
   the reply regenerated once; what still cannot be confirmed is held.
5. **Secret check.** A reply with another unit's secret value, or to a question whose best match is
   an entry only the host may see, is withheld.
6. **Save.** One idempotent write that also charges the reservation. A held or withheld reply
   becomes "the host has been asked" and the question is escalated.

| Tool                    | Purpose                                                                   |
| ----------------------- | ------------------------------------------------------------------------- |
| `search_knowledge_base` | Vector search over the host's entries for this unit and property          |
| `check_availability`    | Whether the unit is free for a stay, from bookings and synced calendars   |
| `get_quote`             | The exact price of a free stay, with a booking link when bookings are on  |
| `escalate_to_host`      | Puts a question in the host's inbox; the run does not wait for the answer |
| `send_reply`            | The structured final answer                                               |

The model never chooses a tenant, property or unit: those come from the conversation on the
server. When all retries fail, `onFailure` releases the reservation and saves a fixed reply.

Detail: [guest reply](app_docs/tenant-agent-guest-reply.md),
[availability and quotes](app_docs/tenant-agent-availability-quote.md),
[escalation](app_docs/tenant-agent-escalate-to-host.md),
[other units' secrets](app_docs/tenant-agent-other-unit-secrets.md).

## 3. Durable execution

Side effects run inside Inngest steps. A finished step's result is stored, so a retry or replay
reuses it instead of paying for the model call or repeating the write. Three rules follow:

- Code outside a step runs again on every replay, so it must be pure or built from step results.
- A step cannot be nested inside another step's callback.
- A step can still run twice (it may fail after its write), so the writes are idempotent in the
  database: unique keys, compare-and-set updates and claims.

Step results are stored by Inngest, so they never hold a database token.

Storing a row and sending its event are two writes, and the second can be lost. Sweepers repair
that: `guest-reply-sweeper` re-sends unanswered messages every 2 minutes with the same event id,
which Inngest deduplicates; `kb-embedding-sweeper` finds entries whose embedding is behind their
text; `reservation-sweeper` settles stale reservations; `booking-hold-sweeper` settles expired
holds and unsettled payments with Stripe.

## 4. Database access

There are two kinds of access, and which one a call site uses is not a matter of taste.

**Agent and tenant tokens, under RLS.** Everything that reads or writes guest conversations and
knowledge base text on behalf of a tenant uses a token this app signs itself (`agent-token.ts`),
sent with the anon key:

- The conversation token (`agent-db.ts`) carries a `tenant_id` and a `conversation_id`. A
  `guest-reply` run can only reach its own conversation and what that conversation may see. The
  online eval judges read a reply through the same kind of token.
- The tenant token (`kb-db.ts`) carries only a `tenant_id`. The embedding job uses it to read
  entries and write their embedding columns.

Isolation is enforced by Postgres, not by filters in this code: a missing `.eq()` cannot leak
another tenant's rows. Tokens live 5 minutes and are minted inside each store call. The policies
are described in `supabase/app_docs/guest-conversation-agent-rls.md`.

**Service role, bypassing RLS.** The background jobs work across tenants, so they use
`createAdminClient()` (`src/lib/supabase.ts`), almost always to call a database function that does
one job. In `src/tenant-agent/` it is limited to id-level reads and counts, never message content.

## 5. Evaluation

**Offline** (`evals/tenant-agent/`): `yarn eval` runs the real reply flow against fixture tenants
held in memory, with code checks first and an LLM judge for groundedness only. `--check` compares
with `evals/baseline.json` using a test that accounts for sample size. It costs money, so it runs
by hand or from the `Agent evals` workflow; only a smoke test with a fake model runs in
`yarn test`. See [offline evals](app_docs/tenant-agent-offline-evals.md).

**Online** (`src/online-evals/`): every hour a deterministic sample of real replies is scored by
two judges, groundedness and escalation, within a per-tenant daily cap and a global daily USD cap.
Hosts never see the scores and never pay for them. See
[online evals](app_docs/tenant-agent-online-evals.md).

Both use the same groundedness judge in `src/judges/`.

## 6. Observability

`src/instrumentation.ts` sets up one OpenTelemetry provider with two span processors:

- **Axiom** gets every span except Next.js's own request and rendering noise.
- **Braintrust** gets the AI spans only (`gen_ai.*`, `ai.*` and similar names or attributes). It
  is optional everywhere.

Sentry is separate: error capture only, in production only, and set up so that it does not replace
the tracer provider.

The process can freeze as soon as a response is sent, so the route's `POST` schedules
`flushTracing()` with `after()`. Without it, buffered spans are lost.

### Spans

Two helpers in `src/lib/tracing.ts` cover the traced functions (`guest-reply`, `embed-kb-entry` and
`online-eval-score`):

- **`startTraceRoot`** opens a new trace in the function's first step and returns its
  `{traceId, spanId}`, the trace anchor.
- **`steppedSpan`** runs one Inngest step with one span under that anchor. The anchor is plain
  JSON because no live span survives a step boundary, and the span is created inside the step, so
  a replay does not emit it twice.

The other jobs log their results and have no spans of their own.

### Heartbeat

Traffic can be low, so "no spans for N minutes" does not mean the app is down.
`instrumentation.ts` emits an `instrumentation.heartbeat` span every 5 minutes while Axiom is
configured, for an Axiom monitor to watch. The monitor lives in Axiom because a dead pipeline
cannot report its own silence.

### Production vs. development

A missing Axiom config warns in development and stops the boot in production: running with no
observability is worse than a failed deploy. Missing Braintrust config only warns, in every
environment.

"Production" includes Vercel previews (they run with `NODE_ENV=production`), so the Vercel Preview
environment needs the Axiom config and the email env checked by `assertEmailEnv`
(`src/outbox/providers.ts`) as well.

## 7. Known limitations

- **Two quick guest messages may get two replies.** Runs are serialized per conversation and each
  one reads the previous reply, so the second is coherent; see "Accepted behavior" in the
  [guest reply doc](app_docs/tenant-agent-guest-reply.md).
- **The offline baseline is older than the availability guard.** Its `availability` and
  `host_answer` rows predate that fix; see the
  [offline evals doc](app_docs/tenant-agent-offline-evals.md).
- **Offline fixtures copy SQL rules.** `fixture-store.ts` mirrors `check_availability` and
  `quote_stay`, so a change to those functions must be mirrored by hand.
