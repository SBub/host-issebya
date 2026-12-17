# Bug: iCal feed with unreadable events is treated as fresh instead of degraded

## Metadata

issue_number: `155`
adw_id: `71292d50`
issue_json: `{"number":155,"title":"iCal: a feed with unreadable events is degraded, not fresh (agent hands over, guest notice, 24h email)"}`

## Bug Description

A linked iCal feed can apply with events the parser could not read:

- an event with unreadable dates but a known UID keeps its old row (`keep_uids`). If the booking
  moved on the other platform, its new nights are never blocked;
- an event whose UID cannot be read (empty or over 1000 characters, counted as `unreadable_events`)
  cannot be matched, so its old row is deleted and its nights are freed.

In both cases `sync_blocked_dates` stamps `last_success_at = now()` and only sets a warning in
`last_error`. The agent (`check_availability` / `get_quote`, through `isCalendarStale`) and the
guest page (`/stay/[unitId]`, through `isCalendarUnconfirmed`) read only `last_success_at`
(`private.unit_calendar_sync`), so they treat the calendar as fresh: the agent says the nights are
free and quotes them, and the guest page shows no "Calendar not confirmed" notice. Only the host
sees "Last error" on the unit page, and the failing-feed email never fires because the feed keeps
"succeeding".

Expected: a feed has three health states, ok, degraded and failed. A degraded feed makes the unit's
calendar unconfirmed for the agent and the guest page exactly like a stale one, the host is told
that guests see the notice, and the host gets the failing-feed email after 24 hours of degradation
(once per feed and UTC day, the same rule as failures).

## Problem Statement

The database has no durable record that a feed applied with unreadable events, and every
freshness reader (`private.unit_calendar_sync`, `check_availability`, `public_calendar_synced_at`)
uses only `last_success_at`, which a degraded apply moves to now.

## Solution Statement

1. New migration: `ical_feed.degraded_since timestamptz` (nullable). `sync_blocked_dates` sets it
   to `coalesce(degraded_since, now())` when the apply warns (kept UIDs or `unreadable_events > 0`,
   the existing `v_warn`) and to null on a fully readable apply, inside the same guarded update that
   already runs only after the `sync_version` check, so a stale apply never touches it.
2. A degraded feed older than 24 hours queues the existing `host_ical_feed_failing` outbox email
   with the existing dedupe key `ical-failing-<feed_id>-<UTC date>` (from `sync_blocked_dates` on a
   degraded apply and from `record_ical_fetch_failure` when a degraded feed then fails), so one
   email per feed per UTC day covers both incidents.
3. `check_availability` returns one more key, `calendar_degraded` (any feed of the unit has
   `degraded_since` set, via a new `private.unit_calendar_degraded(unit_id)`). The agent's
   `isCalendarStale` returns true when it is set, so `check_availability` and `get_quote` take the
   existing stale path (`STALE_CALENDAR_TEXT`: no availability claim, no price, escalate to host).
4. New anonymous function `public.public_calendar_degraded(unit_id) returns boolean` (one boolean,
   no feed id or URL), read by the guest page next to `public_calendar_synced_at`;
   `isCalendarUnconfirmed` gains a `degraded` input and returns true when it is set.
5. `outbox_ical_feed_failing_email` also returns `degraded_since`; the email uses "could not be
   read" wording when the feed is degraded and not failing.
6. The host's calendar list reads `degraded_since` and adds "Guests are told the host will confirm
   dates until this is fixed." under the existing "Last error" line for a degraded feed.

No change to `ical-feed-sync.ts`, `sync-decision.ts` or `parse-feed.ts`: they already pass
`keep_uids` and `unreadable_events`, and the database decides the state.

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset`.
2. In `psql` as the service role (or in a pgTAP scratch test): create a tenant, property, unit and
   an `ical_feed`; call `sync_blocked_dates(feed, '[]', null, null, 0, '{}', 1)`.
3. Observe `ical_feed.last_success_at = now()`, `last_error = 'Some events in this calendar could
not be read.'`.
4. Call `public.check_availability(unit, today+1, today+2)` as a member: `available = true`,
   `calendar_synced_at` is now. The agent's `isCalendarStale` returns false and `formatAvailability`
   returns `Available: ...`; `get_quote` returns a price.
5. Call `public.public_calendar_synced_at(unit)` as anon: now. `isCalendarUnconfirmed` returns false,
   the stay page shows no "Calendar not confirmed" notice.
6. Set `created_at` and `last_success_at` back 2 days and repeat the degraded apply: no
   `host_ical_feed_failing` outbox row is ever queued.

## Root Cause Analysis

Issues #117 and #128 made unreadable events keep or drop rows and set a host-facing warning in
`last_error`, but modelled the apply as a full success: `sync_blocked_dates` writes
`last_success_at = now()` unconditionally. Freshness for the agent and the guest page is derived
only from `last_success_at` (`private.unit_calendar_sync` -> `calendar_synced_at` /
`public_calendar_synced_at` -> `isCalendarStale` / `isCalendarUnconfirmed`), and the failing-feed
email is queued only by `record_ical_fetch_failure`, keyed on `last_success_at`. The partial-read
state is therefore invisible to every reader except the host's `last_error` line. There is no
column that marks it, so it cannot be detected even by a new reader.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`, `apps/web/AGENTS.md`: conventions
  (yarn only, comments only for landmines, absolute imports in web, integration test rules).
- `docs/design/multi-tenant.md`: D6 (outbox email), D7 (iCal import, availability).
- `docs/conditional-docs.md`: the index; extend the iCal and availability entries.
- `supabase/app_docs/ical-import-schema.md`: `ical_feed` columns, `sync_blocked_dates`, the
  failing-feed email and its dedupe key. Update it.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: the safety rules for unreadable
  events and the failing email. Update it.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: `isCalendarStale`,
  `check_availability` result, the guest page notice. Update it.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: the failing-feed email.
  Update it.
- `apps/web/app_docs/unit-calendars.md`: the Calendars section of the unit page. Update it.
- `supabase/migrations/20261217143203_busy_rows_single_source.sql`: current `sync_blocked_dates`
  (7 arguments) and `record_ical_fetch_failure`; copy their bodies into the new migration.
- `supabase/migrations/20261216225247_availability_quote_follow_ups.sql`: current
  `check_availability`; copy its body and add `calendar_degraded`.
- `supabase/migrations/20261216203321_availability_quote.sql`: `private.unit_calendar_sync`,
  `public_calendar_synced_at` (pattern for the new anon function).
- `supabase/migrations/20261216194421_ical_import_sync.sql`: `outbox_ical_feed_failing_email`
  (return table), the `ical_feed` grants.
- `supabase/tests/sync_blocked_dates.test.sql`, `supabase/tests/ical_sync_jobs.test.sql`,
  `supabase/tests/ical_feed.test.sql`, `supabase/tests/check_availability.test.sql`,
  `supabase/tests/public_busy_days.test.sql`, `supabase/tests/00000-test-helpers.sql`: existing
  pgTAP patterns and fixtures. `check_availability.test.sql` compares whole jsonb objects, so those
  expectations gain `'calendar_degraded', false`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts`: `availabilityRowSchema`,
  `AvailabilityResult`, `checkAvailability` mapping.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts`: `isCalendarStale`,
  `STALE_CALENDAR_TEXT`.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts`: `get_quote` stale gate (uses
  `isCalendarStale`; no logic change expected).
- `apps/guest-communication-agent/tests/tenant-agent/availability-tool.unit.test.ts`,
  `quote-tool.unit.test.ts`, `agent-db.unit.test.ts`, `fake-agent-db.ts`: unit tests and fakes.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts`, `fixture-store.ts`: the offline
  eval mirror of `check_availability` (must still typecheck; default not degraded).
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` (`hostIcalFeedFailingEmailContext`),
  `src/outbox/emails.ts` (`HostIcalFeedFailingContext`, `hostIcalFeedFailingEmail`),
  `tests/outbox/emails.unit.test.ts`, `tests/outbox/outbox-db.unit.test.ts`.
- `apps/guest-communication-agent/tests/outbox/outbox.integration.test.ts`,
  `tests/outbox/local-service-stack.ts`: the pattern for a service role integration test against
  the local stack.
- `apps/web/src/lib/busy-calendar.ts`, `apps/web/src/lib/busy-calendar.unit.test.ts`:
  `isCalendarUnconfirmed`, `CALENDAR_UNCONFIRMED_TEXT`.
- `apps/web/src/app/stay/[unitId]/page.tsx`, `page.unit.test.ts`: the guest page and its rpc mock
  (the mock throws on an unknown rpc name, so it needs a `public_calendar_degraded` branch).
- `apps/web/src/lib/ical-feeds.ts` (`IcalFeedRow`, `loadIcalFeeds` select),
  `apps/web/src/lib/ical-feeds.unit.test.ts`,
  `apps/web/src/app/dashboard/units/[unitId]/calendars/calendars-section.tsx`,
  `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts`: the host's Calendars section.

### New Files

- `supabase/migrations/<timestamp>_ical_feed_degraded.sql` (created with
  `yarn supabase migration new ical_feed_degraded`).
- `supabase/tests/ical_feed_degraded.test.sql`: pgTAP for the degraded state, its fence, the email
  and the two readers.
- `apps/guest-communication-agent/tests/ical/ical-degraded-email.integration.test.ts`: the 24-hour
  email against the local stack.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing

- Read `docs/conditional-docs.md` and the docs it points to for iCal and availability (listed
  above), plus the three `AGENTS.md` files. Read the current bodies of `sync_blocked_dates`,
  `record_ical_fetch_failure`, `check_availability`, `outbox_ical_feed_failing_email` and the
  `ical_feed` grants in the migrations listed above.

### 2. Migration `ical_feed_degraded`

- `yarn supabase migration new ical_feed_degraded`. Never edit an applied migration.
- Header comment: what the migration does (issue #155, D6, D7), no history narrative.
- `alter table public.ical_feed add column degraded_since timestamptz;` with a column comment:
  "Since when the feed applies with unreadable events (kept UIDs or events without a readable UID);
  null when the last apply was fully readable. Written only by sync_blocked_dates." Do not grant
  insert or update on it to `authenticated` (members keep their column-limited insert grant; the
  table-level select already covers reading it).
- `private.unit_calendar_degraded(p_unit_id uuid) returns boolean`, `language sql stable security
definer set search_path = ''`: `select exists (select 1 from public.ical_feed f where
f.property_unit_id = p_unit_id and f.degraded_since is not null)`. Revoke from `public`, `anon`,
  `authenticated`.
- `create or replace function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[],
integer)` (same signature, so no drop): copy the current body and change only:
  - in the final `update public.ical_feed f`, add `degraded_since = case when v_warn then
coalesce(f.degraded_since, now()) else null end` and `returning f.degraded_since into
v_degraded_since` (new `timestamptz` variable). This update already runs only after the
    `FOR UPDATE` version check, so the fence is unchanged: a stale apply returns before it.
  - after the update: `if v_degraded_since is not null and v_degraded_since <= now() - interval
'24 hours' then insert into public.outbox (tenant_id, kind, payload, dedupe_key) values
(v_feed.tenant_id, 'host_ical_feed_failing', jsonb_build_object('ical_feed_id', v_feed.id),
'ical-failing-' || v_feed.id || '-' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD')) on
conflict on constraint outbox_dedupe_key_key do nothing; end if;` (schema-qualify
    `pg_catalog.` like the existing code). Same key as failures: at most one email per feed and
    UTC day whichever state queued it.
  - Update the function comment to mention `degraded_since` and the 24-hour email. Re-state the
    revoke and the `service_role` grant.
- `create or replace function public.record_ical_fetch_failure(uuid, text, integer, bigint)`:
  copy the current body; add `f.degraded_since` to the `returning ... into v_feed` and queue the
  email when `coalesce(v_feed.last_success_at, v_feed.created_at) <= now() - interval '24 hours'
or v_feed.degraded_since <= now() - interval '24 hours'`. It never sets or clears
  `degraded_since` (a failed fetch proves nothing about readability). Update the comment, re-state
  revoke and grant.
- `drop function public.outbox_ical_feed_failing_email(uuid);` then recreate it with the same
  columns plus a last column `degraded_since timestamptz` (`f.degraded_since`). Same comment plus
  "degraded since", same revoke and `service_role` grant.
- `create or replace function public.check_availability(uuid, date, date)`: copy the current body
  (from `20261216225247_availability_quote_follow_ups.sql`) and add
  `'calendar_degraded', private.unit_calendar_degraded(check_availability.unit_id)` to the
  returned object (not to the error object). Update the comment; re-state revoke and grant.
- `create function public.public_calendar_degraded(unit_id uuid) returns boolean`, `language sql
stable security definer set search_path = ''`: `select
private.unit_calendar_degraded(public_calendar_degraded.unit_id)`. Comment: "Whether any imported
  calendar of a unit applied with unreadable events, so its busy days are not confirmed. One
  boolean, nothing else. Anyone may call it (issue #155)." Revoke from `public`, `anon`,
  `authenticated`; grant execute to `anon, authenticated` (same as `public_calendar_synced_at`).
- `mark_ical_unchanged`, `record_ical_empty_hold`, the cache reset triggers and
  `request_ical_sync` / `claim_due_ical_feeds` are not changed and must not touch
  `degraded_since`. A degraded apply stores `etag` and `content_hash` as null, so the next fetch is
  re-parsed and re-applied, never `unchanged`; that is what clears the state.
- No feed URL in any comment, error or payload.

### 3. pgTAP: `supabase/tests/ical_feed_degraded.test.sql`

Model on `sync_blocked_dates.test.sql` and `ical_sync_jobs.test.sql` (same helpers and fixtures).
Cover, with `plan(n)` matching:

- `ical_feed.degraded_since` exists, `timestamptz`, nullable, null on a new feed.
- An apply with `unreadable_events = 1` sets `degraded_since` (not null, close to now); an apply
  with a non-empty `keep_uids` sets it too.
- A second degraded apply keeps the first time (backdate it with an update as the test owner, apply
  again with the new version, assert unchanged value).
- A fully readable apply (`'{}'`, 0) clears it to null.
- The fence: two applies from the same version, the first degraded and the second clean (or the
  reverse); the second is `stale` and `degraded_since` is what the first one wrote. A stale apply on
  a clean feed with `unreadable_events = 1` leaves it null.
- `mark_ical_unchanged`, `record_ical_empty_hold`, `record_ical_fetch_failure` and a property
  timezone change leave `degraded_since` as it was.
- Email from the apply: `degraded_since` backdated 25 hours, a degraded apply queues exactly one
  `host_ical_feed_failing` row with key `ical-failing-<id>-<UTC date>`; a second one the same day
  queues nothing new; with `degraded_since` backdated only 2 hours no row is queued; a clean apply
  queues none.
- Email from a failure: a degraded feed (25 hours) with a recent `last_success_at` and a failed
  fetch queues the email; the same feed without `degraded_since` does not.
- `outbox_ical_feed_failing_email` returns `degraded_since`.
- `check_availability` (as a member) has `calendar_degraded = true` when one of the unit's feeds is
  degraded and `false` otherwise; another unit's degraded feed does not count.
- `public_calendar_degraded` as anon: true / false the same way; it is executable by `anon` and
  `authenticated`; `private.unit_calendar_degraded` is not executable by `anon` or
  `authenticated`.
- Members cannot set `degraded_since` on insert and cannot update it (expect `42501`, as the
  existing sync column tests do in `ical_feed.test.sql`).
- In `supabase/tests/check_availability.test.sql`, add `'calendar_degraded', false` to the whole
  object expectations so they match the new result (a shape update, not a weakened assertion).
  Check `get_public_unit.test.sql` / `public_busy_days.test.sql` and any other test that compares
  the full result of a changed function, and update only the shape.

### 4. Agent: treat a degraded calendar as stale

- `src/tenant-agent/agent-db.ts`: add `calendar_degraded: z.boolean()` to the success branch of
  `availabilityRowSchema`; add `calendarDegraded: boolean` to the ok `AvailabilityResult`; map it in
  `checkAvailability`.
- `src/tenant-agent/availability-tool.ts`: `isCalendarStale` picks `calendarDegraded` too and
  returns true when `feedCount > 0` and `calendarDegraded` is true, before the time check. Update
  its one-line comment ("stale when any feed never succeeded, is degraded or the oldest success is
  over 6 hours old"). Make `STALE_CALENDAR_TEXT` accurate for both causes, keeping the instruction
  unchanged, for example: "The calendar of this unit is not confirmed right now (it was not updated
  recently or some of its events could not be read), so availability cannot be confirmed. Do not
  say whether the dates are free. Call escalate_to_host ..." (rest unchanged). Grep for any test or
  eval that asserts the old literal and use the constant.
- `quote-tool.ts` needs no logic change: it already returns `STALE_CALENDAR_TEXT` and never calls
  `quoteStay` when `isCalendarStale` is true. The availability guard holds on a stale result
  already.
- Fakes and evals: add `calendar_degraded: false` to the default row in
  `tests/tenant-agent/fake-agent-db.ts`; in `evals/tenant-agent/types.ts` add an optional
  `degraded?: boolean` to `FixtureCalendar` and in `fixture-store.ts` map
  `calendarDegraded: unit.calendar?.degraded ?? false`. No eval case is added and no paid eval is
  run.
- Unit tests:
  - `availability-tool.unit.test.ts`: `isCalendarStale` is true for a feed synced 1 minute ago
    with `calendarDegraded: true`, false for the same without it, false for `feedCount: 0`;
    `formatAvailability` returns `STALE_CALENDAR_TEXT` for an available, recently synced but
    degraded result (fails before the fix: it returned `Available:`).
  - `quote-tool.unit.test.ts`: a degraded, recently synced, available result returns
    `STALE_CALENDAR_TEXT` and `quoteStay` is never called.
  - `agent-db.unit.test.ts`: `calendar_degraded` maps to `calendarDegraded`; a row without it is
    rejected as unexpected.

### 5. Failing-feed email wording

- `src/outbox/emails.ts`: add `degradedSince: string | null` to `HostIcalFeedFailingContext`. In
  `hostIcalFeedFailingEmail`, when `consecutiveFailures === 0` and `degradedSince` is set, use the
  degraded wording: subject `Some events in a calendar for <unit> could not be read for 24 hours`,
  intro `Some events in the <label> calendar<host> linked to <unit> could not be read since <since>
UTC. Guests are told the host will confirm dates until this is fixed.` (since from
  `degradedSince`); keep the `Last error` line, the next step and the link. Otherwise the existing
  failing wording is unchanged.
- `src/outbox/outbox-db.ts`: read `degraded_since: string | null` from the rpc row and map it.
- `tests/outbox/emails.unit.test.ts`: the degraded wording (subject, since, no feed URL) and that a
  failing feed with `degradedSince` set keeps the failing wording. `outbox-db.unit.test.ts`: the
  mapping, if it covers this context.

### 6. Integration test: the 24-hour email

- New `apps/guest-communication-agent/tests/ical/ical-degraded-email.integration.test.ts`, modelled
  on `tests/outbox/outbox.integration.test.ts` (`localServiceStack()`, `describe.skipIf`, a test
  owned tenant created with the service role and deleted in `afterAll`, asserting no outbox row is
  left). Insert a property (with a timezone), a unit and an `ical_feed` whose URL is a dummy
  `https://calendar.example.test/<uuid>.ics` (never logged).
- Case 1: `sync_blocked_dates` with `unreadable_events: 1` and the feed's `sync_version`; then
  backdate `degraded_since` by 25 hours with the service client; apply degraded again with the new
  version. Expect exactly one `host_ical_feed_failing` outbox row for the feed with dedupe key
  `ical-failing-<id>-<UTC date>`; a third degraded apply leaves it one row.
- Case 2: `hostIcalFeedFailingEmailContext(feedId)` (or the rpc
  `outbox_ical_feed_failing_email`) returns `degradedSince` set, and `hostIcalFeedFailingEmail`
  renders the degraded subject.
- Case 3: a fresh degraded feed (under 24 hours) queues no outbox row.
- The tenant has no owners, so the recipients list is empty; a running local outbox worker cannot
  mail anyone. Delete the outbox rows and the tenant in `afterEach` / `afterAll`.

### 7. Guest page: degraded means unconfirmed

- `apps/web/src/lib/busy-calendar.ts`: `isCalendarUnconfirmed({ hasFeeds, syncedAt, degraded,
now })` returns true when `hasFeeds` and `degraded`, before the time check. Update the comment.
- `apps/web/src/app/stay/[unitId]/page.tsx`: add `supabase.rpc("public_calendar_degraded", {
unit_id: unit.id })` to the existing `Promise.all`; on error go through `failOnDbError` with
  "Could not load the calendar" like the other two; pass `degraded: data === true`.
- `busy-calendar.unit.test.ts`: degraded with a sync 1 hour ago is unconfirmed; degraded without
  feeds is not.
- `page.unit.test.ts`: add a `public_calendar_degraded` branch to the rpc mock (state field
  `degraded`, default false; optional error); a test that a recently synced unit with feeds and
  `degraded: true` renders `CALENDAR_UNCONFIRMED_TEXT` (fails before the fix); the existing
  "no notice" test keeps passing; the error path goes through `failOnDbError`.

### 8. Host page: tell the host what guests see

- `apps/web/src/lib/ical-feeds.ts`: add `degraded_since: string | null` to `IcalFeedRow` and to the
  `loadIcalFeeds` select. Update `ical-feeds.unit.test.ts` if it asserts the select string.
- `calendars-section.tsx`: keep "Last synced" and "Last error"; when `feed.degraded_since` is set,
  add `<p>Guests are told the host will confirm dates until this is fixed.</p>` after the "Last
  error" line. Export the sentence as a constant if the test needs it.
- `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts`: a degraded feed shows the sentence
  and a healthy one does not.

### 9. Documentation

- `supabase/app_docs/ical-import-schema.md`: the `degraded_since` row in the column table; the
  three states (ok, degraded, failed); `sync_blocked_dates` sets and clears it under the fence and
  queues the email after 24 hours; `record_ical_fetch_failure` also queues for a degraded feed;
  `outbox_ical_feed_failing_email` returns `degraded_since`; `private.unit_calendar_degraded`,
  `public_calendar_degraded`; the new test file; the migration in the list; the spec in the list.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: the safety rule for unreadable
  events now marks the feed degraded and what that does; the failing email covers 24 hours
  degraded; the integration test.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: `calendar_degraded`
  in the `check_availability` result, `isCalendarStale` and `isCalendarUnconfirmed` include it,
  `public_calendar_degraded`.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: the degraded wording.
- `apps/web/app_docs/unit-calendars.md`: the new sentence for a degraded feed.
- `docs/conditional-docs.md`: add `degraded_since`, `public_calendar_degraded` and
  `private.unit_calendar_degraded` to the conditions of `supabase/app_docs/ical-import-schema.md`
  and the availability entry; no new doc file.
- Check every changed and new file with `grep -nP "\x{2014}"` (must print nothing).

### 10. Browser coverage

- No E2E suite exists (profile: "E2E: none yet") and the web dev server is not started by ADW. The
  guest notice and the host sentence are covered by the page unit tests above. The review phase
  reviews from the diff, the plan and the test output; if a reviewer looks at it by hand, the paths
  are `/stay/<unitId>` (the "Calendar not confirmed, the host will confirm dates" line under the
  busy calendar for a unit with a degraded feed) and `/dashboard/units/<unitId>` (the sentence under
  "Last error"), at desktop width; no layout change is involved. No journey file is added.

### 11. Validation

- Run every command in `Validation Commands`.

## Test Coverage

- pgTAP `supabase/tests/ical_feed_degraded.test.sql`: `degraded_since` is set (first time kept),
  cleared on a readable apply, untouched by a stale apply (fence) and by the other health writes;
  the 24-hour email from an apply and from a failure; `check_availability.calendar_degraded` and
  `public_calendar_degraded`. Fails before the fix (no column, no key, no function, no email).
- Vitest unit `availability-tool.unit.test.ts` / `quote-tool.unit.test.ts` (agent): a recently
  synced but degraded calendar gives `STALE_CALENDAR_TEXT` and no quote; before the fix it said
  `Available:` and priced the stay.
- Vitest unit `busy-calendar.unit.test.ts` and `stay/[unitId]/page.unit.test.ts` (web): the
  unconfirmed notice shows for a degraded unit synced an hour ago; before the fix it did not.
- Vitest unit `dashboard/units/[unitId]/page.unit.test.ts`: the host sentence for a degraded feed.
- Vitest unit `emails.unit.test.ts`: the degraded email wording.
- Vitest integration `tests/ical/ical-degraded-email.integration.test.ts` (agent, local stack): a
  feed degraded for 24 hours queues one failing-feed email per UTC day, and its context carries
  `degraded_since`; a fresh degraded feed queues none.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

Reproduce before the fix (on the unfixed tree, with the new pgTAP file and unit tests in place they
fail; after the fix they pass):

- `yarn supabase start` - start (or reuse) this project's local database.
- `yarn supabase db reset` - rebuild it from `supabase/migrations/` and `supabase/seed.sql`, now
  including the new migration.
- `yarn supabase test db` - every pgTAP file, including `ical_feed_degraded.test.sql` and the
  updated `check_availability.test.sql`.

Checks, in the profile's order:

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - the
  new `calendarDegraded`, `degradedSince` and `degraded` fields typecheck everywhere (fakes, evals).
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint.
- `yarn prettier --check .` - format, including the spec and docs.
- `yarn knip` - no dead export (for example an unused constant).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit and
  integration tests (the integration tests run against the local stack started above; the agent's
  skip when the stack does not publish this checkout's signing key `kid`, see the agent's
  `AGENTS.md`).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - build.
- `grep -rnP "\x{2014}" specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md supabase apps/web/src apps/web/app_docs apps/guest-communication-agent/src apps/guest-communication-agent/tests apps/guest-communication-agent/app_docs docs` - must print nothing (no em-dashes).

## Notes

- "Once per incident" in the issue is read as the existing failure rule: dedupe key
  `ical-failing-<feed_id>-<UTC date>`, at most one email per feed and UTC day. The degraded email
  reuses that exact key so a feed that is both degraded and failing gets one email a day, not two.
- `invalid > 0` with a valid duplicate of the same UID (the valid one wins) is not degraded: that
  event was read. Degraded is exactly the existing `v_warn` condition (non-empty `keep_uids` or
  `unreadable_events > 0`), which is what `ical-feed-sync.ts` already sends for `invalid` and
  `no_uid` events.
- `last_success_at` keeps its meaning (the last fetch that applied or was unchanged), so "Calendar
  last updated" and the failure email rule are unchanged; degradation is a separate column instead
  of nulling `calendar_synced_at`, which would have hidden the time on the guest page and changed
  the failure rule.
- `get_public_unit` is not changed (its return type would need a drop and recreate); the guest
  page reads the new one-boolean anon function instead, the same pattern as
  `public_calendar_synced_at`.
- Never log or store a feed URL: the new functions return booleans and timestamps only, the email
  keeps using the feed host.
- No new dependency. No paid eval run (`yarn workspace guest-communication-agent eval` is not part
  of this work).
- Commit scopes: `db` for `supabase/`, `guest-communication-agent`, `web`; or no scope for the one
  multi-workspace commit.
