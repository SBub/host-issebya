# Feature: M3.1 iCal import, link external calendars and sync busy dates

## Metadata

issue_number: `94`
adw_id: `3708e250`
issue_json: `{"number":94,"title":"M3.1 iCal import: link external calendars and sync busy dates","body":"First slice of M3 (D7, D2). Data: ical_feed and blocked_date with UNIQUE (property_unit_id, url) and UNIQUE (ical_feed_id, ical_uid), RLS, pgTAP. Dashboard: Calendars section on the unit page (add, list, remove, sync now, next 90 days of blocked dates). Sync job (Inngest): minute scheduler with FOR UPDATE SKIP LOCKED and event ids ical-<feed_id>-<old next_sync_at>, per-feed function (concurrency 50, per source 10), fetch safety (10 s, 2 MB, https, SSRF guard, max 3 redirects), skip unchanged (ETag, content hash), parse with a maintained library, never wipe on a bad fetch, suspicious empty feed (apply after 3), sync_blocked_dates security definer function, failing feed email after 24 hours (dedupe ical-failing-<feed_id>-<YYYY-MM-DD>). Dev-only fixture route /dev/ical/<file>.ics. Docs; export moves to M4.1. See the issue on GitHub for the full body."}`

## Feature Description

A host links each unit's external calendars (Airbnb, Booking.com, VRBO, other) on the unit page of
the dashboard. A background sync job in `guest-communication-agent` fetches every linked iCal feed
about every 15 minutes and imports its busy date ranges into a new `blocked_date` table, one row
per external event, keyed by the event's iCal `UID`. The import is defensive: it never wipes dates
on a bad fetch, it holds back a suspiciously empty feed, it backs off a failing feed, it refuses to
fetch private network addresses (SSRF), and it emails the tenant owner once a day when a feed has
been failing for 24 hours. The host sees each feed's health ("Last synced", "Last error" in plain
words), can remove a feed or ask for an immediate sync, and sees the next 90 days of blocked dates.

This is the first slice of M3 (`docs/design/multi-tenant.md` D7 and the `ical_feed` /
`blocked_date` rows of D2). Later slices read `blocked_date` (plus M4 bookings) to answer "is it
free?". The iCal export (`/ical/<ical_export_token>.ics`) moves to M4.1, because it is built only
from our own bookings, which do not exist before M4; the design doc build plan is updated.

## User Story

As a host who also lists my units on Airbnb, Booking.com or VRBO
I want to link each unit's external calendars once and have their busy dates imported automatically
So that the agent and, later, our own booking flow never offer dates that are already taken elsewhere

## Problem Statement

Today the platform knows nothing about a unit's bookings on other platforms. Without them, any
availability answer is wrong and M4 would double book. External calendars are only reachable as
iCal feed URLs (often carrying a private token), they are slow or flaky, they sometimes return
garbage or an empty file by mistake, and with about 3,000 feeds a naive "fetch everything every 15
minutes" would spike load, double-send work on retries, and wipe real busy dates on a single bad
response. A host-supplied URL fetched from our servers is also an SSRF vector.

## Solution Statement

- **Database (one new migration):** `ical_feed` (configuration plus sync health) and
  `blocked_date` (the result of the last applied sync), both tenant tables with composite foreign
  keys, `tenant_id` immutability triggers, RLS, and the two UNIQUE constraints from D2. Members
  read, add and remove feeds of their tenant's units; `blocked_date` is read-only for members.
  Every write by the sync job goes through `service_role`-only functions:
  `claim_due_ical_feeds`, `sync_blocked_dates` (security definer, one transaction, scoped to one
  feed), `record_ical_fetch_failure` (backoff plus the daily failing-feed outbox row),
  `record_ical_empty_hold`, `mark_ical_unchanged`, and the email context function
  `outbox_ical_feed_failing_email`. Members ask for a sync with `request_ical_sync` (security
  definer, membership checked), which returns the event slot so the dashboard and the scheduler
  produce the same Inngest event id and Inngest's id dedupe swallows the duplicate.
- **Sync job (agent app, `src/ical/`):** an Inngest cron `ical-scheduler` every minute claims due
  feeds and fans out one `ical/feed.sync` event per feed with id `ical-<feed_id>-<slot>`; the
  per-feed function `ical-feed-sync` (concurrency: 50 overall, 10 per `source`) loads the feed,
  fetches it through a hardened fetcher (`node:https` with a guarded DNS `lookup`, manual
  redirects, 10 s, 2 MB), parses with `ical.js`, decides with a pure `decideSync` function (apply,
  unchanged, failure with backoff, empty hold) and calls the matching database function.
- **Outbox:** a new kind `host_ical_feed_failing`, rendered by the existing `outbox-worker` with a
  new email template that never contains the feed URL (host name only).
- **Dashboard (web app):** a "Calendars" section on `/dashboard/units/[unitId]` with an add form
  (source, https URL), the feed list (source, host, Last synced, Last error, Remove, Sync now) and
  the next 90 days of blocked dates (ranges and source only). Writes go through server actions as
  the logged-in user; the duplicate message comes from the UNIQUE violation, never a pre-check.
- **Dev fixtures:** a development-only route `/dev/ical/<file>.ics` in the web app serving
  `apps/web/dev-fixtures/ical/*.ics` (Airbnb-like, Booking.com-like, empty, broken), 404 outside
  development. The fetcher allows `http://localhost` only when `NODE_ENV === "development"`.
- **Docs:** app docs for the database part, the sync job and the dashboard; conditional-docs
  entries; design doc D7 and build plan updated (export in M4.1).

## Relevant Files

Use these files to implement the feature:

- `README.md` - cross-app picture (which app owns what).
- `AGENTS.md` - yarn only, conventional commits, lefthook, doc convention, keep `.adw/project.md` in step.
- `.adw/project.md` - workspaces, commands, protected actions (never edit an applied migration, never run dev servers, never use the service role key in `apps/web/src`).
- `docs/conditional-docs.md` - documentation index; three new entries are appended.
- `docs/design/multi-tenant.md` - D2 (`ical_feed`, `blocked_date`, UNIQUE table), D6 (outbox), D7 (iCal sync), section 7 (testing plan), section 9 (build plan: move export to M4).
- `supabase/app_docs/tenant-core-schema.md` - "Adding a new tenant table" checklist (tenant_id, UNIQUE (tenant_id, id), composite FK, RLS, policy shapes, immutability trigger, seed, test file).
- `supabase/app_docs/guest-conversation-agent-rls.md` - agent token policies (the agent token must not read the new tables).
- `supabase/app_docs/plan-limits-cost-tracking.md` - how a service-role function writes an outbox row with `on conflict on constraint outbox_dedupe_key_key do nothing`.
- `supabase/migrations/20261210140106_tenant_core_schema.sql`, `20261210140108_tenant_core_rls.sql` - table, UNIQUE (tenant_id, id), member policy shapes, `private.member_tenant_ids()`, `private.prevent_tenant_id_change()`, `moddatetime`.
- `supabase/migrations/20261215164115_outbox_notifications.sql` - `outbox` table, `claim_outbox` (`FOR UPDATE SKIP LOCKED` pattern), email context function style and grants.
- `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` - latest change to `outbox_kind_check` (must be re-created with the new kind) and `outbox_host_quota_email` (recipients from `auth.users`).
- `supabase/migrations/20261216161407_online_evals.sql` - newest migration; header comment style and composite foreign key style.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants()` (extend with one feed and one blocked date per tenant, update the fixture comment), `tests.authenticate_as`, `tests.tables_with_rows_of_tenant`.
- `supabase/tests/property_unit.test.sql`, `supabase/tests/host_b_isolation.test.sql` - structure to copy for the new isolation tests.
- `supabase/tests/rls_enabled.test.sql` - add `has_table` for the two new tables (plan count changes).
- `supabase/tests/agent_token.test.sql`, `supabase/tests/agent_conversation_token.test.sql` - table-set assertions for the agent; must still pass (the agent token sees neither new table).
- `supabase/tests/outbox.test.sql`, `supabase/tests/plan_limits.test.sql` - outbox assertions that must keep passing after the kind check changes.
- `apps/guest-communication-agent/AGENTS.md`, `ENGINEERING.md` - Inngest step and comment conventions (read before writing an Inngest function).
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - register the two new functions.
- `apps/guest-communication-agent/src/lib/inngest.ts` - the Inngest client.
- `apps/guest-communication-agent/src/lib/supabase.ts` - `createAdminClient()` (service role; the sync is a cross-tenant system job like the outbox).
- `apps/guest-communication-agent/src/outbox/outbox-worker.ts`, `outbox-db.ts`, `process-outbox.ts`, `emails.ts`, `backoff.ts` - the cron plus claim pattern, the per-kind plan functions and templates to extend, and the backoff test style.
- `apps/guest-communication-agent/src/tenant-agent/kb-sweeper.ts`, `kb-events.ts`, `embed-kb-entry.ts` - event id helpers, LANDMINE comments for shared event names, `concurrency` configuration.
- `apps/guest-communication-agent/src/online-evals/score-reply.ts` - an array `concurrency` config with a `key`.
- `apps/guest-communication-agent/tests/outbox/*.unit.test.ts` - unit test style in the agent app.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - adding an email kind.
- `apps/guest-communication-agent/package.json`, `vitest.config.ts` - add `ical.js`; tests live under `tests/`.
- `apps/web/AGENTS.md` - anon key only, server actions, `isUuid`, `failOnDbError`, `@/` imports, no tenant_id from the browser, dom tests naming.
- `apps/web/app_docs/host-content-edits.md` - dashboard form and action patterns.
- `apps/web/app_docs/absolute-imports.md` - `@/` imports only.
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx` and `page.unit.test.ts` - the unit page that gets the Calendars section, and its render test.
- `apps/web/src/app/dashboard/units/actions.ts` and `actions.unit.test.ts` - server action and test pattern (`fakeSupabase`, mocked `next/navigation`).
- `apps/web/src/app/dashboard/unit-form.tsx`, `form-message.tsx` - client form with `useActionState`.
- `apps/web/src/lib/host-content.ts` - loaders (`loadUnitForEdit`) and create pattern (tenant_id from the re-read parent row).
- `apps/web/src/lib/db-errors.ts` - constraint-name based duplicate detection (`isDuplicateUnitName`).
- `apps/web/src/lib/form-state.ts`, `form-values.ts` - form state and parsing helpers.
- `apps/web/src/lib/kb-events.ts`, `agent-events.ts` - sending an Inngest event from the web app (built at call time, failure logged and swallowed).
- `apps/web/src/lib/routes.ts` - `unitPath`.
- `apps/web/src/testing/fake-supabase.ts` - fake client for unit tests.
- `apps/web/src/proxy.ts` - the proxy matcher (the `/dev/ical` route is not protected and must not be added to `PROTECTED_PREFIXES`).
- `knip.json` - `apps/web` entries already include `src/**/*.test.ts`; check that the fixture route and new modules are reachable.
- `packages/dev-stack/app_docs/one-command-local-dev.md` - mentions an "iCal sync worker" in `SERVICES`: none is needed, the sync runs inside the agent's Inngest functions that `yarn dev` already serves.

### New Files

- `supabase/migrations/<timestamp>_ical_import_sync.sql` - created with `yarn supabase migration new ical_import_sync`.
- `supabase/tests/ical_feed.test.sql` - isolation, UNIQUE, checks, member writes, `request_ical_sync`.
- `supabase/tests/blocked_date.test.sql` - isolation, UNIQUE, check, members cannot write.
- `supabase/tests/sync_blocked_dates.test.sql` - idempotent apply, missing UID deleted, other feed untouched, counters reset, empty apply, grants.
- `supabase/tests/ical_sync_jobs.test.sql` - `claim_due_ical_feeds`, `record_ical_fetch_failure` (backoff fields, 24 hour outbox row once per day), `record_ical_empty_hold`, `mark_ical_unchanged`, `outbox_ical_feed_failing_email`, random first `next_sync_at`.
- `supabase/app_docs/ical-import-schema.md` - tables, policies, functions, invariants.
- `apps/guest-communication-agent/src/ical/events.ts` - event name, data type, `icalSyncEventId`.
- `apps/guest-communication-agent/src/ical/feed-url.ts` - `describeFeedUrl` (host plus short hash) for logs.
- `apps/guest-communication-agent/src/ical/address-guard.ts` - `isForbiddenAddress`, `guardedLookup`.
- `apps/guest-communication-agent/src/ical/fetch-feed.ts` - hardened fetcher.
- `apps/guest-communication-agent/src/ical/parse-feed.ts` - `ical.js` parser to `{ uid, start, end }` date ranges.
- `apps/guest-communication-agent/src/ical/sync-decision.ts` - `decideSync`, `failureBackoffMinutes`, `EMPTY_APPLY_AFTER`.
- `apps/guest-communication-agent/src/ical/ical-db.ts` - service role RPC wrappers.
- `apps/guest-communication-agent/src/ical/ical-scheduler.ts` - cron function and pure `toSyncEvents`.
- `apps/guest-communication-agent/src/ical/ical-feed-sync.ts` - per-feed function.
- `apps/guest-communication-agent/tests/ical/fixtures/*.ics` - parser fixtures (all-day, date-time with TZID, UTC date-time, missing DTEND, RRULE, old event, cancelled, no UID, duplicate UID, broken).
- `apps/guest-communication-agent/tests/ical/address-guard.unit.test.ts`
- `apps/guest-communication-agent/tests/ical/fetch-feed.unit.test.ts`
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts`
- `apps/guest-communication-agent/tests/ical/sync-decision.unit.test.ts`
- `apps/guest-communication-agent/tests/ical/ical-scheduler.unit.test.ts`
- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts`
- `apps/guest-communication-agent/tests/ical/feed-url.unit.test.ts`
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`
- `apps/web/src/lib/ical-feeds.ts` - loaders and writes for the Calendars section, `parseIcalFeedForm`.
- `apps/web/src/lib/ical-feeds.unit.test.ts`
- `apps/web/src/lib/ical-events.ts` and `ical-events.unit.test.ts` - sends `ical/feed.sync` for Sync now.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.ts` and `actions.unit.test.ts` - add, remove, sync now.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/calendars-section.tsx` - server component (list and blocked dates).
- `apps/web/src/app/dashboard/units/[unitId]/calendars/ical-feed-form.tsx` - client add form.
- `apps/web/src/app/dev/ical/[file]/route.ts` and `route.unit.test.ts` - development-only fixture route.
- `apps/web/dev-fixtures/ical/airbnb-sample.ics`, `booking-sample.ics`, `empty.ics`, `broken.ics`, `README.md` (how to simulate scenarios).
- `apps/web/app_docs/unit-calendars.md`

## Implementation Plan

### Phase 1: Foundation

The migration, its pgTAP tests and the seed. Everything else depends on the column names, the
function signatures and the event slot format the database defines, so they come first and are
proven by `yarn supabase test db` before any TypeScript is written. Add the `ical.js` dependency.

### Phase 2: Core Implementation

The sync job in `apps/guest-communication-agent/src/ical/`: pure, unit-tested building blocks
(address guard, fetcher with injected transport and resolver, parser, decision and backoff, event
ids) and the two Inngest functions that wire them to the database functions. The new outbox kind
and its email template.

### Phase 3: Integration

The web dashboard section (add, list, remove, sync now, blocked dates), the Sync now event, the
development fixture route and fixtures, then documentation (app docs, conditional docs, design
doc build plan) and full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before writing

- Read `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`, `apps/guest-communication-agent/ENGINEERING.md` (Inngest sections), `apps/web/AGENTS.md`, `supabase/app_docs/tenant-core-schema.md`, `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `apps/web/app_docs/host-content-edits.md`, and D2, D6, D7 and section 9 of `docs/design/multi-tenant.md`.
- Never edit an applied migration; never run a dev server; never use `npm`, `npx`, `pnpm` or `bun`; no em-dashes in any file.

### 2. Add the parser dependency

- `yarn workspace guest-communication-agent add ical.js` (Mozilla's maintained iCalendar parser, ships its own TypeScript types in v2). Confirm the installed major version exposes `ICAL.parse`, `ICAL.Component`, `ICAL.Event`, `ICAL.Time.isDate` and `ICAL.TimezoneService`; adapt imports to its ESM entry.

### 3. Create the migration

- `yarn supabase migration new ical_import_sync`. A header comment lists the numbered sections below (style of `20261216161407_online_evals.sql`).
- **`private.ical_sync_slot(ts timestamptz) returns text`**, immutable, `search_path = ''`: `to_char(ts at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS')`. The single source of the slot format used in event ids by both the scheduler and Sync now.
- **`public.ical_feed`**:
  - `id uuid primary key default gen_random_uuid()`, `tenant_id uuid not null references public.tenant (id) on delete cascade`, `property_unit_id uuid not null`, `source text not null check (source in ('airbnb', 'booking', 'vrbo', 'other'))`, `url text not null`, `etag text null check (char_length(etag) <= 500)`, `content_hash text null check (char_length(content_hash) <= 128)`, `next_sync_at timestamptz not null default now() + random() * interval '15 minutes'`, `last_synced_at timestamptz null`, `last_success_at timestamptz null`, `last_error text null check (char_length(last_error) <= 500)`, `consecutive_failures integer not null default 0 check (>= 0)`, `consecutive_empty integer not null default 0 check (>= 0)`, `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`.
  - URL check `ical_feed_url_check`: `char_length(url) <= 2000 and (url ~ '^https://[^/@\s]+' or url ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]+)?/')`. The http form exists only so a developer can link the fixture route; the fetcher refuses it outside development, and the dashboard accepts it only in development.
  - `constraint ical_feed_property_unit_id_url_key unique (property_unit_id, url)`.
  - `unique (tenant_id, id)` and `unique (tenant_id, property_unit_id, id)` (targets for `blocked_date`).
  - `constraint ical_feed_unit_fkey foreign key (tenant_id, property_unit_id) references public.property_unit (tenant_id, id) on delete cascade`.
  - Index on `next_sync_at` (the scheduler's due scan) and on `(tenant_id)` if the member policy needs it (follow existing tables).
  - `moddatetime` trigger on `updated_at`; `ical_feed_tenant_id_immutable` trigger.
  - Comment on the table and on `url` ("may contain a private token of the other platform: never log it in full, never return it to anyone but members of the tenant").
- **`public.blocked_date`**:
  - `id`, `tenant_id`, `property_unit_id`, `ical_feed_id`, `ical_uid text not null check (char_length(ical_uid) between 1 and 1000)`, `start_date date not null`, `end_date date not null`, `first_seen_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`. No summary or description column.
  - `constraint blocked_date_end_after_start check (end_date > start_date)`.
  - `constraint blocked_date_ical_feed_id_ical_uid_key unique (ical_feed_id, ical_uid)`.
  - `constraint blocked_date_feed_fkey foreign key (tenant_id, property_unit_id, ical_feed_id) references public.ical_feed (tenant_id, property_unit_id, id) on delete cascade` (a blocked date always belongs to its feed's unit and tenant; deleting a feed deletes its dates).
  - `constraint blocked_date_unit_fkey foreign key (tenant_id, property_unit_id) references public.property_unit (tenant_id, id) on delete cascade`.
  - `create index blocked_date_unit_start_idx on public.blocked_date (property_unit_id, start_date)`.
  - `blocked_date_tenant_id_immutable` trigger. No `moddatetime` trigger: `sync_blocked_dates` sets `updated_at` only when the dates change, so an unchanged re-sync leaves the row identical.
- **RLS and privileges**:
  - Enable RLS on both tables.
  - `ical_feed`: policies `ical_feed_select_member` (select), `ical_feed_insert_member` (insert, `with check` member shape), `ical_feed_delete_member` (delete), all `to authenticated`, member shape `tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))`. No update policy. Privileges: `revoke insert, update on public.ical_feed from anon, authenticated`; `grant insert (tenant_id, property_unit_id, source, url) on public.ical_feed to authenticated`. Members can therefore never set `next_sync_at`, `etag`, counters or `last_error` directly.
  - `blocked_date`: `blocked_date_select_member` only. `revoke insert, update, delete on public.blocked_date from anon, authenticated`.
  - No agent-token policy on either table (the agent reads availability in a later slice; `agent_token.test.sql` set assertions stay unchanged).
- **`public.request_ical_sync(feed_id uuid) returns table (source text, slot text)`**: `security definer`, `search_path = ''`, executable by `authenticated` only. Locks the feed row where `id = feed_id and tenant_id in (select private.member_tenant_ids())`; no row returns no row (the action reports not found). Sets `next_sync_at = least(next_sync_at, date_trunc('minute', now()))` and returns `source` and `private.ical_sync_slot(<new next_sync_at>)`. A second press in the same minute returns the same slot, and the scheduler, when it claims the feed, sends the same event id, so Inngest drops the duplicates.
- **`public.claim_due_ical_feeds(batch_size integer default 500) returns table (id uuid, source text, slot text)`**: `security definer`, service role only. `with due as (select id, next_sync_at from public.ical_feed where next_sync_at <= now() order by next_sync_at limit batch_size for update skip locked) update public.ical_feed f set next_sync_at = now() + interval '15 minutes' from due where f.id = due.id returning f.id, f.source, private.ical_sync_slot(due.next_sync_at)`. The 15 minute move is a lease: if the per-feed run never happens, the feed is claimed again later with a new slot.
- **`public.sync_blocked_dates(feed_id uuid, events jsonb, etag text, content_hash text) returns table (upserted integer, deleted integer)`**: `security definer`, `search_path = ''`, service role only. Steps:
  1. `select ... from public.ical_feed where id = feed_id for update`; no row returns no row (feed removed meanwhile).
  2. Refuse `events` that is not a JSON array with `22023`.
  3. Upsert `select distinct on (e->>'uid') ...` from `jsonb_array_elements(events)` with `(e->>'start')::date`, `(e->>'end')::date`, the feed's `tenant_id` and `property_unit_id`, `on conflict on constraint blocked_date_ical_feed_id_ical_uid_key do update set start_date = excluded.start_date, end_date = excluded.end_date, updated_at = now() where (blocked_date.start_date, blocked_date.end_date) is distinct from (excluded.start_date, excluded.end_date)`. A bad range raises `23514` and rolls back the whole sync (never a partial apply).
  4. `delete from public.blocked_date where ical_feed_id = feed_id and ical_uid <> all(<uids of this fetch>)` (an empty array deletes all of this feed's rows, which is correct only because the caller decided to apply an empty result).
  5. Update the feed: `etag`, `content_hash`, `last_synced_at = now()`, `last_success_at = now()`, `last_error = null`, `consecutive_failures = 0`, `consecutive_empty = 0`, `next_sync_at = now() + interval '15 minutes'`.
     Every statement filters by this `feed_id`; other feeds are never touched.
- **`public.mark_ical_unchanged(feed_id uuid) returns void`**, service role only: `last_synced_at = now()`, `last_success_at = now()`, `last_error = null`, `consecutive_failures = 0`, `next_sync_at = now() + interval '15 minutes'`. Blocked dates, `etag`, `content_hash` and `consecutive_empty` unchanged (see Notes for why the failure state is cleared).
- **`public.record_ical_empty_hold(feed_id uuid) returns integer`** (the new `consecutive_empty`), service role only: `consecutive_empty = consecutive_empty + 1`, `last_error = 'The calendar came back empty; keeping the previous dates.'`, `last_synced_at = now()`, `next_sync_at = now() + interval '15 minutes'`.
- **`public.record_ical_fetch_failure(feed_id uuid, error text, retry_in_minutes integer) returns boolean`** (true when a failing-feed email was queued), service role only: lock the row; `consecutive_failures + 1`, `last_error = left(error, 500)`, `last_synced_at = now()`, `next_sync_at = now() + make_interval(mins => greatest(1, least(retry_in_minutes, 360)))`. Then, when `coalesce(last_success_at, created_at) <= now() - interval '24 hours'`, insert into `public.outbox (tenant_id, kind, payload, dedupe_key)` values (`tenant_id`, `'host_ical_feed_failing'`, `jsonb_build_object('ical_feed_id', id)`, `'ical-failing-' || id || '-' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD')`) `on conflict on constraint outbox_dedupe_key_key do nothing`. Same transaction as the failure update (D6).
- **Outbox kind:** `alter table public.outbox drop constraint outbox_kind_check, add constraint outbox_kind_check check (kind in ('host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing'))`.
- **`public.outbox_ical_feed_failing_email(ical_feed_id uuid) returns table (recipients text[], tenant_name text, unit_name text, source text, feed_host text, last_error text, failing_since timestamptz, consecutive_failures integer)`**: `security definer`, stable, service role only, modelled on `outbox_host_quota_email`. Recipients are the tenant's **owners** (`role = 'owner'`) with an email. `feed_host` is the URL's host only (`substring(url from '^[a-z]+://([^/:?#]+)')`), never the URL. No row when the feed is gone.
- Every new function: `revoke all ... from public, anon, authenticated` then `grant execute` to the single intended role. Comments on every table and function naming issue #94 and D7.

### 4. Extend the pgTAP fixture

- In `supabase/tests/00000-test-helpers.sql`, extend `tests.seed_two_tenants()` with one `ical_feed` per tenant (A `00000000-0000-0000-0009-00000000000a`, source `airbnb`, `https://www.airbnb.com/calendar/ical/a.ics?s=secret-a`; B `...0009-00000000000b`, source `booking`) and one `blocked_date` per tenant (`...000a-00000000000a` and `...000a-00000000000b`, uid `uid-a` / `uid-b`, a two-night range). Set `next_sync_at` explicitly in the far future so `claim_due_ical_feeds` tests control what is due. Update the fixture comment block.

### 5. Write the pgTAP tests (they fail without the migration)

- `supabase/tests/ical_feed.test.sql`, copying `property_unit.test.sql`'s structure:
  - owner A and staff A see feed A only; owner B sees feed B only; stranger and anon see none.
  - staff A inserts a feed on unit A (allowed); member A inserting with tenant B's id, or on unit B with tenant A's id, fails (RLS or composite FK).
  - a second feed with the same (`property_unit_id`, `url`) raises `23505` and the message names `ical_feed_property_unit_id_url_key` (pins the constraint name the web app matches).
  - the same URL on another unit is allowed.
  - member A updating `next_sync_at`, `last_error` or `url` fails with `42501`.
  - member A deletes feed A and its blocked dates are gone (cascade); member A deleting feed B removes 0 rows.
  - URL check: `ftp://`, `http://example.com/` and a 2001-character URL are refused (`23514`); `http://localhost:3011/dev/ical/a.ics` is accepted.
  - a new feed's `next_sync_at` lies within `[now(), now() + 15 minutes]`.
  - `request_ical_sync`: as staff A on feed A returns one row with source `airbnb`; called twice returns the same slot; `next_sync_at` is now at or before `now()`; as owner B on feed A returns no row and changes nothing; anon cannot execute it.
  - `tenant_id` update raises `tenant_id is immutable`.
- `supabase/tests/blocked_date.test.sql`:
  - members see only their tenant's blocked dates; anon and stranger see none.
  - owner A insert, update and delete on `blocked_date` fail with `42501` (members cannot write).
  - duplicate (`ical_feed_id`, `ical_uid`) raises `23505` (as postgres).
  - `end_date = start_date` raises `23514`.
  - a blocked date whose `property_unit_id` differs from its feed's unit is refused (composite FK).
  - deleting unit A cascades to its feeds and blocked dates.
- `supabase/tests/sync_blocked_dates.test.sql` (as `service_role` via `set local role service_role`):
  - apply `[uid-1, uid-2]` to feed A: two rows (plus the seeded `uid-a` is deleted because it is missing from the fetch).
  - calling it again with the same input leaves the same rows: same ids, `first_seen_at` and `updated_at` (compare with `results_eq` on a snapshot taken between calls).
  - changing uid-1's dates updates that row in place (same id, new dates, `first_seen_at` unchanged).
  - a UID missing from the next fetch is deleted.
  - feed B's rows are untouched throughout.
  - the feed's `etag`, `content_hash`, `last_success_at` are set, `consecutive_failures`, `consecutive_empty` reset to 0, `last_error` null.
  - an events array with a bad range raises `23514` and leaves feed A's previous rows and counters exactly as before.
  - an empty array deletes every row of feed A only.
  - duplicate UIDs inside one events array do not raise.
  - a removed feed id returns no row.
  - `authenticated` (owner A) and `anon` cannot execute it (`42501`).
- `supabase/tests/ical_sync_jobs.test.sql` (service role):
  - `claim_due_ical_feeds`: after setting feed A due, returns feed A once with the slot of its old `next_sync_at` and moves `next_sync_at` about 15 minutes ahead; a second call returns nothing; feed B (not due) is never returned; `batch_size` is respected.
  - `record_ical_fetch_failure`: increments `consecutive_failures`, sets `last_error` and `next_sync_at = now() + retry`; no outbox row while `last_success_at` is recent; with `last_success_at` 25 hours ago it inserts one `host_ical_feed_failing` row with the dedupe key `ical-failing-<feed_id>-<UTC date>` and payload `{ical_feed_id}` only; a second failure the same day inserts nothing more; a never-synced feed created 25 hours ago also queues one.
  - `record_ical_empty_hold`: increments `consecutive_empty`, sets the exact sentence, keeps blocked dates.
  - `mark_ical_unchanged`: touches `last_synced_at`, clears failure state, keeps blocked dates, `etag` and `content_hash`.
  - `outbox_ical_feed_failing_email`: returns owner A's email only (not staff A), the host `www.airbnb.com`, and no column contains `secret-a`.
  - none of these is executable by `authenticated` or `anon`.
- Update `supabase/tests/rls_enabled.test.sql`: `has_table` for `ical_feed` and `blocked_date`, plan count plus 2. It already enforces RLS and the immutability triggers.
- Extend `supabase/tests/host_b_isolation.test.sql` with "owner B lists only feed B" and "owner B lists only blocked date B" (plan count adjusted).
- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`; fix the migration until everything passes (including `agent_token.test.sql`, `outbox.test.sql`, `plan_limits.test.sql`).

### 6. Agent app: event contract and log-safe URL

- `src/ical/events.ts`: `ICAL_FEED_SYNC_EVENT = "ical/feed.sync"`, `type IcalFeedSyncData = { ical_feed_id: string; source: string }`, `icalSyncEventId(feedId, slot) => \`ical-${feedId}-${slot}\``. LANDMINE comment: `apps/web/src/lib/ical-events.ts` sends the same name, data and id rule; the slot always comes from the database (`private.ical_sync_slot`), never from a JavaScript `Date`.
- `src/ical/feed-url.ts`: `describeFeedUrl(url)` returns `<host> #<first 8 hex of sha256(url)>`; an unparseable URL returns `invalid-url #<hash>`. Every log line in `src/ical/` uses it and never the URL.
- Tests `tests/ical/feed-url.unit.test.ts`: the output never contains the path or query (`secret` token), and is stable for the same URL.

### 7. Agent app: SSRF address guard

- `src/ical/address-guard.ts`:
  - `isForbiddenAddress(ip: string): boolean` using `node:net` `BlockList`: IPv4 `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16` (link-local and the `169.254.169.254` metadata address), `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`; IPv6 `::/128`, `::1/128`, `fc00::/7` (includes `fd00:ec2::254`), `fe80::/10`, `ff00::/8`, and IPv4-mapped (`::ffff:a.b.c.d`) and NAT64 (`64:ff9b::/96`) addresses checked against the IPv4 list. Anything that does not parse as an IP is forbidden.
  - `guardedLookup(resolve = dns.lookup)`: a `lookup` function for `https.request` that resolves with `{ all: true }`, fails with a typed `ForbiddenAddressError` if any address is forbidden, else returns the first allowed address. Because it runs at connect time for every hop, DNS rebinding between check and connect is impossible.
  - `allowsDevLocalhost(url, env)`: true only when `env.NODE_ENV === "development"`, protocol `http:` and hostname `localhost` or `127.0.0.1`.
- Tests `tests/ical/address-guard.unit.test.ts`: every private, loopback, link-local, metadata, CGNAT, multicast, unique-local and mapped address refused; `93.184.216.34` and a public IPv6 allowed; a lookup returning a public and a private address refused; dev localhost allowed only with `NODE_ENV=development`.

### 8. Agent app: hardened fetcher

- `src/ical/fetch-feed.ts`: `fetchFeed(url, { etag, env, transport, now }): Promise<FetchResult>` where `FetchResult` is `{ kind: "not_modified" } | { kind: "ok"; body: string; etag: string | null } | { kind: "error"; message: string }`. `message` is a plain-words sentence shown to the host and never contains the URL:
  - only `https:` (or the dev localhost exception); otherwise "Only https calendar links are supported.".
  - URLs with credentials (`user:pass@`) refused.
  - default `transport` uses `node:https` (`node:http` only for the dev exception) with `lookup: guardedLookup()` (skipped for the dev exception), headers `Accept: text/calendar, */*;q=0.5`, `Accept-Encoding: identity`, `User-Agent: host-issebya-ical-sync`, `If-None-Match` when an ETag is stored.
  - one `AbortSignal.timeout(10_000)` across all hops: "The calendar did not answer within 10 seconds.".
  - streams the body and aborts above 2 MB (`2 * 1024 * 1024` bytes): "The calendar file is larger than 2 MB.". A `Content-Length` above the limit is refused before reading.
  - a `Content-Encoding` other than identity is refused.
  - redirects (301, 302, 303, 307, 308) followed manually up to 3; the `Location` is resolved against the current URL and re-checked (scheme, credentials, guard on connect); the 4th: "The calendar link redirects too many times."; a redirect to http or a private address: "The calendar link points to a private or unsupported address.".
  - `304` returns `not_modified`; other non-2xx: "The calendar answered with HTTP <status>."; DNS failure or connection error: "The calendar could not be reached.".
  - the body is decoded as UTF-8.
- Tests `tests/ical/fetch-feed.unit.test.ts` with a fake `transport` and fake resolver: 200 returns body and ETag; `If-None-Match` is sent; 304 returns `not_modified`; 500 and 404 errors; a redirect to a host resolving to `10.0.0.1` refused; a redirect to `http://` refused; 3 redirects followed, the 4th refused; body above 2 MB refused; timeout reported; `http://localhost` refused when `NODE_ENV` is `production` or `test`, allowed when `development`; no error message contains the URL.

### 9. Agent app: parser

- `src/ical/parse-feed.ts`: `parseFeed(text, { timeZone, today }): ParseResult` where `ParseResult` is `{ ok: true; events: { uid: string; start: string; end: string }[]; skipped: { recurring: number; old: number; cancelled: number; noUid: number; invalid: number } } | { ok: false; message: "The calendar file could not be read." }`.
  - `ICAL.parse` errors, a root that is not `VCALENDAR`, or more than 5,000 `VEVENT`s give `ok: false`.
  - register every `VTIMEZONE` of the file with `ICAL.TimezoneService` before reading events.
  - skip and count: events with `RRULE` or `RECURRENCE-ID` (recurring), `STATUS:CANCELLED`, no `UID`, unreadable `DTSTART`.
  - all-day `DATE` values: `start` = DTSTART, `end` = DTEND (exclusive).
  - date-time values: convert DTSTART and DTEND to the unit's `timeZone` (the property's IANA timezone) with `Intl.DateTimeFormat("en-CA", { timeZone })`; floating times are read as the unit's local time. `start` = local date of DTSTART, `end` = local date of DTEND (the checkout day stays free, like DTEND for all-day events).
  - missing DTEND: `DURATION` when present, else one day (`end = start + 1`).
  - when `end <= start` after conversion, `end = start + 1`.
  - events whose `end` is more than 30 days before `today` are skipped as `old`.
  - duplicate UIDs: the last one wins (the database dedupes too).
  - dates are `YYYY-MM-DD` strings; `today` is injected for deterministic tests.
- Fixtures in `tests/ical/fixtures/`: `all-day.ics` (Airbnb shape: `DTSTART;VALUE=DATE`, `DTEND;VALUE=DATE`, `SUMMARY:Reserved`, `UID:...@airbnb.com`), `date-time-tzid.ics` (with a `VTIMEZONE`, an event crossing midnight in UTC but not in the unit's zone), `date-time-utc.ics` (`Z` times), `missing-dtend.ics`, `rrule.ics`, `old-and-new.ics`, `cancelled.ics`, `no-uid.ics`, `duplicate-uid.ics`, `booking-like.ics` (Booking.com shape, `CLOSED - Not available` summaries), `broken.ics`, `empty.ics` (valid calendar, no events).
- Tests `tests/ical/parse-feed.unit.test.ts`: one case per fixture with exact expected `{ uid, start, end }` lists and skip counts; the returned events never contain a summary or description.

### 10. Agent app: decision rules and backoff

- `src/ical/sync-decision.ts`:
  - `failureBackoffMinutes(consecutiveFailuresAfterThis: number)`: 1 gives 15, 2 gives 30, 3 gives 60, then doubling capped at 360 (6 h): 120, 240, 360, 360, ...
  - `EMPTY_APPLY_AFTER = 3`.
  - `contentHash(body)` = sha256 hex.
  - `decideSync({ feed: { etag, contentHash, consecutiveFailures, consecutiveEmpty, hasBlockedDates }, fetched, parsed })` returning one of `{ action: "unchanged" }` (304, or the body's hash equals the stored `content_hash`), `{ action: "failure"; message; retryInMinutes }` (fetch error or parse error), `{ action: "empty_hold" }` (zero events, `hasBlockedDates` true and `consecutiveEmpty + 1 < EMPTY_APPLY_AFTER`), `{ action: "apply"; events; etag; contentHash }` (otherwise, including the third empty fetch in a row and an empty feed that never had events).
- Tests `tests/ical/sync-decision.unit.test.ts`: the backoff schedule; 304 and equal hash give `unchanged`; a fetch error and a parse error give `failure` and never `apply`; first and second empty fetch of a feed with dates give `empty_hold`; the third gives `apply` with zero events; an empty feed without dates applies at once; a non-empty fetch after holds applies.

### 11. Agent app: database wrappers

- `src/ical/ical-db.ts` with `createAdminClient()` (service role, a cross-tenant system job like the outbox; header comment says so): `claimDueIcalFeeds(batchSize)`, `loadFeedForSync(feedId)` (selects `id, source, url, etag, content_hash, consecutive_failures, consecutive_empty`, the unit's property `timezone`, and whether any `blocked_date` row exists for the feed), `syncBlockedDates(feedId, events, etag, contentHash)`, `markIcalUnchanged`, `recordIcalEmptyHold`, `recordIcalFetchFailure(feedId, message, retryInMinutes)`, `icalFeedFailingEmailContext(feedId)`. Errors throw `[ical] <fn> failed: <db message>` without the URL.

### 12. Agent app: Inngest functions

- `src/ical/ical-scheduler.ts`:
  - pure `toSyncEvents(rows)` mapping each `{ id, source, slot }` to `{ id: icalSyncEventId(id, slot), name: ICAL_FEED_SYNC_EVENT, data: { ical_feed_id: id, source } }`.
  - `icalSchedulerFunction = inngest.createFunction({ id: "ical-scheduler", triggers: [{ cron: "* * * * *" }] }, ...)`: `step.run("claim", () => claimDueIcalFeeds(500))`, then `step.sendEvent("fan-out", toSyncEvents(rows))` when there are rows (chunk at 500 per `sendEvent`). Because `claim` is memoized, a retried run re-sends the same ids and Inngest drops them.
- `src/ical/ical-feed-sync.ts`:
  - `icalFeedSyncFunction = inngest.createFunction({ id: "ical-feed-sync", triggers: [{ event: ICAL_FEED_SYNC_EVENT }], concurrency: [{ limit: 50 }, { limit: 10, key: "event.data.source" }], retries: 2 }, ...)`.
  - a pure, dependency-injected `runFeedSync(feedId, deps)` used by the function and the tests: load the feed (gone: return `skipped`); one `step.run("fetch-and-parse")` that fetches, hashes and parses and returns only small data (events, hash, etag, counts, or the error message; never the raw body, to stay under Inngest step output limits); `decideSync`; then one `step.run` for the chosen database call. One log line per run: `[ical] <describeFeedUrl> <action> events=<n> recurring_ignored=<n> old_ignored=<n>`.
  - an unexpected exception (database down) is thrown so Inngest retries; fetch and parse errors are never thrown, they become `failure`.
- Register both in `src/app/api/inngest/route.ts`.
- Tests:
  - `tests/ical/ical-scheduler.unit.test.ts`: event ids are `ical-<feed_id>-<slot>`, data holds id and source only, the same rows give identical events (retry-safe), and no rows means no send.
  - `tests/ical/ical-feed-sync.unit.test.ts` with fake deps: fetch error calls `recordIcalFetchFailure` with the backoff for `consecutive_failures + 1` and never `syncBlockedDates`; parse error likewise; 304 calls `markIcalUnchanged` only; suspicious empty calls `recordIcalEmptyHold` only; third empty calls `syncBlockedDates` with `[]`; normal fetch applies; a removed feed does nothing; no logged line contains the URL.

### 13. Agent app: failing-feed email

- `src/outbox/emails.ts`: `HostIcalFeedFailingContext` and `hostIcalFeedFailingEmail(ctx, webAppUrl)`: subject `A calendar for <unit name> has not synced for 24 hours`; body names the source, the feed host (never the URL), the last error and since when; link to `/dashboard/units/<unit id>` (add `unit_id` to the context function's output).
- `src/outbox/outbox-db.ts`: `OutboxKind` gets `host_ical_feed_failing`; `hostIcalFeedFailingEmailContext(feedId)` calls `outbox_ical_feed_failing_email`.
- `src/outbox/process-outbox.ts`: `icalFailingContext` in `OutboxDeps`; `planHostIcalFeedFailing` (missing `ical_feed_id` fails; feed gone skips `feed_gone`; `consecutive_failures = 0` skips `recovered`; no owner email skips `no_recipients`); `outbox-worker.ts` wires the live dep.
- Extend `tests/outbox/emails.unit.test.ts` (no URL, only host) and the process-outbox unit tests (the new kind's skip and send paths).

### 14. Web app: data helpers and form parsing

- `apps/web/src/lib/ical-feeds.ts`:
  - `ICAL_SOURCES` and labels (`Airbnb`, `Booking.com`, `VRBO`, `Other`).
  - `parseIcalFeedForm(formData, { nodeEnv })`: source in the list; URL trimmed, parsed with `new URL`, `https:` only (plus `http://localhost` / `127.0.0.1` when `nodeEnv === "development"`), no credentials, at most 2,000 characters. Errors: "Choose where this calendar comes from.", "Paste the calendar's https link.".
  - `loadIcalFeeds(supabase, unitId)`: `id, source, url, last_synced_at, last_success_at, last_error, consecutive_failures` ordered by `created_at`; the page shows `feedHost(url)` only.
  - `loadUpcomingBlockedDates(supabase, unitId, today)`: `start_date, end_date, ical_feed(source)` where `end_date > today` and `start_date < today + 90 days`, ordered by `start_date`. `today` is the property's local date (the unit's property timezone).
  - `addIcalFeed(supabase, unitId, value)`: re-reads the unit under RLS for `tenant_id` (never from the form), inserts `tenant_id, property_unit_id, source, url`.
  - `removeIcalFeed(supabase, unitId, feedId)`, `requestIcalSync(supabase, feedId)` (RPC `request_ical_sync`).
- `apps/web/src/lib/db-errors.ts`: `ICAL_FEED_URL_CONSTRAINT = "ical_feed_property_unit_id_url_key"`, `isDuplicateIcalFeed(error)`, `DUPLICATE_ICAL_FEED_TEXT = "This calendar is already linked."`.
- `apps/web/src/lib/ical-events.ts`: `notifyIcalSync({ feedId, source, slot }, send = defaultSend)` sending `{ id: \`ical-${feedId}-${slot}\`, name: "ical/feed.sync", data: { ical_feed_id, source } }`through`new Inngest({ id: "host-issebya-web" })`built at call time; failure logged with the feed id only and swallowed (the feed is due anyway, so the scheduler picks it up within a minute). LANDMINE comment pointing at`apps/guest-communication-agent/src/ical/events.ts`.
- Tests `ical-feeds.unit.test.ts` (form parsing: https accepted, http refused, http localhost only in development, credentials refused, unknown source refused, insert payload takes `tenant_id` from the unit row not the form) and `ical-events.unit.test.ts` (exact id, name and data; a failing send does not throw).

### 15. Web app: Calendars section and actions

- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.ts` (`"use server"`, `isUuid` on every id, `failOnDbError` for unexpected errors, `revalidatePath(unitPath(unitId))`):
  - `addIcalFeedAction(unitId, prev, formData)`: parse; insert; a `23505` on `ical_feed_property_unit_id_url_key` returns "This calendar is already linked." (from the UNIQUE, no pre-check); success returns "Calendar linked. The first sync runs within 15 minutes."
  - `removeIcalFeedAction(unitId, feedId)`.
  - `syncIcalFeedNowAction(unitId, feedId)`: RPC `request_ical_sync`; no row is not found; else `notifyIcalSync` with the returned `source` and `slot`.
- `calendars-section.tsx` (server component, rendered by the unit page under the unit form): heading "Calendars"; the add form (`ical-feed-form.tsx`, client, `useActionState`, `FormMessage`); a list of feeds with source label, host, "Last synced" (`Never` or a formatted time), "Last error" (the stored plain sentence or "None"), and Remove and Sync now buttons (forms bound to the actions); then "Blocked dates (next 90 days)" listing `start to end (checkout)` ranges and the source only, or "No blocked dates in the next 90 days.".
- Update `apps/web/src/app/dashboard/units/[unitId]/page.tsx` to load feeds and blocked dates and render the section for every member role.
- Tests: `calendars/actions.unit.test.ts` (duplicate message from a `23505` with the constraint name; https enforced; tenant_id from the unit row; sync now sends one event with the slot from the RPC; a second call returning the same slot sends the same id; RPC no row gives not found; bad uuid gives not found) and extend `[unitId]/page.unit.test.ts` (the section renders the feed host but not the URL path or query, last error text, and the blocked ranges with their source).

### 16. Web app: development fixture route and fixtures

- `apps/web/src/app/dev/ical/[file]/route.ts`: `export const dynamic = "force-dynamic"`; `GET` returns 404 unless `process.env.NODE_ENV === "development"`; the file name must match `^[a-z0-9-]+\.ics$` (else 404, no path traversal); reads `path.join(process.cwd(), "dev-fixtures", "ical", file)` (404 when missing); responds `text/calendar; charset=utf-8` with an `ETag` (sha256 of the content, quoted) and 304 when `If-None-Match` matches, so the ETag path can be tried by hand.
- Fixtures `apps/web/dev-fixtures/ical/`: `airbnb-sample.ics` (three all-day `Reserved` events with `@airbnb.com` UIDs in the coming weeks, one `Airbnb (Not available)` block), `booking-sample.ics` (Booking.com shape: `CLOSED - Not available`, UIDs per event), `empty.ics` (a valid calendar with no events), `broken.ics` (not iCalendar), and `README.md`: link `http://localhost:3011/dev/ical/airbnb-sample.ics` on a unit, then edit the file to add an event (new booking), remove one (cancellation), swap in an empty calendar three times (hold, hold, apply), or break it (failure, backoff, nothing wiped). Fixture dates must be far enough in the future to stay useful (for example 2027 and later).
- Test `route.unit.test.ts`: 404 when `NODE_ENV` is `production` and `test` (`vi.stubEnv`); serves `airbnb-sample.ics` with `text/calendar` in development; `..%2F` and `.env` names give 404; 304 on a matching ETag.
- Confirm `knip` sees the route and fixtures directory without new ignores; confirm `eslint` (`no-secrets`, `security`) passes on the fixtures and route (a `security/detect-non-literal-fs-filename` warning on the validated name gets a justified inline disable only if lint requires it).

### 17. Documentation

- `supabase/app_docs/ical-import-schema.md`: the two tables, constraints and what each UNIQUE prevents, RLS and column privileges, every function with its caller and grant, the slot format and why Sync now and the scheduler share event ids, the outbox kind and dedupe key, how to run the tests.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: how sync works (scheduler, lease, per-feed function, concurrency), safety rules (never wipe on a bad fetch, suspicious empty feed applied after 3, backoff 15 min, 30 min, 1 h, up to 6 h, failing-feed email after 24 h once per day), fetch safety (https only, SSRF guard at connect time, redirects, limits, dev localhost exception), URL privacy in logs, parsing rules, and how to test with the fixtures (link the fixture URL, press Sync now, edit files).
- `apps/web/app_docs/unit-calendars.md`: the Calendars section, actions, duplicate message, Sync now dedupe, the dev fixture route.
- `docs/conditional-docs.md`: append one entry at the end of the `supabase`, `apps/web` and `apps/guest-communication-agent` sections, each with two or three "when to read" conditions.
- `docs/design/multi-tenant.md`: D2 `ical_feed` row gets the new columns and `source` `other`; D7 records that export is built in M4.1; build plan table: M3 lists "`ical_feed`, `blocked_date`, import sync (D7)" and M4 adds "iCal export `/ical/<ical_export_token>.ics` (M4.1, D7)".
- `apps/guest-communication-agent/README.md` (or ENGINEERING.md, where Inngest functions are listed): add the two functions.
- No change to `.adw/project.md` is needed (no new workspace, port or script). Grep the diff for em-dashes before finishing.

### 18. Browser review (no E2E suite exists)

- The profile says E2E is none and every workspace is reviewed from the diff, the plan and the test output; no agent-driven journey is added because the dashboard section is covered by unit and render tests, and the sync job by unit and pgTAP tests. For a reviewer who opens the app by hand: `/dashboard/units/<unit id>` of the seeded demo tenant at a desktop viewport (1280 px) shows a "Calendars" heading, the add form, a linked feed with its host, "Last synced", "Last error", Remove and Sync now, and a "Blocked dates (next 90 days)" list; at 375 px the list and buttons wrap without horizontal scroll.

### 19. Run the validation commands

- Run every command in `Validation Commands` below and fix anything that fails.

## Testing Strategy

### Unit Tests

- Agent (`apps/guest-communication-agent/tests/ical/`): address guard, fetcher (fake transport and resolver: redirects, limits, timeout, status codes, ETag, dev localhost), parser (fixtures), decision and backoff, scheduler event ids, per-feed run orchestration, log-safe URL description; outbox email template and plan for the new kind.
- Web (`apps/web/src/`): form parsing, insert payload, duplicate message, Sync now event id and swallowed send failure, actions, unit page render, dev fixture route.
- pgTAP (`supabase/tests/`): schema, constraints, RLS, isolation, privileges, `sync_blocked_dates` semantics, job functions and the failing-feed outbox row.

### Test Coverage

- `supabase/tests/ical_feed.test.sql`, `blocked_date.test.sql` (pgTAP): catch cross-tenant reads and writes, a missing UNIQUE, a member able to write `blocked_date` or the sync columns, and a broken cascade; nothing covers these tables today.
- `supabase/tests/sync_blocked_dates.test.sql` (pgTAP): catches a non-idempotent upsert, a missing UID not deleted, a sync touching another feed, a partial apply on bad input.
- `supabase/tests/ical_sync_jobs.test.sql` (pgTAP): catches double claiming, a wrong slot, a failing-feed email sent more than once a day or before 24 hours, the feed URL leaking into the email context.
- `tests/ical/parse-feed.unit.test.ts` (Vitest unit): catches wrong all-day, date-time and missing-DTEND ranges and RRULE events slipping in.
- `tests/ical/address-guard.unit.test.ts`, `fetch-feed.unit.test.ts` (Vitest unit): catch SSRF to private, loopback, link-local and metadata addresses, including after redirects, plus missing size, time and redirect limits.
- `tests/ical/sync-decision.unit.test.ts` (Vitest unit): catches a wipe on a bad or suspicious empty fetch and a wrong backoff schedule.
- `tests/ical/ical-scheduler.unit.test.ts`, `ical-feed-sync.unit.test.ts` (Vitest unit): catch event ids that would double-send on a retried scheduler and wrong database calls per outcome.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.unit.test.ts`, `src/lib/ical-feeds.unit.test.ts`, `src/lib/ical-events.unit.test.ts`, extended `page.unit.test.ts` (Vitest unit): catch a pre-check instead of the UNIQUE message, an http URL accepted in production, a tenant_id taken from the form, a Sync now event id that differs from the scheduler's, the URL query shown on the page.
- `apps/web/src/app/dev/ical/[file]/route.unit.test.ts` (Vitest unit): catches the fixture route answering outside development or allowing path traversal.

### Edge Cases

- Feed removed while its sync is in flight (`sync_blocked_dates` and the record functions return no row; nothing recreated).
- Unit deleted: feeds and blocked dates cascade.
- Same URL on two units of one tenant (allowed) and twice on one unit (refused).
- 304 with no stored ETag (cannot happen; treated as unchanged only when an ETag was sent).
- Equal content hash but a changed ETag: unchanged, no rewrite.
- An event's date-time converted to the property's timezone crossing midnight; a floating date-time; DTEND before DTSTART; zero-length events.
- `DURATION` instead of DTEND.
- Duplicate UIDs in one file; events without UID; `STATUS:CANCELLED`; `RRULE` and `RECURRENCE-ID` overrides.
- Events ended more than 30 days ago (skipped, then deleted from `blocked_date` by the next apply since they are missing from the fetch).
- A feed that never had events returning empty (applied at once); a feed with dates returning empty once, twice, three times; empty then non-empty (counter reset).
- Redirect chain of exactly 3 (allowed) and 4 (refused); redirect to a relative `Location`; redirect to `http`; DNS returning both a public and a private address; IPv4-mapped IPv6.
- Body exactly 2 MB versus 2 MB plus one byte; missing `Content-Length`.
- Sync now pressed twice in the same minute (same slot, one event), across a minute boundary (two syncs, acceptable), and on a feed of another tenant (not found).
- Inngest send failure on Sync now (feed already due; the scheduler sends within a minute with the same id).
- A never-successful feed failing for 24 hours since creation (email queued); the email worker running after the feed recovered (skipped `recovered`).

## Acceptance Criteria

- One new migration; no applied migration edited; `supabase/legacy-migrations/` untouched.
- `ical_feed` and `blocked_date` exist with the columns in the issue, composite foreign keys with `tenant_id`, UNIQUE (`property_unit_id`, `url`) and UNIQUE (`ical_feed_id`, `ical_uid`), `check (end_date > start_date)`, index on (`property_unit_id`, `start_date`), RLS enabled, `tenant_id` immutability triggers, no summary or description stored.
- Members read and manage `ical_feed` of their tenant only; members cannot write `blocked_date`; anon and strangers see nothing; the agent token sees neither table.
- `sync_blocked_dates` called twice with the same input leaves identical rows, deletes a missing UID, never touches another feed, and resets the failure counters.
- The scheduler claims due feeds with `FOR UPDATE SKIP LOCKED`, moves `next_sync_at` forward and sends one event per feed with id `ical-<feed_id>-<slot of old next_sync_at>`; new feeds start within 15 minutes at random.
- The per-feed function has concurrency 50 overall and 10 per source; it never changes blocked dates on a network, status or parse error, backs off 15 min, 30 min, 1 h, then up to 6 h, holds a suspicious empty feed with the exact sentence and applies it on the third empty fetch, and skips unchanged content.
- Fetching is https only (dev `http://localhost` exception only when `NODE_ENV=development`), 10 s, 2 MB, at most 3 redirects, and refuses private, loopback, link-local and metadata addresses on every hop.
- No log line, error message or email contains a feed URL; logs carry the host and a short hash.
- A feed failing for 24 hours queues one `host_ical_feed_failing` outbox row per day (dedupe key `ical-failing-<feed_id>-<YYYY-MM-DD>`) addressed to the tenant owners.
- The unit page shows the Calendars section: add (https only, duplicate message from the UNIQUE), list with source, Last synced, Last error, Remove and Sync now (twice within a minute sends no extra sync), and the next 90 days of blocked dates with ranges and source only.
- `/dev/ical/<file>.ics` serves the fixtures in development and returns 404 otherwise; Airbnb- and Booking.com-shaped samples, an empty and a broken file exist.
- App docs, conditional-docs entries and the design doc (export in M4.1) are updated.
- Typecheck, lint, format, knip, unit tests, build and pgTAP pass. No em-dashes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of both changed apps.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including absolute imports in web and the security plugins.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and fixtures.
- `yarn knip` - no unused exports, files or dependencies (`ical.js` must be used).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - all Vitest unit tests, including the new parser, guard, fetcher, decision, scheduler, actions and route tests (integration tests run when the local stack is up).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build without env.
- `yarn supabase start` - local database (idempotent).
- `yarn supabase db reset` - applies the new migration on a clean local database.
- `yarn supabase test db` - every pgTAP file, the four new ones and the existing isolation, agent token and outbox tests.
- `rg -n "\x{2014}" specs supabase/migrations supabase/tests supabase/app_docs apps/web/src apps/web/app_docs apps/web/dev-fixtures apps/guest-communication-agent/src apps/guest-communication-agent/tests apps/guest-communication-agent/app_docs docs || true` - must print nothing (no em-dashes).
- `git diff --name-only origin/develop -- supabase/migrations` - must list only the one new migration file.

## Notes

- New dependency: `ical.js` in `guest-communication-agent`, added with `yarn workspace guest-communication-agent add ical.js` (maintained by Mozilla, no transitive runtime dependencies, its own types). No other new dependency: the SSRF guard uses `node:net` `BlockList` and `node:dns`, the fetcher `node:https`.
- Why `node:https` and not global `fetch`: the `lookup` option checks every resolved address at connect time on every hop, which closes the DNS rebinding gap of "resolve, check, then fetch", and needs no `undici` dependency.
- Interpretation: on 304 or an unchanged hash, the feed's blocked dates are not touched (as the issue says), but `mark_ical_unchanged` also clears `last_error` and `consecutive_failures` and sets `last_success_at`, because a successful fetch of unchanged content is a healthy feed; otherwise a feed that recovered while unchanged would show an old error forever and keep the 24 hour email alive.
- Sync now dedupe is per minute slot (`date_trunc('minute', now())`): two presses in the same clock minute produce one event; presses on both sides of a minute boundary may produce two syncs, which is harmless. The scheduler and Sync now produce the same id for the same slot, so a feed is never synced twice for one request.
- Suspicious empty holds are not failures: they do not increase `consecutive_failures`, do not back off, and do not trigger the 24 hour email. They are visible to the host through `last_error`.
- The failing-feed email goes to owners only (the issue says "tenant owner"), unlike the question email, which goes to all members.
- `blocked_date` is not readable by the agent token yet; the availability slice (M3.2) adds the agent policy and the availability view (D7) together with its tests.
- No `SERVICES` entry in `packages/dev-stack` is needed: root `yarn dev` already runs the agent and the Inngest Dev Server, which discover the two new functions. Never start them from an ADW run.
- Conflict detection against our own bookings (D7 `booking_conflict`) waits for M4.
- Load note: with 3,000 feeds spread over 15 minutes the scheduler claims about 200 per minute, far below the 500 batch; the per-source key keeps one slow platform to 10 concurrent runs.
