# Observability map

What to watch, where to find it, and why it matters. Built up while designing the multi-tenant
app (see `multi-tenant.md`). Each new component adds its rows here.

## Database (Supabase Postgres)

| Signal                          | Where                                                                                  | Why                                                                       | Watch for                                   | When                           |
| ------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------ |
| Total time consumed per query   | Observability > Query Performance, sort by total time                                  | the queries that cost the most overall, often fast ones called very often | the top 5 changing after a release          | weekly, after releases         |
| Mean and max time per query     | Query Performance, sort by mean or max                                                 | single slow queries that hurt latency                                     | mean above 50 ms, max above 500 ms          | weekly                         |
| Calls per query vs app requests | Query Performance calls, compared with request counts from Vercel over the same period | a query running many times per request means an N+1 loop                  | calls per request much higher than expected | weekly                         |
| Rows processed vs rows returned | Query Performance, then `EXPLAIN ANALYZE` and Index Advisor                            | scanning many rows to return few means a missing index                    | large rows processed for small results      | weekly                         |
| Cache hit rate                  | Query Performance header                                                               | data read from disk instead of memory slows everything                    | below 99 percent                            | weekly                         |
| Connections                     | Observability > Database Connections                                                   | Postgres allows only a limited number; serverless spikes can use them up  | close to the plan limit                     | during load tests, alert later |
| Requests to Supabase APIs       | Observability > API Gateway                                                            | volume and errors for Data API, Auth, Storage                             | error rate up, sudden volume jumps          | weekly                         |
| CPU, memory, disk               | Reports > Database                                                                     | capacity planning                                                         | CPU above 70 percent sustained, disk growth | monthly                        |

Filter Query Performance by the app's roles (`authenticator`, `anon`, `authenticated`,
`service_role`) to hide the dashboard's own catalog queries. Reset the statistics after a fix and
compare the next week.

## App

| Signal                        | Where            | Why                                    | Watch for               | When                |
| ----------------------------- | ---------------- | -------------------------------------- | ----------------------- | ------------------- |
| Requests and errors per route | Vercel dashboard | load and failures of our own endpoints | error rate, p95 latency | weekly, alert later |

## Guest message flow

| Signal                                          | Where                                | Why                                                         | Watch for                                    | When                |
| ----------------------------------------------- | ------------------------------------ | ----------------------------------------------------------- | -------------------------------------------- | ------------------- |
| Guest messages with no reply after N minutes    | SQL query or sweeper job log         | a lost Inngest event or a failed run leaves a guest waiting | any count above 0                            | alert               |
| Reply time (guest message to assistant message) | `created_at` difference in `message` | the main user-facing latency                                | p95 above 30 s                               | weekly, alert later |
| Duplicate-blocked inserts (UNIQUE conflicts)    | app logs                             | shows how often retries happen                              | sudden jumps (a retry storm or a client bug) | weekly              |

## Bookings, outbox and iCal sync

| Signal                               | Where                                                | Why                                      | Watch for                             | When                  |
| ------------------------------------ | ---------------------------------------------------- | ---------------------------------------- | ------------------------------------- | --------------------- |
| Feeds not synced recently            | `ical_feed.last_synced_at`                           | stale calendars cause double bookings    | any feed older than 1 hour            | alert                 |
| Failing feeds                        | `ical_feed.last_error`, consecutive failures         | a broken URL needs the tenant to fix it  | 3 failures in a row: tell the tenant  | alert                 |
| Feeds that suddenly have zero events | sync job log                                         | a bad fetch could free all dates         | any                                   | alert                 |
| Booking conflicts                    | `booking_conflict`                                   | the real cost of the iCal delay          | any new conflict; trend per month     | alert, monthly review |
| Conflict window                      | `blocked_date.first_seen_at` vs `booking.created_at` | how fast we learn about outside bookings | growing                               | monthly               |
| Sync run time and backlog            | Inngest dashboard                                    | the 15-minute promise holds              | due feeds waiting more than 5 minutes | weekly                |
| Holds never paid, by step            | `booking_event`                                      | funnel and lost revenue                  | drop at one step after a release      | weekly                |
| Outbox rows pending too long         | `outbox` where status = pending                      | emails and messages stuck                | older than 5 minutes                  | alert                 |
| Outbox failures                      | `outbox.attempts`, `last_error`                      | provider problems                        | rising failures                       | alert                 |
| Stripe webhook failures              | Stripe dashboard > Webhooks                          | payments not recorded                    | any failed delivery                   | alert                 |

## Model layer

| Signal                             | Where                                                                       | Why                                      | Watch for                | When                |
| ---------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------- | ------------------------ | ------------------- |
| Cost per tenant and margin         | `llm_call` vs plan revenue                                                  | some tenants may cost more than they pay | negative margin          | monthly             |
| Wasted calls (retries, timeouts)   | `llm_call` where status is not ok                                           | money spent on nothing                   | above 5 percent of calls | weekly              |
| Time to first token and total time | total: `llm_call` `finished_at - started_at`; first token: not measured yet | provider health, guest wait              | p95 rising               | weekly, alert later |
| Rate limit and provider errors     | `llm_call.status`, `llm_call.error`                                         | capacity running out                     | any sustained errors     | alert               |
| Fallback model usage               | `llm_call.model`                                                            | main provider unhealthy                  | sudden rise              | alert               |
| Tenants near or over their plan    | `tenant_quota`                                                              | upsell, and guests at risk of no reply   | 80 percent, 100 percent  | daily               |
| Per-tenant queue wait              | Inngest concurrency metrics                                                 | one tenant hitting its limit             | long waits               | weekly              |
| Circuit breaker state changes      | `provider_health`                                                           | provider outage, guests on fallback      | any `open`               | alert               |

## Unanswered questions

| Signal                                          | Where                                            | Why                                               | Watch for                          | When        |
| ----------------------------------------------- | ------------------------------------------------ | ------------------------------------------------- | ---------------------------------- | ----------- |
| Escalation rate per tenant                      | `unanswered_question` / replies                  | thin knowledge base, or agent escalating too much | rising, or far above other tenants | weekly      |
| Time to host answer                             | `answered_at - created_at`                       | guests waiting                                    | p50 over a few hours               | weekly      |
| Open questions older than 24 h                  | `unanswered_question` status open                | guests ignored                                    | any                                | daily       |
| Share saved to knowledge base                   | `kb_document.kind = 'faq'` vs answered           | is the loop growing the KB                        | low share                          | monthly     |
| Same question asked again after an answer       | escalations similar to an existing FAQ           | retrieval miss                                    | any                                | weekly      |
| Invented answers (no escalation when it should) | PostHog online evals (escalation), offline evals | the dangerous failure                             | any                                | per release |

## Evals

| Signal                                       | Where                                                 | Why                                      | Watch for                 | When                               |
| -------------------------------------------- | ----------------------------------------------------- | ---------------------------------------- | ------------------------- | ---------------------------------- |
| Offline suite score, main and fallback model | `evals/baseline.json`, `Agent evals` workflow report  | catch regressions before release         | drop vs last release      | every prompt, model or tool change |
| Groundedness per tenant (sampled)            | PostHog online evals on the LLM traces (groundedness) | invented answers on real knowledge bases | low tenant, falling trend | weekly                             |
| Escalated vs should have escalated           | PostHog online evals on the LLM traces (escalation)   | inventing instead of escalating          | any invented fact         | weekly                             |

## To add as the design grows

- Inngest: backlog, failed runs, retries, concurrency per tenant.
- Model: tokens and cost per tenant and per reply, latency, provider errors and rate limits (`llm_call`).
- iCal sync: last successful sync per feed, failing feeds, conflicts found.
- Stripe: webhook failures and redeliveries, payments stuck in pending, booking holds that expired.
- Tenant isolation: tests or alerts for cross-tenant access attempts.
