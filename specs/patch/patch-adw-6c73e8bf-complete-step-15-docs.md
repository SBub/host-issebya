# Patch: Write the spec step 15 documentation for the outbox and email notifications

## Metadata

adw_id: `6c73e8bf`
review_change_request: `Issue #1: Step 15 (Documentation) is mostly not done. Only the .env.example block and the .adw/project.md Ports line are in the diff. Missing: (a) apps/guest-communication-agent/app_docs/outbox-email-notifications.md; (b) the docs/conditional-docs.md entries in the apps/guest-communication-agent and supabase sections; (c) D6 and D9 updates in docs/design/multi-tenant.md (D9 still says step.sleep and the outbox is unbuilt); (d) the host_new_question paragraph in supabase/app_docs/unanswered-question-inbox.md; (e) the Read receipts section in apps/web/app_docs/guest-messages.md. Because of (a) the spec's em-dash grep exits 2. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-52-adw-6c73e8bf-sdlc_planner-outbox-question-answer-emails.md`
**Issue:** Step 15 was skipped except for `.env.example` and `.adw/project.md`. The feature doc does
not exist, the index has no entry, the design doc still describes the outbox as proposed with a
`step.sleep` wait, and the two neighbouring feature docs do not mention the new trigger or read
receipts. The last Validation Command fails with "No such file or directory".
**Solution:** Docs only, no code, migration or test change. Write the new feature doc on this
branch, edit four existing docs, then rerun the em-dash grep. Every fact below is taken from the
code already on this branch (`supabase/migrations/20261215164115_outbox_notifications.sql`,
`apps/guest-communication-agent/src/outbox/*`, `apps/web/src/lib/read-receipts.ts`,
`apps/web/src/app/stay/[unitId]/actions.ts` and `chat-thread.tsx`). No em-dashes anywhere: use a
hyphen, comma or colon.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` (new)
- `docs/conditional-docs.md`
- `docs/design/multi-tenant.md`
- `supabase/app_docs/unanswered-question-inbox.md`
- `apps/web/app_docs/guest-messages.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Write `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`

Header in the style of `tenant-agent-escalate-to-host.md`: title
`# Outbox and email notifications for questions and answers`, `**ADW ID:** 6c73e8bf`,
`**Date:** 2026-12-15`, `**Specifications:**` listing the spec and this patch plan in backticks.
Then these sections:

- `## Overview`: D6 and D9, M2.2. Two emails of the unanswered question loop, never lost, never sent
  twice. Rows written by triggers in the same transaction as their cause (no dual write), sent by
  the `outbox-worker` Inngest cron. Points to `tenant-agent-escalate-to-host.md` and
  `supabase/app_docs/unanswered-question-inbox.md`. Migration
  `supabase/migrations/20261215164115_outbox_notifications.sql`.
- `## Flow`: cause (question insert or host message insert) -> AFTER INSERT trigger (security
  definer, empty `search_path`, `on conflict on constraint outbox_dedupe_key_key do nothing`) ->
  `public.outbox` row -> `outbox-worker` (`src/outbox/outbox-worker.ts`, cron `* * * * *`, batch 20)
  -> `step.run("claim")` calls `claim_outbox` -> one `step.run("send-<id>")` per row runs
  `processOutboxRow` (`src/outbox/process-outbox.ts`) -> context reader RPC -> provider `send` with
  `idempotencyKey = outbox.id` -> outcome update.
- `## Kinds`: table with kind, cause, dedupe key, payload, `send_after`:
  `host_new_question`, `unanswered_question` insert, `uq-notify-<question id>`,
  `{unanswered_question_id, conversation_id}`, now; `guest_host_answer`, `message` insert with
  `role = 'host'`, `guest-notify-<message id>`, `{message_id, conversation_id}`, now + 5 minutes.
  Payload holds ids only, never message text. Guest and assistant messages write no row.
- `## Table and statuses`: columns (`id`, `tenant_id`, `kind`, `payload`, `dedupe_key` UNIQUE,
  `status`, `attempts`, `last_error`, `send_after`, `locked_until`, `sent_at`,
  `provider_message_id`, `created_at`); statuses `pending`, `sending`, `sent`, `failed`, `skipped`;
  CHECK `sent` iff `sent_at` set; index `(status, send_after)`; `tenant_id` immutable trigger.
- `## Claim`: `claim_outbox(batch_size default 20)`, clamped 1 to 100, `FOR UPDATE SKIP LOCKED`,
  claims due `pending` rows and `sending` rows whose `locked_until` passed; sets `sending`,
  `locked_until = now() + 5 minutes`, `attempts + 1`. Two concurrent claims never get the same row.
  A run that dies leaves its rows `sending` until the lease expires, then they are claimed again.
- `## Retries and failure`: `src/outbox/backoff.ts`: after a context or provider error, attempts 1
  to 4 go back to `pending` with `send_after` 1, 5, 15 and 60 minutes later and `last_error`
  (truncated to 1000 chars); attempt 5 (`MAX_ATTEMPTS`) marks `failed`. A payload without its id or
  an unknown kind is `failed` at once. Errors of the outcome updates themselves are thrown so the
  Inngest step retries.
- `## Skipped reasons`: `last_error` holds the reason: `question_gone`, `question_closed` (question
  no longer `open`), `no_recipients` (no member email, or the guest has no login email),
  `message_gone`, `read` (the guest read the answer, `message.read_at` set).
- `## Attempts guard`: every outcome update (`markSent`, `markSkipped`, `markRetry`, `markFailed`
  in `src/outbox/outbox-db.ts`) matches `id`, `status = 'sending'` and the claimed `attempts`, so a
  worker whose lease expired and whose row was claimed again changes nothing.
- `## Service role scope (D4)`: the worker uses the service role (`createAdminClient`).
  `outbox` has RLS on, no policies, all privileges revoked from `anon` and `authenticated`, not in
  `supabase_realtime`. `claim_outbox`, `outbox_host_question_email(question_id)` and
  `outbox_guest_answer_email(message_id)` are executable by `service_role` only; the two readers
  are security definer because they read `auth.users`, and return only what the email needs.
- `## Recipients and links`: host email to every member of the tenant (owner and staff,
  distinct emails), subject `New guest question for <tenant>`, the agent's question summary, link
  `<WEB_APP_URL>/dashboard/inbox`. Guest email to the guest's login email, subject
  `<host> answered your question`, link `/stay/<unit id>` or `/chats/<conversation id>` when the unit
  is gone. Plain text plus simple escaped HTML (`src/outbox/emails.ts`); never the guest's message
  or the answer text.
- `## Environment and providers`: `src/outbox/providers.ts`, env read per call (build passes
  without it). `EMAIL_PROVIDER` `smtp` (default) or `resend`. `smtp`: nodemailer to `SMTP_HOST`
  (only `127.0.0.1` or `localhost`, default `127.0.0.1`) and `SMTP_PORT` (default 54535, the local
  Mailpit), `Message-ID <outbox id@outbox.local>` and `X-Outbox-Id` header; `EMAIL_FROM` and
  `WEB_APP_URL` (default `http://localhost:3011`) optional. `resend`: `fetch` to the Resend API
  with header `Idempotency-Key: <outbox id>`; requires `RESEND_API_KEY` (server secret in Inngest
  and Vercel, never committed), `EMAIL_FROM` on a verified Resend domain and `WEB_APP_URL`.
  Documented in `.env.example`.
- `## Read receipts`: `public.mark_messages_read(conversation_id)` returns the count, security
  invoker, 42501 without a logged-in user; sets `read_at = now()` on unread non-guest messages.
  `authenticated` has column `update (read_at)` on `message` only; policy
  `message_update_guest_read` matches only non-guest messages of the caller's own conversations,
  so a member's or agent's call updates 0 rows; trigger `message_read_at_guard` lets
  `authenticated` set `read_at` once, from null, always to `now()`. The web app calls it from the
  guest chat on load, on becoming visible and on new host or assistant messages while visible
  (see `apps/web/app_docs/guest-messages.md`). The guest email is skipped when `read_at` is set
  by the time the row is due.
- `## Remaining gap`: a crash after the provider accepted the email but before the row is marked
  `sent` resends on the next claim. Resend's `Idempotency-Key` (the outbox id) prevents the
  duplicate within its 24 hour key window; with SMTP (local only) a rare duplicate is accepted.
- `## Manual test (local)`: setup: restart the stack once so `smtp_port` takes effect
  (`yarn supabase stop && yarn supabase start`); set the env vars in
  `apps/guest-communication-agent/.env.development` (or rely on the smtp defaults); start the agent
  dev stack yourself, never from an ADW run. Then the four numbered steps exactly as spec step 15
  lists them: (1) escalate a question, host email in Mailpit at http://127.0.0.1:54534 within a
  minute with the `/dashboard/inbox` link; (2) answer from the inbox without opening the chat, guest
  email after about 5 minutes with the chat link; (3) answer another and open the chat within 5
  minutes, no email, row `skipped` (`select status, last_error from outbox where dedupe_key =
'guest-notify-<message id>'` in Studio at http://127.0.0.1:54533); (4) stop the worker, create a
  question, start it again, the email arrives once.
- `## Tests`: `supabase/tests/outbox.test.sql`, `supabase/tests/mark_messages_read.test.sql`,
  the `rls_enabled.test.sql` and `message.test.sql` updates; `tests/outbox/backoff.unit.test.ts`,
  `emails.unit.test.ts`, `process-outbox.unit.test.ts`, `providers.unit.test.ts`,
  `outbox.integration.test.ts` (local stack only, never sends email); web
  `src/lib/read-receipts.unit.test.ts` and `actions.unit.test.ts`.
- `## Future`: M4 booking emails add a `kind`, a trigger and a context reader. Digests,
  preferences, unsubscribe and a post-insert event to cut the up to one minute latency are out of
  scope.

### Step 2: Append the index entries in `docs/conditional-docs.md`

- At the end of the `## apps/guest-communication-agent` section (after the
  `tenant-agent-escalate-to-host.md` entry, before `---`):
  ```
  - `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
    - Conditions:
      - When changing the `outbox` table, its triggers, `claim_outbox` or the email context functions (`outbox_host_question_email`, `outbox_guest_answer_email`)
      - When adding a new email kind (M4 booking emails reuse this outbox)
      - When changing `mark_messages_read`, `message.read_at` privileges, or the email providers and their env vars
  ```
- At the end of the `## supabase` section (after the `apps/web/app_docs/login.md` pointer, line
  ~71): `- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`- when changing`outbox`, `claim_outbox`, the outbox triggers or `mark_messages_read`(migration`20261215164115_outbox_notifications.sql`).`

### Step 3: Update D6 and D9 in `docs/design/multi-tenant.md`

- D6 (line ~500): add a bullet at the end: built in M2.2 (issue #52, migration
  `20261215164115_outbox_notifications.sql`): statuses `pending`, `sending`, `sent`, `failed`,
  `skipped`, plus `send_after` and `locked_until`; rows written by AFTER INSERT triggers; the
  `outbox-worker` Inngest cron claims every minute with `FOR UPDATE SKIP LOCKED` and a 5 minute
  lease, retries after 1, 5, 15 and 60 minutes, `failed` after 5 attempts; Resend gets
  `Idempotency-Key = outbox.id`. See
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`. Keep the heading text.
- D9 (line ~625): after "an email through the outbox ... `uq-notify-<id>`" add that the row is
  written by a trigger on `unanswered_question` insert (built in M2.2).
- D9 (lines ~646-648): replace "the answer transaction also inserts an outbox row ... The worker
  waits about 5 minutes (`step.sleep`) and skips the email if the guest already read the message
  (`read_at`)." with: a trigger on the host message insert (inside the answer transaction) writes
  an outbox row, UNIQUE `dedupe_key` `guest-notify-<message_id>`, with `send_after = now() + 5
minutes` instead of `step.sleep`, so the cron worker picks it up later with no long-lived run;
  the worker skips the email if the guest already read the message (`read_at`, set by
  `mark_messages_read` from the guest chat). Built in M2.2.

### Step 4: Update the two neighbouring feature docs

- `supabase/app_docs/unanswered-question-inbox.md`: add a short section `## Host email (outbox)`
  before `## Realtime`: inserting a question now also writes one `host_new_question` outbox row
  (`uq-notify-<id>`) through the AFTER INSERT trigger `unanswered_question_outbox` (security
  definer, same transaction, a rolled back question leaves none), migration
  `20261215164115_outbox_notifications.sql`; see
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.
- `apps/web/app_docs/guest-messages.md`: add `## Read receipts` before `## How to Use`:
  `markMessagesRead(conversationId)` in `src/app/stay/[unitId]/actions.ts` (ignores a non-uuid,
  calls `mark_messages_read` with the user's session, no revalidate); `src/lib/read-receipts.ts`
  `createReadMarker` (only when the page is visible, a burst collapses into at most one follow-up
  call) and `watchVisibility`; `chat-thread.tsx` calls it on load, on becoming visible and on each
  new host or assistant row while visible. The guest may set only `read_at`, once, from null, on
  non-guest messages of their own conversation. A read answer suppresses the guest email; see the
  outbox doc. Add the two unit test files to `## Testing`.

### Step 5: Format and check

- `yarn prettier --write` on the five files, then run the Validation commands.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run build`
- `grep -rn "$(printf '\342\200\224')" supabase/migrations supabase/tests supabase/config.toml apps/guest-communication-agent/src/outbox apps/guest-communication-agent/tests/outbox apps/guest-communication-agent/app_docs/outbox-email-notifications.md apps/web/src docs/conditional-docs.md docs/design/multi-tenant.md .adw; echo "exit=$?"` - must print only `exit=1` (no file missing, no em-dash).
- `grep -n "$(printf '\342\200\224')" supabase/app_docs/unanswered-question-inbox.md apps/web/app_docs/guest-messages.md specs/patch/patch-adw-6c73e8bf-complete-step-15-docs.md` - must print nothing.

## Patch Scope

**Lines of code to change:** about 200 lines of Markdown (one new doc of ~160 lines, ~40 lines
across four existing docs); no code.
**Risk level:** low
**Testing required:** prettier, knip and the unfiltered build stay green; the spec's em-dash grep
exits 1 with no output.
