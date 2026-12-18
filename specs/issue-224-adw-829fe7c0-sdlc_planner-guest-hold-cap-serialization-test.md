# Chore: concurrent test that the per-guest hold cap serializes on the guest row

## Metadata

issue_number: `224`
adw_id: `829fe7c0`
issue_json: `{"number":224,"title":"tech debt: No concurrent test proves that the per-guest hold cap still serializes now that create_booking_hold ","body":"Raised by the ADW review of PR #223 (run 2159bb3e). Add a case 5 to supabase/tests/booking_hold_concurrent.test.sql: two holds of one guest on different units wait on each other through the guest row lock, so the second counts the first against the cap of 2 live holds. Confirm the case fails if the guest lock in create_booking_hold is changed to for key share on a local DB, then run yarn supabase db reset. Original issue: #217."}`

## Chore Description

Issue #217 (migration `supabase/migrations/20261218105855_booking_switch_follow_ups.sql`) changed the
guest row lock in `public.create_booking_hold` from `for update` to `for no key update`, so a hold
never conflicts with the key share lock a first chat message's conversation insert takes. That guest
lock is the only thing keeping the per-guest cap (`private.booking_refusal`: `too_many_holds` once
the guest has 2 live holds, across all units) race-free: two concurrent holds of one guest on
**different** units take different unit row locks, so only the guest lock makes the second wait and
then count the first. `NO KEY UPDATE` conflicts with itself, so the code is correct today, but no
test would catch a later change to a weaker lock (`for share`, `for key share`) or its removal.

`supabase/tests/booking_hold_concurrent.test.sql` covers unit-row races (cases 1 to 3) and the key
share case (case 4); no dblink test checks `too_many_holds`. This chore adds a case 5 that proves two
holds of one guest on different units serialize on the guest row and that the second is refused
with `too_many_holds` once the first commits.

Design choices (they differ from the issue's sketch on purpose; reasons given):

- **A second unit.** In `create_booking_hold` the unit row is locked (`for update`) _before_ the
  guest row. Two holds on the same unit would wait on the unit lock, so the test would pass even
  with no guest lock at all. Case 5 therefore needs a second unit of the same tenant. It gets no
  iCal feed, so `private.unit_calendar_fresh_for_booking` is true for it (true for a unit without
  feeds) and `calendar_not_confirmed` never fires.
- **Use the cap, do not expire first.** After case 4, guest 2 has exactly one live hold (case 4's
  `[day 70, day 72)` on unit A, expiring 36 minutes later). Keep it. The holder then creates a
  second live hold of guest 2 on unit A inside an open transaction (2 live, uncommitted); the racer's
  hold of guest 2 on unit B must wait on the guest row and, once the holder commits, see 2 live
  holds and be refused with `P0001 too_many_holds`. This proves both the wait and that the second
  hold counts the first, which is the point of the lock. With a `for key share` guest lock the
  racer would not wait (`pg_temp.wait_for_lock` raises after about 10 s and the file fails) and it
  would be `created` (3 live holds).
- Nothing else in the racer's path conflicts with the holder: different unit row, no stale holds or
  blocked dates on unit B, `booking_no_overlap` is per unit, the `(guest_id, client_request_id)`
  uniqueness uses fresh uuids, and the foreign key checks take key share locks, which do not
  conflict with `no key update`. The mutation check in step 5 confirms this empirically.

Database-only, test-only change in `supabase/`; no migration, no app code.

## Relevant Files

Use these files to resolve the chore:

- `supabase/tests/booking_hold_concurrent.test.sql` - the file to extend: fixture (committed through
  the `setup` dblink connection), the `holder`/`racer`/`importer` connections, `pg_temp.wait_for_lock`,
  the racer's `pg_temp.try_hold`, the `outcome` temp table, `select plan(14)`, cleanup at the end.
- `supabase/migrations/20261218105855_booking_switch_follow_ups.sql` - the current
  `create_booking_hold`: lock order unit row (`for update`), then guest row (`for no key update`),
  then booking rows; the line `perform 1 from public.guest g where g.id = v_guest for no key update;`
  is the lock the new case guards. Read only; never edit (applied migration).
- `supabase/migrations/20261218083608_booking_switch_hold_cap.sql` - `private.booking_refusal`: the
  check order (`bookings_disabled`, `bookings_off_for_unit`, quote error, `too_far_ahead_for_booking`
  (check-out after today + 90), `too_many_holds` (>= 2 live holds of the guest), `calendar_not_confirmed`).
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property_unit` columns and its
  cascade from `tenant` (via `property`), so the new unit is removed by the existing tenant delete.
- `supabase/app_docs/booking-schema.md` - its test list describes `booking_hold_concurrent.test.sql`
  (around line 917); it must mention the new case. Indexed in `docs/conditional-docs.md` under
  "When changing ... the per-guest hold cap" and "When changing the lock order".
- `docs/conditional-docs.md` - documentation index (no new entry needed: no new doc).
- `.adw/project.md` - Tests (database commands), Protected (local Supabase only, never edit an applied
  migration, no em-dash).

### New Files

None.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add a second unit to the fixture

- In `supabase/tests/booking_hold_concurrent.test.sql`, in the `setup` fixture insert into
  `public.property_unit`, add a second row to the same `values` list:
  `('00000000-0000-0000-0002-0000000001c8', '00000000-0000-0000-0000-0000000000c8',
'00000000-0000-0000-0001-0000000000c8', 'room', 'Hold race unit 2', 2, 10000, 'EUR')`.
- Give it no `ical_feed` and no `blocked_date` (a unit without feeds counts as fresh).
- Update the fixture comment above it ("A ready tenant, one unit ...") to say a second unit without
  feeds is there for case 5. The existing tenant delete at the start and end already removes it
  (property and units cascade from the tenant).

### 2. Let `pg_temp.try_hold` take a unit

- Change the racer's helper to
  `pg_temp.try_hold(p_user uuid, p_from integer, p_to integer, p_unit uuid default '00000000-0000-0000-0002-0000000000c8')`
  and pass `p_unit` to `public.create_booking_hold` instead of the hard-coded unit id. Every existing
  call (cases 1, 2, 3b, 4) keeps working unchanged through the default.
- Update the comment above it accordingly (the unit defaults to the first unit).

### 3. Add case 5 before the cleanup

- Update the header comment list at the top of the file with:
  `-- 5. Two holds of one guest on different units serialize on the guest row lock (for no key
update), so the second counts the first against the cap of 2 live holds: it waits, then is
refused with too_many_holds. Without that lock the cap could be overrun (issue #224).`
- After case 4's assertion and before `select extensions.dblink_disconnect('importer');`, add:
  - A comment: guest 2 still has case 4's live hold (1 live); the holder's hold of guest 2 on unit 1
    is the second; the racer's hold of guest 2 on unit 2 takes a different unit lock, so only the
    guest lock makes it wait.
  - Holder, as guest 2, keeps a second live hold open:
    ```sql
    select extensions.dblink_exec('holder', 'begin');
    select extensions.dblink_exec('holder',
      $q$do $d$ begin perform tests.authenticate_as('00000000-0000-0000-0000-0000000c8002'); end $d$ $q$);
    select extensions.dblink_exec(
      'holder',
      $q$do $d$ begin perform 1 from public.create_booking_hold('00000000-0000-0000-0002-0000000000c8',
        (now() at time zone 'Europe/Lisbon')::date + 74, (now() at time zone 'Europe/Lisbon')::date + 76,
        2, gen_random_uuid()); end $d$ $q$
    );
    ```
  - Racer, as guest 2, on unit 2, asynchronously, then wait for it to block:
    ```sql
    select extensions.dblink_send_query('racer',
      $$select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 76, 78,
        '00000000-0000-0000-0002-0000000001c8')$$);
    select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
    select extensions.dblink_exec('holder', 'commit');
    insert into outcome
      select 'case5', result from extensions.dblink_get_result('racer') as t (result text);
    select * from extensions.dblink_get_result('racer') as t (result text);
    ```
    (Check-out day 78 stays inside the 90-day horizon.)
  - Three assertions:
    - `select ok(true, 'case 5: two holds of one guest on different units serialize on the guest row');`
    - `select is((select result from outcome where step = 'case5'), 'P0001 too_many_holds',
'case 5: once the first commits, the second hold counts it and is refused with too_many_holds');`
    - `is(` a `setup` dblink count of `public.booking` where `guest_id = '00000000-0000-0000-0003-0000000c8002'`
      and `status = 'hold'` and `hold_expires_at > now()`, `2`,
      `'case 5: the guest has exactly 2 live holds (the cap is not overrun)')`.
- Raise `select plan(14);` to `select plan(17);`.
- Keep the cleanup exactly as is (it already sets `bookings_enabled` back to false and deletes the
  tenant and users). No em-dash anywhere.

### 4. Update the feature doc

- In `supabase/app_docs/booking-schema.md`, extend the `booking_hold_concurrent.test.sql` bullet
  (around line 917) so it also lists: a hold never waits on a key share lock of its guest (issue #217)
  if missing, and two holds of one guest on different units serialize on the guest row, the second
  refused with `too_many_holds` (issue #224). Keep the wrap width of the surrounding text.

### 5. Prove the case fails with a weaker guest lock (local DB only), then restore

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` - all pass with the new case.
- Weaken the lock on the local database only (no file change; `psql` is not installed on the host,
  so run it inside this project's own local DB container):
  ```sh
  docker exec -i supabase_db_host-issebya psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
  do $m$
  declare d text;
  begin
    d := pg_get_functiondef('public.create_booking_hold(uuid,date,date,integer,uuid)'::regprocedure);
    if position('v_guest for no key update;' in d) = 0 then
      raise exception 'guest lock line not found';
    end if;
    execute replace(d, 'v_guest for no key update;', 'v_guest for key share;');
  end
  $m$;
  SQL
  ```
- `yarn supabase test db` must now FAIL in `booking_hold_concurrent.test.sql` (expected: case 5's
  `wait_for_lock` raises `backend ... never waited on a lock`, or the result is `created` instead of
  `P0001 too_many_holds`). Record the failure output in the implementation report.
- Restore: `yarn supabase db reset` (rebuilds from `supabase/migrations/`), then `yarn supabase test db`
  passes again. Never commit or keep the weakened function.

### 6. Run the validation commands

- Run every command in `Validation Commands`; all must pass.

## Test Coverage

- `supabase/tests/booking_hold_concurrent.test.sql` case 5 (pgTAP with dblink, the
  `supabase/tests/*.test.sql` layer): proves two concurrent holds of one guest on different units
  wait on the guest row lock in `create_booking_hold` and the second is refused with
  `too_many_holds`, leaving exactly 2 live holds. Nothing catches today a change of that lock to
  `for share`, `for key share` or its removal, which would let the per-guest cap be overrun; step 5
  shows the case fails under `for key share`.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck` - repo-wide typecheck (a `supabase/`-only change has no workspace filter).
- `yarn turbo run lint` - repo-wide lint, as lefthook runs on commit.
- `yarn prettier --check .` - formatting of the edited `.md` and spec files.
- `yarn knip` - dead-code check, unchanged by this chore but part of the commit hook.
- `yarn check:em-dash` - no em-dash in tracked files (spec, test and doc included).
- `yarn turbo run test` - unit and integration tests, unaffected but run on push.
- `yarn turbo run build` - unfiltered build, as the profile prescribes for a `supabase/`-only change.
- `yarn supabase start` - local Docker Supabase (idempotent).
- `yarn supabase db reset` - local only: rebuilds the database from `supabase/migrations/` and
  `supabase/seed.sql` (also undoes the step 5 mutation).
- `yarn supabase test db` - pgTAP, every file in `supabase/tests/`; `booking_hold_concurrent.test.sql`
  must report 17 passing tests.

## Notes

- Never edit an applied migration; the step 5 mutation lives only in the local database and is undone
  by `yarn supabase db reset`. Never use `--linked` or `--db-url`.
- The container name `supabase_db_host-issebya` is the default `dblink_host` this test file already
  uses; it belongs to this project's local stack only (ports 5453x).
- If case 5 ever hangs or flakes because a background job touches guest 2's holds, check that nothing
  other than the holder holds the guest row; the case's 10 s `wait_for_lock` timeout turns a broken
  setup into a failure, not a hang.
- Commit scope: `db` (for example `test(db): prove the per-guest hold cap serializes on the guest row`).
