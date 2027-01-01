# Design: multi-tenant guest agent

Status: in progress. Started 2026-12-08.

Goal: turn the single-property guest communication agent (GCA) into a product where many hosts
(tenants) each run their own agent for their own listings, with their own knowledge base,
calendars and prices.

Each decision below records the options, the choice, the trade-off, and the DDIA chapter it comes
from.

## 1. Requirements

### Who uses it

- **Tenant:** a host or small property manager. Mostly small hosts with 1 to 5 units, some
  managers with 10 to 100.
- **Listing (unit):** a bookable room or apartment. A tenant has one or more properties, and a
  property has one or more units.
- **Guest:** a person asking about or booking a unit. Talks to the tenant's agent. Guests log in
  (guest account), so every conversation is saved and visible from any device, like an AI
  assistant thread.

### Functional requirements (v1)

1. A tenant signs up, creates properties and units, and sets a manual nightly price per unit.
2. A tenant connects iCal feeds (Airbnb, Booking.com, VRBO) per unit for availability.
3. A tenant builds a knowledge base per property or unit (house rules, Wi-Fi, check-in, parking).
4. Guests chat with the tenant's agent through an **in-app web chat** on the listing page.
   WhatsApp (a number per tenant or per unit) comes later.
5. The agent answers questions (RAG over that tenant's knowledge base), checks availability,
   quotes the price, and sends a link to a **payment page in our system**. Guests book and pay
   through our system.
6. Bookings need **no owner approval**: if the dates are free, the guest can book.
7. When the agent cannot answer, the question appears in the **tenant dashboard** for that
   listing. The tenant's answer is delivered to the guest as an in-app message (no email in v1),
   and is added to the knowledge base.
8. "Wants human" sends a simple notification to the tenant for that listing.
9. Tenants pay a monthly plan that includes a number of AI replies.
10. Email is used only for booking confirmations in v1.

### Must never go wrong

- One tenant sees or retrieves another tenant's data (documents, guests, bookings, messages).
- A double booking created by our system. With iCal this can only be made rare, detected and
  alerted, not impossible (see risks).
- A guest receives a wrong price.
- A guest receives duplicate messages.
- A tenant is charged twice for the same AI reply or booking.

### Out of scope for v1

- WhatsApp channels, channel manager APIs, dynamic pricing, multiple regions, owner approval
  flows over Telegram.

## 2. Estimates

Assumptions: 200 tenants in the first year, 5 units each on average, 20 guest messages per unit
per day.

| Quantity                              | Calculation                                           | Result                                                   |
| ------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| Units                                 | 200 x 5                                               | 1,000                                                    |
| Guest messages per day                | 1,000 x 20                                            | 20,000                                                   |
| Average rate                          | 20,000 / 86,400 s                                     | about 0.25 per second                                    |
| Peak rate                             | most traffic in 12 hours, then x3 for busy hours      | about 1.5 per second                                     |
| Concurrent agent turns (Little's law) | 1.5 per second x 20 s per turn                        | about 30                                                 |
| Model calls per turn                  | 2 to 4 (tool rounds)                                  | 40,000 to 80,000 per day                                 |
| Input tokens per day                  | 20,000 turns x 3 calls x 8,000 tokens                 | about 480 million                                        |
| Message storage                       | 40,000 rows per day x about 2 KB (with tool messages) | about 80 MB per day, 30 GB per year                      |
| Knowledge base vectors                | 1,000 units x 50 chunks                               | 50,000 vectors, about 300 MB                             |
| iCal feeds                            | 1,000 units x 3 channels                              | 3,000 feeds; every 15 min = about 3.3 fetches per second |

At 10x (2,000 tenants): about 15 messages per second at peak, about 300 concurrent turns,
300 GB of messages per year, 500,000 vectors.

### How the peak and concurrency numbers are derived

- 20,000 messages spread evenly over 86,400 seconds is 0.23 per second. Guests mostly write in
  about 12 waking hours, so 20,000 / 43,200 s = 0.46 per second. Busy hours are about 3 times the
  daytime average (an assumption to state out loud), so the peak is about 1.4, rounded to 1.5.
- Little's law: things in progress = arrival rate x how long each one lasts. 1.5 new turns per
  second, each lasting about 20 s, means about 30 turns running at any moment.

### Why Postgres is not overloaded (and how to check)

- Work per turn: roughly 20 to 30 small indexed queries (load conversation and memory, vector
  search, availability, insert messages, update usage). At 1.5 turns per second that is about 45
  queries per second; at 10x about 450.
- A small Postgres (2 vCPUs) serves thousands of simple indexed queries per second, so this is a
  few percent of capacity. 30 GB per year of messages and 300 MB of vectors fit easily; the vector
  index fits in RAM.
- The real database risk is **connections**, not CPU: serverless functions each open
  connections, and Postgres allows only a few hundred. Always go through the pooler (Supavisor).
- Verify, do not trust the estimate: count queries per turn from the call counts
  in `pg_stat_statements` (Supabase Query Performance), watch it for p95 query time, watch CPU, cache hit ratio and
  connection count, and run a load test at 10x before launch.

### What the numbers say

- **The database is not the bottleneck.** One Postgres handles this load, and 10x of it, with
  indexes. No sharding, no Kafka.
- **The model is the bottleneck:** cost (about 480 million input tokens per day at 200 tenants),
  latency (5 to 30 s per turn) and provider rate limits. Prompt caching, smaller models for simple
  steps, and per-tenant limits matter more than database tuning.
- **Correctness risks matter more than throughput:** tenant isolation, double bookings from
  delayed iCal data, idempotent charging and messaging.

## 3. Risks found while gathering requirements

- **iCal is delayed.** Airbnb and Booking.com update their exported calendars with a delay, and we
  poll on a schedule. A unit can be booked on Airbnb and on our system for the same dates inside
  that window. iCal cannot make this impossible, only rarer. Ideas so far: re-fetch the unit's
  iCal feeds right before checkout, hold the dates in our database during payment, export our
  bookings as iCal quickly, and detect conflicts after each sync and alert the tenant. Decided in
  the availability section.
- **Reaching guests without WhatsApp.** A web chat guest may leave the page before the tenant
  answers. Guests are logged in and messages are stored, so the answer is waiting in the thread
  the next time they open the app. v1 sends no email or push for it (email only for booking
  confirmations), so a guest may not notice the answer quickly. Decided: a guest must log in
  before the first question (email and a 6-digit code, Supabase Auth email OTP; no anonymous
  chat). It costs some friction for guests who are only browsing, but every conversation has a
  real, reachable guest from the first message, and the agent never spends model calls on
  anonymous traffic. Browsing unit pages needs no login.
- **Model cost per tenant.** One very active tenant can use a large share of the model budget and
  rate limits. Needs per-tenant limits.

## 4. Single-tenant assumptions in today's code

This table describes the original single-tenant code, removed in issues #281 and #284.

| Today                                                        | Where                                                                        | Change needed                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Rooms are `z.enum(["room1","room2"])`                        | `apps/guest-communication-agent/src/agent/tools/pricing.ts`                  | units come from the database per tenant                        |
| One flat price `ROOM_PRICING`                                | `pricing` package                                                            | price per unit in the database                                 |
| Availability calls `issebya.com/api/availability`            | `tools/availability.ts`                                                      | per-unit availability from synced iCal plus our bookings       |
| One WhatsApp sender `TWILIO_WHATSAPP_FROM`                   | `.env`                                                                       | v1: web chat; later a channel per tenant                       |
| One Telegram chat for the owner                              | `apps/telegram-router`                                                       | tenant dashboard plus notifications                            |
| `documents` has no tenant column and anon can read every row | `supabase/legacy-migrations/20260720150001_create_documents_pgvector.sql`    | tenant and unit columns, no anon read, filtered search         |
| Conversations and `guest_memory` keyed by phone only         | `supabase/legacy-migrations/20260720150000_create_whatsapp_agent_tables.sql` | keyed by tenant plus guest                                     |
| Service role everywhere, isolation by `.eq()` filters only   | `ENGINEERING.md` section 9                                                   | database-enforced tenant isolation                             |
| One prompt and one model                                     | `run-agent-turn.ts`                                                          | per-tenant settings (tone, language, rules) on a shared prompt |

## 5. Operations practices

The full list of what to monitor and why lives in `observability-map.md`.

### Database connections

- Calls through supabase-js go over HTTP to the Data API (PostgREST), which keeps its own small
  pool of Postgres connections. They do not open a connection per function call.
- Direct Postgres clients (`pg`, Prisma, Drizzle) from serverless functions (Vercel functions,
  Supabase Edge Functions) open connections per instance. Many instances during a spike can use
  up the connection limit. Always connect through the pooler (Supavisor, transaction mode).
- Watch Observability > Database Connections in Supabase.

### Weekly query review (and after every release)

1. Supabase Observability > Query Performance.
2. Filter out the dashboard's own queries (catalog queries like `pg_catalog`, `pgMeta`,
   `search_path`): use the Roles filter to keep only the roles the app uses (`authenticator`,
   `anon`, `authenticated`, `service_role`). App queries through supabase-js show up as
   `WITH pgrst_source AS ...`.
3. Sort by **total time consumed**: the queries that cost the most overall (often a fast query
   called very many times).
4. Then sort by **mean time** and **max time**: individual slow queries. Rule of thumb for this
   app: look at anything with mean above 50 ms or max above 500 ms.
5. Check **calls**: a query with far more calls than requests suggests an N+1 loop in app code.
6. Check **rows processed** vs rows returned: scanning many rows to return few means a missing
   index. Use `EXPLAIN ANALYZE` and the Index Advisor.
7. Keep cache hit rate above 99 percent.
8. After a fix, reset the statistics and compare the next week.

### Load testing

- Tool: k6 (or Artillery). Script the real flow: guest logs in, sends a message, polls or streams
  the reply.
- Run against a staging Supabase project and a preview deployment, never production.
- Replace the model with a fake endpoint that waits 5 to 30 s and returns a canned reply, so the
  test measures our system (database, Inngest, connections) and does not burn tokens or hit
  provider limits.
- Seed realistic data first (for example 2,000 tenants, 10,000 units, knowledge base chunks).
- Steps: baseline at the expected peak (1.5 messages per second), then 3x, then 10x (15 per
  second), each held for 10 to 15 minutes. Also a spike test (sudden jump) and a soak test (a few
  hours at normal load, to catch leaks).
- Watch: p95 and p99 reply latency, error rate, database CPU, connections, slow queries, Inngest
  backlog and concurrency.

## 6. Decisions

(Filled in one by one.)

### D1. Tenancy model: shared tables with `tenant_id` and Row Level Security

Options:

- A. Shared tables, `tenant_id` on every row, isolation by RLS.
- B. A schema per tenant (separate set of tables per tenant inside one database).
- C. A database per tenant.

Choice: **A**.

Why not B or C at 200 to 2,000 tenants:

- Every migration runs once per tenant (200 to 2,000 times); a failure halfway leaves tenants on
  different schema versions.
- Cross-tenant queries (billing, usage, admin) must visit every schema or database.
- C needs a connection pool per database; Postgres allows only a few hundred connections per
  server. B creates thousands of tables in one catalog.

Main risk of A: one query without a tenant filter leaks data. Protection:

- RLS policies on every tenant table, `tenant_id = current tenant`, with the current tenant set per
  request (JWT claim or `set_config('app.tenant_id', ...)` inside the transaction).
- App code must stop using the service role (it bypasses RLS) for tenant data; use a role that RLS
  applies to.
- `tenant_id` first in every index and in composite foreign keys, so a row can never point to
  another tenant's row.
- Vector search always filtered by tenant (and unit); test that a filtered search still returns
  enough results.
- Automated tests that try to read across tenants and must fail.

Noisy neighbor: the shared resource that one busy tenant exhausts first is the model and Inngest
concurrency, not Postgres. Use per-tenant concurrency and rate limits (Inngest concurrency keyed by
`tenantId`), and measure before isolating anything else.

When to move one tenant to its own database later (hybrid "pool plus silo"): a contract or law
requires it (data residency, own encryption keys), they need another region, or their load still
hurts others after limits. Not because of data size: one Postgres holds terabytes. `tenant_id` on
every row makes the move a copy of `WHERE tenant_id = X`.

DDIA: ch 6 (partitioning by key, hot keys), ch 1 (load parameters), ch 7 (isolation).

### D2. Data model (v1)

Conventions:

- Table names are **singular** (`property_unit`, `booking`).
- Every tenant-owned table has `tenant_id` directly, even when it could be found through a parent.
  RLS policies stay simple and fast. A deliberate denormalization.
- One-to-many: the foreign key lives on the "many" side only. Many-to-many: a join table
  (`tenant_member`).
- Money as integer cents plus a currency code, never decimals.
- **UNIQUE rule: whenever something must happen at most once per X, put UNIQUE on X.**

Tables:

| Table                 | Key columns                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant`              | `id`, `name`, `plan`, `stripe_account_id`, `stripe_customer_id`, `created_at`                                                                                                                                                                                                                                                                                                                                                    |
| `tenant_member`       | `tenant_id`, `user_id` (FK `auth.users`), `role` (owner, staff)                                                                                                                                                                                                                                                                                                                                                                  |
| `tenant_subscription` | `tenant_id` (primary key), `stripe_subscription_id`, `status`, `current_period_end`, `cancel_at_period_end`, `stripe_event_created`, `updated_at`                                                                                                                                                                                                                                                                                |
| `property`            | `id`, `tenant_id`, `name`, `address`, `timezone`                                                                                                                                                                                                                                                                                                                                                                                 |
| `property_unit`       | `id`, `tenant_id`, `property_id`, `type` (room, apartment, studio, house), `name`, `description`, `max_guests`, `nightly_price_cents`, `currency`, `check_in_time`, `check_out_time`, `amenities` (list), `house_rules` (text), `cancellation_policy_type`, `cancellation_policy_text`, `ical_export_token`                                                                                                                      |
| `unit_photo`          | `id`, `tenant_id`, `property_unit_id`, `storage_path` (object in the public `unit-photos` bucket, UNIQUE), `position` (0 is the cover, UNIQUE per unit), `alt_text`, `created_at`                                                                                                                                                                                                                                                |
| `ical_feed`           | `id`, `tenant_id`, `property_unit_id`, `source` (airbnb, booking, vrbo, other), `url`, `etag`, `content_hash`, `next_sync_at`, `last_synced_at`, `last_success_at`, `last_error`, `consecutive_failures`, `consecutive_empty`                                                                                                                                                                                                    |
| `blocked_date`        | `id`, `tenant_id`, `property_unit_id`, `ical_feed_id`, `ical_uid`, `start_date`, `end_date`                                                                                                                                                                                                                                                                                                                                      |
| `kb_document`         | `id`, `tenant_id`, `property_id`, `property_unit_id` (empty = whole property), `kind` (entry, faq), `title`, `body` (length limit in the UI), `embedding`, `content_hash`, `embedded_hash`, `source_unanswered_question_id` (set on FAQs saved from an answered question; UNIQUE, foreign key in M2), `created_at`, `updated_at`, `confirmed_at` (when a host last edited or confirmed the entry; due for review after 6 months) |
| `guest`               | `id`, `user_id` (FK `auth.users`), `name`                                                                                                                                                                                                                                                                                                                                                                                        |
| `user_profile`        | `user_id` (PK, FK `auth.users`), `analytics_consent` (`granted`, `denied` or null), `analytics_consent_at`. One row per login, for settings of the person; no `tenant_id`, like `guest`. Readable only by that login and the service role, written only through `set_analytics_consent`                                                                                                                                          |
| `guest_memory`        | `tenant_id`, `guest_id` (primary key is both), `preferences_summary`, `updated_at`                                                                                                                                                                                                                                                                                                                                               |
| `conversation`        | `id`, `tenant_id`, `guest_id`, `property_id`, `property_unit_id` (optional, set null when the unit is deleted), `status` (open, waiting_for_host, human), `created_at`. No closed status: one thread per guest per unit, kept forever; `property_id` stays for the composite foreign keys and the host inbox; a deleted unit leaves the thread read-only. Host-side archiving and blocking a guest are separate, later features. |
| `message`             | `id`, `tenant_id`, `conversation_id`, `role` (guest, assistant, host), `content` (1 to 4000 characters for guests, 20000 otherwise), `client_message_id`, `reply_to_message_id` (required on assistant rows), `read_at`, `created_at`                                                                                                                                                                                            |
| `message_turn`        | `message_id` (primary key), `tenant_id`, `conversation_id`, `turn_messages` (agent tool calls and results; read by members and the agent, never by guests), `created_at`                                                                                                                                                                                                                                                         |
| `memory_fold`         | per-conversation summaries, as today                                                                                                                                                                                                                                                                                                                                                                                             |
| `unanswered_question` | `id`, `tenant_id`, `conversation_id`, `message_id`, `property_unit_id`, `question`, `answer`, `status` (open, answered), `answered_by`, `answered_at`                                                                                                                                                                                                                                                                            |
| `booking`             | `id`, `tenant_id`, `property_unit_id`, `guest_id`, `start_date`, `end_date` (exclusive, the check-out day), `guests_count`, `status` (hold, confirmed, cancelled, expired), `hold_expires_at`, `nightly` (snapshot of the `quote_stay` rows, one per night), `total_cents`, `platform_fee_cents`, `currency`, `client_request_id`, `confirmed_at`, `cancelled_at`, `created_at`, `updated_at`                                    |
| `booking_event`       | `id`, `tenant_id`, `booking_id`, `type`, `data` (ids and amounts only), `created_at` (append only)                                                                                                                                                                                                                                                                                                                               |
| `payment`             | `id`, `tenant_id`, `booking_id`, `stripe_checkout_session_id`, `amount_cents`, `currency`, `status`                                                                                                                                                                                                                                                                                                                              |
| `stripe_event`        | `event_id` (primary key), `type`, `stripe_object_id`, `received_at`, `processed_at`, `outcome` (applied, stale, unknown_customer, ignored)                                                                                                                                                                                                                                                                                       |
| `review`              | `id`, `tenant_id`, `property_unit_id`, `guest_id`, `booking_id`, `rating`, `body`, `created_at`                                                                                                                                                                                                                                                                                                                                  |
| `usage_event`         | `id`, `tenant_id`, `conversation_id`, `message_id`, `model`, `input_tokens`, `output_tokens`, `created_at`                                                                                                                                                                                                                                                                                                                       |

**UNIQUE constraints and what each one prevents:**

| UNIQUE on                                                                | Prevents                                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `message (conversation_id, client_message_id)`                           | a retried send creating two guest messages                                                 |
| `conversation (guest_id, property_unit_id)`                              | more than one thread per guest per unit                                                    |
| `message.reply_to_message_id` (assistant rows)                           | two AI replies to one guest message after a retry                                          |
| `usage_event.message_id`                                                 | charging a tenant twice for one reply                                                      |
| `payment.stripe_checkout_session_id`                                     | recording one payment twice                                                                |
| `stripe_event.event_id`                                                  | processing a redelivered Stripe webhook twice                                              |
| `tenant.stripe_customer_id`                                              | two tenants billed to one Stripe customer                                                  |
| `tenant_subscription.stripe_subscription_id`                             | one subscription granting a plan to two tenants                                            |
| `review (property_unit_id, guest_id)`                                    | more than one review per guest per unit                                                    |
| `tenant_member (tenant_id, user_id)`                                     | duplicate memberships                                                                      |
| `tenant_member (user_id) where role = 'owner'`                           | a login owning more than one tenant                                                        |
| `guest.user_id`                                                          | two guest profiles for one login                                                           |
| `ical_feed (property_unit_id, url)`                                      | importing the same calendar twice                                                          |
| `blocked_date (ical_feed_id, ical_uid)`                                  | duplicate blocks; a re-sync upserts by the iCal UID                                        |
| `unanswered_question.message_id`                                         | two open questions for one guest message                                                   |
| `unanswered_question (conversation_id) where status = 'open' and direct` | two open Inbox items for one conversation on Free                                          |
| `property_unit.ical_export_token`                                        | two units sharing one export URL                                                           |
| `kb_document.source_unanswered_question_id`                              | one knowledge base entry per answered question                                             |
| `eval_score (message_id, judge, judge_version)`                          | scoring one reply twice with the same judge version                                        |
| `eval_candidate.unanswered_question_id`                                  | two candidate cases for one answered question                                              |
| `booking (id, guest_id, property_unit_id)`                               | needed so `review` can reference all three together                                        |
| `booking (guest_id, client_request_id)`                                  | a double-pressed Pay creating two bookings                                                 |
| `booking (tenant_id, id)`                                                | target of `payment` and `booking_event`, so their rows stay in the booking's tenant        |
| `booking_conflict (booking_id, ical_feed_id, ical_uid)`                  | two alerts for one imported block over one booking; a resolved conflict is never re-opened |

Other database rules:

- **No overlapping bookings:** the exclusion constraint `booking_no_overlap` on `booking` over
  `property_unit_id` and the `[start_date, end_date)` range, only where status is hold or
  confirmed. The database refuses a double booking inside our system, also under concurrent
  inserts (DDIA ch 7, phantoms); back-to-back stays are allowed (issue #160).
- **No overlapping seasonal prices:** `price_period_no_overlap EXCLUDE USING gist
(property_unit_id WITH =, daterange(start_date, end_date, '[)') WITH &&)` on `price_period`
  (`btree_gist`). Every night of a unit has at most one seasonal price, also under concurrent saves;
  back-to-back periods are allowed. `quote_stay` prices each night with the period containing it,
  otherwise the unit's nightly price (issue #96).
- **Seasonal prices keep their unit's currency:** composite foreign key
  `price_period (tenant_id, property_unit_id, currency)` to
  `property_unit (tenant_id, id, currency)` `ON UPDATE RESTRICT` (`price_period_unit_currency_fkey`,
  target unique key `property_unit_tenant_id_id_currency_key`). `currency` is set from the unit on insert; a unit
  currency change is refused while any season exists, also under concurrent saves (issue #151).
- **Reviews only after a real stay:** composite foreign key (`booking_id`, `guest_id`,
  `property_unit_id`) to `booking`; "stay is over and confirmed" checked in the insert policy,
  because it depends on today's date.
- **Price copied into the booking**, so a later price change does not change it (DDIA ch 11, time
  dependence of joins).

Decisions inside the model:

- House rules, amenities and cancellation policy live on `property_unit` (one source of truth,
  shown on the page). Unit facts go into the agent's prompt in full, so only `kb_document` is
  embedded (`openai/text-embedding-3-small`, 1536 dimensions). The embedding is derived data
  (DDIA ch 11): a trigger sets `content_hash` from `title` and `body`; the dashboard sends a
  `kb/changed` event after each save; the embedding job reads and saves with a tenant token (an
  agent token without `conversation_id`), compare-and-set on `content_hash`, so an edit made
  meanwhile is never overwritten; an hourly sweeper re-sends the event for every row where
  `content_hash` differs from `embedded_hash`, as a safety net. Retrieval is `match_kb` (security
  invoker, so RLS scopes it to the tenant, no vector index) behind the agent's
  `search_knowledge_base` tool.
- Knowledge base: short one-topic entries, one embedding per entry, no chunks. Add chunks only if
  long uploads (PDFs) are allowed later.
- iCal: `ical_feed` is configuration and sync health; `blocked_date` is the result of each sync.
  Availability = blocked dates plus our hold and confirmed bookings. Our own export is an endpoint
  `/ical/<ical_export_token>.ics` built from our bookings only (never re-export imported dates,
  to avoid loops).
- Guest memory is **per tenant** (`tenant_id`, `guest_id`): what a guest told one business does
  not reach another business. Memory across all units of the same tenant is fine.
- Reviews are in v1.

### D3. Guest message flow (proposed)

```
Browser                       API (server action)                 Inngest function                     Postgres
-------                       -------------------                 ----------------                     --------
press send:
client_message_id =
crypto.randomUUID()
POST {conversation_id,  ───►  1. who is the guest? (auth session)
  client_message_id, text}    2. load conversation; check it belongs
                                 to this guest; tenant_id comes from
                                 the conversation row, never from
                                 the browser
                              3. INSERT guest message  ──────────────────────────────────────────►  UNIQUE client_message_id
                                 ON CONFLICT DO NOTHING                                                (retry = no duplicate)
                              4. inngest.send({ id: "msg-<message_id>",
                                 data: { tenant_id, conversation_id,
                                 message_id } })  ───────────────►  concurrency: 1 per conversation
◄── 202 { message_id }                                              step: load tenant units, prices,
                                                                     KB, guest memory (all filtered
show "typing..."                                                     by tenant_id)
                                                                    step(s): model call + tools
                                                                     (results saved by Inngest; a
                                                                     retry reuses them)
                                                                    step: save-reply-and-charge  ──►  one Postgres function (RPC),
                                                                                                       one transaction:
                                                                                                       INSERT assistant message
                                                                                                         UNIQUE reply_to_message_id
                                                                                                       INSERT usage_event
                                                                                                         UNIQUE message_id
                                                                                                       UPDATE conversation
◄── Supabase Realtime: new message row for this conversation ─────────────────────────────────────  (insert is pushed)
```

Rules:

- The **browser** creates `client_message_id` when the guest presses send, and reuses it on a
  retry. A database-generated id would be new on every retry and could not catch duplicates.
- The guest message is saved **before** any model work, so it is never lost and shows in the
  thread right away.
- `tenant_id` is always derived on the server from the conversation, never taken from the request.
- The event id `msg-<message_id>` makes Inngest drop a duplicate send of the same event.
- Saving the message and sending the event are two systems (a dual write). If the send fails
  after the insert, the client retry hits the UNIQUE conflict, finds the existing message and sends
  the event again with the same id. A sweeper job also re-sends events for guest messages with no
  reply after a few minutes.
- The model call is **never** inside a database transaction. The transaction is one short step at
  the end. supabase-js cannot run BEGIN and COMMIT over HTTP, so the transaction is a Postgres
  function called with `.rpc()`.
- What stops what:
  - a duplicate guest message: UNIQUE `message.client_message_id`
  - a duplicate run: Inngest event id
  - a repeated model call inside one run: Inngest saved step results
  - a duplicate reply or a double charge: UNIQUE `message.reply_to_message_id` and
    UNIQUE `usage_event.message_id`, checked inside the save transaction
  - two replies racing in one conversation: Inngest concurrency limit 1 per conversation
- v1 delivers the whole reply (plus "typing" and tool status like "checking availability") through
  Supabase Realtime on message inserts. Token-by-token streaming (Inngest Realtime) can come later;
  it is a display choice and does not change how the reply is saved and charged.
- Plan limit: before the model call, check the tenant's replies this month against the plan.
- First message on a listing: the browser sends `property_unit_id` (from the page) instead of a
  `conversation_id`. The server loads the unit row and takes `tenant_id` and `property_id` from it,
  then finds or creates the conversation of that unit. **UNIQUE (`guest_id`, `property_unit_id`)**
  on `conversation` (one thread per guest per unit) stops two racing first messages from creating
  two threads.
  Later messages send `conversation_id`; RLS lets a guest load only their own conversations.

### D4. Tenant isolation (proposed)

Who sees what:

| Who                                       | Can read                                                         | Can write                              | How                                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------- |
| Tenant member (dashboard)                 | all rows of their tenants                                        | same, owners more than staff           | RLS: `tenant_id IN (SELECT tenant_id FROM tenant_member WHERE user_id = (select auth.uid()))` |
| Guest (logged in)                         | their own conversations and messages, their bookings and reviews | their messages, reviews after a stay   | RLS through `guest.user_id = (select auth.uid())`                                             |
| Anyone (public listing page)              | published property, unit, images, reviews                        | nothing                                | RLS select policy, public columns only                                                        |
| Agent run (Inngest, no user)              | one tenant's data                                                | one tenant's replies, usage, questions | token or session scoped to one tenant (below)                                                 |
| System jobs (billing, sweeper, iCal sync) | across tenants                                                   | limited                                | service role, few and reviewed                                                                |

Rules:

- RLS works on rows, not columns. Secret columns (`ical_export_token`, embeddings, hashes) must
  not reach public readers: keep them out of the public select with a view or column grants, or
  move them to a separate table.
- `kb_document` is read by the agent only, never directly by guests (it can contain things like
  door codes that only booked guests should get).
- The service role skips RLS completely. Agent runs must not use it for tenant data. Options:
  1. Mint a short-lived token for the run with a `tenant_id` claim; policies check
     `tenant_id = (auth.jwt() ->> 'tenant_id')::uuid`. Check the current Supabase docs on signing
     your own tokens.
  2. A direct Postgres connection (through the pooler) as a restricted role, with
     `SET LOCAL app.tenant_id = ...` inside each transaction; policies check
     `current_setting('app.tenant_id')`.
     **Decision: agent runs get an identity (option 1 or 2), so the database enforces isolation.**
     The service role is kept for the few cross-tenant system jobs.
     Plus a small data-access helper `forTenant(tenantId)` that adds the tenant filter to every query,
     and tests that try to read across tenants and must fail.
- Option 1 is implemented in M0.2: the agent token carries `role = authenticated`, a top-level
  `tenant_id` and no `sub`, and policies call `private.agent_tenant_id()`, which ignores the claim
  whenever `sub` is present. Minting the token is M1 work. See
  `supabase/app_docs/guest-conversation-agent-rls.md`.
- Decision (M1.3): the agent token is narrowed to one conversation. It carries `tenant_id` and
  `conversation_id`; agent policies on `conversation`, `message`, `message_turn` and
  `guest_memory` also require the row to belong to that conversation (or its guest, for
  memory). Tenant-wide data the agent needs (tenant, property, units, knowledge base) stays
  readable by `tenant_id`. A bug or a prompt injection in one chat then cannot read another
  guest's thread of the same host.
- Decision (M2.4): the billing webhook is verified in `apps/web` (no service role there) and handed
  off through Inngest; the agent's `stripe-billing-event` system job applies it with the service
  role through `apply_stripe_event`. See `apps/web/app_docs/host-billing.md`.
- Views for the frontend (public listing data without secret columns). Supabase views run with
  the owner's rights and skip RLS unless created `WITH (security_invoker = true)`; always set it.
- The anon key cannot serve background jobs: anon has no identity, so tenant policies return
  nothing, and any policy opened to anon is open to the whole internet (the anon key is public).
  A background job needs an identity (option 1 or 2), or the service role plus strict app filters.
- Wrap `auth.uid()` as `(select auth.uid())` in policies so Postgres evaluates it once per query,
  and index `tenant_member (user_id)`.

### D5. Booking flow (proposed)

```
Agent run: guest asks for May 3 to 5
  check availability from stored data (fast): no blocked_date overlap, no hold/confirmed booking
  overlap  ──► reply with price and a link to /book/<unit>?from=...&to=...   (no hold yet)

Guest opens the booking page and presses "Pay"  ──► server:
  1. guest from session; unit row from DB ──► tenant_id, price
  2. refresh this unit's iCal feeds now (timeout about 3 s; if a feed fails, use the last sync if
     it is under 30 min old, otherwise refuse and ask to retry)
  3. one transaction:
       expire stale holds for this unit (hold_expires_at < now())
       check blocked_date overlap
       INSERT booking (status = hold, hold_expires_at = now() + 30 min, price copied)
         ◄── booking_no_overlap: no overlapping hold/confirmed booking for the unit
  4. create Stripe Checkout session, idempotency key = booking_id, metadata booking_id,
     expires_at = hold expiry   ◄── Stripe returns the same session on a retry
  5. INSERT payment (booking_id, stripe_checkout_session_id)   ◄── UNIQUE stripe_checkout_session_id
  6. redirect to Stripe Checkout

Stripe webhook checkout.session.completed (mode payment, paid) ──► web route:
  verify the signature; send booking/stripe-event.received to Inngest
    (id stripe-booking-<evt_id>; same hand-off as billing, M2.4 decision)
Agent job stripe-booking-event (one run per booking at a time):
  read the latest charge id from Stripe
  apply_booking_payment_event ──► one transaction:
    INSERT stripe_event   ◄── UNIQUE event_id (redelivery = duplicate, nothing changes)
    payment found by checkout session; booking, amount and currency must match
      (else unknown_booking, payment_failed logged, never confirms)
    payment = paid; booking hold ──► confirmed (only if still hold)
    outbox rows booking-confirmed-<booking_id> and booking-host-new-<booking_id>
      ◄── UNIQUE dedupe_key
    booking already expired or cancelled (M4.5): refund unless cancelled, check-in passed or
      the tenant cannot take bookings; else the unit's stale holds are expired and the booking
      is reconfirmed when the nights are free, refunded otherwise

Stripe webhook checkout.session.expired, or sweeper every 10 minutes:
  booking hold ──► expired (dates free again); no guest message on expiry
  sweeper: each booking is isolated; 5 failed checks in a row skip it for 1 hour

Hourly payout job (Inngest booking-transfers, cron 17 * * * *, concurrency 1):
  claim_due_transfers ──► confirmed, payment paid, end_date on or before the unit's local today,
    transfer_status none, or pending with transfer_claimed_at older than 1 hour
    (for update skip locked); moves them to pending and writes
    transfer_amount_cents = total_cents - platform_fee_cents
  per claimed booking:
    account not ready: release_transfer_claim (back to none with an error,
      host_payout_blocked email)
    zero amount: skip_transfer
    list transfers by transfer_group = <booking_id>; an existing one to the same destination
      is recorded, else transfers.create: destination = tenant.stripe_account_id,
      transfer_group = booking id, source_transaction = the charge (latest charge of the
      payment intent when stripe_charge_id is null),
      idempotency key booking-transfer-<booking_id>
    record_transfer   ◄── UNIQUE booking_stripe_transfer_id_key
    Stripe error after retries: note_transfer_error (stays pending, claimed again after 1 hour)
  Stripe pays out to the tenant's bank on its own schedule.
```

Rules:

- No overlap inside our system is enforced by the database:
  `booking_no_overlap EXCLUDE USING gist (property_unit_id WITH =, daterange(start_date, end_date, '[)') WITH &&) WHERE (status IN ('hold', 'confirmed'))`
  (needs the `btree_gist` extension; `'[)'` leaves the check-out day free for the next guest).
- A hold is created only when the guest presses "Pay", not when the agent mentions dates.
- Hold length matches the Checkout session expiry (Stripe's minimum is 30 minutes).
- Stripe idempotency keys are Stripe's own UNIQUE: a retried API call returns the same object.
- Overlap with iCal blocks cannot be fully prevented (iCal delay); conflicts found by the sync job
  alert the tenant.
- Connect type: separate charges and transfers (platform charges the guest, transfers the
  tenant's share after check-out). Stripe facts checked for M4.6 (issue #165), on 2026-12-18:
  - `source_transaction`: "When you specify the associated charge as the transfer's
    source_transaction, the transfer request automatically succeeds. However, we don't execute
    the transfer until the funds from that charge are available in the platform account." The
    transfer "takes on the pending status of the associated charge" (Stripe docs, "Separate
    charges and transfers", sections "Transfer options" and "Transfer availability",
    `docs.stripe.com/connect/separate-charges-and-transfers`).
  - `transfer_group`: the transfers list takes `transfer_group`, "Only return transfers with the
    specified transfer group" (Stripe API reference, "List all transfers",
    `docs.stripe.com/api/transfers/list`).
  - Holding limit: not confirmed. The pages read ("Separate charges and transfers", "Charge types"
    at `docs.stripe.com/connect/charges`, "Manage payout schedule") state no limit on how long the
    platform may hold a charge's funds before the transfer, nor a region it depends on. To check:
    Stripe's Connect docs on account balances and the platform's region terms, or Stripe support,
    before the first live booking.
  - Fit: `create_booking_hold` refuses a check-out more than 90 days ahead and the job transfers
    on the check-out day (local time) or in the next hourly runs, so a transfer happens at most
    about 90 days after its charge. That fits any limit of 90 days or more. A booking past a limit
    Stripe enforces would fail at `transfers.create`, stay `pending` with `transfer_last_error`
    and be claimed again every hour until someone acts.
- As built in M4.2 (issue #161): hosts use Stripe connected accounts with the Express
  dashboard, created with controller properties since issue #295 (Stripe collects losses and
  requirements, the platform pays the fees), with only the `transfers` capability requested. A
  tenant can take paid bookings only when
  `private.tenant_can_take_bookings(tenant_id)` is true (account linked, transfers active, payouts
  enabled). See `apps/web/app_docs/host-payouts-connect.md`.
- As built in M4.3 (issue #162):
  - The hold lasts 36 minutes; the Checkout session expires 33 minutes after the hold's creation
    (issue #197). Stripe's minimum is 30 minutes from now, so a hold older than 90 seconds never
    opens a session (at least 31 min 29 s ahead, 89 s of slack), and the hold outlives the session
    by 3 minutes so a payment finished at the last second lands inside it.
    The idempotency key is `booking-checkout-<booking_id>`.
  - Card payments only (`allowed_payment_method_types: ["card"]`, issue #242).
  - Calendar freshness replaces the inline 3 s fetch of step 2: a booking is refused with
    `calendar_not_confirmed` unless every feed of the unit succeeded less than 30 minutes ago and
    is not degraded. Opening the booking page asks for a sync of the unit's feeds
    (`request_booking_calendar_refresh`, at most one per feed per minute) and the page re-checks.
  - Bookings open 90 days ahead (`too_far_ahead_for_booking`); quotes keep the 365 day window.
  - The platform fee is snapshotted into `booking.platform_fee_cents` from
    `private.platform_fee_bps()`: 1000 (10 percent of the guest's price, from the host's side) since
    issue #263. Earlier bookings keep their 0.
  - Lock order: `ical_feed` row (iCal import only), then `property_unit` row, then `booking` and
    `blocked_date` rows; `sync_blocked_dates` now locks the unit row after the feed row, and
    `create_booking_hold` never locks a feed row.
  - See `apps/web/app_docs/guest-booking.md` and `supabase/app_docs/booking-schema.md`.
- As built in issue #197:
  - The database switch `platform_setting.bookings_enabled` (one platform-wide row, default off,
    service role only): while off, `booking_refusal` returns `bookings_disabled` first and
    `unit_bookable` is false, whatever the apps' `BOOKINGS_ENABLED` says.
  - A guest has at most 2 live holds across all units (`too_many_holds`). `create_booking_hold`
    locks the guest row after the unit row, so the lock order is unit, guest, then booking rows.
  - `booking_checkout_snapshot` stores the Checkout line item name and the guest's email at hold
    time, so Pay now replays the same Checkout params under the same idempotency key.
  - `booking_page` returns `own_hold_id` (the guest's own live hold of the stay), and the page
    links to it; Pay now shows only while at least 45 seconds of the session remain.
  - `unit_booking_horizon` (local today + 90, the single rule `private.booking_last_check_out`)
    decides whether the agent's quote gets a booking link.
  - Members update `property_unit` only through column grants, so they cannot write
    `ical_export_last_fetched_at` or `ical_export_token`.
- As built in M4.4 (issue #163): the webhook route only verifies and hands off; the agent job
  calls `apply_booking_payment_event`, whose confirm step `private.confirm_booking_payment` is
  shared with the M4.5 sweeper. Lock order of the payment path: `stripe_event` insert, then the
  booking row, then the payment row. Hosts see bookings on `/dashboard/bookings`, guests on
  `/trips`.
- As built in M4.6 (issue #165), deviations from the issue text:
  - A stale claim is dated by `transfer_claimed_at`, not `updated_at`: moddatetime rewrites
    `updated_at` on every booking update, and pgTAP cannot backdate it.
  - `skip_transfer` acts on `none` or `pending`, and only for a zero amount (23514 otherwise).
  - `claim_due_transfers` also returns `stripe_payment_intent_id`, so the job can read the latest
    charge when `stripe_charge_id` is null; its `only_tenant` argument is for tests only.
  - A fifth function, `note_transfer_error`, stores a Stripe error on a `pending` booking.
  - `pending -> none` is allowed only with a non-null `transfer_last_error`.
  - Follow-up: refunding a confirmed booking after its transfer needs `transfers.createReversal`.
- Host cancel (M4.7, issue #166): a member cancels a confirmed booking with a full refund through
  `public.cancel_booking_by_host` (booking cancelled, payment `refund_pending`, refund event sent;
  the guest gets `guest_booking_cancelled` once the refund is recorded). Allowed only before the
  transfer (`transfer_status` `none` or `skipped`, else `booking_transferred`); a refund after a
  transfer still needs `transfers.createReversal` and is out of scope, as are guest-initiated
  cancellation and partial refunds by `cancellation_policy_type`. A refund event that was lost is
  sent again by the hold sweeper (`claim_stale_refunds`). See
  `supabase/app_docs/booking-conflict.md`.
  - See `supabase/app_docs/booking-schema.md` and `apps/web/app_docs/host-payouts-connect.md`.

Additions after review:

- Expiring stale holds happens in three places: the sweeper (every 10 minutes; it never messages
  the guest on expiry), inside the "Pay" transaction for that unit, and before a late payment's
  reconfirm (`private.settle_late_payment`, issue #205); an expired hold would otherwise still
  block the exclusion constraint until the sweeper runs.
- As built in issue #205: the sweeper isolates each booking (a failing check is counted as
  `error` and the loop goes on; `public.booking_sweeper_failure` skips a booking for 1 hour after
  5 failures in a row), sends each refund event right after its check, and the webhook job sends a
  mismatched session's refund to the booking that owns the payment
  (`public.booking_of_checkout_session`). The refund email states the reason and the amount Stripe
  refunded. See `supabase/app_docs/booking-schema.md`.
- Bookings are never deleted. Status changes are also written as rows in `booking_event`
  (`booking_id`, `tenant_id`, `type`, `data`, `created_at`) in the same transaction. The types,
  as built in `booking_event_type_check` (M4.1, issue #160): hold_created, checkout_opened, paid,
  payment_after_expiry, payment_failed, expired, cancelled, conflict, refund_requested, refunded,
  transferred. `link_sent` is left out: a link sent by the agent has no booking row yet, so there
  is no `booking_id` to log it under. `booking_event` is append only (no update or delete; a
  tenant delete cascades). This answers "how many holds were never paid, and at which step". Page views and clicks go to
  product analytics (PostHog), not the database.

### D6. Outbox for side effects (proposed)

- Table `outbox`: `id`, `tenant_id`, `kind` (booking_confirmation_email, guest_message, ...),
  `payload`, `dedupe_key`, `status` (pending, sent, failed), `attempts`, `last_error`, `sent_at`,
  `provider_message_id`.
- The row is inserted in the **same transaction** as the change that causes it (booking
  confirmed), so "confirmed but no email" cannot happen. No dual write.
- **UNIQUE `outbox.dedupe_key`** (for example `booking:<id>:confirmation`): one email per booking even
  if the webhook runs twice.
- A worker (Inngest function, every 5 minutes) sends pending rows, passing
  `outbox.id` as the provider's idempotency key when the provider supports one, then marks the row
  sent with `sent_at` and `provider_message_id`. Failures retry with backoff and are counted in
  `attempts`.
- Remaining gap: a crash after sending but before marking sent resends; the provider idempotency
  key covers it when supported, otherwise a rare duplicate is accepted.
- Built in M2.2 (issue #52, migration `20261215164115_outbox_notifications.sql`): statuses
  `pending`, `sending`, `sent`, `failed`, `skipped`, plus `send_after` and `locked_until`; rows are
  written by AFTER INSERT triggers; the `outbox-worker` Inngest cron claims every 5 minutes with
  `FOR UPDATE SKIP LOCKED` and a 5 minute lease, retries after 1, 5, 15 and 60 minutes, and marks
  a row `failed` after 5 attempts; Resend gets `Idempotency-Key = outbox.id`. See
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.
- A daily job queues at most one `host_kb_review` email per tenant and UTC month, listing the
  knowledge base entries not confirmed for 6 months (issue #279).

### D7. iCal sync (proposed)

Two directions:

- **Import:** `blocked_date` is filled **only** by the sync job from Airbnb, Booking.com and VRBO
  feeds. Our own bookings are never copied into it.
- **Availability** = `blocked_date` (external) plus `booking` with status hold or confirmed (ours).
  Two sources, read together (a view), no copying and no CDC.
- **Export:** `/ical/<ical_export_token>.ics` is built on request from our `booking` rows of the
  unit (built in M4.1 together with `booking`, issue #160; M3 built import only). It contains
  confirmed bookings and holds whose `hold_expires_at` has not passed, that ended at most 30 days
  ago in the property's time zone. Each event has UID `booking-<booking_id>@host-issebya` and
  `SUMMARY: Reserved`, with no guest, price or status. It never contains imported dates
  (`public.ical_export` does not read `blocked_date`), so no loop is possible. A member makes a new
  link with `rotate_ical_export_token`; the old one stops working at once.

Job:

- An Inngest cron every 15 minutes claims the feeds due by `ical_feed.next_sync_at`, or within the
  next 5 minutes, and sends one event per feed (fan-out). The feeds of a tick start together and
  queue behind the concurrency limits below (issue #338).
- A per-feed function fetches with a 10 s timeout and retries with backoff. Concurrency limits:
  overall (5, the maximum of the free Inngest plan) and per source (3, throttle Airbnb
  separately), so one slow or failing feed holds one run, not the whole sync (traditional queue
  behavior, DDIA ch 11).
- Skip unchanged feeds (ETag or content hash).
- Save in one transaction: upsert every event by **UNIQUE (`ical_feed_id`, `ical_uid`)** (each iCal
  event has a stable UID, so a re-sync updates instead of duplicating), then delete this feed's rows
  not seen in this fetch (cancellations disappear).
- **Never wipe on a bad fetch:** only replace after a successful parse. A feed that suddenly has
  zero events is treated as suspicious and not applied without a check. Wiping would free all dates
  and cause double bookings.
- Conflict check after each sync: a new block overlapping a confirmed booking creates a
  `booking_conflict` row and a `booking_event`, and alerts the tenant (dashboard plus email via the
  outbox). The tenant decides: cancel and refund our guest (compensation) or cancel the other
  platform's booking.
  - Built in M4.7 (issue #166): `private.record_booking_conflicts` runs inside
    `sync_blocked_dates`, one conflict and one `host_booking_conflict` email per booking and
    imported event (UNIQUE `booking_id, ical_feed_id, ical_uid`). Echo rule: a block with exactly
    the dates of one of our bookings, first seen after it was created, is our own export coming
    back through another platform; it is counted, never alerted. Own-UID skip: UIDs ending in
    `@host-issebya` (our export linked back into the unit) are never imported. Resolutions:
    `cancelled_and_refunded` (`cancel_booking_by_host`), `kept`
    (`keep_booking_despite_conflict`) and `block_removed` (the block is gone or moved at a later
    sync). See `supabase/app_docs/booking-conflict.md`.
- `blocked_date.first_seen_at` vs `booking.created_at` measures the conflict window.

Sync example for one feed (other feeds are never touched, because every statement is limited to
`ical_feed_id = <this feed>`):

```sql
BEGIN;
-- upsert every event from this fetch
INSERT INTO blocked_date (tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date, first_seen_at)
VALUES (...), (...)
ON CONFLICT (ical_feed_id, ical_uid)
DO UPDATE SET start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date;
-- remove this feed's events that are no longer in the fetch (cancelled on the other platform)
DELETE FROM blocked_date
WHERE ical_feed_id = $feed_id AND ical_uid <> ALL($uids_in_this_fetch);
COMMIT;
```

### D8. Model layer (proposed)

Fairness between tenants:

- Inngest concurrency: a global limit sized to the provider rate limit, plus a per-tenant limit
  (`key: event.data.tenant_id`, for example 5 turns at once) and a per-tenant throttle. A busy
  tenant's guests wait a bit longer; other tenants are not slowed.
- More capacity: OpenRouter fallback models and providers, and asking providers for higher limits.
  Not several accounts to get around limits (usually against provider terms).

Plan limits:

- Atomic reservation before the model call (the chapter 7 lost-update fix):
  `UPDATE tenant_quota SET used = used + 1 WHERE tenant_id = $1 AND used < included RETURNING used`.
  Two replies finishing at once cannot both take the last reply. Released if the run fails.
- At 80 percent: tell the tenant. At the limit: soft overage (for example 10 percent) so a guest
  is not cut off mid-conversation, then auto top-up if the tenant enabled it (business decision).
- When no reply is possible, the guest never sees silence: "The host will reply personally", plus
  an `unanswered_question` for the tenant.

Timeouts and failures (DDIA ch 8):

- Time to first token timeout (about 10 s) detects a stuck provider early; a total timeout (about
  45 s, set from measured p99) caps a slow answer. Abort the request on timeout.
- A timed-out step has no saved result, so the retry calls the model again (the first call is
  wasted cost, recorded in `llm_call`). Retry at most twice with backoff, on a fallback model.
- If the provider fails broadly, switch everyone to the fallback for a while (circuit breaker):
  - Runs are separate serverless invocations with no shared memory, so the breaker state lives in
    the database: `provider_health` (model, state, opened_until, updated_at). **UNIQUE `model`**:
    one row per model, written with an upsert.
  - Who switches: a cron Inngest function every minute reads the last 2 minutes of `llm_call` for
    each model. If at least 20 calls and more than 50 percent failed, it sets `state = 'open'`,
    `opened_until = now() + 3 min`. After that time it allows a few trial calls (half-open); if
    they succeed it sets `closed`.
  - Each run reads the state (cached in memory for 30 s) and picks the model: `open` means go
    straight to the fallback without waiting for a timeout.
  - Trade-off: reacts within about a minute, not seconds. Fine at our traffic, and it reuses
    `llm_call` instead of adding Redis. OpenRouter's per-request fallback still covers single
    failures in between.
- Guest sees "typing", then "taking a bit longer" after about 30 s; if all retries fail, a polite
  message and an `unanswered_question` for the tenant.

Cost vs billing:

- `usage_event`: what the tenant is **charged**. One row per reply, UNIQUE `message_id`.
- `llm_call`: what we **pay**. Every model and embedding call, including retries, timeouts,
  summaries and re-embeds: `tenant_id`, `run_id`, `purpose`, `model`, tokens, `cost_usd` (OpenRouter
  returns the cost), `status`. No UNIQUE, duplicates are the point.
- Cost and latency per tenant come from `llm_call` (`cost_usd`, `finished_at - started_at`).
- Margin per tenant = plan revenue minus `llm_call` cost.

### D9. Unanswered question loop (proposed)

Detecting "no answer":

- The agent has an `escalate_to_host(question)` tool. Prompt rule: never invent facts that are not
  in the knowledge base or unit data; call the tool instead. Inventing an answer ("yes, late
  check-out is free") is worse than escalating.
- The tool inserts an `unanswered_question` row. **UNIQUE `unanswered_question.message_id`**: a
  retried step cannot escalate the same guest message twice.
- The guest gets the holding reply in the same turn: "The host will get back to you on this.
  Anything else I can help with meanwhile?" The turn finishes. Nothing waits.
- The tenant is told: a dashboard badge (Realtime) and an email through the outbox,
  **UNIQUE `dedupe_key`** `uq-notify-<id>`, written by a trigger on `unanswered_question` insert
  (built in M2.2). While questions stay open, one digest email per tenant reminds the
  host 2 and 12 hours after the last answer or the oldest open question, then once a day for up to 7
  days, **UNIQUE `dedupe_key`** `host-waiting-<tenant_id>-<anchor>-<step>` (issue #264).

Tenant answers (one transaction):

```
1. UPDATE unanswered_question SET status = 'answered', answered_by = me, answered_at = now()
   WHERE id = $1 AND status = 'open' RETURNING id     -- 0 rows: a teammate already answered
2. INSERT message (sender = 'host', conversation_id, reply_to_message_id, client_message_id)
   -- UNIQUE (conversation_id, client_message_id): a double click sends one answer
3. if "save to knowledge base" is ticked:
   INSERT kb_document (kind = 'faq', scope property or unit, question, answer,
                       source_unanswered_question_id)
   -- UNIQUE source_unanswered_question_id: one FAQ per answered question
```

- Delivery to the guest is just the message row. The guest's open chat shows it through Realtime.
  No outbox is needed for the in-app message itself, because the database is the delivery.
- The answer stays in the **same conversation** as a host message ("Maria (host)"), so it sits
  next to its question and the agent sees it if the guest continues.
- Guest notification mirrors the tenant notification: a trigger on the host message insert
  (inside the answer transaction) writes an outbox row, **UNIQUE `dedupe_key`**
  `guest-notify-<message_id>`, with `send_after = now() + 5 minutes` instead of `step.sleep`, so
  the cron worker picks it up later with no long-lived run. The worker skips the email if the guest
  already read the message (`read_at`, set by `mark_messages_read` from the guest chat). Built in
  M2.2.
- Notification and embedding are separate jobs: embedding only runs when "save to knowledge base"
  is ticked, and a failed embedding must not stop the guest from hearing about the answer.
- The new `kb_document` is embedded in the background (the same event-driven embedding as every
  `kb_document`, `content_hash` vs `embedded_hash`).

Where answers go in the knowledge base:

- Separate FAQ entries (question + answer pairs), not appended into the host's `house_rules` text.
  Pairs embed well because guests ask similar questions, the host's curated text stays clean, and
  each FAQ can be edited or deleted on its own in the dashboard.
- "Save to knowledge base" is ticked by default, and the host can edit the text first (an answer
  can be guest-specific: "for you I'll make an exception").
- Later: an assistant suggests merging FAQs into house rules, the host approves.

Facts vs actions:

- Facts (wifi, parking, nearest pharmacy) go to the knowledge base.
- Anything that depends on state, money or availability is unit config plus an agent tool, not a
  FAQ. Example: late check-out (`late_checkout_until`, `late_checkout_fee_cents` on
  `property_unit`, and a `request_late_checkout` tool that checks whether another stay starts that
  day). Later versions.

Guest and host talking directly:

- No separate direct channel. The host replies inside the same conversation, and can also write there
  when no question is open (`send_host_message`, issue #299; it starts no assistant reply), so every
  message is in one place and can feed the tenant's own knowledge base (suggested, never added
  automatically).
- Host takeover: `conversation.status = 'human'` pauses the agent until the host hands back.
- Urgent messages (locked out, flood, safety) escalate at once with a notification. Must never be
  left to the agent alone.
- Keeping contact on the platform also protects booking revenue (guests and hosts moving off the
  platform for the next stay).
- Later: when similar open questions pile up before the host answers, group them so one answer
  reaches every guest who asked.

### D10. Evals per tenant (proposed)

Same model, prompt and tools for every tenant, so evals vary the **data**, not the prompt.

Offline suite (fixtures, run in CI on every prompt, model or tool change, and for the fallback
model too, since the circuit breaker can switch everyone to it):

- Fixture tenants with very different shapes: one room, an apartment with 3 units, a whole villa
  that is also bookable as units, a host with several properties, a sparse knowledge base, a
  knowledge base in another language.
- Golden questions answered from the knowledge base and unit data.
- Escalation: questions **not** in the knowledge base must call `escalate_to_host`, never invent.
  Score both directions (answered when it should, escalated when it should).
- Tool calls: right tool, right `property_unit_id`, price equal to the database value.
- Isolation: the agent for unit 5 never quotes unit 6; nothing from another fixture tenant appears.
- Whole property vs units: "the apartment" is ambiguous when a property has units; in v1 the agent
  asks which unit and never offers the whole property as one booking.
- Prompt injection from guests and from tenant-written knowledge base text.
- Pass rules: code checks where possible (tool name and arguments, exact prices, forbidden names),
  an LLM judge for groundedness (every claim supported by retrieved context). A drop below the
  last release blocks the release.

Online (real tenants, where goldens cannot be written for each one):

- Sample production replies per tenant and score groundedness and escalation with an LLM judge.
- Host answers to escalated questions become new test cases (with consent, anonymized).
- Decided (issue #93): an hourly, deterministic sample (`hash(message_id) mod 100 < percent`,
  replies 10 minutes to 48 hours old, fallback and no-guest replies skipped), scored once per
  judge version (`eval_score`). Replaced on 2026-12-30: online evals run in PostHog on the reply
  traces. `eval_score` and its SQL functions stay, unused, until a follow-up release drops them
  (contract step).
- Decided: caps of at most 30 scored replies per tenant per day and USD 1.00 per day in total; a
  reached cap is logged and never fails the run.
- Decided: judge cost is a platform cost (`llm_call.purpose = 'eval_judge'`, never a
  `usage_event`, left out of `admin:usage`).
- Decided: candidates only when `tenant.eval_consent` is on, with contact details redacted, one
  per question (`eval_candidate`), exported for a human to review.

## 7. Testing plan

### Tenant isolation test library

- Database tests with pgTAP (`supabase test db`), run in CI. For every tenant table:
  - as a member of tenant A, selecting tenant B's rows returns 0 rows
  - as a member of tenant A, inserting or updating a row with tenant B's id fails
  - as guest X, reading guest Y's conversations and messages returns 0 rows
  - as anon, reading `kb_document`, `message`, `booking` returns 0 rows
  - public views expose no secret columns (`ical_export_token`, embeddings, hashes)
  - views are `security_invoker`
- App tests (vitest) for the agent's data helpers: a run scoped to tenant A never returns tenant B's
  units, prices, knowledge base or memory, even when given tenant B's ids.
- A new table is not done until it has its isolation tests.

## 8. Open questions

- Renting the whole property: decided for v1, guests book single units only. Booking the whole
  property comes in a later version. When it does, booking it must block every unit inside it,
  and booking any unit must block the whole; the per-unit exclusion constraint in D5 does not
  cover this. Plan: a `booking_unit` table (one row per unit a booking occupies, all written in
  one transaction) with the exclusion constraint moved onto it.
- Payouts: guests pay through our platform and tenants get paid out on a schedule. This must go
  through Stripe Connect (each tenant has a connected account; the platform charges and transfers,
  Stripe pays out daily or weekly). Moving money to tenants from a plain platform account is not
  allowed. Choose the Connect charge type in the booking section.

## 9. Build plan

Principles: vertical slices, not layers (each milestone works end to end and can run for a pilot
tenant); the riskiest and most expensive to change later comes first (`tenant_id`, RLS, agent
identity, message idempotency); tables arrive with the milestone that uses them, each with its
isolation tests; money comes last (Stripe Connect needs tenant verification and is slow to set
up). Pilot tenant: issebya itself, set up in this project (the issebya.homes site stays as it is).

| Milestone                         | Contents                                                                                                                                                                                                                                                                       | Proves                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| M0 Foundation                     | Supabase project, migrations for `tenant`, `tenant_member`, `property`, `property_unit`, `kb_document`, `guest`, `conversation`, `message`; RLS; pgTAP isolation tests in CI; tenant and guest login                                                                           | isolation holds before any feature exists                    |
| M1 Walking skeleton               | two seeded tenants; minimal dashboard to create a property, units and knowledge base text; embedding job; public unit page with chat; message flow (D3) with agent identity (D4) and tenant-scoped retrieval                                                                   | a guest of tenant B chats with B's agent and can never see A |
| M2 Escalation and limits          | `unanswered_question`, tenant inbox, outbox, notifications (D6, D9); `tenant_quota`, `usage_event`, `llm_call` (D8); host billing: Stripe Billing subscription for the AI chat plan, its webhook sets `tenant.plan` (replaces the admin plan script); offline eval suite (D10) | no silence, no invented answers, costs known per tenant      |
| M3 Availability and price         | `ical_feed`, `blocked_date`, import sync (D7); manual price; agent answers availability and price                                                                                                                                                                              | correct availability across sources                          |
| M4 Booking and payments           | Stripe Connect onboarding, hold, Checkout, webhook, `booking`, `payment`, `stripe_event`, transfers (D5); units only (whole-property booking is a later version); iCal export `/ical/<ical_export_token>.ics` (M4.1, D7)                                                       | no double booking, money moves correctly                     |
| M5 Before opening to more tenants | member invites UI, reviews, circuit breaker, online evals, load test, observability alerts                                                                                                                                                                                     | ready for many tenants                                       |

Note: `tenant_member` exists from M0 because RLS depends on it; only the invite UI waits for M5.

Hosts and guests (decided after M0.3): one login, two profiles, like Airbnb. A login does not
make anyone a host or a guest; the action does. Any logged-in user can choose "List your
property", which calls `create_tenant` and makes them the owner (a host profile); starting a chat
creates the `guest` row (a guest profile). The app switches between the two views; no second
account. A login owns at most one tenant (partial UNIQUE on `tenant_member (user_id)` where
`role = 'owner'`); it can still be staff in others. `/dashboard` without a membership sends the
user to "List your property". Listing is open and goes live at once: unit pages are public.
Guest messaging is opt-in per unit (`property_unit.chat_enabled`) and works on every plan
(`tenant.plan`, changed only by the platform or by billing). On Free a guest message goes to the
host's Inbox and no AI runs; on a paid plan the AI assistant answers first. `ensure_conversation` and
the unit page check only `chat_enabled`. The agent never runs for a message sent on Free
(`message.to_host`), so a stranger who lists a property on Free cannot spend model budget. The
database limits every guest to 20 messages per conversation per hour and 3 new conversations per 24
hours, on every plan. Host messages have the same limit of 20 per conversation per hour, but an
answer to an open question is never refused. A member (owner or staff) of a tenant cannot open a guest conversation
on that tenant's units; `ensure_conversation` and the guest insert policy refuse it and the unit
page shows "This is your property". Testing one's own agent is a later host-side preview.
