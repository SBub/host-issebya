# Inngest executions budget

**Specifications:**

- specs/issue-338-adw-3f5354ab-sdlc_planner-cut-inngest-executions-budget.md

## Overview

The Inngest Free plan includes 50,000 executions a month. Every function run is one execution, and
every step in it is one more. There is no overage: at the limit all functions stop until the 1st of
the next month (emails, hold expiry, calendar sync, AI replies). The scheduled functions therefore
run as rarely as each job allows, spend one execution when nothing is due, and have no schedule on
Vercel Preview.

## How it works

- `src/lib/scheduled.ts`: what every scheduled function shares (trigger choice, replay flag, due
  check).
- The nine scheduled functions in `src/outbox/`, `src/bookings/`, `src/ical/` and
  `src/tenant-agent/`: each uses those helpers. The hourly `online-eval-sampler` was removed on
  2026-12-30 (online evals moved to PostHog).
- `supabase/migrations/20261226154905_scheduled_jobs_due.sql`: the read-only `<name>_due` checks
  (service role only) and the 5 minute grace of `claim_due_ical_feeds`.

### Schedules

| Function               | Before          | Now            | Why it is safe                                                                                                                   |
| ---------------------- | --------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `outbox-worker`        | every minute    | `*/5 * * * *`  | Emails can wait up to 5 minutes.                                                                                                 |
| `booking-hold-sweeper` | every minute    | `*/10 * * * *` | Availability already ignores expired holds. The sweeper only cleans up and checks Stripe.                                        |
| `guest-reply-sweeper`  | every 2 minutes | `*/10 * * * *` | It repairs lost sends and looks back 1 hour.                                                                                     |
| `ical-scheduler`       | every minute    | `*/15 * * * *` | It matches the 15 minute lease on `next_sync_at`, with the 5 minute grace of `claim_due_ical_feeds` (see `ical-import-sync.md`). |

Unchanged: `waiting-questions-reminder` (every 15 minutes), `reservation-sweeper`,
`kb-embedding-sweeper`, `booking-transfers` (hourly) and `kb-review-email` (daily).

### An empty run costs one execution

Each scheduled function first asks, outside `step.run`, whether anything is due, and returns without
a step when nothing is. A new scheduled function must use all three helpers of
`src/lib/scheduled.ts`:

- `scheduledTriggers(id, cron)` for its trigger.
- `ReplayMiddleware`, which adds `isReplay` to the handler's context: true once the run has a
  memoized step.
- `runWhenDue({ isReplay, isDue, idle, work })`. `isDue` is a read-only check, often
  `anyDue("<name>_due")`.

The check must match its claim: true whenever the claim would touch a row. So the database checks
live in SQL. Change a claim's condition and its check in the same migration;
`supabase/tests/scheduled_jobs_due.test.sql` covers the pairs.

`isReplay` exists because the claim changes the rows, so after it the check says "nothing due".
Without the flag, a replayed run would stop early and drop the rows it has claimed.

### No schedules on Vercel Preview

When `VERCEL_ENV` is `preview`, `scheduledTriggers` registers the event `cron/<function-id>.run`
instead of the cron, so staging spends executions only on real test traffic. Production and local
development keep the cron.

## How to Use

- To run a job on staging, send its event from the Inngest dashboard: `docs/staging.md`, step 4.
- No outbox email leaves staging until `cron/outbox-worker.run` is sent.

## Configuration

`VERCEL_ENV` is set by Vercel when "Automatically expose System Environment Variables" is on. Without
it, the schedules run on a Preview too.

## Testing

- `tests/lib/scheduled.unit.test.ts`: the helpers.
- `tests/app/scheduled-functions.unit.test.ts`: all ten functions (empty run, due run, replay, cron,
  Preview triggers).
- `supabase/tests/scheduled_jobs_due.test.sql` and `supabase/tests/ical_sync_jobs.test.sql`: the
  checks and the iCal grace.

## Notes

### Estimate

Empty runs a day: 288 (outbox) + 144 (holds) + 144 (guest replies) + 96 (iCal) + 96 (reminders) +
96 (the four hourly jobs) + 1 (daily) = 865, about 26,000 a month, before real traffic.

### Delays and limits

- An email leaves up to 5 minutes after its `send_after`; a guest hears about a host's answer 5 to
  10 minutes after the host wrote. A retry waits for the next run after its backoff.
- A guest message whose event was lost is sent again after up to about 11 minutes.
- A refund whose event was lost is sent again within about 20 minutes.
- One run takes at most 20 emails (240 an hour), 50 bookings per claim and 500 feeds. If emails back
  up, raise `OUTBOX_BATCH_SIZE`; the database allows 100.
