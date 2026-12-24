# Bug: Echo proof ignores our own sync's export fetches; refund email subject after a host cancel

## Metadata

issue_number: `213`
adw_id: `b284eb16`
issue_json: `{"number":213,"title":"Echo proof ignores our own sync's export fetches; refund email subject after a host cancel"}`

## Bug Description

Two follow-ups from the review of PR #211 (issue #210).

1. Echo proof (main item). `GET /ical/<token>.ics` (`apps/web/src/app/ical/[token]/route.ts`)
   calls `public.ical_export(token)`. Every call with a known token stamps
   `property_unit.ical_export_last_fetched_at = now()`
   (`supabase/migrations/20261218071851_booking_conflict_follow_ups.sql:83-85`).
   `sync_blocked_dates` copies that stamp into `blocked_date.export_fetched_at`, and the echo rule
   `private.blocked_date_is_echo` (:139) treats an imported block with exactly a booking's dates as an
   echo of our own export whenever `export_fetched_at > booking.created_at`. It accepts any fetch.
   Since #210 a unit may import a sibling unit's export (a room and its whole house), so our own agent
   (`apps/guest-communication-agent/src/ical/fetch-feed.ts:161`, User-Agent
   `host-issebya-ical-sync`) fetches that export every 15 minutes. The stamp is always fresh, so the
   rule falls back to judging from dates alone.
   - Actual: a real double booking whose block has exactly our booking's dates is counted as an echo.
     No conflict is opened and the host gets no alert.
   - Expected: only a fetch by another platform (Airbnb, Booking.com, VRBO, ...) counts as evidence.
     A fetch by our own sync agent never stamps, so without a qualifying fetch the same dates open a
     conflict.

2. Refund email subject. After a host cancel the guest first gets "Your stay at Garden Apartment was
   cancelled". The refund email then arrives with the subject "Your booking for Garden Apartment could
   not be kept" (`apps/guest-communication-agent/src/outbox/emails.ts`, `guestBookingRefundedEmail`),
   which reads like a second failure.
   - Expected: when the refund `reason` is `host_cancelled`, the subject is
     `Your refund for Garden Apartment has been sent`. Every other reason keeps the current subject.

## Problem Statement

- `public.ical_export` cannot tell our own sync agent from an external platform, so every fetch with
  a valid token becomes echo evidence.
- `guestBookingRefundedEmail` uses one fixed subject for every refund reason.

## Solution Statement

1. Database (new migration only): replace `public.ical_export(text)` with
   `public.ical_export(token text, record_fetch boolean default true)`. The stamp `update` runs only
   when `record_fetch` is true. Everything else stays as it is (rows returned, `security definer`,
   `volatile`, grants to `anon` and `authenticated`). Existing one-argument calls (`pgTAP`,
   PostgREST `{ token }`) still resolve through the default and still stamp.
2. Web route: `apps/web/src/lib/ical-export.ts` gets `OWN_ICAL_SYNC_USER_AGENT =
"host-issebya-ical-sync"` and `isOwnIcalSync(userAgent: string | null): boolean` (exact match after
   trimming). `loadIcalExport(supabase, token, recordFetch)` always sends
   `{ token, record_fetch: recordFetch }`. The route reads `request.headers.get("user-agent")` and
   passes `!isOwnIcalSync(userAgent)`. The User-Agent is the only signal that is cheap and does not
   change behaviour for platforms. A spoofed User-Agent can only remove evidence, which errs towards
   more conflicts (the safe direction), and spoofing already requires the bearer token.
3. Email: in `guestBookingRefundedEmail` the subject becomes
   `Your refund for ${ctx.unitName} has been sent` when `ctx.reason === "host_cancelled"`, else the
   current `Your booking for ${ctx.unitName} could not be kept`.

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset`.
2. Unit A has a confirmed booking created 2 hours ago for 2030-06-07..09, and its export has never
   been fetched (`ical_export_last_fetched_at` is null).
3. Call `/ical/<unit A token>.ics` with `User-Agent: host-issebya-ical-sync` (what the agent does
   when a sibling unit imports unit A's export). In SQL: `select * from public.ical_export('<token>')`.
4. `ical_export_last_fetched_at` is now `now()`.
5. Sync a feed of unit A with a block `2030-06-07..2030-06-09` through `sync_blocked_dates`: the
   result has `echoes = 1, conflicts = 0`. That is the bug: no external platform ever read the export.
6. Email: `guestBookingRefundedEmail({ ..., unitName: "Garden Apartment", reason: "host_cancelled" })`
   returns the subject `Your booking for Garden Apartment could not be kept`.

## Root Cause Analysis

- `public.ical_export` stamps unconditionally because it has no input that says who is fetching. The
  route passes only the token, so the database cannot tell our agent's fetch from an external
  platform's. Before #210 only external platforms fetched an export. Since #210 our sync agent also
  fetches a sibling unit's export, so `blocked_date_is_echo`'s "fetched after the booking was
  created" condition is almost always true and stops being evidence.
- The fix belongs where the requester is known: the route sees the User-Agent and decides whether
  the fetch counts. The database only needs a flag to skip the stamp. The echo rule itself stays as
  it is: it is correct once the stamp only means "an external platform read the export".
- `guestBookingRefundedEmail` was written for refunds after a failed confirmation (#164, #205). The
  `host_cancelled` reason from #210 got its own first sentence but no subject of its own.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repository conventions, test commands and protected
  actions.
- `docs/design/multi-tenant.md` (D7): the iCal export/import, no-loop and echo design.
- `docs/conditional-docs.md`: index. Matching entries: `supabase/app_docs/booking-conflict.md`
  (changing the echo rule or `ical_export_last_fetched_at`), `apps/web/app_docs/unit-calendars.md`
  (changing `/ical/<token>.ics`, `src/lib/ical-export.ts`, `public.ical_export` or the stamp),
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` (outbox emails).
- `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`, `supabase` docs: workspace rules
  (read before implementing).
- `supabase/migrations/20261218071851_booking_conflict_follow_ups.sql`: current `public.ical_export`
  (stamp at :83-85), `private.blocked_date_is_echo` (:139), and how `sync_blocked_dates` copies the
  stamp (:350). Applied: never edit it.
- `supabase/tests/booking_conflict_follow_ups.test.sql`: echo rule fixture (unit A2
  `00000000-0000-0000-0002-0000000000a2`, booking e3 2030-06-07..09 created 2 h ago, feed f2
  `00000000-0000-0000-0009-0000000000f2`) and the stamp tests (lines ~180-240).
- `supabase/tests/ical_export.test.sql`: `has_function_privilege('anon', 'public.ical_export(text)',
...)` at line 120. Must change to the new signature `(text, boolean)`.
- `apps/web/src/app/ical/[token]/route.ts`: the route. Currently ignores the request.
- `apps/web/src/lib/ical-export.ts`: `loadIcalExport` (rpc call), `handleIcalExport`.
- `apps/web/src/app/ical/[token]/route.unit.test.ts`: route unit test. Its first case expects the
  payload `{ token: TOKEN }`, which becomes `{ token: TOKEN, record_fetch: true }`.
- `apps/guest-communication-agent/src/ical/fetch-feed.ts:161`: the agent's User-Agent (no change;
  the web constant must equal it).
- `apps/guest-communication-agent/src/outbox/emails.ts`: `guestBookingRefundedEmail` subject.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`: refund email tests (~line 340).
- Docs to update: `apps/web/app_docs/unit-calendars.md` (Fetch stamp bullet ~line 84),
  `supabase/app_docs/booking-conflict.md` (evidence paragraph ~line 124),
  `supabase/app_docs/booking-schema.md` (`public.ical_export` section ~line 376),
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` (~line 145).

### New Files

- `supabase/migrations/<timestamp>_ical_export_skip_own_sync.sql`, created with
  `yarn supabase migration new ical_export_skip_own_sync`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: `ical_export` gets `record_fetch`

- `yarn supabase migration new ical_export_skip_own_sync`.
- Header comment: issue #213. Our own sync agent (User-Agent `host-issebya-ical-sync`) fetches a
  sibling unit's export, so that fetch must not stamp `ical_export_last_fetched_at` (the echo rule's
  evidence). The route decides from the User-Agent and passes `record_fetch`.
- `drop function public.ical_export(text);` then
  `create function public.ical_export(token text, record_fetch boolean default true)` with the same
  `returns table (unit_name text, bookings jsonb)`, `language plpgsql volatile security definer
set search_path = ''`, `#variable_conflict use_column`, null-token early return and the same
  `return query`, copied verbatim from `20261218071851`. The only change: wrap the stamp in
  `if ical_export.record_fetch then update ... end if;`. A null `record_fetch` does not stamp.
- Comment on `public.ical_export(text, boolean)`: the existing comment, with the stamp sentence
  replaced by: "A known token stamps property_unit.ical_export_last_fetched_at (the echo rule's
  evidence) without moving updated_at, unless record_fetch is false (the route passes false for our
  own sync agent's fetches, issue #213)".
- `revoke all on function public.ical_export(text, boolean) from public, anon, authenticated;`
  `grant execute on function public.ical_export(text, boolean) to anon, authenticated;`
- Do not touch `private.blocked_date_is_echo` or `sync_blocked_dates`.

### 2. pgTAP: own-sync fetch does not stamp, and the rule then opens a conflict

- `supabase/tests/ical_export.test.sql` line 120: change the signature in `has_function_privilege`
  to `'public.ical_export(text, boolean)'`. Check the same file and others for any other
  `ical_export(text)` signature reference (`git grep -n "ical_export(text)" supabase/tests`).
- `supabase/tests/booking_conflict_follow_ups.test.sql`:
  - In the fixture, give unit A2 a known token: `update public.property_unit set ical_export_token =
'token-unit-a2' where id = '00000000-0000-0000-0002-0000000000a2';` (still as the test owner,
    before any `authenticate_as_*`).
  - In the stamp block (after the existing "another unit is not stamped" assertion, before the f2
    sync), as anon (`tests.authenticate_as_anon()`), assert that
    `(select unit_name from public.ical_export('token-unit-a2', false))` is `'Unit A2'` (the
    calendar is still served). Then `tests.clear_authentication()` and assert that unit A2's
    `ical_export_last_fetched_at` is still null ("our own sync's fetch is not stamped").
  - Keep the existing f2 assertion `'exact dates on a unit whose export was never fetched are a
conflict'` (1 conflict, 0 echoes) right after it. Reword it to "exact dates on a unit whose
    export was only fetched by our own sync are a conflict". This is the "rule with no qualifying
    fetch" test the issue asks for: it fails on the unfixed code (the stamp would make e3 an echo).
  - Add one assertion that the stored block has a null stamp:
    `select is((select export_fetched_at from public.blocked_date where ical_uid = 'real-e3'), null,
'a block seen after only our own sync''s fetch has no export evidence')`.
  - Raise `select plan(45)` by the number of assertions added (3 → `plan(48)`).
  - Update the file's header comment: mention that `ical_export(token, false)` (our own sync) does
    not stamp.

### 3. Web: route passes `record_fetch` from the User-Agent

- `apps/web/src/lib/ical-export.ts`:
  - Add `export const OWN_ICAL_SYNC_USER_AGENT = "host-issebya-ical-sync";` with a LANDMINE comment:
    it must equal the `User-Agent` in `apps/guest-communication-agent/src/ical/fetch-feed.ts`, or
    our own sync's fetches become echo evidence again (issue #213).
  - Add `export function isOwnIcalSync(userAgent: string | null): boolean` returning
    `userAgent?.trim() === OWN_ICAL_SYNC_USER_AGENT`.
  - `loadIcalExport(supabase, token, recordFetch: boolean)` calls
    `supabase.rpc("ical_export", { token, record_fetch: recordFetch })`. Update its comment.
  - Do not export anything knip will flag as unused. If `OWN_ICAL_SYNC_USER_AGENT` is only used
    inside the module and in tests, keep it unexported, or use it from the test.
- `apps/web/src/app/ical/[token]/route.ts`: rename `_request` to `request`. Compute
  `const recordFetch = !isOwnIcalSync(request.headers.get("user-agent"));` and pass it to
  `loadIcalExport(await createClient(), value, recordFetch)`. Update the comment: our own sync
  agent's fetches are not stamped (issue #213).
- `apps/web/src/app/ical/[token]/route.unit.test.ts`:
  - Let `get(token, userAgent?)` set the `user-agent` header when given.
  - Update the 404 case's expected payload to `{ token: TOKEN, record_fetch: true }`.
  - New case "does not stamp the fetch of our own sync agent": with User-Agent
    `host-issebya-ical-sync`, a found row, expect status 200 and the call payload
    `{ token: TOKEN, record_fetch: false }`.
  - New case "stamps the fetch of any other client": with User-Agent `Airbnb/1.0` (and one with no
    header), expect `record_fetch: true`.

### 4. Email: refund subject after a host cancel

- `apps/guest-communication-agent/src/outbox/emails.ts`, `guestBookingRefundedEmail`:
  `subject: ctx.reason === "host_cancelled" ? \`Your refund for ${ctx.unitName} has been sent\` :
  \`Your booking for ${ctx.unitName} could not be kept\``. Body, link and button unchanged.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`: add a case "uses a refund
  subject after a host cancel": `guestBookingRefundedEmail({ ...refundCtx, unitName: "Garden
Apartment", reason: "host_cancelled" }, "https://app.test").subject` is
  `"Your refund for Garden Apartment has been sent"`. Extend the `it.each` reason table, or add a
  small case, to assert that `nights_taken` and `null` keep `"Your booking for ... could not be
kept"`.

### 5. Documentation

- `apps/web/app_docs/unit-calendars.md`, Fetch stamp bullet: the route passes `record_fetch: false`
  when the User-Agent is `host-issebya-ical-sync` (our own sync agent fetching a sibling unit's
  export), so only external platforms' fetches stamp (issue #213). Mention the LANDMINE pairing with
  `fetch-feed.ts`.
- `supabase/app_docs/booking-conflict.md`, evidence paragraph: the stamp counts only fetches by
  other platforms; our own sync's fetches (`record_fetch = false`) never stamp (issue #213).
- `supabase/app_docs/booking-schema.md`, `public.ical_export` section: new signature
  `public.ical_export(token text, record_fetch boolean default true)` and what `record_fetch` does.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`, `guest_booking_refunded`:
  subject `Your refund for <unit> has been sent` when the reason is `host_cancelled` (issue #213),
  else `Your booking for <unit> could not be kept`.
- `docs/conditional-docs.md`: no new doc, so no new entry. Optionally add "or the own-sync
  User-Agent check" to the apps/web `ical_export_last_fetched_at` condition.

### 6. Browser coverage

- None. The route returns an `.ics` body to calendar clients (no page), and the email change is in
  `guest-communication-agent`, a webhook service with no browser surface. The profile has no E2E,
  and unit, pgTAP and email unit tests cover the whole change.

### 7. Validate

- Run every command in `Validation Commands`. Check for em-dashes with `yarn check:em-dash`.

## Test Coverage

- pgTAP (`supabase/tests/booking_conflict_follow_ups.test.sql`): `ical_export('token-unit-a2',
false)` leaves `ical_export_last_fetched_at` null, and a block with exactly e3's dates then opens a
  conflict (1 conflict, 0 echoes, null `export_fetched_at`). Catches our own sync's fetch becoming
  echo evidence. Fails without the migration (the function has no second argument, and on the old
  behaviour the stamp would be set).
- Vitest unit (`apps/web/src/app/ical/[token]/route.unit.test.ts`): User-Agent
  `host-issebya-ical-sync` sends `record_fetch: false`, any other client `record_fetch: true`.
  Catches the route stamping for our own agent. Fails on the unfixed route (payload `{ token }`).
- Vitest unit (`apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`): the `host_cancelled`
  refund subject is `Your refund for Garden Apartment has been sent`, other reasons keep the old
  subject. Fails on the unfixed code.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent`: types of the changed route, lib and email.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`: lint.
- `yarn prettier --check .`: format.
- `yarn knip`: no unused export (`OWN_ICAL_SYNC_USER_AGENT`, `isOwnIcalSync`).
- `yarn check:em-dash`: no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent`: route and email unit tests (run before the fix to see the new cases fail, after to see them pass).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent`: build.
- `yarn supabase start`: local stack (idempotent).
- `yarn supabase db reset`: applies the new migration on the local database.
- `yarn supabase test db`: pgTAP, including the new own-sync assertions and the updated privilege signature.

## Notes

- No new dependency.
- New migration only. `20261218071851_booking_conflict_follow_ups.sql` stays untouched. Because a
  parameter is added, the function must be dropped and recreated (`create or replace` cannot change
  the argument list); grants and comment are re-applied in the new migration.
- `record_fetch` is exposed to `anon`, so anyone holding the token can choose not to stamp. That only
  removes echo evidence and leads to more conflicts (the safe side), and the token is already a
  bearer secret. Anyone with the token could already stamp before this change.
- Exact match on the User-Agent (after trim), not a prefix, so a platform whose User-Agent merely
  contains our string still counts as an external fetch.
- The agent sets the same User-Agent on every redirect hop (`fetch-feed.ts`), so a redirected fetch
  of our own export is also recognised.
- Rows already stored with a stamp that came from our own sync keep their `export_fetched_at` (it
  never changes after the first insert). The fix applies to blocks first seen after deploy; no
  backfill is planned (the issue does not ask for one).
- Commits: `fix(db): ...` for the migration and pgTAP, `fix(web): ...` for the route,
  `fix(guest-communication-agent): ...` for the email, or one unscoped `fix:` for the
  multi-workspace change.
