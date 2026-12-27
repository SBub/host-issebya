# Outbox and email notifications for questions, answers, booking confirmations and payouts

**ADW ID:** 6c73e8bf
**Date:** 2026-12-15
**Specifications:**

- `specs/issue-52-adw-6c73e8bf-sdlc_planner-outbox-question-answer-emails.md`
- `specs/patch/patch-adw-6c73e8bf-complete-step-15-docs.md`
- `specs/issue-62-adw-bd75e05f-sdlc_planner-harden-outbox-follow-ups.md`
- `specs/issue-68-adw-2b18ee8d-sdlc_planner-outbox-tests-isolate-from-worker.md`
- `specs/issue-59-adw-aec11964-sdlc_planner-cost-tracking-plan-limits.md`
- `specs/patch/patch-adw-aec11964-complete-step-18-docs.md`
- `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md`
- `specs/issue-163-adw-0cc7c2cc-sdlc_planner-confirm-booking-payment-webhook.md`
- `specs/issue-165-adw-c209992a-sdlc_planner-host-transfers-after-checkout.md`
- `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`
- `specs/issue-225-adw-111dcee8-sdlc_planner-refund-charge-state-reconcile-mismatch.md`
- `specs/patch/patch-adw-111dcee8-refund-disputed-docs.md`
- `specs/issue-264-adw-d7600ada-sdlc_planner-host-question-digest-reminders.md`
- `specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md`
- `specs/issue-279-adw-d745eeb0-sdlc_planner-kb-review-confirmations.md`
- `specs/patch/patch-adw-d745eeb0-complete-step-7-docs.md`
- `specs/issue-299-adw-c839e752-sdlc_planner-host-write-to-guest.md`
- `specs/issue-314-adw-8b085ce2-sdlc_planner-host-email-guest-message-preview.md`

## Overview

D6 and D9, M2.2. The two emails of the unanswered question loop: the host learns a guest asked
something the agent could not answer, and the guest learns the host answered. Neither is ever lost
nor sent twice. Each email is an `outbox` row written by a trigger in the same transaction as its
cause (no dual write), and sent by the `outbox-worker` Inngest cron. See
`tenant-agent-escalate-to-host.md` for how a question is escalated and
`supabase/app_docs/unanswered-question-inbox.md` for the question table and the host inbox.
Since issue #264 the hosts also get a digest reminder while questions stay open; its row is queued
by a scheduled job instead of a trigger (see `host_questions_waiting` under Kinds).
Since issue #279 a scheduled job also queues a monthly knowledge base review email
(`host_kb_review`).
Since issue #163 (M4.4) the same outbox also carries the two booking confirmation emails, written by
`private.confirm_booking_payment` in the payment transaction (see
`supabase/app_docs/booking-schema.md`).
Migrations: `supabase/migrations/20261215164115_outbox_notifications.sql` and
`supabase/migrations/20261215201023_outbox_claim_lease_limit.sql` (issue #62, the claim's lease
limit) and `supabase/migrations/20261216070433_outbox_claim_test_scope.sql` (issue #68, the claim's
test scope).

## Flow

1. Cause: a question is inserted into `unanswered_question`, or a host message into `message`.
2. An AFTER INSERT trigger (security definer, empty `search_path`,
   `on conflict on constraint outbox_dedupe_key_key do nothing`) writes one `public.outbox` row.
3. `outbox-worker` (`src/outbox/outbox-worker.ts`, cron `*/5 * * * *`, batch 20) stops
   when `outbox_due` says no row is due (see `inngest-executions-budget.md`), else runs
   `step.run("claim")`, which calls `claim_outbox`.
4. One `step.run("send-<id>")` per claimed row runs `processOutboxRow`
   (`src/outbox/process-outbox.ts`).
5. The row's context reader RPC returns what the email needs.
6. The provider `send` gets `idempotencyKey = outbox.id`.
7. The outcome update marks the row `sent`, `skipped`, `pending` (retry) or `failed`.

## Kinds

| kind                      | cause                                                                           | dedupe key                                               | payload                                     | `send_after`    |
| ------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------- | --------------- |
| `host_new_question`       | `unanswered_question` insert                                                    | `uq-notify-<question id>`                                | `{unanswered_question_id, conversation_id}` | now             |
| `guest_host_answer`       | `message` insert with `role = 'host'`                                           | `guest-notify-<message id>`                              | `{message_id, conversation_id}`             | now + 5 minutes |
| `host_quota_warning`      | `reserve_reply` crossing 80 percent of included                                 | `quota-80-<tenant>-<period>`                             | `{tenant_id, period_start}`                 | now             |
| `host_ical_feed_failing`  | `record_ical_fetch_failure` or `sync_blocked_dates`                             | `ical-failing-<feed_id>-<UTC date>`                      | `{ical_feed_id}`                            | now             |
| `guest_booking_confirmed` | `private.confirm_booking_payment` (booking confirmed)                           | `booking-confirmed-<booking_id>`                         | `{booking_id}`                              | now             |
| `host_new_booking`        | `private.confirm_booking_payment` (booking confirmed)                           | `booking-host-new-<booking_id>`                          | `{booking_id}`                              | now             |
| `host_payout_blocked`     | `public.release_transfer_claim` (host's Stripe account not ready)               | `payout-blocked-<tenant_id>-<UTC date>`                  | `{tenant_id}`                               | now             |
| `host_booking_conflict`   | `private.record_booking_conflicts` (iCal block over a confirmed booking)        | `booking-conflict-<booking_conflict_id>`                 | `{booking_id, booking_conflict_id}`         | now             |
| `host_booking_conflict`   | trigger `booking_event_conflict_alert` (payment conflict event with a `reason`) | `booking-conflict-event-<booking_event_id>`              | `{booking_id, booking_event_id}`            | now             |
| `guest_booking_cancelled` | `public.record_booking_refund` (refund recorded, booking cancelled by the host) | `booking-cancelled-<booking_id>`                         | `{booking_id}`                              | now             |
| `guest_booking_refunded`  | `public.record_booking_refund` (refund recorded, any other refund)              | `booking-refunded-<booking_id>`                          | `{booking_id}`                              | now             |
| `host_refund_disputed`    | `public.record_booking_refund_disputed` (refund job found a disputed charge)    | `refund-disputed-<booking_id>`                           | `{tenant_id, booking_id}`                   | now             |
| `host_questions_waiting`  | `private.queue_waiting_question_reminders` (job `waiting-questions-reminder`)   | `host-waiting-<tenant_id>-<anchor epoch seconds>-<step>` | `{tenant_id}`                               | now             |
| `host_kb_review`          | `private.queue_kb_review_emails` (job `kb-review-email`)                        | `kb-review-<tenant_id>-<YYYY-MM>`                        | `{tenant_id}`                               | now             |

The payload holds ids only, never message text. Assistant messages write no row.
A guest message writes none itself, but one sent on Free that opens an Inbox item causes one through
the `unanswered_question` insert (issue #267).

`host_new_question` covers two kinds of item. Its context reader `outbox_host_question_email` returns
`direct`, and `hostNewQuestionEmail` (`src/outbox/emails.ts`) picks the text. Subject and link are the
same for both:

- An agent question: "A guest asked a question about <unit> that the assistant could not answer." and
  a "Question:" line with the agent's summary.
- A direct item (a guest message sent on Free, issue #267): "A guest sent you a message about
  <unit>." and a line `Message: "<preview>"` with the guest's latest message (issue #314, see
  "Recipients and links"). No "Question:" line. Without a unit it reads "A guest sent you a message."
  Without a guest message, or with one of spaces only, there is no "Message:" line.

For a direct item the reader returns the latest guest message of the conversation as `question`,
uncut, or null when there is none (migration
`supabase/migrations/20261225102233_host_email_message_preview.sql`). A later message that attaches to an open item writes no row, so
the hosts get one email per item.

`host_quota_warning` is queued by `reserve_reply`, not a trigger (see
`supabase/app_docs/plan-limits-cost-tracking.md`). Its context reader is
`outbox_host_quota_email(tenant_id, period_start)` (service role). It returns `recipients`,
`tenant_name`, `used`, `included` and `overage_percent` (the month's value frozen on
`tenant_quota`), read into the context as `overagePercent` (`src/outbox/outbox-db.ts`). The email
tells the owners and staff `used of included`, states "A <overagePercent> percent overage keeps
conversations going" (the sentence is omitted when it is 0) and links `<WEB_APP_URL>/dashboard`,
with no guest data. A payload without `tenant_id` or `period_start` fails; a missing quota row is
skipped as `quota_gone`.

`host_ical_feed_failing` is queued by `record_ical_fetch_failure` after 24 hours without success,
and by `sync_blocked_dates` or `record_ical_fetch_failure` once the feed has been degraded for 24
hours (see `supabase/app_docs/ical-import-schema.md`). Its context reader is
`outbox_ical_feed_failing_email(ical_feed_id)` (service role), which since issue #155 also returns
`degraded_since`, read into the context as `degradedSince`. `hostIcalFeedFailingEmail`
(`src/outbox/emails.ts`, optional third parameter `now`, default `new Date()`) picks the wording:

- Degraded (`degradedSince` is set and either at least 24 hours before `now` or
  `consecutiveFailures` is 0): subject
  `Some events in a calendar for <unit> could not be read for 24 hours`, intro
  `Some events in the <label> calendar<host> linked to <unit> could not be read since <since> UTC. Guests are told the host will confirm dates until this is fixed.`
  with `<since>` taken from `degradedSince`.
- Otherwise (failing): subject `A calendar for <unit> has not synced for 24 hours`, intro
  `The <label> calendar<host> linked to <unit> has not synced since <since> UTC. Its blocked dates stay as they were at the last successful sync.`
  with `<since>` taken from `failingSince`.

A degraded feed whose latest fetch failed minutes after a success still gets the degraded wording
once it has been degraded for 24 hours, since "has not synced for 24 hours" would be false. The
`<label>` of source `other` (and of an unknown source) is `external`, so the text reads "the
external calendar".

Both add the last error, the advice to check or re-link the calendar and a link to the unit.

The booking kinds (issue #163) share one context reader, `outbox_booking_email(booking_id)`
(service role, security definer for `auth.users`), read by `bookingEmailContext`
(`src/outbox/outbox-db.ts`). It returns the booking status, the guest's email and name, every
tenant member's email, the tenant, unit and property address, the dates, check-in and check-out
times, guests, total, currency and the trip path; never a Stripe id. Totals are formatted from
integer cents (`formatPrice`), dates as the property's calendar dates (`src/outbox/emails.ts`):

- `guest_booking_confirmed` (`guestBookingConfirmedEmail`): to the guest's login email, subject
  `Your stay at <unit> is confirmed`, with check-in and check-out (and times when set), guests,
  total paid, the address when known, and a link to `<WEB_APP_URL>/trips/<booking_id>`.
- `host_new_booking` (`hostNewBookingEmail`): to every member of the tenant, subject
  `New booking: <unit>, <start> to <end>`, with the guest's name ("A guest" without one), dates,
  guests and total, and a link to `<WEB_APP_URL>/dashboard/bookings`.

A payload without `booking_id` fails.

`host_payout_blocked` (issue #165) is queued by `release_transfer_claim` when the hourly
`booking-transfers` job finds a booking due for payout but the tenant's Stripe account cannot take
transfers; the dedupe key makes it at most one email per tenant and UTC day. Its context reader is
`outbox_payout_blocked_email(tenant_id)` (service role, security definer for `auth.users`), read by
`payoutBlockedEmailContext` (`src/outbox/outbox-db.ts`). It returns the owners' emails, the tenant
name, `account_ready` (read as `accountReady`) and `waiting_count` (read as `waitingCount`: the
confirmed bookings waiting with `transfer_status = 'none'` and a `transfer_last_error`); never a
Stripe id. `hostPayoutBlockedEmail` (`src/outbox/emails.ts`) sends to the owners, subject
`Finish your Stripe setup to receive payouts`, says how many payouts are waiting (or "payouts"
when the count is 0), asks to finish Stripe setup, and links `<WEB_APP_URL>/dashboard/payouts`.
A payload without `tenant_id` fails. See `supabase/app_docs/booking-schema.md`.

The conflict and cancellation kinds (issue #166, see `supabase/app_docs/booking-conflict.md`):

- `host_booking_conflict` (`planHostBookingConflict`, `hostBookingConflictEmail`): one email per
  iCal conflict (payload `booking_conflict_id`) or per payment conflict event (payload
  `booking_event_id`, an integer). Its context reader is
  `outbox_booking_conflict_email(booking_id, booking_conflict_id, booking_event_id)` (service
  role), read by `bookingConflictEmailContext` (`src/outbox/outbox-db.ts`) together with
  `outbox_booking_email` for recipients, guest, unit and dates. To every member of the tenant
  (`hostRecipients`). An iCal conflict or a late hold over a block has the subject
  `Possible double booking at <unit>` and names the platform (`Airbnb`, `Booking.com`, `VRBO`,
  `Another calendar`) and the block's dates; the other payment conflicts (`payment_mismatch`,
  `booking_cancelled`, `check_in_passed`, `bookings_off`, `nights_taken`, `blocked_date_overlap`
  without `late_hold`) have the subject
  `A payment for <unit> is being refunded`. The link is
  `<WEB_APP_URL>/dashboard/bookings/<booking_id>` ("Open the booking"). Never a feed URL, a UID or
  a Stripe id. A payload without `booking_id`, or without both `booking_conflict_id` and
  `booking_event_id`, fails; a gone booking is skipped as `booking_gone`, a resolved conflict (or a
  late hold whose booking was cancelled since) as `conflict_resolved`, no member email as
  `no_recipients`.
- `guest_booking_refunded` (`guestBookingRefundedEmail`, issues #164, #205): to the guest's login
  email, subject `Your refund for <unit> has been sent` when the reason is `host_cancelled`,
  otherwise `Your booking for <unit> could not be kept` (issue #213). Its context reader
  `outbox_booking_refund_email` (read by `bookingRefundContext`) returns the amount and currency
  Stripe refunded (the latest `refunded` event, else the payment) and the `reason` of the refund.
  The first sentence follows the reason: `nights_taken` and `blocked_date_overlap` "the nights were
  taken while your payment was being confirmed", `payment_mismatch` "We could not confirm your
  payment for <unit>, <dates>.", `booking_cancelled` "Your booking for <unit>, <dates> was
  cancelled.", `check_in_passed` "... arrived after the check-in day.", `bookings_off` "Your host
  can no longer take bookings for ...", anything else "We could not keep your booking for <unit>,
  <dates>." Then the refunded amount (5 to 10 days to show) and a link to the unit page ("Pick
  other dates"). Sent only once the payment is `refunded`.
- `guest_booking_cancelled` (`guestBookingCancelledEmail`): queued instead of
  `guest_booking_refunded` when `record_booking_refund` records the refund of a booking the host
  cancelled (`cancel_booking_by_host`). It shares `planRefundEmail` and its context reader
  (`bookingRefundContext`) with `guest_booking_refunded`: to the guest's login email, subject
  `Your stay at <unit> was cancelled`, says the host had to cancel and the payment was refunded in
  full (5 to 10 days to show), and links the unit page ("Pick other dates"). Sent only once the
  payment is `refunded`: otherwise skipped as `not_refunded`; `booking_gone` and `no_recipients`
  as for the refund email.

The disputed refund kind (issue #225, see `booking-hold-expiry-refund.md`):

- `host_refund_disputed` (`planHostRefundDisputed` in `src/outbox/process-outbox.ts`,
  `hostRefundDisputedEmail` in `src/outbox/emails.ts`): queued once per booking by
  `record_booking_refund_disputed` when the refund job finds the charge disputed in Stripe. Its
  context reader is `outbox_refund_disputed_email(booking_id)` (service role), read by
  `refundDisputedEmailContext` (`src/outbox/outbox-db.ts`). To the tenant's owners, subject
  `A booking's payment is disputed`, body "<unit>, <start> to <end>: This booking's payment is
  disputed in Stripe. Handle it in the Stripe dashboard." and a link to
  `<WEB_APP_URL>/dashboard/bookings/<booking_id>` ("Open the booking"). Never a Stripe id. A
  payload without `booking_id` fails; an unknown booking is skipped as `booking_gone`, no owner
  email as `no_recipients`.

The waiting questions digest (issue #264, migration
`supabase/migrations/20261223095217_host_questions_waiting_reminder.sql`):

- `host_questions_waiting`: one email per tenant that lists the guests still waiting, never one per
  question. The Inngest cron `waiting-questions-reminder`
  (`src/outbox/waiting-questions-reminder.ts`, every 15 minutes) calls
  `public.queue_waiting_question_reminders()`, a wrapper around
  `private.queue_waiting_question_reminders(as_of)`, which holds the whole rule. `as_of` is for
  tests; the wrapper does not take it.
- Anchor: the `created_at` of the tenant's oldest open question, or the tenant's last
  `answered_at` when that is newer. `answered_at` is set on dismiss too, so an answer and a
  dismissal both restart the schedule at step 1 for the questions still open.
- Steps after the anchor: 1 from 2 hours, 2 from 12 hours, then one more each day (3 to 8 at 36,
  60, 84, 108, 132 and 156 hours). Nothing later than 7 days.
- Only the current step is queued, never the missed ones, so a job that was down (or a first deploy
  with old questions) sends one digest, not a burst. The key is deterministic: a rerun or a second
  copy of the job writes nothing.
- The digest is built from the questions open at send time. Its context reader is
  `outbox_questions_waiting_email(tenant_id)` (service role), read by `questionsWaitingEmailContext`
  (`src/outbox/outbox-db.ts`): every member's email, `guest_count` (distinct guests) and the open
  questions, oldest first. Each question has `conversation_id` and `guest_message` (issue #314): the
  latest guest message of a direct item's conversation, uncut, null for an agent question or when
  there is none. `question` stays the stored text. `hostQuestionsWaitingEmail` (`src/outbox/emails.ts`) has the subject
  `A guest is waiting for your answer` or `<n> guests are waiting for your answer` (guests, not
  questions), at most 10 lines `<unit>, waiting 5 hours: <question>` ("Deleted unit" when the unit
  is gone) and the link `<WEB_APP_URL>/dashboard/inbox`. A direct item shows its quoted preview
  instead of the question, or the stored fixed text when there is nothing to preview. In HTML each
  whole line links to its conversation, `<WEB_APP_URL>/dashboard/inbox/<conversation id>`.
- A payload without `tenant_id` fails; the skips are `tenant_gone`, `no_open_questions` and
  `no_recipients`, in that order.
- Known limits: a question ignored for more than 7 days also silences the reminders of newer
  questions until the host answers or dismisses something (each new question still sends its own
  `host_new_question`). A job that comes back just before a step boundary can send two digests close
  together.

The monthly knowledge base review (issue #279, migration
`supabase/migrations/20261223141059_kb_document_confirmed_at.sql`; the rule and the dashboard are in
`apps/web/app_docs/host-content-edits.md`):

- `host_kb_review`: one email per tenant with at least one entry due for review (not confirmed for
  6 months) and per UTC month, however often the job runs. The Inngest cron `kb-review-email`
  (`src/outbox/kb-review-email.ts`, daily at 08:00 UTC) calls `public.queue_kb_review_emails()`, a
  wrapper around `private.queue_kb_review_emails(as_of)`. `as_of` is for tests; the wrapper does
  not take it.
- An entry that becomes due after this month's email goes in next month's; the dashboard badge
  shows it at once.
- The email is built from the entries due at send time. Its context reader is
  `outbox_kb_review_email(tenant_id)` (service role), read by `kbReviewEmailContext`
  (`src/outbox/outbox-db.ts`): every member's email, `due_count` and the 10 entries confirmed
  longest ago, oldest first. `hostKbReviewEmail` (`src/outbox/emails.ts`) has the subject
  `1 knowledge base entry to review` or `<n> knowledge base entries to review` (every due entry,
  not only those listed), lines `<title>, <property>` and the link `<WEB_APP_URL>/dashboard/kb`.
  Never the body: it can hold door codes.
- A payload without `tenant_id` fails; the skips are `tenant_gone`, `nothing_to_review` and
  `no_recipients`, in that order. A skipped row still uses the month's key, so that tenant gets no
  other email that month.

## Table and statuses

`public.outbox` columns: `id`, `tenant_id`, `kind`, `payload`, `dedupe_key` (UNIQUE), `status`,
`attempts`, `last_error`, `send_after`, `locked_until`, `sent_at`, `provider_message_id`,
`created_at`.

- Statuses: `pending`, `sending`, `sent`, `failed`, `skipped`.
- CHECK: `status = 'sent'` if and only if `sent_at` is set.
- Index `(status, send_after)` for the claim.
- `tenant_id` is immutable (trigger `outbox_tenant_id_immutable`).

## Claim

`claim_outbox(batch_size default 20, only_tenant default null, as_of default null)`, `batch_size` clamped to 1 to 100, uses
`FOR UPDATE SKIP LOCKED`. It claims due `pending` rows and `sending` rows whose `locked_until` has
passed, and sets `status = 'sending'`, `locked_until = now() + 5 minutes` and `attempts + 1`.

- Two concurrent claims never get the same row.
- A run that dies leaves its rows `sending` until the lease expires; then they are claimed again.
- A `sending` row whose lease expired with `attempts >= 5` (mirrors `MAX_ATTEMPTS`) is set
  `failed` with `last_error = 'lease expired too often'` and `locked_until = null` (attempts
  unchanged) and is not returned, so a row that crashes the worker every time stops after 5 claims.
- `only_tenant` and `as_of` are for tests only: the claim takes only that tenant's rows, judged
  (due, lease expired, new lease) at `as_of` instead of `now()`. `as_of` without `only_tenant`
  raises 22023. The worker passes neither
  (`supabase/migrations/20261216070433_outbox_claim_test_scope.sql`).

## Retries and failure

`src/outbox/backoff.ts`: after a context or provider error, attempts 1 to 4 go back to `pending`
with `send_after` 1, 5, 15 and 60 minutes later and `last_error` (truncated to 1000 characters);
attempt 5 (`MAX_ATTEMPTS`) marks the row `failed`.

- A payload without its id, or an unknown kind, is `failed` at once.
- A row whose lease expired too often is `failed` by the claim itself (`lease expired too often`).
- Errors of the outcome updates themselves are thrown, so the Inngest step retries.

## Skipped reasons

`last_error` holds the reason of a `skipped` row:

- `question_gone`: the question no longer exists.
- `question_closed`: the question is no longer `open`.
- `no_recipients`: no member email, or the guest has no login email.
- `message_gone`: the host message no longer exists.
- `read`: the guest read the answer (`message.read_at` is set).
- `quota_gone`: the tenant or its quota month no longer exists (`host_quota_warning`).
- `feed_gone`: the calendar feed no longer exists (`host_ical_feed_failing`).
- `recovered`: the feed has `consecutive_failures = 0` and `degraded_since` null
  (`host_ical_feed_failing`); a degraded feed with no failures still gets the email (issue #155).
- `booking_gone`: the booking no longer exists (`guest_booking_confirmed`, `host_new_booking`).
- `booking_not_confirmed`: the booking's status is no longer `confirmed` (both booking kinds).
- `no_recipients` also covers a booking whose tenant has no member email (`host_new_booking`) or
  whose guest has no login email (`guest_booking_confirmed`), a tenant without an owner email
  (`host_payout_blocked`), and a tenant without a member email (`host_kb_review`).
- `tenant_gone`: the tenant no longer exists (`host_payout_blocked`, `host_questions_waiting`,
  `host_kb_review`).
- `no_open_questions`: every question was answered or dismissed before the digest went out
  (`host_questions_waiting`).
- `nothing_to_review`: every due entry was confirmed, edited or deleted before the email went out
  (`host_kb_review`).
- `conflict_resolved`: the conflict was resolved before the email went out, or a late hold's
  booking was cancelled since (`host_booking_conflict`).
- `not_refunded`: the payment is not `refunded` yet (`guest_booking_refunded`,
  `guest_booking_cancelled`).
- `account_ready`: the tenant's Stripe account can take transfers by the time the row is sent
  (`host_payout_blocked`); the next hourly run pays the bookings out.
- `booking_gone` and `no_recipients` also apply to `host_refund_disputed`: an unknown booking, or a
  tenant without an owner email.

## Attempts guard

Every outcome update (`markSent`, `markSkipped`, `markRetry`, `markFailed` in
`src/outbox/outbox-db.ts`) matches `id`, `status = 'sending'` and the claimed `attempts`. A worker
whose lease expired and whose row was claimed again therefore changes nothing; such an update
matches no row and logs `[outbox] <what> updated no row, lease lost: outbox <id>`.

## Service role scope (D4)

The worker uses the service role (`createAdminClient`).

- `outbox` has RLS on and no policies; all privileges are revoked from `anon` and
  `authenticated`; it is not in `supabase_realtime`.
- `claim_outbox`, `outbox_host_question_email(question_id)`,
  `outbox_guest_answer_email(message_id)` and `outbox_booking_email(booking_id)` are executable by
  `service_role` only.
- The readers are security definer because they read `auth.users`, and return only what the
  email needs.

## Recipients and links

- Host email: to every member of the tenant (owner and staff, distinct emails). Subject
  `New guest question for <tenant>`, the agent's question summary or the preview of a direct message, link
  `<WEB_APP_URL>/dashboard/inbox`.
- Guest email: to the guest's login email. Subject `<host> sent you a message`, link
  `/stay/<unit id>`, or `/chats/<conversation id>` when the unit is gone. The same email goes out for an
  answer and for a message the host wrote without a question (`send_host_message`, issue #299), one per
  message.
- Plain text plus simple escaped HTML (`src/outbox/emails.ts`).
- Preview rule (issue #314, `messagePreview` in `src/outbox/emails.ts`): the two host question emails
  show the guest's latest message of a direct item, because the host needs to see what is asked. It
  is allowed because it is short and goes only to the tenant's own members. One line of plain text in
  quotes, whitespace collapsed, at most 140 characters, cut at a word boundary with "..." when
  longer. Never log it, and never put it in the payload or in `last_error`.
- The guest email never holds the message or answer text.

## Environment and providers

`src/outbox/providers.ts`. Env is read per call, so the build passes without it. Documented in
`.env.example`.

- `EMAIL_PROVIDER`: `smtp` (default) or `resend`.
- `smtp`: nodemailer to `SMTP_HOST` (only `127.0.0.1` or `localhost`, default `127.0.0.1`) and
  `SMTP_PORT` (default 54535, the local Mailpit). Sets `Message-ID <outbox id@outbox.local>` and
  the `X-Outbox-Id` header. `EMAIL_FROM` and `WEB_APP_URL` (default `http://localhost:3011`) are
  optional.
- `resend`: `fetch` to the Resend API with header `Idempotency-Key: <outbox id>`. Requires
  `RESEND_API_KEY` (a server secret in Inngest and Vercel, never committed), `EMAIL_FROM` on a
  verified Resend domain, and `WEB_APP_URL`.
- Production (`NODE_ENV=production`, Vercel previews included) refuses to start (`register()` in
  `src/instrumentation.ts` calls `assertEmailEnv`) unless `EMAIL_PROVIDER=resend` with
  `RESEND_API_KEY`, `EMAIL_FROM` and `WEB_APP_URL`; the per-call readers refuse `smtp` there too.
  Those vars must therefore be set in the Vercel Preview environment as well as Production.
  SMTP is the default only outside production.

## Read receipts

`public.mark_messages_read(conversation_id)` returns the number of messages marked. It is security
invoker and raises 42501 without a logged-in user; it sets `read_at = now()` on the unread
non-guest messages of the conversation.

- `authenticated` has column `update (read_at)` on `message` only.
- Policy `message_update_guest_read` matches only non-guest messages of the caller's own
  conversations, so a member's or agent's call updates 0 rows.
- Trigger `message_read_at_guard` lets `authenticated` set `read_at` once, from null, always to
  `now()`.
- The web app calls it from the guest chat on load, on becoming visible, and on new host or
  assistant messages while visible (see `apps/web/app_docs/guest-messages.md`).

The guest email is skipped when `read_at` is set by the time the row is due.

## Remaining gap

Two paths can send an email twice:

1. A crash after the provider accepted the email but before the row is marked `sent` resends it on
   the next claim.
2. A slow send that outlives its 5 minute lease is reclaimed and sent again by the next run; the
   late worker's update then matches no row and logs the lost lease.

Resend's `Idempotency-Key` (the outbox id) covers both within its 24 hour key window; with SMTP
(local only) a rare duplicate is accepted.

`host_questions_waiting`, `host_kb_review` and `host_new_question` are the exceptions: the text of the
first changes with time, the entry list of the second can change between two attempts, and a newer
guest message changes the preview of the third (direct items only), so a resend of an accepted
email can carry a different body under the same key. Resend answers that with 409
`invalid_idempotent_request` ("this idempotency key has already been used on a request that had a
different payload", https://resend.com/docs/dashboard/emails/idempotency-keys) and does not process
the request. The host gets no second email, but the row can end `failed` although the first one went
out.

## Manual test (local)

Setup:

- Restart the stack once so `smtp_port` takes effect: `yarn supabase stop && yarn supabase start`.
- Set the env vars in `apps/guest-communication-agent/.env.development`, or rely on the smtp
  defaults.
- Start the agent dev stack yourself, never from an ADW run.

Then:

1. Escalate a question (ask the demo unit's chat something not in the KB); within 5 minutes the host
   email appears in Mailpit at http://127.0.0.1:54534 with a link to `/dashboard/inbox`.
2. Answer it from the inbox and do not open the chat; after 5 to 10 minutes the guest email arrives
   with the chat link.
3. Answer another and open the chat within 5 minutes; no guest email, and the row is `skipped`
   (`select status, last_error from outbox where dedupe_key = 'guest-notify-<message id>'` in
   Studio at http://127.0.0.1:54533).
4. Stop the agent dev stack (the worker). Escalation itself runs on Inngest, so create the
   question with SQL in Studio: insert a guest `message` into the demo conversation, then an
   `unanswered_question` row for it (`tenant_id`, `conversation_id`, `message_id`, `question`,
   `status 'open'`; see `supabase/app_docs/unanswered-question-inbox.md`). The trigger writes the
   `uq-notify-<id>` row. Start the stack again; the email arrives once.

## Tests

- pgTAP: `supabase/tests/outbox.test.sql`, `supabase/tests/mark_messages_read.test.sql`, and the
  updates to `rls_enabled.test.sql` and `message.test.sql`.
- pgTAP: `supabase/tests/outbox_claim_lease_limit.test.sql` (the lease limit) and
  `supabase/tests/outbox_claim_concurrent.test.sql` (a real overlap through `dblink`: one session
  holds an open claim while another claims; the two sets are disjoint; runs in CI's `db` job).
- pgTAP: `supabase/tests/outbox_claim_test_scope.test.sql` (`only_tenant` and `as_of`: other
  tenants excluded, rows due only in the future invisible to the worker's call, lease from `as_of`,
  `as_of` without a tenant refused, grants).
- `outbox.integration.test.ts` and `outbox_claim_concurrent.test.sql` claim only their own
  tenant's rows, due in 2999, at an `as_of` in 2999, so a running local worker cannot interfere.
- Worker (`tests/outbox/`): `backoff.unit.test.ts`, `emails.unit.test.ts`,
  `process-outbox.unit.test.ts`, `providers.unit.test.ts` (including the production guard),
  `outbox-db.unit.test.ts` (the lost lease warning), and `outbox.integration.test.ts` (local stack
  only, never sends email; owns its tenant and rows, claims only its own and deletes them).
- Web: `src/lib/read-receipts.unit.test.ts` and `src/app/stay/[unitId]/actions.unit.test.ts`.
- `host_payout_blocked` (issue #165): `tests/outbox/emails.unit.test.ts` (subject, count wording,
  link), `tests/outbox/process-outbox.unit.test.ts` (send, `tenant_gone`, `account_ready`,
  `no_recipients`, missing `tenant_id`) and `tests/outbox/outbox-db.unit.test.ts` (the context
  reader); pgTAP `supabase/tests/booking_transfer.test.sql` (the dedupe and
  `outbox_payout_blocked_email`).
- `host_booking_conflict` and `guest_booking_cancelled` (issue #166):
  `tests/outbox/emails.unit.test.ts` (the conflict email to every member, the other-calendar
  label, never a Stripe id, a feed URL or a UID; the cancellation email),
  `tests/outbox/process-outbox.unit.test.ts` (the cancellation email once refunded, the iCal
  conflict email, a payment conflict read by its event id, `conflict_resolved`, a payload without a
  conflict or event id) and `tests/outbox/outbox-db.unit.test.ts` (the conflict context reader,
  a gone booking, a database error); pgTAP
  `supabase/tests/booking_conflict.test.sql` (the rows, dedupe keys and
  `outbox_booking_conflict_email`).
- `host_refund_disputed` (issue #225): `tests/outbox/emails.unit.test.ts` (subject, the unit and
  stay, the booking link, never a Stripe id) and `tests/outbox/process-outbox.unit.test.ts` (send to
  the owners, `booking_gone`, `no_recipients`, a payload without `booking_id`); pgTAP
  `supabase/tests/booking_refund_disputed.test.sql` (the row, its dedupe key and
  `outbox_refund_disputed_email`).
- `host_questions_waiting` (issue #264): pgTAP `supabase/tests/host_questions_waiting.test.sql` (the
  schedule, the restart, tenant isolation, the context reader, the grants);
  `tests/outbox/waiting-questions-reminder.unit.test.ts` (the job), `tests/outbox/emails.unit.test.ts`
  (subject, 10 question cap, waiting text, escaping), `tests/outbox/process-outbox.unit.test.ts`
  (send, the three skips, a payload without `tenant_id`) and `tests/outbox/outbox-db.unit.test.ts`
  (the context reader).
- `host_kb_review` (issue #279): pgTAP `supabase/tests/kb_review.test.sql` (one row per tenant and
  UTC month, the context reader, the grants); `tests/outbox/kb-review-email.unit.test.ts` (the job),
  `tests/outbox/emails.unit.test.ts` (subject, count, link, escaping),
  `tests/outbox/process-outbox.unit.test.ts` (send, the skips, a payload without `tenant_id`) and
  `tests/outbox/outbox-db.unit.test.ts` (the context reader).

- The message preview (issue #314): pgTAP `supabase/tests/host_email_message_preview.test.sql` (the
  latest guest message of the right conversation and tenant only, never a host message, never one for
  an agent question); `tests/outbox/emails.unit.test.ts` (preview, cut, fallback, escaping, a link per
  digest line) and `tests/outbox/outbox-db.unit.test.ts` (the new fields).

## Future

Preferences, unsubscribe,
and a post-insert event to cut the up to 5 minutes of latency are out of scope.
