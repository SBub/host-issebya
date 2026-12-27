# Chore: Cut Inngest executions (slower schedules, one-execution empty runs, no schedules on Preview)

## Metadata

issue_number: `338`
adw_id: `3f5354ab`
issue_json: ``{"number":338,"title":"Cut Inngest executions: slower schedules, one-execution empty runs, no schedules on Preview","body":"## Why\n\nThe Inngest Free plan includes 50,000 executions a month. Every function run counts as one execution and every step inside it counts as one more. On Free there is no overage: when the limit is reached, all functions stop until the 1st of the month (emails, hold expiry, calendar sync, AI replies). Production used about 25,000 by Dec 26. Most of that comes from scheduled functions that run every minute or every 2 minutes and usually find nothing to do. The owner decided (2026-12-26) to stay on the Free plan and to cut the scheduled load now. Event-driven triggers come later in a separate issue.\n\n## Scope\n\n1. **Slower schedules** (agent app):\n\n   | Function | Now | New | Why it is safe |\n   |---|---|---|---|\n   | `outbox-worker` | every minute | `*/5 * * * *` | Emails can wait up to 5 minutes. |\n   | `booking-hold-sweeper` | every minute | `*/10 * * * *` | Availability already ignores expired holds (`hold_expires_at > now()`). The sweeper only cleans up and checks Stripe. Refunds waiting more than 10 minutes are re-sent within 20 minutes. |\n   | `guest-reply-sweeper` | every 2 minutes | `*/10 * * * *` | It repairs lost sends and looks back 1 hour. |\n   | `ical-scheduler` | every minute | `*/15 * * * *` | It matches the 15 minute lease on `next_sync_at`. |\n\n   Leave the others (`waiting-questions-reminder`, and the hourly and daily ones) unchanged.\n\n2. **An empty run costs one execution.** In every scheduled function, first do a cheap read-only check *outside* `step.run` (for example: is any outbox row due, is any hold expired, is any feed due). If nothing is due, return right away without calling any step. Keep the existing claim as a memoized step when there is work. The check runs again on step replays, which is fine because it only reads.\n\n3. **No schedules on Vercel Preview.** When `VERCEL_ENV` is `preview`, register each scheduled function with only an event trigger (`cron/<function-id>.run`) instead of the cron, so the staging Inngest branch environment uses executions only for real test traffic. A run can still be started by hand from the Inngest dashboard by sending that event. Production, and local development with the Inngest dev server, keep the cron schedules. Put the trigger choice in one small shared helper.\n\n4. **Docs:** `apps/guest-communication-agent/app_docs/` gets a short \"Inngest executions budget\" section: the table above, the empty-run rule, the Preview rule, and the estimate (about 860 executions a day for empty runs, about 26,000 a month, before real traffic). `docs/staging.md` says that schedules do not run on staging and how to start one by hand.\n\n## Out of scope\n\nEvent-driven triggers for the outbox and holds, moving sweeps into `pg_cron`, any change to the Inngest plan.\n\n## Acceptance\n\n- A unit test for the trigger helper: `preview` gives the event trigger, `production` and unset give the cron.\n- A unit test per changed function: when nothing is due, no step is called.\n- The existing tests for these functions still pass with the new schedules.\n- Typecheck, lint, knip and all tests pass.\n"}``

## Chore Description

The Inngest Free plan stops every function at 50,000 executions a month. A run is one execution and
each step in it is one more. Most of the current use is scheduled runs that find nothing to do. This
chore:

1. slows four schedules (`outbox-worker` 5 min, `booking-hold-sweeper` 10 min,
   `guest-reply-sweeper` 10 min, `ical-scheduler` 15 min);
2. makes an empty run of each of the **ten** scheduled functions cost one execution, with a
   read-only "is anything due" check outside `step.run`;
3. registers an event trigger `cron/<function-id>.run` instead of the cron when
   `VERCEL_ENV=preview`;
4. documents the budget, the empty-run rule and the Preview rule.

Research found two places where the issue text, followed literally, would break something. The plan
fixes both; neither is optional:

- **The check must not decide anything on a replay.** The issue says re-running it on a step replay
  is fine because it only reads. It is not: the claim changes the rows (`outbox` to `sending`,
  `next_sync_at` 15 minutes ahead, `transfer_status` to `pending`, `refund_resends + 1`). After the
  claim step the check answers "nothing due", so a replayed run (a step retry, or the end of the SDK's
  checkpointing window) would return early and drop the rows it had claimed. The check therefore
  only counts while the run has no memoized step. Inngest does not give the handler that fact, so a
  small function middleware adds `isReplay` to the context.
- **A 15 minute cron does not match a 15 minute lease.** The claim and every finished sync set
  `next_sync_at = now() + 15 minutes`, a few seconds after the tick. At the next tick the feed is not
  due yet by those seconds, so each feed would sync every **30** minutes. A booking is refused with
  `calendar_not_confirmed` when a feed's last success is 30 minutes old, so holds would start to
  fail. `claim_due_ical_feeds` gets a grace: a feed due within the next 5 minutes is claimed too.
  The longest gap between scheduled syncs is then under 25 minutes, and a feed synced by the
  scheduler is synced again at the next tick.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md` (migration rules), `.adw/project.md`, `apps/guest-communication-agent/AGENTS.md`
  (step and comment rules), `docs/conditional-docs.md` - conventions; the last one also gets entries.
- `docs/design/multi-tenant.md` - D3, D5, D6, D7 and D9 describe these jobs; states the old schedules.
- `apps/guest-communication-agent/src/lib/inngest.ts` - the client; unchanged, the new helper sits next to it.
- The ten scheduled functions, all under `apps/guest-communication-agent/src/`:
  - `outbox/outbox-worker.ts`, `outbox/waiting-questions-reminder.ts`, `outbox/kb-review-email.ts`
  - `bookings/hold-sweeper.ts`, `bookings/booking-transfers.ts`
  - `ical/ical-scheduler.ts`
  - `tenant-agent/sweeper.ts`, `tenant-agent/reservation-sweeper.ts`, `tenant-agent/kb-sweeper.ts`
  - `online-evals/sampler.ts`
- `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts` - reads the registered functions; pattern for the new test.
- `supabase/migrations/` (read only, latest definitions of the claims):
  `20261216070433_outbox_claim_test_scope.sql`, `20261217143203_busy_rows_single_source.sql`
  (`claim_due_ical_feeds`), `20261218064328_booking_money_fixes.sql` (`claim_expired_holds`,
  `claim_unsettled_bookings`), `20261218071851_booking_conflict_follow_ups.sql`
  (`claim_stale_refunds`), `20261218045805_booking_transfers.sql`,
  `20261216122917_sweeper_charges_ai_reply_only.sql`,
  `20261223095217_host_questions_waiting_reminder.sql`, `20261223141059_kb_document_confirmed_at.sql`.
- `supabase/tests/ical_sync_jobs.test.sql` - gets the grace assertions;
  `supabase/tests/00000-test-helpers.sql`, `outbox.test.sql`, `booking_sweeper_failure.test.sql`,
  `booking_conflict_follow_ups.test.sql`, `booking_transfer.test.sql`, `reservation_sweeper.test.sql`,
  `host_questions_waiting.test.sql`, `kb_review.test.sql` - fixtures to copy.
- `docs/staging.md` (read by `packages/dev-stack/src/staging-e2e.unit.test.ts`: keep every variable name in it).
- Docs that state an old schedule: `README.md`, `docs/manual-test.md`,
  `apps/guest-communication-agent/ENGINEERING.md`, and in `apps/guest-communication-agent/app_docs/`
  `ical-import-sync.md`, `outbox-email-notifications.md`, `booking-hold-expiry-refund.md`,
  `tenant-agent-guest-reply.md`; `apps/web/app_docs/guest-booking.md`;
  `supabase/app_docs/ical-import-schema.md`. Also the comment in `apps/web/src/lib/ical-events.ts`.

### New Files

- `apps/guest-communication-agent/src/lib/scheduled.ts` - trigger choice, replay flag, due check.
- `supabase/migrations/<timestamp>_scheduled_jobs_due.sql` - the read-only checks and the iCal grace.
- `supabase/tests/scheduled_jobs_due.test.sql` - pgTAP for the checks.
- `apps/guest-communication-agent/tests/lib/scheduled.unit.test.ts` - the helper.
- `apps/guest-communication-agent/tests/app/scheduled-functions.unit.test.ts` - all ten functions.
- `apps/guest-communication-agent/app_docs/inngest-executions-budget.md` - the budget doc.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Migration: read-only checks and the iCal grace

- Create it with `yarn supabase migration new scheduled_jobs_due`. Never edit an old migration.
- Every new public function: no arguments, `returns boolean`, `language sql`, `stable`,
  `security invoker`, `set search_path = ''`, a comment, `revoke all ... from public, anon, authenticated`,
  `grant execute ... to service_role`. Body: `select exists (...)`, without `for update`. Copy the
  `where` of the claim exactly, so that the check is true whenever the claim would touch a row:
  - `public.outbox_due()`: pending with `send_after <= now()`, or sending with `locked_until < now()`
    (exhausted rows included: the claim has to mark them failed).
  - `public.booking_sweep_due()`: `exists` of `claim_expired_holds` **or** of
    `claim_unsettled_bookings` (both with the `booking_sweeper_failure.retry_at` rule) **or** of
    `claim_stale_refunds` (10 minutes, a payment intent, no `refund_failed` event).
  - `public.transfers_due()`: the `due` part of `claim_due_transfers` without `only_tenant`.
  - `public.stale_reservations_due()`: `usage_event` reserved with `updated_at <= now() - interval '2 hours'`.
  - `public.ical_feeds_due()`: `next_sync_at <= now() + interval '5 minutes'`.
  - `public.waiting_question_reminders_due()` and `public.kb_review_emails_due()`: see the next point.
- The two "queue" jobs decide and insert in one function. An open question or an old entry stays for
  days, so the check must also know what is already queued. For each, move the decision into one
  private function that both sides use:
  - `private.waiting_question_reminders_to_queue(as_of timestamptz)` and
    `private.kb_review_emails_to_queue(as_of timestamptz)`, `returns table (tenant_id uuid, dedupe_key text)`,
    `stable`, same grants as the existing private functions: the current CTEs, minus the rows whose
    `dedupe_key` already exists in `public.outbox`.
  - `create or replace` `private.queue_waiting_question_reminders(timestamptz)` and
    `private.queue_kb_review_emails(timestamptz)` with the same signature, inserting from them. Keep
    `on conflict on constraint outbox_dedupe_key_key do nothing`, payloads and kinds unchanged.
  - The public check is `exists (select 1 from private.<...>_to_queue(now()))`.
- `create or replace function public.claim_due_ical_feeds(integer)` with the same signature and
  result: only the condition becomes `f.next_sync_at <= now() + interval '5 minutes'`. The lease stays
  15 minutes and the slot is still that of the old `next_sync_at`. Update its comment, and say in one
  SQL comment why the grace exists (cron and lease have the same period).
- Compatible with the production code: only added functions and replaced bodies. The old every-minute
  scheduler with the grace syncs a feed about every 10 minutes until the new build is live.
- No table, so no new RLS and no isolation test; no `squawk-ignore` is needed.

### 2. pgTAP

- `supabase/tests/scheduled_jobs_due.test.sql`, in `begin; ... rollback;` with
  `tests.seed_two_tenants()`. The checks are global and the local database can hold rows of earlier
  tests: first move every other row out of the way inside the transaction (as existing tests do), so
  "false" is meaningful. As `service_role`, for each check:
  - false when nothing is due; true for a due row; and false again after the matching claim or queue
    function ran (this last one is what makes the `isReplay` guard necessary);
  - `outbox_due`: also true for an expired `sending` lease, and false for a future `send_after`;
  - `booking_sweep_due`: true for each of its three causes alone, false when `retry_at` is in the
    future and for a refund that failed for good;
  - `transfers_due`: false for a stay that has not ended and for a claim younger than 1 hour;
  - the two queue checks: false once this step or this month is queued, while the question is still
    open or the entry still old.
- Grants: none of the seven is executable by `anon` or `authenticated` (pattern: the end of `ical_sync_jobs.test.sql`).
- `supabase/tests/ical_sync_jobs.test.sql`: a feed due in 4 minutes is claimed with the slot of its
  own `next_sync_at`; one due in 6 minutes is not. Raise `plan(...)`.
- `host_questions_waiting.test.sql` and `kb_review.test.sql` must pass unchanged: they prove the refactor.

### 3. The shared helper `src/lib/scheduled.ts`

- `scheduledTriggers(functionId, cron, vercelEnv = process.env.VERCEL_ENV)`: `"preview"` returns
  `[{ event: "cron/<functionId>.run" }]`, anything else `[{ cron }]`. Return type
  `[{ cron: string }] | [{ event: string }]` (checked against inngest 4.15.0: it typechecks in `createFunction`).
- `ReplayMiddleware extends Middleware.BaseMiddleware` (`Middleware` is exported by `inngest`), id
  `replay`. `transformFunctionInput(arg)` returns
  `{ ...arg, ctx: { ...arg.ctx, isReplay: Object.keys(arg.steps).length > 0 } }`. The SDK copies the
  added field into the handler's context, and `isReplay` is typed in the handler.
- `runWhenDue({ isReplay, isDue, idle, work })`: returns `idle` without calling `work` when
  `!isReplay` and `isDue()` is false; otherwise returns `work()`. On a replay it does not call `isDue`.
- `anyDue(rpc)`: calls the no-argument check through `createAdminClient()`, throws
  `[scheduled] <rpc> failed: <message>` on an error (the run is then retried), returns `data === true`.
- One LANDMINE comment at `runWhenDue`: the claim makes its own check false, so on a replay an early
  return would drop claimed rows. Other files do not repeat it.

### 4. The ten functions

- In each `createFunction`: `triggers: scheduledTriggers("<id>", "<cron>")`,
  `middleware: [ReplayMiddleware]`, and the handler body wrapped in `runWhenDue`. Keep `id`,
  `concurrency`, `retries`, `onFailure`, step ids and the exported `sweep*`/`run*`/`queue*` functions
  unchanged: the guard sits in the handler, so the existing tests stay as they are.

  | Function                     | Cron                     | Check                                                      | `idle` result                                            |
  | ---------------------------- | ------------------------ | ---------------------------------------------------------- | -------------------------------------------------------- |
  | `outbox-worker`              | `*/5 * * * *` (changed)  | `outbox_due`                                               | what `processOutboxBatch([], ...)` returns               |
  | `booking-hold-sweeper`       | `*/10 * * * *` (changed) | `booking_sweep_due`                                        | `{}`                                                     |
  | `guest-reply-sweeper`        | `*/10 * * * *` (changed) | `unanswered_guest_messages` with `max_rows: 1` (read only) | `{ resent: 0 }`                                          |
  | `ical-scheduler`             | `*/15 * * * *` (changed) | `ical_feeds_due`                                           | `{ sent: 0 }`                                            |
  | `waiting-questions-reminder` | `*/15 * * * *`           | `waiting_question_reminders_due`                           | `{ queued: 0 }`                                          |
  | `reservation-sweeper`        | `15 * * * *`             | `stale_reservations_due`                                   | `{ released: 0, charged: 0 }`                            |
  | `kb-embedding-sweeper`       | `0 * * * *`              | `stale_kb_documents` with `max_rows: 1` (read only)        | `{ resent: 0 }`                                          |
  | `booking-transfers`          | `17 * * * *`             | `transfers_due`                                            | `{}`                                                     |
  | `online-eval-sampler`        | `40 * * * *`             | `scoreStore.candidates({ ..., maxRows: 1 })` is not empty  | 0 candidates, 0 sent, no stopped tenant, cap not reached |
  | `kb-review-email`            | `0 8 * * *`              | `kb_review_emails_due`                                     | `{ queued: 0 }`                                          |

- `kb-embedding-sweeper`: the `sweep-hour` step moves inside `work`.
- `guest-reply-sweeper`, `kb-embedding-sweeper`: give the existing `find*` function an optional
  `maxRows` instead of writing a second query. The step keeps the default number of rows.
- Correct the file comments that name a schedule: `hold-sweeper.ts` ("Every minute", and "The next
  minute's run is the retry"), `sweeper.ts` ("Every 2 minutes"), `ical-scheduler.ts` ("Every minute"),
  and "within a minute" in `apps/web/src/lib/ical-events.ts` (now up to 15 minutes).

### 5. Unit tests

- `tests/lib/scheduled.unit.test.ts`: `preview` gives only the event trigger; `production`,
  `development` and unset give only the cron (use `vi.stubEnv` for the default argument);
  `ReplayMiddleware` gives `isReplay` false for no memoized step and true for one; `runWhenDue` in its
  three cases; `anyDue` true, false and an error.
- `tests/app/scheduled-functions.unit.test.ts`, one table of the ten functions, mocking
  `@/lib/supabase`. Call the handler as `fn["fn"]` (a private field, reachable with brackets) with fake
  step tools (`run`, `sendEvent`):
  - nothing due: no step tool is called, and the result is the `idle` value;
  - due: the first step runs;
  - `isReplay: true` while the check would say "nothing due": the steps still run;
  - the registered trigger is the cron of the table above.
  - Preview, with `vi.stubEnv("VERCEL_ENV", "preview")`, `vi.resetModules()` and a fresh import of the
    route (mock `inngest/next` as `inngest-route.unit.test.ts` does): no registered function has a
    cron trigger, and all ten have `cron/<id>.run`. This also catches a future scheduled function that
    skips the helper.

### 6. Docs

- New `apps/guest-communication-agent/app_docs/inngest-executions-budget.md`, title "Inngest executions budget", short:
  - the limit (50,000 a month, everything stops until the 1st) and what counts as an execution;
  - the issue's schedule table;
  - the empty-run rule: check outside a step, `runWhenDue`, why `isReplay` exists, and that a new
    scheduled function must use `scheduledTriggers`, `ReplayMiddleware` and `runWhenDue`, with a check
    that matches its claim;
  - the Preview rule;
  - the estimate for empty runs: 288 + 144 + 144 + 96 + 96 + 4 x 24 + 1 = 865 a day, about 26,000 a month, before real traffic;
  - the delays: an email up to 5 minutes later than its `send_after` (a guest answer 5 to 10 minutes
    after the host wrote), retries rounded up to the next run; a lost guest message re-sent after up to
    about 11 minutes; a refund within 20 minutes;
  - what one run takes at most: 20 emails, 50 bookings per claim, 500 feeds.
- `docs/staging.md`, step 4: replace "the agent's cron jobs run in them too, three of them every
  minute" with: schedules do not run on staging, only real test traffic uses executions. To start one
  by hand: Inngest dashboard, environment `develop`, Events, Send event, `{ "name": "cron/outbox-worker.run", "data": {} }`;
  list the ten names. Say that no email leaves staging until `cron/outbox-worker.run` is sent. In step 2,
  add that "Automatically expose System Environment Variables" also provides `VERCEL_ENV`, and that
  without it the schedules would run on staging.
- Correct the old schedules: `README.md` (lines 202, 204, 208), `docs/design/multi-tenant.md` (lines
  502, 621, 649, 657, 682, 683; feeds now start together at a tick and queue behind the concurrency
  limit), `ENGINEERING.md:83`, `ical-import-sync.md` ("How sync works" 1, with the grace),
  `outbox-email-notifications.md` (flow step 3, the local test, "Future"),
  `booking-hold-expiry-refund.md` (nights are bookable at expiry; the cleanup takes up to about 10
  minutes), `tenant-agent-guest-reply.md`, `apps/web/app_docs/guest-booking.md:400`,
  `supabase/app_docs/ical-import-schema.md` (`claim_due_ical_feeds` and `ical_feeds_due`).
- `docs/manual-test.md`: emails arrive within about 5 minutes, not 1 (lines 140, 239, 276); step 8 waits
  6 minutes. Lines 99 and 173 are direct events: unchanged.
- `docs/conditional-docs.md`, end of the `apps/guest-communication-agent` section: an entry for the new
  doc (when adding or changing a scheduled function or its schedule; when Inngest usage nears the plan
  limit; when a job does not run on a Vercel Preview).

### 7. Run the Validation Commands

- Run them all in order and fix every failure. Never weaken a test or a rule.

## Test Coverage

- Unit, `tests/lib/scheduled.unit.test.ts`: catches a cron registered on Preview, or no cron in
  production or locally.
- Unit, `tests/app/scheduled-functions.unit.test.ts`: catches an empty run that calls a step, a
  replay that drops claimed rows, a wrong schedule, and a scheduled function that skips the helper.
- pgTAP, `supabase/tests/scheduled_jobs_due.test.sql`: catches a check that drifts from its claim
  (work that is never picked up, or an empty run that is not cheap) and a check open to users.
- pgTAP, `supabase/tests/ical_sync_jobs.test.sql`: catches the 30 minute sync gap.
- No new E2E spec: no page or user flow changes. The existing suite runs because `supabase/` and
  `apps/web` change.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck` - the trigger and middleware types; unfiltered because agent, web and docs read by `dev-stack` change.
- `yarn turbo run lint` - lint rules.
- `yarn prettier --check .` - formatting, Markdown included.
- `yarn knip` - no unused export in the new helper.
- `yarn check:em-dash` - no em-dash in tracked files (`git add` the new files first).
- `yarn lint:migrations` - squawk on the new migration.
- `yarn turbo run test` - all unit tests, `dev-stack`'s check of `docs/staging.md` included.
- `yarn turbo run build` - all builds; the agent build evaluates the Inngest route.
- `yarn supabase start` - the local database (reused when it runs).
- `yarn supabase db reset` - applies the new migration from scratch, local only.
- `yarn supabase test db` - pgTAP, old and new.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --force` - the integration tests against the migrated database.
- `set -a; . ./.ports.env; set +a; E2E_BASE_URL="http://localhost:$PORT" yarn workspace web e2e` - last, never next to a build.

## Notes

- **Differences from the issue, for the reviewer:** (1) the check is ignored on a replay; (2) a
  migration was added, for the 5 minute iCal grace and because the "due" conditions (joins, `retry_at`,
  dedupe keys, the property's local date) belong next to their claims, not copied into TypeScript with
  the app server's clock.
- The middleware approach was tried against inngest 4.15.0 while planning: it typechecks and
  `isReplay` reaches the handler type. The `steps` passed to `transformFunctionInput` are the run's
  memoized steps.
- When a check fails (database down), the run fails and Inngest retries it, as a failed claim does today.
- Release order: the migration runs before the new build, so the checks exist when the code calls
  them. A rollback to the old build works on the new schema.
- The outbox takes at most 20 rows per run, now 240 an hour instead of 1,200. That is enough today. If a
  backlog shows up, raise `OUTBOX_BATCH_SIZE` (the database allows 100).
- Never start a dev server or the Inngest Dev Server to check this.
- Commits: `feat(db): ...` for `supabase/`, `chore(guest-communication-agent): ...` for the agent. No
  `Co-Authored-By` line (repository rule).
