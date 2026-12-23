# Booking schema: booking, booking_event, payment, the hold functions, host transfers, busy rows and the iCal export

**ADW ID:** 4e21d490
**Date:** 2026-12-18
**Specifications:**

- `specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md`
- `specs/patch/patch-adw-4e21d490-add-booking-ical-export-docs.md`
- `specs/issue-162-adw-37037e26-sdlc_planner-booking-hold-stripe-checkout.md`
- `specs/patch/patch-adw-37037e26-add-booking-hold-docs.md`
- `specs/issue-165-adw-c209992a-sdlc_planner-host-transfers-after-checkout.md`
- `specs/patch/patch-adw-c209992a-transfer-docs.md`
- `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`
- `specs/issue-210-adw-a56171c3-sdlc_planner-booking-conflict-follow-ups.md`
- `specs/issue-197-adw-bef39617-sdlc_planner-booking-db-switch-hold-cap.md`
- `specs/patch/patch-adw-bef39617-booking-switch-hold-cap-docs.md`
- `specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md`
- `specs/patch/patch-adw-9e0fc7ce-document-m4-follow-up-hardening.md`
- `specs/issue-217-adw-2159bb3e-sdlc_planner-booking-switch-follow-ups.md`
- `specs/issue-215-adw-d0df52a4-sdlc_planner-availability-guard-follow-ups.md`
- `specs/issue-224-adw-829fe7c0-sdlc_planner-guest-hold-cap-serialization-test.md`
- `specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md`
- `specs/patch/patch-adw-111dcee8-refund-disputed-docs.md`
- `specs/issue-263-adw-94c3ecfe-sdlc_planner-platform-fee-payout-preview.md`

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
5. `public.ical_export(token, record_fetch)`: the export calendar of a unit.
6. `public.rotate_ical_export_token(unit_id)`: a member makes a new export link.

Milestone M4.3 (issue #162), D2, D4 and D5. The migration
`supabase/migrations/20261218020029_booking_hold_checkout.sql` adds the first flow that writes a
booking:

1. `public.payment`: the Stripe Checkout session of a booking (one per booking) and, from M4.4 and
   M4.5, its payment intent, charge and refund.
2. `private.quote_stay_raw`, which `public.quote_stay` now wraps, so a quote and a hold price a
   stay with the same SQL.
3. The helpers `private.platform_fee_bps`, `private.unit_calendar_fresh_for_booking`,
   `private.current_guest_id` and `private.booking_refusal`.
4. The hold functions `public.unit_bookable`, `public.booking_page`,
   `public.request_booking_calendar_refresh`, `public.create_booking_hold`,
   `public.record_booking_checkout`, `public.release_booking_hold` and `public.guest_booking`.
5. `public.sync_blocked_dates` (same signature) now also locks the unit row (see "Lock order").

The web side (the booking page, Checkout, the trip page) is in
`apps/web/app_docs/guest-booking.md`. The webhook that confirms a booking is M4.4; the hold sweeper
and refunds are built in M4.5 (`20261218042318_booking_hold_expiry_refund.sql`, issue #164) and
hardened in issue #205 (`20261218064328_booking_money_fixes.sql`, see "Sweeper failures and refund
fixes" below). Bookings are never deleted (D5).

Milestone M4.6 (issue #165), D2, D5 and D6. The migration
`supabase/migrations/20261218045805_booking_transfers.sql` adds the host's payout after
check-out:

1. Six transfer columns on `public.booking`, their constraints (UNIQUE
   `booking_stripe_transfer_id_key`: one Stripe transfer pays one booking) and the move trigger
   `booking_transfer_move`.
2. `booking_transfer_due_idx`: the confirmed bookings not paid out yet, by check-out day.
3. The outbox kind `host_payout_blocked` and `grant execute on private.unit_local_today(uuid) to
service_role`.
4. The service-role-only functions `public.claim_due_transfers`, `public.record_transfer`,
   `public.release_transfer_claim`, `public.skip_transfer`, `public.note_transfer_error` and
   `public.outbox_payout_blocked_email`.

The hourly job that calls them is `booking-transfers` in `apps/guest-communication-agent`.

Issue #200 (`20261218091552_m4_follow_up_hardening.sql`), D2, D4, D5 and D6, hardens M4:

1. `booking.transfer_failures` and the final transfer status `failed` (3 failed payout attempts);
   `booking_event` types `transfer_skipped` and `transfer_failed`.
2. `public.skip_transfer` (same signature) also skips a positive amount, for a charge refunded
   outside the app or disputed; `public.note_transfer_error` (re-created) returns `text`.
3. `public.receive_stripe_connect_event` and `public.fail_stripe_connect_event`, and
   `public.apply_stripe_account_state` (same signature) applies an event received first.
4. `booking_sweeper_failure.last_error_code`, `public.record_sweeper_failure` (re-created with an
   optional `error_code`) queueing the `host_payment_check_stuck` email, and
   `public.outbox_payment_check_stuck_email`.

Every new function is service role only. Details under the functions below.

Issue #197 (`20261218083608_booking_switch_hold_cap.sql`,
`20261218083610_property_unit_column_update_grants.sql`), D5. The first migration adds:

1. `public.platform_setting` and `private.bookings_enabled()`: the database switch every booking
   RPC obeys, default off.
2. `private.booking_last_check_out(unit_id)`: the single 90-day horizon rule.
3. `private.booking_refusal` (same signature and result): `bookings_disabled` first and
   `too_many_holds` (at most 2 live holds per guest) among the codes.
4. `public.booking_checkout_snapshot` and `private.booking_checkout_item_name`: the Checkout line
   item name and customer email, written once by the hold; backfilled for every booking on hold.
5. `public.create_booking_hold` (same signature and result): also locks the caller's guest row
   and writes the snapshot.
6. `public.guest_booking`: recreated with `checkout_item_name` and `checkout_customer_email`.
7. `public.booking_page` (same signature): adds `own_hold_id`.
8. `public.unit_bookable`: also false while the switch is off.
9. `public.unit_booking_horizon(unit_id)`: the last check-out date a booking accepts, for the
   agent's booking link.

The second migration replaces the table-wide `update` of `authenticated` on `property_unit` with
column grants (see `supabase/app_docs/tenant-core-schema.md`), so a member can no longer write
`ical_export_last_fetched_at` or `ical_export_token`. Issue #217
(`20261218105855_booking_switch_follow_ups.sql`) does the same for `insert`: a column grant with
the same list as `update`, so a member cannot insert a unit with either column set (`id`,
`created_at` and `updated_at` take their defaults too).

Issue #225 (`20261218124645_booking_refund_disputed.sql`), D5 and D6, for a refund the
`booking-refund` job cannot make because the charge is disputed in Stripe:

1. `outbox_kind_check` re-created with every earlier kind plus `host_refund_disputed`.
2. `public.record_booking_refund_disputed(booking_id uuid) returns boolean`, security invoker,
   service role only. 22004 without `booking_id`. It locks the booking's `refund_pending` payment
   row (only that row, then the `booking_event` and `outbox` inserts, so it fits the issue #164
   lock order); with none it returns false. Otherwise it inserts one
   `payment_failed {reason: refund_failed, cause: disputed}` event unless a `payment_failed`
   `refund_failed` event exists, and one `host_refund_disputed` outbox row (payload
   `{tenant_id, booking_id}`, dedupe key `refund-disputed-<booking_id>`, a conflict ignored), and
   returns true. The payment stays `refund_pending`; since the event's reason is `refund_failed`,
   `claim_stale_refunds` no longer claims it.
3. `public.outbox_refund_disputed_email(booking_id uuid)`: security definer (it reads
   `auth.users`), service role only. Returns `recipients` (the owners' emails), `tenant_name`,
   `unit_name`, `start_date` and `end_date`; never a Stripe id; no row for an unknown booking.

## `booking`

| Column                  | Type          | Notes                                                                                              |
| ----------------------- | ------------- | -------------------------------------------------------------------------------------------------- |
| `id`                    | `uuid`        | primary key, `gen_random_uuid()`                                                                   |
| `tenant_id`             | `uuid`        | references `tenant (id)` on delete cascade                                                         |
| `property_unit_id`      | `uuid`        | with `tenant_id`, foreign key `booking_unit_fkey`                                                  |
| `guest_id`              | `uuid`        | foreign key `booking_guest_id_fkey`                                                                |
| `start_date`            | `date`        | the first night                                                                                    |
| `end_date`              | `date`        | exclusive: the check-out day, free for the next stay                                               |
| `guests_count`          | `integer`     | at least 1                                                                                         |
| `status`                | `text`        | `hold`, `confirmed`, `cancelled`, `expired`                                                        |
| `hold_expires_at`       | `timestamptz` | required while `status = 'hold'`                                                                   |
| `nightly`               | `jsonb`       | copy of `quote_stay`'s rows `[{date, price_cents, period}]`, one per night                         |
| `total_cents`           | `bigint`      | at least 0                                                                                         |
| `platform_fee_cents`    | `bigint`      | default 0, between 0 and `total_cents`                                                             |
| `currency`              | `text`        | three upper-case letters                                                                           |
| `client_request_id`     | `uuid`        | the Pay press; with `guest_id` it is UNIQUE                                                        |
| `confirmed_at`          | `timestamptz` | null until confirmed                                                                               |
| `cancelled_at`          | `timestamptz` | null until cancelled                                                                               |
| `created_at`            | `timestamptz` | default `now()`                                                                                    |
| `updated_at`            | `timestamptz` | default `now()`, moved by `booking_set_updated_at`                                                 |
| `transfer_status`       | `text`        | default `none`; `none`, `pending`, `transferred`, `skipped` (M4.6), `failed` (issue #200)          |
| `stripe_transfer_id`    | `text`        | the `tr_` id of the transfer that paid the booking; UNIQUE, never changes                          |
| `transfer_amount_cents` | `bigint`      | the payout, always `total_cents - platform_fee_cents`; written by the claim, never changes         |
| `transfer_claimed_at`   | `timestamptz` | when the job last claimed it; a `pending` row is claimed again after 1 hour                        |
| `transferred_at`        | `timestamptz` | when the transfer was recorded                                                                     |
| `transfer_last_error`   | `text`        | why the last attempt did not finish (plain text, never a Stripe account detail); cleared on record |
| `transfer_failures`     | `integer`     | default 0, `>= 0`; counted by `note_transfer_error`, the 3rd moves the booking to `failed`         |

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
| `booking_transfer_status_check`            | `transfer_status` is `none`, `pending`, `transferred`, `skipped` or `failed` (issue #200)                                             |
| `booking_transfer_failures_check`          | `transfer_failures >= 0` (issue #200)                                                                                                 |
| `booking_transfer_amount_check`            | `transfer_amount_cents` is null, or `>= 0` and `= total_cents - platform_fee_cents`                                                   |
| `booking_transfer_id_check`                | `(transfer_status = 'transferred') = (stripe_transfer_id is not null)`                                                                |
| `booking_transferred_check`                | a `transferred` booking has `transferred_at` and `transfer_amount_cents`                                                              |
| `booking_transfer_pending_check`           | a `pending` booking has `transfer_claimed_at` and `transfer_amount_cents`                                                             |
| `booking_stripe_transfer_id_key`           | UNIQUE `(stripe_transfer_id)`, nulls distinct: one Stripe transfer pays one booking (D5)                                              |

Expired and cancelled bookings never block `booking_no_overlap`. The web app matches the names
`booking_no_overlap` (23P01) and `booking_unit_fkey` (23503); `supabase/tests/booking.test.sql`
pins them.

A tenant delete still removes its bookings: it cascades through `property` and `property_unit`
and through `booking.tenant_id` despite the restrict of `booking_unit_fkey`.

### Indexes

| Index                      | Columns                          | Serves                                                                                            |
| -------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `booking_unit_end_idx`     | `(property_unit_id, end_date)`   | partial, hold or confirmed: `unit_busy_rows` read with `p_to = infinity`                          |
| `booking_unit_start_idx`   | `(property_unit_id, start_date)` | partial, hold or confirmed: `unit_busy_rows` with a real window                                   |
| `booking_tenant_start_idx` | `(tenant_id, start_date)`        | the host's booking list by date (later slices of M4)                                              |
| `booking_guest_id_idx`     | `(guest_id)`                     | the guest's booking list and the `booking_select_guest` policy                                    |
| `booking_hold_expires_idx` | `(hold_expires_at)`              | partial, `status = 'hold'`: the hold sweeper of M4.5                                              |
| `booking_transfer_due_idx` | `(end_date)`                     | partial, `status = 'confirmed' and transfer_status in ('none', 'pending')`: `claim_due_transfers` |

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

- `booking_transfer_move` (`private.booking_check_transfer_move()`, before an update of
  `transfer_status`, `stripe_transfer_id` or `transfer_amount_cents`): a recorded
  `stripe_transfer_id` or `transfer_amount_cents` never changes; the same status passes (a
  re-claim is `pending -> pending`); otherwise only these moves pass, any other raises 23514.
  `transferred`, `skipped` and `failed` are final. On a skipped booking `transfer_last_error`
  holds the reason (`refunded_outside_app` or `disputed` for a positive amount).

| From      | To            | When                                                                 |
| --------- | ------------- | -------------------------------------------------------------------- |
| `none`    | `pending`     | `claim_due_transfers`                                                |
| `pending` | `transferred` | `record_transfer`                                                    |
| `none`    | `skipped`     | `skip_transfer` (zero amount, `refunded_outside_app` or `disputed`)  |
| `pending` | `skipped`     | `skip_transfer` (zero amount, `refunded_outside_app` or `disputed`)  |
| `pending` | `failed`      | `note_transfer_error`, the 3rd failure (issue #200), final           |
| `pending` | `none`        | `release_transfer_claim`, only with a non-null `transfer_last_error` |

## `booking_event`

| Column       | Type          | Notes                                           |
| ------------ | ------------- | ----------------------------------------------- |
| `id`         | `bigint`      | identity primary key                            |
| `tenant_id`  | `uuid`        | references `tenant (id)` on delete cascade      |
| `booking_id` | `uuid`        | with `tenant_id`, `booking_event_booking_fkey`  |
| `type`       | `text`        | one of the thirteen types below                 |
| `data`       | `jsonb`       | default `{}`; ids and amounts, never guest text |
| `created_at` | `timestamptz` | default `now()`                                 |

- `booking_event_booking_fkey`: `(tenant_id, booking_id)` references `booking (tenant_id, id)` on
  delete cascade (bookings are never deleted; the cascade only serves tenant offboarding).
- `booking_event_type_check`: `hold_created`, `checkout_opened`, `paid`, `payment_after_expiry`,
  `payment_failed`, `expired`, `cancelled`, `conflict`, `refund_requested`, `refunded`,
  `transferred`, and since issue #200 `transfer_skipped` (`{reason, amount_cents}`, a positive
  payout skipped for a refund or dispute made outside the app) and `transfer_failed`
  (`{failures}`, never the error text). `link_sent` is not a type: a link sent by the agent has no
  booking row.
- `booking_event_data_check`: `data` is a JSON object.
- No UNIQUE: it is a log; idempotency comes from the status update it is written with. Index
  `booking_event_tenant_booking_idx` `(tenant_id, booking_id)` covers the foreign key and the event
  list of one booking.
- `booking_event_append_only` (`private.booking_event_refuse_change()`): every update and delete
  raises 42501, even for the service role or postgres. The one exception is a delete fired by a
  foreign key cascade (`pg_trigger_depth() > 1`), which happens only when the tenant is deleted.
- `booking_event_tenant_id_immutable`: `private.prevent_tenant_id_change()`.

## `payment`

One row per booking: the Stripe Checkout session of the booking and, later, its payment and refund
ids (M4.3, issue #162).

| Column                       | Type          | Notes                                                |
| ---------------------------- | ------------- | ---------------------------------------------------- |
| `id`                         | `uuid`        | primary key, `gen_random_uuid()`                     |
| `tenant_id`                  | `uuid`        | references `tenant (id)` on delete cascade           |
| `booking_id`                 | `uuid`        | with `tenant_id`, foreign key `payment_booking_fkey` |
| `stripe_checkout_session_id` | `text`        | the `cs_` id of the session; never its URL           |
| `stripe_payment_intent_id`   | `text`        | null until M4.4                                      |
| `stripe_charge_id`           | `text`        | null until M4.4                                      |
| `stripe_refund_id`           | `text`        | null until M4.5                                      |
| `amount_cents`               | `bigint`      | copied from `booking.total_cents`                    |
| `currency`                   | `text`        | copied from `booking.currency`                       |
| `status`                     | `text`        | default `open`                                       |
| `paid_at`                    | `timestamptz` | null until paid (M4.4)                               |
| `refunded_at`                | `timestamptz` | null until refunded (M4.5)                           |
| `refund_resends`             | `integer`     | default 0, `>= 0`; re-sends claimed (issue #210)     |
| `created_at`                 | `timestamptz` | default `now()`                                      |
| `updated_at`                 | `timestamptz` | default `now()`, moved by `payment_set_updated_at`   |

### Constraints

| Name                                     | Rule                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `payment_booking_fkey`                   | `(tenant_id, booking_id)` references `booking (tenant_id, id)` on delete cascade (tenant offboarding only) |
| `payment_amount_check`                   | `amount_cents >= 0`                                                                                        |
| `payment_currency_check`                 | `currency ~ '^[A-Z]{3}$'`                                                                                  |
| `payment_status_check`                   | `open`, `paid` (M4.4), `expired`, `refund_pending`, `refunded` (M4.5)                                      |
| `payment_stripe_checkout_session_id_key` | UNIQUE `stripe_checkout_session_id` (D2)                                                                   |
| `payment_booking_id_key`                 | UNIQUE `booking_id`: one payment per booking, a second session of one booking is refused                   |
| `payment_stripe_payment_intent_id_key`   | UNIQUE `stripe_payment_intent_id` (nulls are distinct)                                                     |
| `payment_stripe_refund_id_key`           | UNIQUE `stripe_refund_id` (nulls are distinct)                                                             |
| `payment_tenant_id_id_key`               | UNIQUE `(tenant_id, id)`                                                                                   |

- No extra index: the UNIQUE on `booking_id` serves the lookups by booking and the foreign key.
- Triggers: `payment_set_updated_at` (`moddatetime (updated_at)`) and `payment_tenant_id_immutable`
  (`private.prevent_tenant_id_change()`).
- RLS enabled. One policy, `payment_select_member`, `for select to authenticated` using
  `tenant_id in private.member_tenant_ids()`. `anon` and `authenticated` lose every privilege;
  `authenticated` gets `select` back. Only security definer functions and the service role write.
  A guest never reads `payment` directly; `guest_booking` returns only its status, never a Stripe
  id.

## The database switch: `public.platform_setting`

| Column             | Type          | Notes                                                                     |
| ------------------ | ------------- | ------------------------------------------------------------------------- |
| `id`               | `boolean`     | primary key, default `true`; `platform_setting_one_row_check` `(id)`      |
| `bookings_enabled` | `boolean`     | not null, default `false`                                                 |
| `updated_at`       | `timestamptz` | default `now()`, moved by `platform_setting_set_updated_at` (moddatetime) |

- Exactly one row, seeded by the migration with the switch off. No `tenant_id` on purpose: it is
  platform-wide, not tenant data.
- RLS on, no policies. No privilege for `anon` or `authenticated`; `service_role` may only
  `select` and `update (bookings_enabled)` (no insert, delete or truncate), so the row always
  exists.
- `private.bookings_enabled()`: security definer, the column's value, false when the row is
  missing. Not executable by `anon`, `authenticated` or `service_role`.
- While off: `create_booking_hold` raises P0001 `bookings_disabled`, `booking_page` returns reason
  `bookings_disabled`, and `unit_bookable` is false, whatever the apps' `BOOKINGS_ENABLED` says.
- Flip it locally (every `yarn supabase db reset` turns it off again):
  `psql postgresql://postgres:postgres@127.0.0.1:54532/postgres -c "update public.platform_setting set bookings_enabled = true"`,
  or the Studio SQL editor on 54533. Never on a hosted project from this repository.

## RLS and privileges

RLS is enabled on both tables. Policies, all `for select to authenticated`:

| Policy                        | Table           | Rows                                       |
| ----------------------------- | --------------- | ------------------------------------------ |
| `booking_select_member`       | `booking`       | `tenant_id in private.member_tenant_ids()` |
| `booking_select_guest`        | `booking`       | `guest_id in private.current_guest_ids()`  |
| `booking_event_select_member` | `booking_event` | `tenant_id in private.member_tenant_ids()` |

- `anon` and `authenticated` lose every privilege on both tables; `authenticated` gets `select`
  back. No agent, anon or public policy (the agent reads its guest's confirmed stays only through
  `public.conversation_guest_stays()`), and no insert, update or delete policy: only the service
  role and security definer functions write.
- The service role keeps insert and select on both tables and update on `booking` (M4.3 and
  later); `update`, `delete` and `truncate` on `booking_event` are revoked from it, and so are
  `delete` and `truncate` on `booking` (issue #194): a booking delete would cascade to its
  append-only events. Only a tenant delete (offboarding, FK cascade) removes bookings and their
  events.
- A guest never reads `booking_event`.
- `grant usage on schema private to service_role` (issue #163): `apply_booking_payment_event` is
  security invoker, so the service role itself must be able to name `private` to call
  `private.confirm_booking_payment`. Usage only lets it name the schema; execute stays per function
  (the service role may execute only `private.tenant_can_take_bookings`,
  `private.confirm_booking_payment`, `private.settle_late_payment` (issue #164) and
  `private.unit_local_today` (issue #165)).
- `grant execute on function private.unit_local_today(uuid) to service_role` (issue #165): the
  security invoker `claim_due_transfers` runs as the service role and compares `end_date` with the
  property's local today. The function only reads a property's time zone.
- The transfer columns hold no secret (a Stripe transfer id and amounts), so members and the
  booking's guest read them like the other booking columns.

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

### `public.ical_export(token text, record_fetch boolean default true)`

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
- Since issue #210 it is `volatile`: a known token stamps `property_unit.ical_export_last_fetched_at`
  (the echo rule's evidence) without moving `updated_at`; see `supabase/app_docs/booking-conflict.md`.
- Since issue #213 (`20261218100417_ical_export_skip_own_sync.sql`) it takes `record_fetch`:
  false or null skips the stamp. The export route passes false for our own sync agent's fetch, so
  only other platforms' fetches count as evidence.

### `public.rotate_ical_export_token(unit_id uuid)`

- Sets a new `encode(gen_random_bytes(24), 'hex')` token on the unit and returns it; the old link
  stops working at once.
- Members (owner or staff) of the unit's tenant only; anyone else, and an unknown unit, get 42501.
- The update moves `property_unit.updated_at`, so a unit form open in another tab reports a
  conflict on its next save.
- `security definer`, `volatile`; `execute` granted to `authenticated` only.

### `private.quote_stay_raw(p_unit_id, p_check_in, p_check_out, p_guests)` and `public.quote_stay`

- `private.quote_stay_raw` is the old body of `public.quote_stay` without the access check:
  `{nights, nightly [{date, price_cents, period}], total_cents, currency}` or `{error}`. Internal
  only (revoked from `public`, `anon`, `authenticated`); callers check access or the unit first.
- `public.quote_stay` keeps its signature, result, access rule (`assert_unit_calendar_access`) and
  grants, and now only delegates to it. `create_booking_hold` prices with the same function, so a
  quote and a hold never disagree.

### `private.platform_fee_bps()`

- The platform fee in basis points: 1000, 10 percent of the price the guest sees, taken from the
  host's side (`20261223104031_platform_fee_ten_percent.sql`, issue #263; it was 0 before).
- `create_booking_hold` snapshots `(total_cents * platform_fee_bps()) / 10000` (integer division,
  truncated) into `booking.platform_fee_cents`; a later migration replaces the function and
  existing bookings keep their snapshot.

### `public.platform_fee_bps()`

- The same rate, read-only, for the dashboard's payout preview (issue #263). Security definer,
  because `authenticated` may not execute the private function; executable by `authenticated` only.

### `private.unit_calendar_fresh_for_booking(p_unit_id)`

- True when every iCal feed of the unit succeeded less than 30 minutes ago and is not degraded;
  true for a unit without feeds. A feed that never succeeded, last succeeded 30 minutes ago or
  earlier, or has `degraded_since` set makes it false (`calendar_not_confirmed`).

### `private.current_guest_id()`

- The caller's `guest` id (one auth user has at most one guest row), null without one.

### `private.booking_refusal(p_unit_id, p_check_in, p_check_out, p_guests)`

- Returns `(reason, quote)`: the ordered refusal checks shared by `booking_page` and
  `create_booking_hold`, so the page and the hold never disagree. In order (issue #197):
  `bookings_disabled` (`private.bookings_enabled()` is false), `bookings_off_for_unit`
  (`private.tenant_can_take_bookings` is false), the `quote_stay_raw` error code,
  `too_far_ahead_for_booking` (check-out after `private.booking_last_check_out(unit)`),
  `too_many_holds` (the caller's guest, `private.current_guest_id()`, already has 2 bookings with
  `status = 'hold'` and `hold_expires_at > now()`, across all units; an expired hold still in
  `hold` does not count), `calendar_not_confirmed`; null when bookable. `quote` is the quote when
  it has no error.
- `own_unit` and `unavailable` are the callers' checks. Internal only.

### `private.booking_last_check_out(p_unit_id)`

- The single horizon rule (issue #197): `private.unit_local_today(unit) + 90`, the last check-out
  date a booking accepts. Used by `private.booking_refusal` and `public.unit_booking_horizon`.
  Internal only.

### `public.unit_booking_horizon(unit_id)`

- Returns `private.booking_last_check_out(unit_id)` (issue #197). Same access rule as
  `unit_bookable` (`assert_unit_calendar_access`, 42501 otherwise); `execute` granted to
  `authenticated` only. The agent uses it to decide whether a quote gets the booking link.

### `public.unit_bookable(unit_id)`

- Whether the unit can take bookings, so the agent adds a booking link to a quote: since issue
  #197 `private.bookings_enabled() and private.tenant_can_take_bookings(...)`. Members of the unit's tenant and the agent token of a
  conversation on the unit (`assert_unit_calendar_access`); 42501 for anyone else and for an
  unknown unit. `execute` granted to `authenticated`.

### `public.booking_page(unit_id, check_in, check_out, guests)`

- What the booking page shows: `{bookable, reason, quote, calendar_fresh, hold_minutes,
own_hold_id, unit {id, name, property_name, timezone, cancellation_policy_text, max_guests}}`.
  `hold_minutes` is 36.
- `reason`, in order: `own_unit` (the caller is a member of the unit's tenant), the
  `private.booking_refusal` codes (`bookings_disabled` first, `too_many_holds` among them),
  `unavailable` (a blocked date, a confirmed booking or a live hold overlaps, from
  `private.unit_busy_rows`).
- `own_hold_id` (issue #197): the caller's own live hold of this unit overlapping
  `[check_in, check_out)`, else null. The page links to it instead of saying `unavailable`.
- Any logged-in user; 42501 without a user and for an unknown unit. Writes nothing.

### `public.request_booking_calendar_refresh(unit_id)`

- The booking page's refresh on open: moves `next_sync_at` of every feed of the unit to the
  current minute at the latest, stamps `ical_feed.booking_refresh_requested_at` and returns
  `(feed_id, source, slot, sync_version)` per feed for the iCal sync events, never the URL.
- Since issue #217 (`20261218105855_booking_switch_follow_ups.sql`): no rows and no change while
  the switch is off, and at most one refresh per unit per minute, whoever the caller is. A feed
  whose `booking_refresh_requested_at` is in the current minute is skipped, so a second call in the
  same minute returns no rows; a concurrent one waits on the feed rows and then returns none.
- Any logged-in user, no membership check; 42501 without a user and for an unknown unit. Locks
  feed rows only, never the unit row.

### `public.create_booking_hold(unit_id, check_in, check_out, guests, client_request_id)`

- Returns `(booking_id, status, hold_expires_at, total_cents, currency, created, created_at)`.
  See "The hold transaction" below for the steps.
- Errors: 42501 without a guest row and for an unknown unit; P0001 `own_unit`; 22004 without
  `client_request_id`; P0001 with a refusal code as the message (`bookings_disabled`,
  `bookings_off_for_unit`, a quote error code, `too_far_ahead_for_booking`, `too_many_holds`,
  `calendar_not_confirmed`, `unavailable` for a blocked date); 23P01 `booking_no_overlap` for an
  overlapping live hold or booking.
- Since issue #197 it also locks the caller's guest row and writes the Checkout snapshot. Since
  issue #217 that lock is `for no key update`, which never conflicts with the key share lock of a
  foreign key check, so a guest's first chat message (`ensure_conversation`) cannot deadlock with
  a hold.
- `execute` granted to `authenticated`.

### `public.booking_checkout_snapshot` and `private.booking_checkout_item_name(...)`

| Column           | Type          | Notes                                      |
| ---------------- | ------------- | ------------------------------------------ |
| `booking_id`     | `uuid`        | primary key                                |
| `tenant_id`      | `uuid`        | references `tenant (id)` on delete cascade |
| `item_name`      | `text`        | the Checkout line item name                |
| `customer_email` | `text`        | nullable: the caller's login email         |
| `created_at`     | `timestamptz` | not null, default `now()`                  |

- Issue #197. Composite foreign key `(tenant_id, booking_id)` to `booking (tenant_id, id)` on
  delete cascade; `tenant_id` is immutable. RLS on, no policies, no privilege for `anon` or
  `authenticated`; the guest reads it only through `guest_booking`.
- Not a `booking` column nor `hold_created` event data: members read `booking` and
  `booking_event`, and a host never sees a guest's email.
- `item_name` is `<unit name>, <N night|N nights>, <YYYY-MM-DD> to <YYYY-MM-DD>`
  (`private.booking_checkout_item_name`, internal only); `customer_email` is the caller's
  `auth.users.email`. Written once by the hold, so Pay now replays byte-identical Checkout
  parameters under the same idempotency key, even after a unit rename or a login email change.
- The migration backfilled a snapshot for every booking still on hold (current unit name and
  email).

### `public.record_booking_checkout(booking_id, checkout_session_id)`

- Locks the caller's booking (42501 for another guest's booking and an unknown id). The session id
  must start with `cs_` (22023 otherwise).
- The same session again returns false and writes nothing; another session for a booking that
  already has a payment raises 23505 (`payment_booking_id_key`). A booking not on hold raises
  P0001 `booking_not_on_hold`.
- Otherwise inserts an `open` payment with the booking's total and currency, writes
  `checkout_opened` `{checkout_session_id}` and returns true.

### `public.release_booking_hold(booking_id)`

- Cancels the caller's hold whose Checkout never started (no payment row): `status = 'cancelled'`,
  `cancelled_at = now()`, event `cancelled` `{reason: checkout_not_started}`; returns true.
- False and no change when the booking is not on hold or has a payment. 42501 for another guest's
  booking and an unknown id.

### `public.guest_booking(booking_id)`

- The trip page of one booking for its guest: one row with `booking_id`, `tenant_id`,
  `property_unit_id`, `unit_name`, `timezone` (the property's), `status`, `start_date`, `end_date`,
  `nights`, `guests_count`, `total_cents`, `currency`, `created_at`, `hold_expires_at` and
  `payment_status` (null without a payment). Never a Stripe id. No row for anyone but the
  booking's guest.
- Since issue #197 also `checkout_item_name` and `checkout_customer_email` (a left join of
  `booking_checkout_snapshot`; null without one). Recreated with drop and create (the result type
  changed), with the same access rule and grants.

### `public.apply_booking_payment_event(event_id, event_type, event_created, checkout_session_id, booking_id, payment_intent_id, charge_id, amount_total, currency)`

Issue #163 (M4.4), migration `20261218025442_booking_payment_confirm.sql`. Security invoker,
executable by `service_role` only; the agent's `stripe-booking-event` job calls it. One verified,
paid `checkout.session.completed` (mode payment) in one transaction:

1. Every argument but `charge_id` is required (22004 otherwise). `event_created` is validated, not
   stored.
2. Insert `stripe_event` (`event_id`, `type`, `stripe_object_id` = the session id); on conflict
   with its primary key return `duplicate` and change nothing.
3. Find the payment by `stripe_checkout_session_id`. None: `unknown_booking`. Its `booking_id`,
   `amount_cents` or `currency` differ from the event: `unknown_booking` and one `payment_failed`
   `{reason: mismatch, checkout_session_id}` event on that payment's booking. Never confirms.
4. Otherwise `private.confirm_booking_payment(booking_id, payment_intent_id, charge_id)`.
5. Set `stripe_event.outcome` and `processed_at` and return the outcome.

Outcomes: `duplicate`, `confirmed`, `already_confirmed`, `payment_after_expiry`,
`unknown_booking` (the last four are added to `stripe_event_outcome_check`).

### `private.confirm_booking_payment(p_booking_id, p_payment_intent_id, p_charge_id)`

The shared confirm, executable by `service_role` only, reused by the M4.5 sweeper:

- Locks the booking row (P0002 when it is gone), then moves its `open` payment to `paid` with the
  payment intent, the charge and `paid_at` (a payment intent already on another payment raises
  23505 `payment_stripe_payment_intent_id_key`).
- `hold`: `confirmed`, `confirmed_at = now()`, `hold_expires_at = null`, only where still `hold`
  (a hold past `hold_expires_at` still owns its nights, so it confirms). Then one `booking_event`
  `paid` `{payment_intent_id, amount_cents, currency}` and two outbox rows,
  `guest_booking_confirmed` (`booking-confirmed-<booking_id>`) and `host_new_booking`
  (`booking-host-new-<booking_id>`), each `on conflict do nothing`. Returns `confirmed`.
- `confirmed`: returns `already_confirmed`, nothing new.
- `expired` or `cancelled`: the status never changes; when this call moved the payment to `paid`,
  one `payment_after_expiry` `{payment_intent_id}` event. Returns `payment_after_expiry`.
  Re-confirming or refunding is M4.5.

### `public.booking_guest_names(booking_ids uuid[])`

- Security definer, executable by `authenticated`. Returns `(booking_id, guest_name)` for the given
  bookings of the caller's tenants only (`private.member_tenant_ids()`): names, never an email. No
  row for another tenant's booking or an unknown id. Used by `/dashboard/bookings`.

### `public.guest_trips()`

- Security definer, executable by `authenticated`. The caller's own bookings
  (`private.current_guest_id()`), newest stay first, at most 200, with unit name, status, dates,
  nights, guests, total, currency, `hold_expires_at` and `payment_status`. Never a Stripe id. No
  rows for a caller without a guest row. Used by `/trips`.

### `public.conversation_guest_stays()` (issue #215)

- Migration `20261218103006_conversation_guest_stays.sql`. Security definer, stable, read only,
  executable by `authenticated` but agent token only: without `private.agent_conversation_id()`
  it raises 42501 (a member, a guest, a tenant token). Returns `(check_in, check_out)` (`'[)'`,
  check-out exclusive), the confirmed bookings of the token conversation's guest on that
  conversation's unit, in the token's tenant (`private.agent_tenant_id()`), oldest first. Holds,
  cancelled bookings and other guests' or other units' bookings are not returned. `booking` keeps
  no agent policy: this is the agent's only read of it, used by the tenant agent's availability
  guard (`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`). pgTAP:
  `supabase/tests/conversation_guest_stays.test.sql`.

### `public.outbox_booking_email(booking_id)`

- Security definer (it reads `auth.users`), executable by `service_role` only. What the two
  confirmation emails need: booking status, guest email and name, every tenant member's email,
  tenant, unit, property address, dates, check-in and check-out times, guests, total, currency
  and `/trips/<id>`. Never a Stripe id. No row when the booking is gone. See
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

### `public.claim_due_transfers(batch_size, only_tenant)`

- Security invoker, service role only. `batch_size` defaults to 50 (at least 1, 22023 otherwise;
  capped at 200); `only_tenant` (default null) is for tests only, the job passes none.
- Claims bookings that are `confirmed`, whose payment is `paid`, whose `end_date` is on or before
  `private.unit_local_today(property_unit_id)`, and whose `transfer_status` is `none`, or
  `pending` with `transfer_claimed_at` more than 1 hour old (a crashed run). Order: `end_date`,
  then id; `for update of k skip locked`, so two runs never claim one booking.
- Moves them to `pending` with `transfer_claimed_at = now()` and `transfer_amount_cents =
total_cents - platform_fee_cents`, and returns `booking_id`, `tenant_id`, `amount_cents`,
  `currency`, the tenant's `stripe_account_id`, the payment's `stripe_charge_id` and
  `stripe_payment_intent_id`, and `transfers_active`. A refunded or cancelled booking is never
  returned, and a `transferred`, `skipped` or `failed` one is never claimed.
- It never asks Stripe: the transfer job checks the charge for a refund or dispute made outside
  the app before it pays out (issue #200).

### `public.record_transfer(booking_id, transfer_id)`

- Security invoker, service role only. Locks the booking row. Returns `recorded` (the booking
  moves `pending -> transferred` with the id and `transferred_at`, `transfer_last_error` is
  cleared, one `booking_event` `transferred` `{amount_cents, transfer_id}`) or `already_recorded`
  (the same id is already recorded, nothing changes).
- Errors: 22004 on a null argument; 22023 when `transfer_id` is not a `tr_` id; P0002 for an
  unknown booking; P0001 for another id on a transferred booking or a booking that is not
  `pending`; 23505 `booking_stripe_transfer_id_key` for a transfer id already on another booking.

### `public.release_transfer_claim(booking_id, error)`

- Security invoker, service role only. Gives a `pending` booking back (`pending -> none`) because
  the host's Stripe account cannot take transfers: stores `error` (first 500 characters) in
  `transfer_last_error`, clears `transfer_claimed_at`, and queues one `host_payout_blocked` outbox
  row per tenant and UTC day (dedupe key `payout-blocked-<tenant_id>-<YYYY-MM-DD>`, payload
  `{tenant_id}`). Returns true; false when the booking is not `pending`. 22004 without
  `booking_id` or with a null or blank error. The next claim picks the booking up again.

### `public.skip_transfer(booking_id, reason)`

- Security invoker, service role only. Locks the booking row. For a booking with nothing to pay
  out (`total_cents - platform_fee_cents = 0`), from `none` or `pending`: `skipped` with
  `transfer_amount_cents = 0` and `reason` in `transfer_last_error`, no event; returns true, false
  when already skipped. P0001 for a transferred booking, P0002 for an unknown one, 22004 on a null
  argument.
- Since issue #200 a positive amount is skipped only with reason `refunded_outside_app` (the
  charge was refunded outside the app) or `disputed`: `transfer_amount_cents` stays as claimed
  (null from `none`), the reason goes to `transfer_last_error` and one `booking_event`
  `transfer_skipped` `{reason, amount_cents}` is written. Any other reason on a positive amount
  still raises 23514.

### `public.note_transfer_error(booking_id, error)`

- Security invoker, service role only. Since issue #200 it returns `text` (dropped and
  re-created). For a `pending` booking it stores the error of a failed attempt (first 500
  characters) in `transfer_last_error` and adds one to `transfer_failures`, then returns:
  - `noted`: still `pending`, claimed again once its claim is 1 hour old;
  - `failed`: the 3rd failure moved the booking to the final `transfer_status` `failed` and wrote
    one `booking_event` `transfer_failed` `{failures}` (never the error text); an owner settles it
    by hand;
  - `not_pending`: the booking is not `pending`, nothing changes.
- 22004 on a null argument. Locks the booking row only.

### `public.outbox_payout_blocked_email(tenant_id)`

- Security definer (it reads `auth.users`), service role only. The "finish your Stripe setup"
  email of a tenant: the owners' emails (`recipients`), `tenant_name`, `account_ready` (the
  Stripe account is linked and takes transfers now, so the worker skips a stale email) and
  `waiting_count` (confirmed bookings with `transfer_status = 'none'` and a
  `transfer_last_error`). Never a Stripe id. No row for an unknown tenant. See
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

### `public.receive_stripe_connect_event(event_id, account_id)` (issue #200)

- Security invoker, service role only. Records a Connect `account.updated` event id in
  `stripe_event` (type `account.updated`, `stripe_object_id` the account id) before the account is
  read from Stripe. Returns `received` for a new id, or for a row whose earlier attempt did not
  finish (outcome still null: it is received again), and `duplicate` for a finished one (any
  outcome), so a redelivery of a finished event never calls Stripe. 22004 on a null argument.
  Locks the `stripe_event` row only.

### `public.fail_stripe_connect_event(event_id)` (issue #200)

- Security invoker, service role only. Ends a received Connect event as `failed` (the account
  cannot be read from Stripe for good, or its metadata does not match) with `processed_at`, and
  returns true; false when the event is unknown or already finished. A later redelivery answers
  `duplicate`. 22004 on a null argument.
- `stripe_event_outcome_check` gains `failed`.

### `public.apply_stripe_account_state` (replaced, issue #200)

- Same signature and outcomes. A row recorded by `receive_stripe_connect_event` and not finished
  yet (null outcome) is now applied; `duplicate` only when the event's outcome is already set.
  Locks the `stripe_event` row, then the tenant row, as before. Service role only. See
  `apps/web/app_docs/host-payouts-connect.md`.

### `public.sync_blocked_dates` (replaced)

- Same signature, result and behaviour as before (issues #94 to #155), plus one line: right after
  it locks the feed row it locks the unit row (`for update`), so an iCal import and a hold of one
  unit run one after the other. Service role only.
- Since issue #166 it also skips our own export's UIDs, runs the conflict step and returns
  `conflicts` and `echoes`; see `supabase/app_docs/booking-conflict.md`.

### `public.cancel_booking_by_host(booking_id, reason default null)` (issue #166)

- Security definer, executable by `authenticated`. A member (owner or staff) of the booking's
  tenant cancels a confirmed booking whose payout was not claimed or sent (`transfer_status`
  `none` or `skipped`) with a full refund, in one transaction: booking `cancelled` with
  `cancelled_at`, one `cancelled {by: host, user_id, reason}` event, a `paid` payment moved to
  `refund_pending` with one `refund_requested {payment_intent_id, amount_cents, currency, by: host}`
  event (`reason: host_cancelled` since issue #210), one `guest_booking_cancelled` outbox row
  (`booking-cancelled-<booking_id>`, queued at cancel time since issue #210), and every open `booking_conflict` of the booking resolved as `cancelled_and_refunded`.
  Returns `(cancelled_booking_id, payment_id)`; the caller sends `booking/refund.requested`.
  Idempotent on a cancelled booking. `22004` without `booking_id`, `42501` for an unknown or
  foreign booking, `P0001 booking_not_confirmed`, `P0001 booking_transferred`. Lock order: unit
  row, booking row, payment row, then `booking_conflict` rows. Details in
  `supabase/app_docs/booking-conflict.md`.

### `public.record_booking_refund(payment_id, refund_id)` (replaced, issue #166)

- Same signature and outcomes (`refunded`, `already_refunded`). Since issue #210, once it records
  the refund it always queues `guest_booking_refunded` (dedupe key `booking-refunded-<booking_id>`),
  also after a host cancel; the cancel email `guest_booking_cancelled` is queued by
  `cancel_booking_by_host` at cancel time. Service role only.

### Sweeper failures and refund fixes (issue #205)

The migration `supabase/migrations/20261218064328_booking_money_fixes.sql`:

- `public.booking_sweeper_failure` (`booking_id` primary key, `tenant_id`, `failures`, `retry_at`,
  `last_error_type`, `last_error_code` (issue #200), `updated_at`; foreign key `(tenant_id, booking_id)` to `booking`, cascade):
  the hold sweeper's failed checks in a row. RLS on, no policy, no grant to `anon` or
  `authenticated`: service role only. A separate table so failure bookkeeping never rewrites
  `booking.updated_at` (the order of `claim_unsettled_bookings`) or fires booking triggers. pgTAP:
  `supabase/tests/booking_sweeper_failure.test.sql`.
- `public.record_sweeper_failure(booking_id, error_type)` returns the new count (0 and no row for
  an unknown booking; 22004 without `booking_id`); from 5 failures `retry_at = now() + 1 hour`.
  `error_type` is cut to 100 characters (a Stripe error type or an error name, never a message).
  `public.clear_sweeper_failure(booking_id)` deletes the row after a successful check.
- Issue #200 (`20261218091552_m4_follow_up_hardening.sql`): `last_error_type` holds Stripe's raw
  error type (`rawType`, for example `invalid_request_error`), else the error name; the new column
  `last_error_code` holds Stripe's error code (`resource_missing`), at most 100 characters, null
  when the error had none. `public.record_sweeper_failure(booking_id, error_type, error_code
default null)` (dropped and re-created) stores both, and its 5th failure queues one
  `host_payment_check_stuck` outbox row to the tenant's owners (payload `{tenant_id, booking_id}`,
  dedupe key `sweeper-stuck-<booking_id>`, once per booking ever). Nothing is released
  automatically. `outbox_kind_check` gains `host_payment_check_stuck`.
- `public.outbox_payment_check_stuck_email(booking_id)` (issue #200): security definer (it reads
  `auth.users`), service role only. The "a payment could not be checked" email: `recipients` (the
  owners' emails), `tenant_name`, `unit_name`, `start_date`, `end_date` and `still_stuck` (5 or more
  failures still recorded, so the worker skips a resolved one). Never a Stripe id. No row for an
  unknown booking.
- `public.claim_expired_holds(batch_size)` and `public.claim_unsettled_bookings(batch_size)`
  (dropped and re-created): one more result column `sweeper_failures`; they skip a booking whose
  `retry_at` is in the future and order by `retry_at nulls first`, then `hold_expires_at` /
  `updated_at` as before.
- `private.expire_stale_unit_holds(unit_id)`: the stale hold expiry of `create_booking_hold`
  (one `expired {reason: hold_expired}` event each), called under the unit lock.
- `private.settle_late_payment` (same signature): refund reasons in order `booking_cancelled`,
  `check_in_passed` (start date before the property's local today), `bookings_off`
  (`private.tenant_can_take_bookings` is false); otherwise the unit's stale holds are expired,
  then `blocked_date_overlap` or the reconfirm (`nights_taken` when `booking_no_overlap` refuses).
  `refund_requested` events of the late payment and of the mismatch branch of
  `private.apply_booking_payment` carry `reason` (`payment_mismatch` there). The two new conflict
  reasons alert the host like the others (`private.booking_event_conflict_alert`).
- `public.booking_of_checkout_session(checkout_session_id)`: the booking whose payment has the
  session, null for none. The webhook job sends a refund to it (it can differ from the session's
  metadata booking on a mismatch, issue #203).
- `public.record_booking_refund(payment_id, refund_id, amount_cents default null, currency default
null)` (dropped and re-created; two-argument callers still work): the `refunded` event stores the
  amount and currency Stripe refunded (the payment's when null, currency uppercased); 22023 for a
  negative amount or a currency that is not three letters. Same email choice as before.
- `public.outbox_booking_refund_email(booking_id)` (dropped and re-created): `amount_cents` and
  `currency` from the latest `refunded` event (else the payment), and a new column `reason` (the
  latest `refund_requested` reason, else the latest `conflict` reason, else null).

All of them are service role only. pgTAP: `supabase/tests/booking_money_fixes.test.sql`.

### Issue #210 (`20261218071851_booking_conflict_follow_ups.sql`)

- `private.confirm_booking_payment` (hold to confirmed, on time or late) and
  `private.settle_late_payment` (reconfirm) open the booking's iCal conflicts through
  `private.open_booking_conflicts`, so a block imported while the booking was a hold alerts at
  confirm. No late-hold conflict event (`{blocked_date_overlap, late_hold}`) is written any more.
- `public.cancel_booking_by_host` queues `guest_booking_cancelled` in the cancel transaction and
  tags its `refund_requested` event `reason: host_cancelled`; `public.record_booking_refund` always
  queues `guest_booking_refunded`.
- `payment.refund_resends`: `public.claim_stale_refunds` (re-created, volatile) counts each re-send
  and returns `(booking_id, resends)`; the sweeper's event id is
  `booking-refund-<booking_id>-resend-<n>`.

Details in `supabase/app_docs/booking-conflict.md`. pgTAP:
`supabase/tests/booking_conflict_follow_ups.test.sql`.

### `public.record_booking_refund_disputed(booking_id)` and `public.outbox_refund_disputed_email(booking_id)` (issue #225)

The disputed refund record and its email context, both service role only. Details in the issue #225
list near the top of this doc. pgTAP: `supabase/tests/booking_refund_disputed.test.sql`.

## The hold transaction

`create_booking_hold` runs in one transaction, in this order:

1. The caller's guest row (`private.current_guest_id`, 42501 without one) and the unit's tenant
   (42501 for an unknown unit); P0001 `own_unit` for a member of that tenant; 22004 without
   `client_request_id`.
2. Idempotency: a booking of this `(guest_id, client_request_id)` is returned as is (`created`
   false), whatever unit or dates it names.
3. Otherwise lock the unit row (`select ... for update`), then the caller's guest row
   (`for no key update` since issue #217; issue #197, so two concurrent holds of one guest on different units cannot both pass the cap), then
   look for that booking again: under READ COMMITTED a double press that waited on the lock now
   sees the committed one.
4. Refusals: `private.booking_refusal` (P0001 with the code).
5. Expire stale holds of the unit (`status = 'hold'` and `hold_expires_at < now()`) to `expired`,
   one `expired` event `{reason: hold_expired}` each, so they stop blocking `booking_no_overlap`.
6. `blocked_date` overlap with `[check_in, check_out)`: P0001 `unavailable`.
7. Insert the booking with `status = 'hold'`, `hold_expires_at = now() + 36 minutes`, `nightly`,
   `total_cents` and `currency` copied from the `quote_stay_raw` quote, `platform_fee_cents` from
   `platform_fee_bps`, and `client_request_id`.
8. Write `hold_created` `{total_cents, currency}` and the `booking_checkout_snapshot` row (issue
   #197), and return the row (`created` true).

`booking_no_overlap` is the last guard: an overlapping live hold or confirmed booking makes the
insert fail with 23P01, which is never caught in the function.

## Lock order

Everywhere: the `ical_feed` row (iCal import only), then the `property_unit` row, then `booking`
and `blocked_date` rows.

- `sync_blocked_dates` takes the feed row, then the unit row, then writes `blocked_date` rows.
- `create_booking_hold` takes the unit row, then the caller's guest row (issue #197; `for no key
update` since issue #217), then booking rows, and never a feed row. No function locks a guest row
  and then a unit row, so no cycle. `ensure_conversation` takes a key share lock on the guest (the
  conversation foreign key check) before it waits on the unit; no key update does not conflict with
  key share, so the two cannot deadlock.
- `request_booking_calendar_refresh` locks feed rows only, never the unit row.

So no cycle exists and the two writers cannot deadlock; an import and a hold of one unit
serialise on the unit row, and a concurrent overlapping hold of another guest waits on the unit
lock and then fails with 23P01. Without the unit lock in `sync_blocked_dates`, an import that only
moves an existing blocked date (an update takes no foreign key lock on the unit) would not wait.

The payment path (issue #163) takes the `stripe_event` row (insert), then the `booking` row, then
the `payment` row. A concurrent redelivery of the same event waits on the `stripe_event` primary
key and then returns `duplicate`; two different events of one session serialise on the booking
row, and the second is `already_confirmed`. `create_booking_hold` locks the unit row and then booking rows
and never a payment row, and no function locks a payment row before a booking row, so no cycle
exists.

The transfer functions (issue #165) lock booking rows only: `claim_due_transfers` locks the due
rows (`for update of k skip locked`; payment and tenant rows are read, never locked), and
`record_transfer`, `release_transfer_claim`, `skip_transfer` and `note_transfer_error` lock one
booking row, then insert into `booking_event` or `outbox`. None locks a unit or payment row, so
they fit the order unit, then booking, then payment, and no cycle exists with the payment path.

Issue #200 adds no new cycle: `skip_transfer` and `note_transfer_error` still lock one `booking`
row, then insert into `booking_event`; `record_sweeper_failure` locks its `booking_sweeper_failure`
row (key-sharing the booking row through the foreign key), then inserts into `outbox`;
`receive_stripe_connect_event` and `fail_stripe_connect_event` lock one `stripe_event` row, and
`apply_stripe_account_state` locks it, then the tenant row, as before.

Issue #225 adds no new cycle: `record_booking_refund_disputed` locks one `payment` row, then
inserts into `booking_event` and `outbox`; it locks no unit or booking row.

The unit `for update` also briefly blocks inserts of rows that reference the unit by foreign key
(`blocked_date`, `booking`, and the like) until the transaction ends.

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
- `isBookingOverlap`: `23P01` with `"booking_no_overlap"` in the message, from
  `create_booking_hold`. The Pay flow shows `BOOKING_OVERLAP_TEXT`, "Someone has just reserved
  some of these nights. Please pick other dates." `supabase/tests/booking_hold.test.sql` pins the
  constraint name.
- `P0001` from `create_booking_hold` carries the refusal code as the message (`own_unit`,
  `bookings_disabled`, `bookings_off_for_unit`, `invalid_dates`, `check_out_not_after_check_in`, `in_the_past`,
  `too_far_ahead`, `invalid_guests`, `too_many_guests`, `too_far_ahead_for_booking`,
  `too_many_holds`, `calendar_not_confirmed`, `unavailable`); `holdErrorText` in `apps/web/src/lib/bookings.ts` maps
  it to a sentence. `booking_page` returns the same codes as `reason`.
- `record_booking_checkout` raises 23505 (`payment_booking_id_key`), 22023 and P0001
  `booking_not_on_hold`; the web shows "Payment could not start. Please try again." and keeps the
  hold.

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
- `supabase/tests/rls_enabled.test.sql`: `booking`, `booking_event` and `payment` exist and are
  covered by the RLS and tenant_id immutability checks (plan 29).
- `supabase/tests/booking_hold.test.sql` (issue #162): `create_booking_hold`'s refusal codes,
  idempotency by `client_request_id`, the price copied from `quote_stay_raw` across a season, the
  fee snapshot, stale hold expiry, `booking_no_overlap`; `booking_page`; `quote_stay` unchanged;
  `unit_bookable`; `request_booking_calendar_refresh`; `payment` (UNIQUEs, foreign key, immutable
  `tenant_id`, isolation); `record_booking_checkout`, `release_booking_hold`, `guest_booking`; the
  grants.
- `supabase/tests/booking_hold_concurrent.test.sql` (issue #162, `dblink`): two guests hold
  overlapping nights at once (the second waits on the unit lock, then gets 23P01); a stale hold
  expired by one session while another holds overlapping nights (no deadlock, one live booking per
  night, exactly one `expired` event); a hold and a `sync_blocked_dates` import of one unit
  serialise on the unit row in both orders; a hold never waits on a key share lock of its guest,
  the lock a first chat message's conversation insert takes, so it cannot deadlock with
  `ensure_conversation` (issue #217); two holds of one guest on different units serialize on the
  guest row lock (`for no key update`), so the second waits, then counts the first and is refused
  with `too_many_holds`, leaving exactly 2 live holds (issue #224).
- `supabase/tests/booking_payment.test.sql` (issue #163): `apply_booking_payment_event`'s
  outcomes (confirmed, duplicate, already confirmed, payment after expiry, unknown and mismatched
  bookings), the payment, event log and outbox rows each writes, `booking_guest_names`,
  `guest_trips` and `outbox_booking_email` isolation, and the grants.
- `supabase/tests/booking_payment.test.sql` also covers a hold past its expiry (confirms), the
  sweeper path through `private.confirm_booking_payment`, the outbox `dedupe_key` UNIQUE and 22004.
- `supabase/tests/booking_payment_concurrent.test.sql` (issue #163, `dblink`): two different event
  ids for one paid session at once. The second waits on the first one's booking row lock and is
  `already_confirmed`; one `paid` event, two outbox rows, the first payment intent kept.
- `supabase/tests/booking_transfer.test.sql` (issue #165): the transfer columns and constraints
  (UNIQUE `booking_stripe_transfer_id_key`), every allowed and refused transfer move,
  `claim_due_transfers` (who is due, the property's local today, the 1 hour re-claim,
  `only_tenant`, `batch_size`), `record_transfer`, `release_transfer_claim` (one
  `host_payout_blocked` email per tenant and UTC day), `skip_transfer`, `note_transfer_error`,
  `outbox_payout_blocked_email`, the grants and tenant isolation.
- `supabase/tests/booking_transfer_concurrent.test.sql` (issue #165, `dblink`): two claims at once
  never take the same booking; the second skips the rows the first holds and claims the rest.
- `supabase/tests/booking_switch_hold_cap.test.sql` (issue #197): the refusals while the switch is
  off (`create_booking_hold`, `booking_page`, `unit_bookable`), the cap of 2 live holds and expired
  holds not counting, `own_hold_id`, the snapshot surviving a unit rename, `unit_booking_horizon`
  access, and the privileges and RLS of `platform_setting` and `booking_checkout_snapshot`.
- `supabase/tests/property_unit_column_grants.test.sql` (issue #197): members update only the
  granted `property_unit` columns.
- `supabase/tests/booking_hold.test.sql` and `supabase/tests/booking_hold_concurrent.test.sql` turn
  the switch on first (issue #197).
- `supabase/tests/booking_transfer_follow_ups.test.sql` (issue #200): `transfer_failures` and the
  `failed` status, `note_transfer_error`'s outcomes (`noted`, `failed` with one `transfer_failed`
  event, `not_pending`), `skip_transfer` with `refunded_outside_app` and `disputed` (one
  `transfer_skipped` event, amount kept) and 23514 for any other reason on a positive amount, and
  `claim_due_transfers` never claiming a `failed` booking.
- `supabase/tests/stripe_connect_event_receive.test.sql` (issue #200):
  `receive_stripe_connect_event` (`received`, again `received` while unfinished, `duplicate` once
  finished), `fail_stripe_connect_event`, `apply_stripe_account_state` applying a received event,
  and the grants.
- `supabase/tests/booking_sweeper_stuck_alert.test.sql` (issue #200): `last_error_code`, one
  `host_payment_check_stuck` outbox row on the 5th failure and never a second,
  `outbox_payment_check_stuck_email` (`still_stuck`, no Stripe id) and the grants.
- `supabase/tests/unanswered_guest_messages.test.sql` (isolation fix, issue #200): turns chat off on
  every unit outside tenant A inside its transaction, so rows other suites left on other tenants
  never reach this cross-tenant function's output.
- `supabase/tests/booking_refund_disputed.test.sql` (issue #225): `record_booking_refund_disputed`
  logs one `payment_failed {reason: refund_failed, cause: disputed}` event and queues exactly one
  `host_refund_disputed` row (dedupe key `refund-disputed-<booking_id>`), a second call adding
  neither, keeps the payment `refund_pending`, stops `claim_stale_refunds` from re-sending the
  refund, returns false for a paid payment or an unknown booking and leaves them alone, 22004
  without `booking_id`; `outbox_refund_disputed_email` (owners, unit and stay; no row for an
  unknown booking); the grants.
