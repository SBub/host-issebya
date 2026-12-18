# Feature: M4.1 Booking table, busy nights from bookings, and the iCal export

## Metadata

issue_number: `160`
adw_id: `4e21d490`
issue_json: `{"number":160,"title":"M4.1 Booking table, busy nights from bookings, and the iCal export","body":"(see GitHub issue #160; the full body is summarised in Feature Description and Acceptance Criteria below)"}`

## Feature Description

First slice of milestone M4 (booking and payments). It gives our own bookings a home in the
database and makes them count everywhere availability is read, and publishes them to Airbnb,
Booking.com and VRBO.

1. A new `public.booking` table. The exclusion constraint `booking_no_overlap` makes a double
   booking inside our system impossible: two holds or confirmed bookings of one unit can never
   overlap, even under concurrent inserts. Back-to-back stays are allowed (`'[)'`). Dates, price
   snapshot (`nightly`, `total_cents`, `platform_fee_cents`, `currency`) and `client_request_id`
   never change after insert, and status moves only along the allowed paths.
2. A new append-only `public.booking_event` log (D5 "Additions after review").
3. `private.unit_busy_rows`, the single source of busy rows, now also returns confirmed bookings
   and holds whose `hold_expires_at` is still in the future. Because `check_availability`,
   `quote_stay`, `unit_busy_ranges`, `public_busy_days` and the agent's `get_quote` gate all read
   through it, the agent, the guest calendar on `/stay/[unitId]` and quotes all see booked nights
   with no other change.
4. The iCal export: `GET /ical/<ical_export_token>.ics` (web route, anon client) built from
   `public.ical_export(token)`; only our live holds and confirmed bookings, never imported
   `blocked_date` rows (D7, no loops). Members see the export link on the unit page with a Copy
   button and can rotate it with `public.rotate_ical_export_token(unit_id)`.
5. The seed gets one confirmed 3-night booking on the demo unit about 10 days ahead, so the
   availability, the guest calendar and the export can be tried by hand.

No guest can create a booking yet (M4.3). In this slice bookings come from the seed and tests.

## User Story

As a host who lists a unit on our platform and on Airbnb, Booking.com or VRBO
I want nights booked through us to be busy for our agent, our guest calendar and quotes, and to
be published to the other platforms through a private iCal link
So that nobody can book the same night twice, inside our system or across platforms.

## Problem Statement

- There is no `booking` table, so the system cannot hold or sell dates.
- `private.unit_busy_rows` reads only `blocked_date`. Once bookings exist, the agent and the guest
  calendar would offer nights we already sold.
- Airbnb and the other platforms cannot see our bookings, so the double booking window is
  unlimited in their direction.

## Solution Statement

- One new migration (`yarn supabase migration new booking_ical_export`) that creates `booking`
  and `booking_event` with every constraint, index, trigger, RLS policy and grant from the issue,
  replaces `private.unit_busy_rows` (same signature, `create or replace`) with a `union all` of
  `blocked_date` and live bookings, and adds `public.ical_export(text)` and
  `public.rotate_ical_export_token(uuid)`.
- The database is the only guard: the exclusion constraint for overlap (SQLSTATE `23P01`,
  constraint `booking_no_overlap`), UNIQUEs for idempotency and composite foreign keys, BEFORE
  UPDATE triggers for immutable columns and allowed status moves, no write grants for `anon` or
  `authenticated`.
- Web: a pure `.ics` writer and a pure request handler in `src/lib/ical-export.ts` (same shape as
  `handleStripeWebhook`: dependencies injected, unit tested), wrapped by a thin route
  `src/app/ical/[token]/route.ts`. It uses `ical.js`, the iCal library the agent's import already
  uses. The token is never logged; logs show `/ical/<first 6 chars>...`.
- Web unit page: an "Export link for other platforms" block in the Calendars section (read-only
  URL, Copy button, "Make a new link" with a confirmation). The unit and property delete actions
  map the new foreign key error (`23503`, `booking_unit_fkey`) to a plain message instead of
  throwing.
- pgTAP proves the schema, the isolation, the concurrency rule, the busy rows and the export; web
  unit tests prove the writer, the route and the actions.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`: repository conventions (yarn only, conventional commits, lefthook,
  doc convention).
- `.adw/project.md`: Tests (db commands), Protected (never edit an applied migration, no service
  role in `apps/web/src`, no em-dash), Documentation (doc paths, commit scopes).
- `docs/conditional-docs.md`: the index; gets two new entries.
- `docs/design/multi-tenant.md`: D2 `booking` row and UNIQUE table, D5 rules, D7 export, section 7
  testing plan, section 9 build plan. D2 and D7 are updated in this slice.
- `apps/web/AGENTS.md`: anon key only, every write in a server action, `isUuid` before Postgres,
  `failOnDbError`, `@/` imports only, `*.dom.test.tsx` for DOM tests.
- `apps/guest-communication-agent/AGENTS.md`: read before touching the agent's availability doc.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the busy
  functions, their access rule and the extension point "M4 adds booking rows in
  `private.unit_busy_rows`" (line ~191) and the index note (line ~43). Updated.
- `supabase/app_docs/tenant-core-schema.md`: tenant table rules (RLS, `tenant_id` trigger,
  isolation tests, owners versus staff).
- `supabase/app_docs/guest-conversation-agent-rls.md`: the guest policy shape
  (`private.current_guest_ids()`) and the agent token; the booking gets no agent policy.
- `supabase/app_docs/ical-import-schema.md`: `blocked_date`, `degraded_since`; line ~118 already
  says M4 bookings do not appear in the host's imported calendar list. Make it present tense.
- `supabase/app_docs/seasonal-prices.md`: the exclusion constraint pattern, `quote_stay` nightly
  row shape (`{date, price_cents, period}`) that `booking.nightly` copies.
- `apps/web/app_docs/unit-calendars.md`: the Calendars section and its actions; gets an export
  section.
- `apps/web/app_docs/host-content-edits.md`: the unit delete action and its confirm text.
- `apps/web/app_docs/login.md`: the demo seed (`supabase/seed.sql`).
- `supabase/migrations/20261210140106_tenant_core_schema.sql`: `property_unit.ical_export_token`
  (default `encode(extensions.gen_random_bytes(24), 'hex')`, UNIQUE
  `property_unit_ical_export_token_key`), `property_unit_tenant_id_id_key`.
- `supabase/migrations/20261210140108_tenant_core_rls.sql`: `private.member_tenant_ids()`.
- `supabase/migrations/20261210174336_tenant_core_invariants.sql`:
  `private.prevent_tenant_id_change()` (raises `42501`).
- `supabase/migrations/20261210205602_guest_conversation_rls.sql`: `private.current_guest_ids()`.
- `supabase/migrations/20261216203321_availability_quote.sql`: `private.unit_local_today`,
  `private.stay_error`.
- `supabase/migrations/20261216232420_seasonal_price_period.sql`: `btree_gist`, the
  `price_period_no_overlap` exclusion constraint, RLS and grant layout to copy.
- `supabase/migrations/20261217143203_busy_rows_single_source.sql`: the current
  `private.unit_busy_rows`, `unit_busy_runs` (`p_to = 'infinity'`), `unit_busy_ranges_raw`.
- `supabase/migrations/20261217191802_ical_sync_run_version.sql`: `blocked_date_unit_end_idx`
  (#154), the model for `booking_unit_end_idx`.
- `supabase/migrations/20261217194309_ical_feed_degraded.sql`: #155's `check_availability` and
  `private.unit_calendar_degraded`; unchanged by this slice, read to confirm nothing else adds busy
  rows.
- `supabase/seed.sql`: demo tenant, demo unit `5eed0000-0000-4000-8000-000000000021`
  ("Sea View Apartment", 12000 EUR, Europe/Lisbon). Gets a seeded guest and one booking.
- `supabase/tests/00000-test-helpers.sql`: `tests.seed_two_tenants()`, `tests.authenticate_as`,
  `tests.authenticate_as_agent`, `tests.authenticate_as_anon`, `tests.clear_authentication`.
- `supabase/tests/rls_enabled.test.sql`: add both tables (plan count + 2).
- `supabase/tests/price_period.test.sql`, `supabase/tests/price_period_concurrent.test.sql`: the
  exclusion-constraint test and the dblink race test to copy.
- `supabase/tests/unit_busy_rows.test.sql`, `supabase/tests/check_availability.test.sql`,
  `supabase/tests/public_busy_days.test.sql`, `supabase/tests/quote_stay.test.sql`: the availability
  tests to extend.
- `apps/web/src/lib/db-errors.ts` (+ `db-errors.unit.test.ts`): constraint name matchers; add the
  booking foreign key matcher.
- `apps/web/src/lib/ical-feeds.ts`: `localToday`, `loadPropertyTimezone`, loader style.
- `apps/web/src/lib/host-content.ts`: `UNIT_COLUMNS` (never `ical_export_token`), `deleteUnit`,
  `deleteProperty`, `UNIT_DELETE_CONFIRM_TEXT`.
- `apps/web/src/lib/stripe.ts`: `WEB_APP_URL` reading pattern (`appUrl`).
- `apps/web/src/lib/env.ts`: env read at call time.
- `apps/web/src/lib/stripe-webhook.ts` and `apps/web/src/app/api/stripe/webhook/route.ts`: the
  pure handler plus thin route pattern.
- `apps/web/src/app/dev/ical/[file]/route.ts` (+ `route.unit.test.ts`): route handler and its test
  style for a calendar response.
- `apps/web/src/app/dashboard/units/actions.ts` (+ `actions.unit.test.ts`): `deleteUnitAction`.
- `apps/web/src/app/dashboard/properties/actions.ts` (+ `actions.unit.test.ts`):
  `deletePropertyAction` (a property delete cascades to its units, so it hits the same error).
- `apps/web/src/app/dashboard/units/[unitId]/page.tsx` (+ `page.unit.test.ts`): the unit page.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/calendars-section.tsx`, `actions.ts`
  (+ `actions.unit.test.ts`): the Calendars section and its actions.
- `apps/web/src/app/dashboard/form-message.tsx`, `apps/web/src/lib/form-state.ts`: the
  `useActionState` form message pattern.
- `apps/web/src/testing/fake-supabase.ts`: the Supabase fake for unit tests.
- `apps/web/src/lib/supabase/server.ts`: `createClient` (anon key plus cookies; a calendar platform
  has no cookies, so it is the anon role).
- `apps/guest-communication-agent/src/ical/parse-feed.ts`: how `ical.js` is imported and typed.
- `apps/web/package.json`: gets `ical.js`.

### New Files

- `supabase/migrations/<timestamp>_booking_ical_export.sql`: the whole data model change.
- `supabase/tests/booking.test.sql`: schema, constraints, status moves, immutability,
  `booking_event` append-only, isolation, no direct writes.
- `supabase/tests/booking_concurrent.test.sql`: dblink race of two overlapping holds.
- `supabase/tests/booking_busy_rows.test.sql`: bookings in `unit_busy_rows`,
  `check_availability` (member and agent token), `quote_stay`, `public_busy_days`, expired holds.
- `supabase/tests/ical_export.test.sql`: `ical_export` and `rotate_ical_export_token`.
- `supabase/app_docs/booking-schema.md`: the booking schema doc.
- `apps/web/src/lib/ical-export.ts` (+ `ical-export.unit.test.ts`): token parsing, redaction,
  the `.ics` writer, the request handler, the loader, the export URL.
- `apps/web/src/app/ical/[token]/route.ts` (+ `route.unit.test.ts`): the public export route.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/export-link.tsx`: client component with the
  read-only URL and the Copy button.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/export-link.dom.test.tsx`: Copy button test.
- `apps/web/src/app/dashboard/units/delete-unit-form.tsx` (client, `useActionState`): the delete
  form that can show the "has bookings" message.

## Implementation Plan

### Phase 1: Foundation

The migration: `booking` and `booking_event` with constraints, indexes, triggers, RLS and grants;
then the seed. Prove it with `booking.test.sql`, `booking_concurrent.test.sql` and the
`rls_enabled` update before anything reads the table.

### Phase 2: Core Implementation

In the same migration: replace `private.unit_busy_rows`, add `public.ical_export` and
`public.rotate_ical_export_token`. Prove with `booking_busy_rows.test.sql` and
`ical_export.test.sql`. Then the web writer, handler and route with their unit tests.

### Phase 3: Integration

Unit page export link and rotate action, the unit and property delete message for units with
bookings, docs (design doc, availability doc, new schema doc, unit calendars doc, conditional docs
index), then the full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before writing

- Read `docs/design/multi-tenant.md` D2, D5, D7, section 7 and section 9;
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`;
  `supabase/app_docs/tenant-core-schema.md`; `supabase/app_docs/seasonal-prices.md`;
  `apps/web/AGENTS.md`; `apps/web/app_docs/unit-calendars.md`.
- Confirm `yarn supabase start` is running (start it if not; it is idempotent and local only).

### 2. Create the migration file

- `yarn supabase migration new booking_ical_export`. Never edit an existing migration.
- Header comment listing the numbered parts (style of `20261217194309_ical_feed_degraded.sql`),
  citing issue #160 and D2, D5, D7. No em-dash anywhere (use `:`, `,` or `->`).

### 3. Migration part 1: `public.booking`

- Columns exactly as the issue lists: `id uuid primary key default gen_random_uuid()`,
  `tenant_id uuid not null references public.tenant (id) on delete cascade`,
  `property_unit_id uuid not null`, `guest_id uuid not null`, `start_date date not null`,
  `end_date date not null`, `guests_count integer not null`, `status text not null`,
  `hold_expires_at timestamptz null`, `nightly jsonb not null`, `total_cents bigint not null`,
  `platform_fee_cents bigint not null default 0`, `currency text not null`,
  `client_request_id uuid not null`, `confirmed_at timestamptz null`,
  `cancelled_at timestamptz null`, `created_at timestamptz not null default now()`,
  `updated_at timestamptz not null default now()`.
- Named constraints, each on its own line:
  - `booking_unit_fkey foreign key (tenant_id, property_unit_id) references public.property_unit (tenant_id, id) on delete restrict`
  - `booking_guest_id_fkey foreign key (guest_id) references public.guest (id) on delete restrict`
  - `booking_end_after_start check (end_date > start_date)`
  - `booking_guests_count_check check (guests_count >= 1)`
  - `booking_status_check check (status in ('hold', 'confirmed', 'cancelled', 'expired'))`
  - `booking_hold_expires_check check (status <> 'hold' or hold_expires_at is not null)`
  - `booking_nightly_check check (jsonb_typeof(nightly) = 'array' and jsonb_array_length(nightly) = end_date - start_date)` (one row per night, as `quote_stay` returns)
  - `booking_total_check check (total_cents >= 0)`
  - `booking_platform_fee_check check (platform_fee_cents >= 0 and platform_fee_cents <= total_cents)`
  - `booking_currency_check check (currency ~ '^[A-Z]{3}$')`
  - `booking_no_overlap exclude using gist (property_unit_id with =, daterange(start_date, end_date, '[)') with &&) where (status in ('hold', 'confirmed'))` with a comment that the web app matches this name on `23P01` (copy the `price_period_no_overlap` comment).
  - `booking_guest_id_client_request_id_key unique (guest_id, client_request_id)`
  - `booking_id_guest_id_property_unit_id_key unique (id, guest_id, property_unit_id)` (target of `review`, M5)
  - `booking_tenant_id_id_key unique (tenant_id, id)` (target of `payment`, `booking_event`)
- Indexes, each with a `comment on index`:
  - `booking_unit_end_idx on public.booking (property_unit_id, end_date) where status in ('hold', 'confirmed')` (serves `unit_busy_runs`, which reads with `p_to = 'infinity'`; issue #154 note)
  - `booking_unit_start_idx on public.booking (property_unit_id, start_date) where status in ('hold', 'confirmed')`
  - `booking_tenant_start_idx on public.booking (tenant_id, start_date)` (host list, later)
  - `booking_guest_id_idx on public.booking (guest_id)` (guest list, later)
  - `booking_hold_expires_idx on public.booking (hold_expires_at) where status = 'hold'` (M4.5 sweeper)
- Triggers:
  - `booking_set_updated_at` before update, `extensions.moddatetime (updated_at)`.
  - `booking_tenant_id_immutable` before update of `tenant_id`, `private.prevent_tenant_id_change()`.
  - `booking_frozen_columns` before update, `private.booking_refuse_frozen_change()` (plpgsql,
    `set search_path = ''`, revoke all from public): raise `'booking dates and price never change; a change of dates is a new booking'` with errcode `23514` when any of `property_unit_id`, `guest_id`, `start_date`, `end_date`, `nightly`, `total_cents`, `platform_fee_cents`, `currency`, `client_request_id` is distinct from old.
  - `booking_status_move` before update of `status`, `private.booking_check_status_move()`: an
    unchanged status passes; allowed moves `hold -> confirmed`, `hold -> expired`,
    `hold -> cancelled`, `expired -> confirmed`, `confirmed -> cancelled`; anything else raises
    `23514` with the two statuses in the message. (Nothing leaves `cancelled`.)
- `comment on table public.booking` summarising: one stay of a guest in a unit, `[start_date,
end_date)`, the overlap rule, frozen columns, status moves, never deleted (D5), writes only by
  security definer functions or the service role.

### 4. Migration part 2: `public.booking_event`

- `id bigint generated always as identity primary key`, `tenant_id uuid not null references
public.tenant (id) on delete cascade`, `booking_id uuid not null`, `type text not null`,
  `data jsonb not null default '{}'`, `created_at timestamptz not null default now()`.
- `booking_event_booking_fkey foreign key (tenant_id, booking_id) references public.booking (tenant_id, id) on delete cascade` (bookings are never deleted; the cascade only serves tenant offboarding).
- `booking_event_type_check check (type in ('hold_created', 'checkout_opened', 'paid', 'payment_after_expiry', 'payment_failed', 'expired', 'cancelled', 'conflict', 'refund_requested', 'refunded', 'transferred'))`.
- `booking_event_data_check check (jsonb_typeof(data) = 'object')`.
- Index `booking_event_tenant_booking_idx on (tenant_id, booking_id)` (covers the composite FK).
- Trigger `booking_event_append_only` before update or delete, `private.booking_event_refuse_change()`:
  raise `42501` `'booking_event is append-only'` on update always; on delete unless
  `pg_trigger_depth() > 1` (a delete fired by a foreign key cascade, which only happens when the
  tenant is deleted). Comment this LANDMINE. Verified while planning: a tenant delete cascades
  through `property -> property_unit` and `booking` with `booking_unit_fkey on delete restrict` in
  place, and a cascade-fired delete passes a `pg_trigger_depth() > 1` guard.
- `booking_event_tenant_id_immutable` trigger (`private.prevent_tenant_id_change()`).
- No UNIQUE (it is a log; idempotency comes from the status update it is written with). Comment
  that `link_sent` is not a type: a link sent by the agent has no booking row.
- `comment on table public.booking_event`: ids and amounts only in `data`, never guest text.

### 5. Migration part 3: RLS and grants

- `alter table ... enable row level security` on both.
- `booking_select_member` for select to authenticated using `tenant_id in (select private.member_tenant_ids())`.
- `booking_select_guest` for select to authenticated using `guest_id in (select private.current_guest_ids())`.
- `booking_event_select_member` for select to authenticated using the member shape.
- `revoke all on table public.booking, public.booking_event from anon, authenticated;`
  `grant select on table public.booking, public.booking_event to authenticated;`
- `revoke update, delete, truncate on table public.booking_event from service_role;` (no update
  or delete grant for anyone; the trigger backs it up). Keep the service role's default insert and
  select on both tables, and update on `booking` (M4.3 and later write through it or through
  security definer functions).
- No agent token policy on either table.

### 6. Migration part 4: busy rows

- `create or replace function private.unit_busy_rows(p_unit_id uuid, p_from date, p_to date)` (same
  signature, `language sql stable security definer set search_path = ''`):
  ```sql
  select b.start_date, b.end_date
  from public.blocked_date b
  where b.property_unit_id = p_unit_id
    and b.start_date < p_to
    and b.end_date > p_from
  union all
  select k.start_date, k.end_date
  from public.booking k
  where k.property_unit_id = p_unit_id
    and k.status in ('hold', 'confirmed')
    and (k.status = 'confirmed' or k.hold_expires_at > now())
    and k.start_date < p_to
    and k.end_date > p_from;
  ```
  The `status in (...)` term lets the planner use the partial indexes. Comment: a hold past
  `hold_expires_at` the sweeper has not expired yet is free for availability; M4.3 expires such
  holds in its own transaction before inserting, so the constraint and the answer agree.
- Re-issue `comment on function` (bookings now included, issue #160) and
  `revoke all ... from public, anon, authenticated`.
- Do not touch `unit_busy_runs`, `unit_busy_ranges_raw`, `check_availability`, `quote_stay`,
  `public_busy_days` or anything in the agent. #155's degraded state is unaffected: it is about
  imported feeds, and bookings are never degraded.

### 7. Migration part 5: `public.ical_export(token text)`

- `returns table (unit_name text, bookings jsonb)`, `language sql stable security definer
set search_path = ''`:
  ```sql
  select pu.name,
    coalesce(
      jsonb_agg(
        jsonb_build_object('booking_id', k.id, 'start_date', k.start_date,
          'end_date', k.end_date, 'updated_at', k.updated_at)
        order by k.start_date, k.id
      ) filter (where k.id is not null),
      '[]'::jsonb
    )
  from public.property_unit pu
  left join public.booking k
    on k.property_unit_id = pu.id
    and k.status in ('hold', 'confirmed')
    and (k.status = 'confirmed' or k.hold_expires_at > now())
    and k.end_date >= private.unit_local_today(pu.id) - 30
  where pu.ical_export_token = ical_export.token
  group by pu.id, pu.name;
  ```
  One row for a known token (an empty `bookings` array when there is nothing to export), no row for
  an unknown or null token, so the route can tell 404 from an empty calendar. Never reads
  `blocked_date`; never returns guest, price or status.
- Comment it (D7, no re-export of imported dates; bearer token of 192 random bits).
- `revoke all ... from public, anon, authenticated; grant execute ... to anon, authenticated;`

### 8. Migration part 6: `public.rotate_ical_export_token(unit_id uuid)`

- `returns text`, `language plpgsql volatile security definer set search_path = ''`:
  `update public.property_unit pu set ical_export_token = encode(extensions.gen_random_bytes(24), 'hex') where pu.id = rotate_ical_export_token.unit_id and pu.tenant_id in (select private.member_tenant_ids()) returning pu.ical_export_token into v_token;`
  if not found raise `'not allowed'` with errcode `42501` (stranger and unknown unit alike).
  Owner and staff both may (members).
- Comment, `revoke all ... from public, anon, authenticated; grant execute ... to authenticated;`.
- Note in the comment: the update moves `property_unit.updated_at` (moddatetime), so an open unit
  form in another tab will report a conflict on its next save; the page reloads after rotation.

### 9. Seed

- In `supabase/seed.sql`, keep every existing id. Add to the header list:
  `booked guest user 5eed0000-0000-4000-8000-0000000000c1 booked-guest@test.local`,
  `guest 5eed0000-0000-4000-8000-000000000031`, `booking 5eed0000-0000-4000-8000-000000000041`
  (confirmed, Sea View Apartment, 3 nights starting 10 days after the reset day in Lisbon).
- Insert the auth user and identity (same shape as the host users, the token columns `''`), the
  `public.guest` row, then the booking:
  `start_date = (now() at time zone 'Europe/Lisbon')::date + 10`, `end_date = start + 3`,
  `guests_count 2`, `status 'confirmed'`, `confirmed_at now()`, `nightly` built with
  `jsonb_agg(jsonb_build_object('date', d::date, 'price_cents', 12000, 'period', null) order by d)`
  over `generate_series(start, end - 1, interval '1 day')`, `total_cents 36000`, `currency 'EUR'`,
  `client_request_id '5eed0000-0000-4000-8000-000000000051'`.
- Check `apps/web/tests/integration/*.ts` (`demo-seed.ts` and its users) still pass: no test
  counts guests or relies on the demo unit being free.

### 10. pgTAP `supabase/tests/rls_enabled.test.sql`

- Add `has_table('public', 'booking', ...)` and `has_table('public', 'booking_event', ...)`;
  raise `plan(...)` by 2. The catalog checks then cover RLS and the `tenant_id` trigger of both.

### 11. pgTAP `supabase/tests/booking.test.sql`

- `begin; select plan(N); select tests.seed_two_tenants();` then, as postgres, insert bookings for
  unit A (guest X) and unit B (guest Y) with fixed ids, a helper `nightly` built with
  `generate_series`.
- Columns and checks: `has_column` for every column; `throws_ok` with `23514` for
  `end_date = start_date`, `guests_count 0`, bad status, `hold` without `hold_expires_at`, a
  `nightly` length that differs from the nights, negative total, fee above total, currency `'eur'`.
- UNIQUEs (pin each name in the message, the way `ical_feed.test.sql` pins its): duplicate
  `(guest_id, client_request_id)` on a non-overlapping stay -> `23505` naming
  `booking_guest_id_client_request_id_key`; `col_is_unique` or a catalog check for
  `booking_id_guest_id_property_unit_id_key` and `booking_tenant_id_id_key`.
- Foreign keys: a booking whose `tenant_id` differs from the unit's -> `23503`
  (`booking_unit_fkey`); deleting unit A as postgres while it has a booking -> `23503` naming
  `booking_unit_fkey` (the message the web app matches); deleting tenant A as postgres removes its
  bookings and events (offboarding still works; checked with `tests.tables_with_rows_of_tenant`
  or counts).
- Exclusion: an overlapping hold on unit A -> `23P01` naming `booking_no_overlap`; an overlapping
  confirmed -> `23P01`; back-to-back on both sides (`end_date = other.start_date`,
  `start_date = other.end_date`) -> lives; overlapping an `expired` and a `cancelled` booking ->
  lives; the same dates on unit B -> lives.
- Status moves: every allowed move lives (one booking per move); refused: `confirmed -> hold`,
  `confirmed -> expired`, `expired -> hold`, `expired -> cancelled`, `cancelled -> confirmed`,
  `cancelled -> hold` -> `23514`; an update that keeps the status (sets `confirmed_at`) lives.
  Moving an expired booking back to confirmed over a new overlapping hold -> `23P01` (the
  constraint still guards M4.5).
- Frozen columns: an update of each of the nine columns -> `23514`; tenant_id -> `42501`.
- `updated_at` moves on a status update.
- `booking_event`: insert lives; update -> `42501`; direct delete as postgres -> `42501`; a
  `type` outside the list -> `23514`; a `booking_id` of another tenant -> `23503`;
  `table_privs_are` shows no update or delete for `service_role`, `authenticated`, `anon`.
- Isolation: as owner A and staff A, `select count(*)` of booking B is 0 and of booking A is 1;
  `booking_event` likewise; as guest X (`tests.authenticate_as` the guest's user) reads X's booking
  and 0 rows of Y's; guest X reads 0 `booking_event` rows; as stranger 0 rows; as anon 0 rows (and
  `42501` permission denied on select, since anon has no grant); as the agent token of tenant A,
  0 rows (no agent policy).
- No direct writes: as owner A, insert, update and delete on `booking` -> `42501`; same as guest X
  and anon; insert on `booking_event` as owner A -> `42501`.
- `select * from finish(); rollback;`

### 12. pgTAP `supabase/tests/booking_concurrent.test.sql`

- Copy `price_period_concurrent.test.sql` (the `\getenv` dblink block, `pg_temp.wait_for_lock`,
  setup/holder/racer connections) with its own fixed ids (`...00000000c7` style, not used by
  another file).
- Setup (committed through `setup`): tenant, property, unit, a user and a guest (`auth.users` row
  plus `public.guest`).
- Holder: `begin`, insert a hold for `[d, d+3)`. Racer: insert an overlapping hold for
  `[d+1, d+4)` (different `client_request_id`), sent async; `wait_for_lock(racer)`; holder commits;
  racer result is `23P01` naming `booking_no_overlap`. Exactly one booking for the unit exists.
- Cleanup at the start and end through `setup`: delete the tenant (bookings cascade by the tenant
  foreign key; no events) and the auth user (after the tenant, since `booking_guest_id_fkey` is
  restrict).

### 13. pgTAP `supabase/tests/booking_busy_rows.test.sql`

- `seed_two_tenants()`; the property timezone gives "today" via `private.unit_local_today`.
- As postgres insert on unit A: a confirmed booking `[t+10, t+13)`, a live hold
  `[t+20, t+22)` (`hold_expires_at = now() + interval '30 minutes'`), a hold past expiry
  `[t+30, t+32)` (`hold_expires_at = now() - interval '1 minute'`, still `status = 'hold'`), an
  expired and a cancelled booking `[t+40, t+42)`.
- `private.unit_busy_rows` returns the confirmed and the live hold rows (plus the fixture's
  `blocked_date` row), not the past hold, expired or cancelled.
- `check_availability` as owner A: `[t+10, t+13)` not available with that overlapping run;
  `[t+7, t+10)` (ends on the booking's start) available; `[t+13, t+15)` (starts on its end)
  available; `[t+20, t+21)` not available; `[t+30, t+32)` available; `[t+40, t+42)` available.
- `check_availability` as the agent token of a conversation on unit A gives the same answer for
  `[t+10, t+13)` (this is what the agent's `get_quote` gate reads).
- A booking adjacent to a blocked date merges into one run (`overlapping` has one element).
- `quote_stay` as owner A over a booked night does not price it as available (assert whatever
  `quote_stay` returns today for busy dates; read `quote_stay.test.sql` first; if `quote_stay`
  does not check busy nights itself, assert only through `check_availability` and say so in a
  comment).
- `public_busy_days` as anon for unit A includes the booked days, still exposes no ids (column list
  unchanged), and omits the past hold.
- Unit B is unaffected by unit A's bookings.

### 14. pgTAP `supabase/tests/ical_export.test.sql`

- `seed_two_tenants()`; bookings on unit A: confirmed `[t+10, t+13)`, live hold, past hold,
  expired, cancelled, and a confirmed booking that ended 31 days ago and one that ended 30 days ago
  (only the latter is exported).
- As anon with unit A's token (read as postgres first): one row, `unit_name = 'Unit A'`, `bookings`
  holds exactly the confirmed, the live hold and the 30-days-ago booking ids in start order; each
  element has exactly the keys `booking_id`, `start_date`, `end_date`, `updated_at`.
- The fixture's `blocked_date` row of unit A is not in the output.
- Unit B's bookings never appear in unit A's export.
- Unknown token and null token: no row. A unit without bookings: one row, `bookings = '[]'`.
- Anon can execute `ical_export` (`has_function_privilege`) but `select` on `booking` raises
  `42501`.
- Rotate: as staff A, `rotate_ical_export_token(unit A)` returns a new 48-character hex token
  different from the old one and equal to the stored one; the old token now returns no row; as
  owner B and as stranger -> `42501`; unknown unit -> `42501`; anon has no execute privilege.
  Rotation does not change `content_hash` of the unit.

### 15. Web: add the iCal library

- `yarn workspace web add ical.js@^2.2.1` (same major as the agent). Report it in Notes.

### 16. Web: `apps/web/src/lib/ical-export.ts`

- `ICAL_EXPORT_TOKEN = /^[0-9a-f]{48}$/` (the column default and the rotation generator), with a
  LANDMINE comment that a change of generator must change this too.
- `parseExportParam(param: string): string | null`: `null` unless it ends with `.ics` and the rest
  matches the token pattern.
- `redactedExportPath(param: string): string`: `/ical/<first 6 characters>...` (never more,
  whatever the param).
- `buildIcs({ unitName, bookings }): string` with `ical.js`: `VCALENDAR` with `VERSION:2.0`,
  `PRODID:-//host-issebya//Booking export//EN`, `CALSCALE:GREGORIAN`, `METHOD:PUBLISH`,
  `X-WR-CALNAME:<unitName>`; one `VEVENT` per booking with `UID:booking-<booking_id>@host-issebya`,
  `DTSTAMP` from `updated_at` in UTC (`ICAL.Time.fromJSDate(new Date(updatedAt), true)`),
  `DTSTART;VALUE=DATE` and `DTEND;VALUE=DATE` from the plain date strings
  (`ICAL.Time.fromDateString`, no time zone conversion, end exclusive), `SUMMARY:Reserved`. CRLF
  line ends and 75-octet folding come from `ICAL.stringify`; end the document with CRLF. No guest,
  price or status.
- `handleIcalExport({ param, load, log }): Promise<Response>`, dependencies injected:
  - malformed param -> 404, empty body, `Cache-Control: no-store`, no `load` call;
  - `load(token)` returns `{ status: "found", unitName, bookings } | { status: "not_found" } |
{ status: "error" }`; not found -> 404 empty body; error -> 503 empty body and
    `log.error("ical export failed", redactedExportPath(param))` (never the token or the
    Supabase message, which may echo the argument);
  - found -> 200, `Content-Type: text/calendar; charset=utf-8`, `Cache-Control: no-store`, body
    from `buildIcs`;
  - every outcome writes one access line `log.info("ical export", redactedExportPath(param),
status)`.
- `loadIcalExport(supabase, token)`: `supabase.rpc("ical_export", { token })`, maps zero rows to
  `not_found`, one row to `found`, an error to `error`.
- `loadIcalExportToken(supabase, unitId)`: member read of `property_unit.ical_export_token` (RLS);
  `failOnDbError` on error, `null` when no row. Keep `UNIT_COLUMNS` in `host-content.ts` without
  the token.
- `icalExportUrl(baseUrl: string | null, token: string): string`: `${baseUrl}/ical/${token}.ics`,
  or the path alone when `baseUrl` is null.
- `webAppUrl()` in `src/lib/env.ts`: `WEB_APP_URL` without trailing slashes, or `null` when unset
  (read at call time; never `NEXT_PUBLIC_`).

### 17. Web: route `apps/web/src/app/ical/[token]/route.ts`

- `export const runtime = "nodejs"; export const dynamic = "force-dynamic";`
- `GET(_request, { params })`: `const { token } = await params;` then
  `handleIcalExport({ param: token, load: async (t) => loadIcalExport(await createClient(), t), log: console })`.
  `/ical` is not under a protected prefix in `src/lib/routes.ts`, so platforms reach it without a
  session; do not add it to `PROTECTED_PREFIXES`.

### 18. Web unit tests for the export

- `src/lib/ical-export.unit.test.ts`:
  - `parseExportParam`: valid hex plus `.ics`; refuses no suffix, `.ICS`, `.ical`, 47 or 49 chars,
    upper case hex, `../`, empty.
  - `redactedExportPath`: shows 6 characters plus `...`; the full token never appears.
  - `buildIcs`: `DTSTART;VALUE=DATE:20270110` and `DTEND;VALUE=DATE:20270113` for
    `2027-01-10`/`2027-01-13` (exclusive end kept, no off-by-one, no time zone shift with
    `TZ=Pacific/Kiritimati` style input dates); `UID:booking-<id>@host-issebya` stable across two
    builds; `DTSTAMP` in UTC `Z` from `updated_at`; `SUMMARY:Reserved`; CRLF line ends; a unit name
    with `,`, `;`, `\` and a newline is escaped in `X-WR-CALNAME`; a 200-character unit name folds
    so no line exceeds 75 octets and unfolding restores it; zero bookings gives a valid empty
    calendar; the output parses back with `ICAL.parse` into the same events; no price, guest or
    status text.
  - `handleIcalExport`: 404 empty body without calling `load` for a malformed param; 404 for
    `not_found`; 200 with the content type and `Cache-Control: no-store`; 503 on `error`; for each
    case, no logged argument (joined) contains the full token.
- `src/app/ical/[token]/route.unit.test.ts`: mock `@/lib/supabase/server` with the Supabase fake;
  an unknown token (rpc returns `[]`) is 404 with an empty body; a malformed token is 404 and never
  calls `rpc`; a found token returns `text/calendar; charset=utf-8` and a `VEVENT`; `console` spies
  never see the full token.

### 19. Web: export link on the unit page

- `export-link.tsx` (`"use client"`): label "Export link for other platforms", a read-only
  `<input>` with the URL, a "Copy" button calling `navigator.clipboard.writeText(url)` and showing
  "Copied" (or "Copy failed, select the link and copy it" when the promise rejects). Help text:
  "Paste this link into Airbnb, Booking.com or VRBO so they see the nights booked here. Keep it
  private."
- `calendars/actions.ts`: `rotateIcalExportTokenAction(unitId: string): Promise<void>`: `isUuid`
  or `notFound()`; `supabase.rpc("rotate_ical_export_token", { unit_id })`; `42501` ->
  `notFound()`; any other error -> `failOnDbError`; then `revalidatePath(unitPath(unitId))`. Never
  log the token.
- `calendars-section.tsx`: new props `exportUrl: string`; render `ExportLink` and a
  `<details><summary>Make a new link</summary>` block with
  "The current link stops working right away. Update it on every platform that uses it." and a
  form `rotateIcalExportTokenAction.bind(null, unitId)` with the button "Yes, make a new link".
  Members only: the page already 404s for non-members; keep it that way.
- `page.tsx`: load the token with `loadIcalExportToken`, build `icalExportUrl(webAppUrl(), token)`,
  pass it down.
- Tests: extend `calendars/actions.unit.test.ts` (rotate calls the rpc with the unit id,
  revalidates, bad uuid is 404, `42501` is 404, nothing logs the token); extend
  `page.unit.test.ts` (the Calendars section shows the export link and the rotate confirmation);
  add `export-link.dom.test.tsx` (Copy writes the URL to a mocked `navigator.clipboard`, shows
  "Copied"; a rejected write shows the fallback text; `afterEach(cleanup)`).

### 20. Web: plain message when a unit with bookings is deleted

- `src/lib/db-errors.ts`: `BOOKING_UNIT_CONSTRAINT = "booking_unit_fkey"`,
  `UNIT_HAS_BOOKINGS_TEXT = "This unit has bookings, so it cannot be deleted."`,
  `PROPERTY_HAS_BOOKINGS_TEXT = "A unit of this property has bookings, so the property cannot be deleted."`,
  and `isUnitWithBookings(error)`: `code === "23503"` and the message includes the quoted name
  (`supabase/tests/booking.test.sql` pins it). Unit tests in `db-errors.unit.test.ts`.
- `deleteUnitAction` becomes `(unitId, prev: FormState, formData) => Promise<FormState>`:
  `isUnitWithBookings` -> `{ status: "error", message: UNIT_HAS_BOOKINGS_TEXT }`; other errors keep
  `failOnDbError`; not found and success unchanged (404 and redirect). New client form
  `src/app/dashboard/units/delete-unit-form.tsx` with `useActionState` and `FormMessage`; the unit
  page renders it inside the existing `<details>` in place of the plain form.
- `deletePropertyAction`: the same mapping with `PROPERTY_HAS_BOOKINGS_TEXT` (a property delete
  cascades to its units and hits the same constraint). Follow whichever form shape the property
  page uses today; if it is a plain `void` form, convert it the same way.
- Extend `src/app/dashboard/units/actions.unit.test.ts` and
  `src/app/dashboard/properties/actions.unit.test.ts`: a `23503` `booking_unit_fkey` error returns
  the plain message and does not throw or redirect; other errors still go through `failOnDbError`.

### 21. Browser review evidence (no E2E suite)

- The profile has no E2E suite and `web` may not be started by ADW, so no spec is added. The
  reviewer checks from the diff and test output. For a manual look after `yarn supabase db reset`
  and `yarn dev` (run by a human, never by ADW), at a desktop viewport (1280 px):
  - `/dashboard/units/5eed0000-0000-4000-8000-000000000021` as `host@test.local`: the Calendars
    section shows "Export link for other platforms" with the URL, Copy and "Make a new link".
  - `/ical/<that token>.ics`: a `text/calendar` document with one `VEVENT`
    `UID:booking-5eed0000-0000-4000-8000-000000000041@host-issebya`, 3 nights starting 10 days
    after the reset.
  - `/stay/5eed0000-0000-4000-8000-000000000021`: those 3 nights are busy on the guest calendar.
  - Deleting that unit shows "This unit has bookings, so it cannot be deleted."

### 22. Docs

- `docs/design/multi-tenant.md`:
  - D2 `booking` row: `start_date`, `end_date` (replacing `check_in_date`, `check_out_date`),
    `nightly` (snapshot of `quote_stay` rows, replacing `nightly_price_cents`),
    `platform_fee_cents`, `client_request_id`, `confirmed_at`, `cancelled_at`, `created_at`,
    `updated_at`. Add a `booking_event` row.
  - D2 UNIQUE table: `booking (guest_id, client_request_id)` (a double-pressed Pay never creates two
    bookings), `booking (tenant_id, id)` (target of `payment`, `booking_event`); the
    `(id, guest_id, property_unit_id)` row stays.
  - D2 "No overlapping bookings" and D5 rules: the constraint with `start_date`/`end_date` and its
    name `booking_no_overlap`. D5 additions: `booking_event` types as built, `link_sent` left out
    and why.
  - D7 export: built in M4.1, holds (not past `hold_expires_at`) and confirmed, ended 30 days ago at
    most, UID `booking-<booking_id>@host-issebya`, `SUMMARY: Reserved`, `rotate_ical_export_token`.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: bookings are now in
  `private.unit_busy_rows` (confirmed, or hold with `hold_expires_at > now()`), the expired-hold
  rule and why M4.3 expires stale holds before inserting, `booking_unit_end_idx` and
  `booking_unit_start_idx`; turn the "M4 adds" extension point into present tense; list the new
  pgTAP file.
- New `supabase/app_docs/booking-schema.md` (header with ADW ID, date, specification path):
  table and columns, every constraint name, frozen columns, status moves table, `booking_event`,
  RLS and grants, busy rows, `ical_export` and `rotate_ical_export_token`, the seed booking, the
  web error mapping, tests.
- `apps/web/app_docs/unit-calendars.md`: a short "Export link" section (the route, the writer,
  the token pattern, logging redaction, `Cache-Control: no-store`, rotation and its confirmation,
  `WEB_APP_URL`) and the new tests; add this spec to its Specifications list.
- `apps/web/app_docs/host-content-edits.md`: unit and property delete show the "has bookings"
  message.
- `supabase/app_docs/ical-import-schema.md`: make the bookings note present tense (bookings are
  not in the host's imported calendar list, which reads `blocked_date` only).
- `docs/conditional-docs.md`: in `## supabase`, append `supabase/app_docs/booking-schema.md` with
  conditions (changing `booking`, `booking_event`, their constraints, triggers or RLS; handling
  `23P01` `booking_no_overlap` or `23503` `booking_unit_fkey`; writing a booking or a status move
  in M4.3 and later). In `## apps/web`, extend the `unit-calendars.md` entry with "When changing
  the iCal export route `/ical/<token>.ics`, `src/lib/ical-export.ts` or the export link and its
  rotation". Update the availability doc entry's "When adding M4 `booking` rows" to "When changing
  how `booking` rows count as busy".

### 23. Validation

- Run every command in `Validation Commands`, fix anything that fails without weakening a rule,
  type, policy or test.

## Testing Strategy

### Unit Tests

- `apps/web/src/lib/ical-export.unit.test.ts`: param parsing, redaction, the `.ics` writer
  (all-day dates, exclusive end, stable UID, `DTSTAMP` in UTC, folding, escaping, CRLF, empty
  calendar, round trip through `ICAL.parse`), the handler (404, 200, 503, headers, no token in
  logs).
- `apps/web/src/app/ical/[token]/route.unit.test.ts`: the route wiring with a Supabase fake.
- `apps/web/src/lib/db-errors.unit.test.ts`: `isUnitWithBookings`.
- `apps/web/src/app/dashboard/units/actions.unit.test.ts`,
  `apps/web/src/app/dashboard/properties/actions.unit.test.ts`: the plain delete message.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.unit.test.ts`: rotate action.
- `apps/web/src/app/dashboard/units/[unitId]/page.unit.test.ts`: export link rendered.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/export-link.dom.test.tsx`: Copy button.
- pgTAP (database layer): `booking.test.sql`, `booking_concurrent.test.sql`,
  `booking_busy_rows.test.sql`, `ical_export.test.sql`, `rls_enabled.test.sql`.

### Test Coverage

- `supabase/tests/booking.test.sql` (pgTAP): catches a missing or misnamed constraint, UNIQUE,
  status move rule, frozen column or RLS hole on `booking` and `booking_event`; fails today because
  the tables do not exist.
- `supabase/tests/booking_concurrent.test.sql` (pgTAP with dblink): catches a double booking under
  a real race that an app pre-check would let through.
- `supabase/tests/booking_busy_rows.test.sql` (pgTAP): catches bookings missing from
  `unit_busy_rows`, `check_availability` (member and agent token) and `public_busy_days`, and an
  expired hold still blocking; fails today because `unit_busy_rows` reads only `blocked_date`.
- `supabase/tests/ical_export.test.sql` (pgTAP): catches imported dates, dead holds or another
  unit leaking into the export, and a rotation by a non-member.
- `supabase/tests/rls_enabled.test.sql` (pgTAP): catches either table losing RLS or its
  `tenant_id` trigger.
- `apps/web/src/lib/ical-export.unit.test.ts` and `apps/web/src/app/ical/[token]/route.unit.test.ts`
  (Vitest unit): catch a wrong date format, an off-by-one end date, an unstable UID, broken
  folding or escaping, a wrong status or content type, and the token reaching a log.
- `apps/web/src/lib/db-errors.unit.test.ts` and the two delete action tests (Vitest unit): catch
  the unit or property delete crashing instead of showing the plain message.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.unit.test.ts` and
  `page.unit.test.ts` (Vitest unit), `export-link.dom.test.tsx` (Vitest jsdom): catch a missing
  export link, a broken rotation or Copy button.
- The agent's code is not changed (its tools read `check_availability`), so no agent test is
  added; the agent-token case in `booking_busy_rows.test.sql` proves the agent sees the booked
  nights. No paid eval run.

### Edge Cases

- A stay ending on a booking's `start_date` or starting on its `end_date` is available, and two
  back-to-back bookings are both accepted.
- A hold whose `hold_expires_at` has passed but whose status is still `hold`: free for availability,
  absent from the export, but still blocks a new insert through the constraint until expired (M4.3
  expires it first). Documented.
- `expired -> confirmed` when the dates were taken meanwhile: refused by `booking_no_overlap`.
- A booking adjacent to an imported blocked date merges into one busy run.
- The export of a unit with no bookings: an empty valid calendar, not a 404.
- A booking that ended exactly 30 days ago (property local date) is exported; 31 days ago is not.
- Unit names with `,`, `;`, `\`, newlines, non-ASCII and over 75 octets in `X-WR-CALNAME`.
- Token param with upper case hex, no `.ics`, extra path characters, or `.ics` twice: 404 without a
  database call.
- Rotation twice in a row: both succeed; only the latest token works.
- Deleting a property or unit that has bookings: plain message, nothing deleted. Deleting the
  tenant (service role offboarding): bookings and events are removed by cascade.
- A guest's auth user cannot be deleted while the guest has a booking (`booking_guest_id_fkey`
  restrict): bookings are never deleted.
- Rotation moves `property_unit.updated_at`: another tab's unit form gets the conflict message.

## Acceptance Criteria

- The seeded confirmed booking is busy in `check_availability`, in `public_busy_days` on
  `/stay/[unitId]`, and for the agent token (pgTAP proves it; no paid run).
- A stay ending on the booking's `start_date`, or starting on its `end_date`, is available.
- `/ical/<token>.ics` for the demo unit lists the seeded booking and no imported blocked dates; an
  unknown or malformed token returns 404 with an empty body; responses carry
  `Content-Type: text/calendar; charset=utf-8` and `Cache-Control: no-store`.
- A hold with `hold_expires_at` in the past is not busy and not exported; a hold in the future is
  busy and exported.
- Two overlapping holds or confirmed bookings of one unit are refused with `23P01` naming
  `booking_no_overlap`, also under a concurrent race; expired and cancelled bookings do not block.
- `authenticated` and `anon` cannot insert, update or delete bookings or booking events; anon reads
  nothing from either table; a member of tenant A reads 0 rows of tenant B; guest X reads 0 rows of
  guest Y.
- Status moves outside the allowed set and changes to frozen columns raise `23514`.
- `booking_event` cannot be updated or deleted directly by anyone.
- A member can copy the export link and make a new one; the old link is 404 right after.
- Deleting a unit or property that has bookings shows a plain message instead of an error page.
- The full token never appears in a log line; logs show `/ical/<first 6 characters>...`.
- Docs updated as listed; `yarn check:em-dash` passes.
- Typecheck, lint, format, knip, unit tests, build and pgTAP all pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn install --immutable` - the lockfile includes `ical.js` for `web`.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of the new lib, route, actions and components.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint rules, including `@/` imports and no-secrets.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the spec.
- `yarn knip` - no unused export or dependency (`ical.js` must be used by `web`).
- `yarn check:em-dash` - no em-dash in any tracked file, specs included.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - Vitest unit, DOM and integration tests (the agent's integration tests read availability against the local stack).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - the new route and pages build.
- `yarn supabase start` - local stack up (idempotent, local only).
- `yarn supabase db reset` - applies the new migration and the seed from scratch locally.
- `yarn supabase test db` - every pgTAP file, including the four new ones and `rls_enabled`.

## Notes

- New dependency: `ical.js` (`^2.2.1`) for `web`, added with `yarn workspace web add ical.js@^2.2.1`.
  It is the library the agent's iCal import already uses; it writes as well as parses (`ICAL.Component`,
  `ICAL.stringify` with CRLF and line folding), so no hand-written writer is needed. If its folding
  turns out to count characters rather than octets for non-ASCII names, keep ASCII names in the
  octet test and add a comment; platforms unfold either way.
- `booking_unit_fkey` is `on delete restrict` as the issue asks. Checked while planning on scratch
  temp tables in a rolled-back transaction: deleting the tenant still cascades through
  `property -> property_unit` and removes the bookings, so offboarding is not blocked. The
  `booking_event` delete guard allows cascade-fired deletes (`pg_trigger_depth() > 1`) for the same
  reason; `booking.test.sql` pins both.
- The degraded feed state (#155) needs no change here: it marks imported feeds as unconfirmed, and
  the export never contains imported dates.
- The `.ics` route runs through the proxy like every path; that only refreshes a session cookie
  when one exists. Next's own request log in development prints full paths; that is outside the
  app's logging and never reaches production logs we write.
- The access log line is written by the handler (`console.info`) with the redacted path; Vercel's
  platform access log is out of our control and is noted in `unit-calendars.md`.
- M4.3 will write bookings through a security definer function (expire stale holds of the unit,
  then insert the hold and a `hold_created` event in one transaction) and map `23P01`
  `booking_no_overlap` and `23505` `booking_guest_id_client_request_id_key` in `db-errors.ts`.
  M4.5's sweeper uses `booking_hold_expires_idx`; M5's `review` uses
  `booking_id_guest_id_property_unit_id_key`.
- No Stripe code is touched in this slice; the Stripe test-mode rule is unaffected.
- Never write the em-dash character; check with `yarn check:em-dash` (or `grep -nP "\x{2014}"` on a
  single file).
