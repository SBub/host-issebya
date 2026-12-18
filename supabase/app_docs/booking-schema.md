# Booking schema: booking, booking_event, busy rows and the iCal export

**ADW ID:** 4e21d490
**Date:** 2026-12-18
**Specifications:**

- `specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md`
- `specs/patch/patch-adw-4e21d490-add-booking-ical-export-docs.md`

## Overview

Milestone M4.1 (issue #160), D2, D5 and D7 in `docs/design/multi-tenant.md`. The migration
`supabase/migrations/20261218003505_booking_ical_export.sql` adds:

1. `public.booking`: one stay of a guest in a unit, `[start_date, end_date)`. The exclusion
   constraint `booking_no_overlap` refuses two holds or confirmed bookings of one unit that
   overlap, also under concurrent inserts; back-to-back stays are allowed.
2. `public.booking_event`: the append-only log of a booking.
3. RLS and grants: members and the booking's guest read; only the service role and security
   definer functions write.
4. `private.unit_busy_rows` (same signature): blocked dates plus confirmed bookings and live holds.
5. `public.ical_export(token)`: the export calendar of a unit.
6. `public.rotate_ical_export_token(unit_id)`: a member makes a new export link.

No flow writes a booking yet: holds, Checkout and the webhook come in M4.3 and later. Bookings are
never deleted (D5).

## `booking`

| Column               | Type          | Notes                                                                      |
| -------------------- | ------------- | -------------------------------------------------------------------------- |
| `id`                 | `uuid`        | primary key, `gen_random_uuid()`                                           |
| `tenant_id`          | `uuid`        | references `tenant (id)` on delete cascade                                 |
| `property_unit_id`   | `uuid`        | with `tenant_id`, foreign key `booking_unit_fkey`                          |
| `guest_id`           | `uuid`        | foreign key `booking_guest_id_fkey`                                        |
| `start_date`         | `date`        | the first night                                                            |
| `end_date`           | `date`        | exclusive: the check-out day, free for the next stay                       |
| `guests_count`       | `integer`     | at least 1                                                                 |
| `status`             | `text`        | `hold`, `confirmed`, `cancelled`, `expired`                                |
| `hold_expires_at`    | `timestamptz` | required while `status = 'hold'`                                           |
| `nightly`            | `jsonb`       | copy of `quote_stay`'s rows `[{date, price_cents, period}]`, one per night |
| `total_cents`        | `bigint`      | at least 0                                                                 |
| `platform_fee_cents` | `bigint`      | default 0, between 0 and `total_cents`                                     |
| `currency`           | `text`        | three upper-case letters                                                   |
| `client_request_id`  | `uuid`        | the Pay press; with `guest_id` it is UNIQUE                                |
| `confirmed_at`       | `timestamptz` | null until confirmed                                                       |
| `cancelled_at`       | `timestamptz` | null until cancelled                                                       |
| `created_at`         | `timestamptz` | default `now()`                                                            |
| `updated_at`         | `timestamptz` | default `now()`, moved by `booking_set_updated_at`                         |

### Constraints

| Name                                       | Rule                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `booking_unit_fkey`                        | `(tenant_id, property_unit_id)` references `property_unit (tenant_id, id)` on delete restrict: a unit with bookings stays             |
| `booking_guest_id_fkey`                    | `guest_id` references `guest (id)` on delete restrict                                                                                 |
| `booking_end_after_start`                  | `end_date > start_date`                                                                                                               |
| `booking_guests_count_check`               | `guests_count >= 1`                                                                                                                   |
| `booking_status_check`                     | status is `hold`, `confirmed`, `cancelled` or `expired`                                                                               |
| `booking_hold_expires_check`               | a hold has a `hold_expires_at`                                                                                                        |
| `booking_nightly_check`                    | `nightly` is an array with one element per night (`end_date - start_date`)                                                            |
| `booking_total_check`                      | `total_cents >= 0`                                                                                                                    |
| `booking_platform_fee_check`               | `0 <= platform_fee_cents <= total_cents`                                                                                              |
| `booking_currency_check`                   | `currency ~ '^[A-Z]{3}$'`                                                                                                             |
| `booking_no_overlap`                       | `EXCLUDE USING gist (property_unit_id WITH =, daterange(start_date, end_date, '[)') WITH &&) WHERE (status IN ('hold', 'confirmed'))` |
| `booking_guest_id_client_request_id_key`   | UNIQUE `(guest_id, client_request_id)`: a double-pressed Pay never creates two bookings                                               |
| `booking_id_guest_id_property_unit_id_key` | UNIQUE `(id, guest_id, property_unit_id)`: target of `review` (M5)                                                                    |
| `booking_tenant_id_id_key`                 | UNIQUE `(tenant_id, id)`: target of `payment` and `booking_event`, so their rows stay in the booking's tenant                         |

Expired and cancelled bookings never block `booking_no_overlap`. The web app matches the names
`booking_no_overlap` (23P01) and `booking_unit_fkey` (23503); `supabase/tests/booking.test.sql`
pins them.

A tenant delete still removes its bookings: it cascades through `property` and `property_unit`
and through `booking.tenant_id` despite the restrict of `booking_unit_fkey`.

### Indexes

| Index                      | Columns                          | Serves                                                                   |
| -------------------------- | -------------------------------- | ------------------------------------------------------------------------ |
| `booking_unit_end_idx`     | `(property_unit_id, end_date)`   | partial, hold or confirmed: `unit_busy_rows` read with `p_to = infinity` |
| `booking_unit_start_idx`   | `(property_unit_id, start_date)` | partial, hold or confirmed: `unit_busy_rows` with a real window          |
| `booking_tenant_start_idx` | `(tenant_id, start_date)`        | the host's booking list by date (later slices of M4)                     |
| `booking_guest_id_idx`     | `(guest_id)`                     | the guest's booking list and the `booking_select_guest` policy           |
| `booking_hold_expires_idx` | `(hold_expires_at)`              | partial, `status = 'hold'`: the hold sweeper of M4.5                     |

### Triggers

- `booking_set_updated_at`: `moddatetime (updated_at)` before every update.
- `booking_tenant_id_immutable`: `private.prevent_tenant_id_change()` on an update of `tenant_id`.
- `booking_frozen_columns` (`private.booking_refuse_frozen_change()`): `property_unit_id`,
  `guest_id`, `start_date`, `end_date`, `nightly`, `total_cents`, `platform_fee_cents`, `currency`
  and `client_request_id` never change (23514). A change of dates or price is a new booking: the
  old one is cancelled, never rewritten.
- `booking_status_move` (`private.booking_check_status_move()`): on an update of `status`, only
  these moves pass; any other raises 23514. An update that keeps the status passes.

| From        | To          | When                                                                    |
| ----------- | ----------- | ----------------------------------------------------------------------- |
| `hold`      | `confirmed` | the payment arrives in time                                             |
| `hold`      | `expired`   | the hold ran out (sweeper or the Pay transaction)                       |
| `hold`      | `cancelled` | the hold is given up                                                    |
| `expired`   | `confirmed` | a payment after the hold ran out, still guarded by `booking_no_overlap` |
| `confirmed` | `cancelled` | a confirmed stay is cancelled                                           |

Nothing leaves `cancelled`.

## `booking_event`

| Column       | Type          | Notes                                           |
| ------------ | ------------- | ----------------------------------------------- |
| `id`         | `bigint`      | identity primary key                            |
| `tenant_id`  | `uuid`        | references `tenant (id)` on delete cascade      |
| `booking_id` | `uuid`        | with `tenant_id`, `booking_event_booking_fkey`  |
| `type`       | `text`        | one of the eleven types below                   |
| `data`       | `jsonb`       | default `{}`; ids and amounts, never guest text |
| `created_at` | `timestamptz` | default `now()`                                 |

- `booking_event_booking_fkey`: `(tenant_id, booking_id)` references `booking (tenant_id, id)` on
  delete cascade (bookings are never deleted; the cascade only serves tenant offboarding).
- `booking_event_type_check`: `hold_created`, `checkout_opened`, `paid`, `payment_after_expiry`,
  `payment_failed`, `expired`, `cancelled`, `conflict`, `refund_requested`, `refunded`,
  `transferred`. `link_sent` is not a type: a link sent by the agent has no booking row.
- `booking_event_data_check`: `data` is a JSON object.
- No UNIQUE: it is a log; idempotency comes from the status update it is written with. Index
  `booking_event_tenant_booking_idx` `(tenant_id, booking_id)` covers the foreign key and the event
  list of one booking.
- `booking_event_append_only` (`private.booking_event_refuse_change()`): every update and delete
  raises 42501, even for the service role or postgres. The one exception is a delete fired by a
  foreign key cascade (`pg_trigger_depth() > 1`), which happens only when the tenant is deleted.
- `booking_event_tenant_id_immutable`: `private.prevent_tenant_id_change()`.

## RLS and privileges

RLS is enabled on both tables. Policies, all `for select to authenticated`:

| Policy                        | Table           | Rows                                       |
| ----------------------------- | --------------- | ------------------------------------------ |
| `booking_select_member`       | `booking`       | `tenant_id in private.member_tenant_ids()` |
| `booking_select_guest`        | `booking`       | `guest_id in private.current_guest_ids()`  |
| `booking_event_select_member` | `booking_event` | `tenant_id in private.member_tenant_ids()` |

- `anon` and `authenticated` lose every privilege on both tables; `authenticated` gets `select`
  back. No agent, anon or public policy, and no insert, update or delete policy: only the service
  role and security definer functions write.
- The service role keeps insert and select on both tables and update on `booking` (M4.3 and
  later); `update`, `delete` and `truncate` on `booking_event` are revoked from it.
- A guest never reads `booking_event`.

## Busy rows

`private.unit_busy_rows(p_unit_id, p_from, p_to)` keeps its signature and is still the single
source of busy rows. It now returns a `union all` of:

- `blocked_date` rows of the unit, as before;
- `booking` rows of the unit with `status = 'confirmed'`, or `status = 'hold'` and
  `hold_expires_at > now()`.

Both use the `start_date < p_to and end_date > p_from` predicate on the plain columns, and the
`status in ('hold', 'confirmed')` term lets the planner use `booking_unit_start_idx` and
`booking_unit_end_idx`. `check_availability`, the agent's `get_quote` gate, `unit_busy_ranges` and
`public_busy_days` (all through `unit_busy_runs` or `unit_busy_ranges_raw`) see booked nights with no change of their own.

Expired-hold rule: a hold past `hold_expires_at` that the sweeper has not moved to `expired` yet is
free for availability. `booking_no_overlap` checks status only and would still refuse those dates,
so M4.3 expires the unit's stale holds in its own transaction before it inserts a new hold; then
the constraint and the availability answer agree.

The function has no access check and stays revoked from `public`, `anon` and `authenticated`.

## Functions

### `public.ical_export(token text)`

- Returns `(unit_name text, bookings jsonb)`: one row for a known `ical_export_token`, with
  `bookings` `[]` when there is nothing to export; no row for an unknown or null token, so the
  route can tell a 404 from an empty calendar.
- `bookings` is `[{booking_id, start_date, end_date, updated_at}]` in start order: confirmed
  bookings and holds whose `hold_expires_at` is in the future, that ended at most 30 days ago in the
  property's time zone (`end_date >= private.unit_local_today(unit) - 30`).
- Never reads `blocked_date` (no re-export of imported dates, D7, no loops) and never returns
  guest, price or status.
- `security definer`, `stable`; `execute` granted to `anon` and `authenticated`. The token (192
  random bits, 48 hex characters) is the bearer secret.

### `public.rotate_ical_export_token(unit_id uuid)`

- Sets a new `encode(gen_random_bytes(24), 'hex')` token on the unit and returns it; the old link
  stops working at once.
- Members (owner or staff) of the unit's tenant only; anyone else, and an unknown unit, get 42501.
- The update moves `property_unit.updated_at`, so a unit form open in another tab reports a
  conflict on its next save.
- `security definer`, `volatile`; `execute` granted to `authenticated` only.

## Seed

`supabase/seed.sql` adds a booked guest login `booked-guest@test.local`
(`5eed0000-0000-4000-8000-0000000000c1`), its `guest` row
`5eed0000-0000-4000-8000-000000000031` ("Booked Guest"), and one confirmed booking
`5eed0000-0000-4000-8000-000000000041` on the Sea View Apartment
(`5eed0000-0000-4000-8000-000000000021`): 3 nights starting 10 days after the reset day in
Lisbon, 2 guests, 12000 cents a night, 36000 EUR in total. Those nights are busy on
`/stay/5eed0000-0000-4000-8000-000000000021`, appear in the unit's export, and deleting that unit
shows the has-bookings message.

## Web error mapping

`apps/web/src/lib/db-errors.ts`:

- `isUnitWithBookings`: `23503` with `"booking_unit_fkey"` in the message. The unit delete
  (`deleteUnitAction`, `delete-unit-form.tsx`) shows `UNIT_HAS_BOOKINGS_TEXT`, "This unit has
  bookings, so it cannot be deleted.", instead of an error page.
- `23P01` from `booking_no_overlap` is the double-booking refusal the M4.3 Pay flow maps; no web
  form writes a booking yet.

## Tests

- `supabase/tests/booking.test.sql`: schema and checks, the UNIQUEs and foreign keys (names
  pinned), `booking_no_overlap` (back-to-back allowed, expired and cancelled never block), every
  allowed and refused status move, the frozen columns, the append-only event log, tenant and guest
  isolation, no direct writes for anon or authenticated, and tenant offboarding.
- `supabase/tests/booking_concurrent.test.sql`: two sessions (through `dblink`) insert overlapping
  holds at once; exactly one commits and the other gets 23P01 from `booking_no_overlap`.
- `supabase/tests/booking_busy_rows.test.sql`: `private.unit_busy_rows` returns confirmed bookings,
  live holds and blocked dates; `check_availability` (as owner and as the agent token) and
  `public_busy_days` (as anon) see booked and held nights, never a hold past its expiry, expired or
  cancelled bookings; back-to-back stays stay available; a booking next to a blocked date merges
  into one run; unit B is unaffected; anon still cannot read `booking`.
- `supabase/tests/ical_export.test.sql`: the export holds only confirmed bookings and live holds of
  that unit that ended at most 30 days ago, never imported dates, guest, price or status; an unknown
  token has no row; members rotate the token and the old one stops working.
- `supabase/tests/rls_enabled.test.sql`: `booking` and `booking_event` exist and are covered by the
  RLS and tenant_id immutability checks (plan 26 to 28).
