# Outbox and email notifications for questions and answers

**ADW ID:** 6c73e8bf
**Date:** 2026-12-15
**Specifications:**

- `specs/issue-52-adw-6c73e8bf-sdlc_planner-outbox-question-answer-emails.md`
- `specs/patch/patch-adw-6c73e8bf-complete-step-15-docs.md`

## Overview

D6 and D9, M2.2. The two emails of the unanswered question loop: the host learns a guest asked
something the agent could not answer, and the guest learns the host answered. Neither is ever lost
nor sent twice. Each email is an `outbox` row written by a trigger in the same transaction as its
cause (no dual write), and sent by the `outbox-worker` Inngest cron. See
`tenant-agent-escalate-to-host.md` for how a question is escalated and
`supabase/app_docs/unanswered-question-inbox.md` for the question table and the host inbox.
Migration: `supabase/migrations/20261215164115_outbox_notifications.sql`.

## Flow

1. Cause: a question is inserted into `unanswered_question`, or a host message into `message`.
2. An AFTER INSERT trigger (security definer, empty `search_path`,
   `on conflict on constraint outbox_dedupe_key_key do nothing`) writes one `public.outbox` row.
3. `outbox-worker` (`src/outbox/outbox-worker.ts`, cron `* * * * *`, batch 20) runs
   `step.run("claim")`, which calls `claim_outbox`.
4. One `step.run("send-<id>")` per claimed row runs `processOutboxRow`
   (`src/outbox/process-outbox.ts`).
5. The row's context reader RPC returns what the email needs.
6. The provider `send` gets `idempotencyKey = outbox.id`.
7. The outcome update marks the row `sent`, `skipped`, `pending` (retry) or `failed`.

## Kinds

| kind                | cause                                 | dedupe key                  | payload                                     | `send_after`    |
| ------------------- | ------------------------------------- | --------------------------- | ------------------------------------------- | --------------- |
| `host_new_question` | `unanswered_question` insert          | `uq-notify-<question id>`   | `{unanswered_question_id, conversation_id}` | now             |
| `guest_host_answer` | `message` insert with `role = 'host'` | `guest-notify-<message id>` | `{message_id, conversation_id}`             | now + 5 minutes |

The payload holds ids only, never message text. Guest and assistant messages write no row.

## Table and statuses

`public.outbox` columns: `id`, `tenant_id`, `kind`, `payload`, `dedupe_key` (UNIQUE), `status`,
`attempts`, `last_error`, `send_after`, `locked_until`, `sent_at`, `provider_message_id`,
`created_at`.

- Statuses: `pending`, `sending`, `sent`, `failed`, `skipped`.
- CHECK: `status = 'sent'` if and only if `sent_at` is set.
- Index `(status, send_after)` for the claim.
- `tenant_id` is immutable (trigger `outbox_tenant_id_immutable`).

## Claim

`claim_outbox(batch_size default 20)`, `batch_size` clamped to 1 to 100, uses
`FOR UPDATE SKIP LOCKED`. It claims due `pending` rows and `sending` rows whose `locked_until` has
passed, and sets `status = 'sending'`, `locked_until = now() + 5 minutes` and `attempts + 1`.

- Two concurrent claims never get the same row.
- A run that dies leaves its rows `sending` until the lease expires; then they are claimed again.

## Retries and failure

`src/outbox/backoff.ts`: after a context or provider error, attempts 1 to 4 go back to `pending`
with `send_after` 1, 5, 15 and 60 minutes later and `last_error` (truncated to 1000 characters);
attempt 5 (`MAX_ATTEMPTS`) marks the row `failed`.

- A payload without its id, or an unknown kind, is `failed` at once.
- Errors of the outcome updates themselves are thrown, so the Inngest step retries.

## Skipped reasons

`last_error` holds the reason of a `skipped` row:

- `question_gone`: the question no longer exists.
- `question_closed`: the question is no longer `open`.
- `no_recipients`: no member email, or the guest has no login email.
- `message_gone`: the host message no longer exists.
- `read`: the guest read the answer (`message.read_at` is set).

## Attempts guard

Every outcome update (`markSent`, `markSkipped`, `markRetry`, `markFailed` in
`src/outbox/outbox-db.ts`) matches `id`, `status = 'sending'` and the claimed `attempts`. A worker
whose lease expired and whose row was claimed again therefore changes nothing.

## Service role scope (D4)

The worker uses the service role (`createAdminClient`).

- `outbox` has RLS on and no policies; all privileges are revoked from `anon` and
  `authenticated`; it is not in `supabase_realtime`.
- `claim_outbox`, `outbox_host_question_email(question_id)` and
  `outbox_guest_answer_email(message_id)` are executable by `service_role` only.
- The two readers are security definer because they read `auth.users`, and return only what the
  email needs.

## Recipients and links

- Host email: to every member of the tenant (owner and staff, distinct emails). Subject
  `New guest question for <tenant>`, the agent's question summary, link
  `<WEB_APP_URL>/dashboard/inbox`.
- Guest email: to the guest's login email. Subject `<host> answered your question`, link
  `/stay/<unit id>`, or `/chats/<conversation id>` when the unit is gone.
- Plain text plus simple escaped HTML (`src/outbox/emails.ts`). Never the guest's message or the
  answer text.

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

A crash after the provider accepted the email but before the row is marked `sent` resends it on the
next claim. Resend's `Idempotency-Key` (the outbox id) prevents the duplicate within its 24 hour
key window; with SMTP (local only) a rare duplicate is accepted.

## Manual test (local)

Setup:

- Restart the stack once so `smtp_port` takes effect: `yarn supabase stop && yarn supabase start`.
- Set the env vars in `apps/guest-communication-agent/.env.development`, or rely on the smtp
  defaults.
- Start the agent dev stack yourself, never from an ADW run.

Then:

1. Escalate a question (ask the demo unit's chat something not in the KB); within a minute the host
   email appears in Mailpit at http://127.0.0.1:54534 with a link to `/dashboard/inbox`.
2. Answer it from the inbox and do not open the chat; after about 5 minutes the guest email arrives
   with the chat link.
3. Answer another and open the chat within 5 minutes; no guest email, and the row is `skipped`
   (`select status, last_error from outbox where dedupe_key = 'guest-notify-<message id>'` in
   Studio at http://127.0.0.1:54533).
4. Stop the worker (the agent dev stack), create a question, start it again; the email arrives
   once.

## Tests

- pgTAP: `supabase/tests/outbox.test.sql`, `supabase/tests/mark_messages_read.test.sql`, and the
  updates to `rls_enabled.test.sql` and `message.test.sql`.
- Worker (`tests/outbox/`): `backoff.unit.test.ts`, `emails.unit.test.ts`,
  `process-outbox.unit.test.ts`, `providers.unit.test.ts`, and `outbox.integration.test.ts`
  (local stack only, never sends email).
- Web: `src/lib/read-receipts.unit.test.ts` and `src/app/stay/[unitId]/actions.unit.test.ts`.

## Future

M4 booking emails add a `kind`, a trigger and a context reader. Digests, preferences, unsubscribe,
and a post-insert event to cut the up to one minute latency are out of scope.
