# Conditional Documentation

An index of this repository's reference documentation, keyed by **when to read it**.

Agents consult this file before planning or implementing and read only the entries
whose conditions match the task in hand. Reading everything wastes context; reading
nothing repeats mistakes that were already solved and written down here.

`/document` appends an entry to this file whenever it creates new documentation.

## How to use

1. Identify the workspace your change belongs to.
2. Read that workspace's `AGENTS.md` - always, no conditions.
3. Scan the conditions below and read only what matches.
4. Paths are relative to the repository root.

Out of scope for this index: anything gitignored.

---

## Always

- `AGENTS.md`
  - Conditions:
    - Before any change, without exception
    - Covers: yarn-only, conventional commits, no `Co-Authored-By`, lefthook, the four-file doc convention, Vercel build-image notes, ADW preview gating (`Deploy-Preview: yes`), the weekly Vercel preview prune job

- `README.md`
  - Conditions:
    - When you need the cross-app picture: which app owns what, and how a guest request flows between them

---

## docs/design

- `docs/design/multi-tenant.md` - always, for any multi-tenant work: requirements, decisions D1 to
  D10, the UNIQUE table, testing plan and build plan. Issues name the decisions they implement.
- `docs/design/observability-map.md` - when adding anything that should be monitored.

## supabase

- `supabase/config.toml` - when touching local database setup. Ports 5453x belong to this project.
- `supabase/app_docs/tenant-core-schema.md`
  - Conditions:
    - When adding or changing a tenant table, an RLS policy or a migration
    - When writing a pgTAP isolation test or touching `supabase/tests/00000-test-helpers.sql`
    - When calling `create_tenant` or deciding what owners versus staff may do
    - When updating `tenant.plan` or `stripe_account_id`, changing a `tenant_id`, or removing or demoting a tenant owner
    - When a login could own a second tenant (one owned tenant per login, `create_tenant` 23505)
    - When the CI `db` job fails at "Start local Supabase", or a test needs a service that CI excludes with `-x`
    - When changing `.github/actions/supabase-start`, or the CI image cache misses or fails to load
- `supabase/app_docs/guest-conversation-agent-rls.md`
  - Conditions:
    - When adding or changing a policy for guests or agent runs, or a table guests or the agent touch
    - When minting or using the agent token or writing `tests.authenticate_as_agent` tests
    - When inserting messages, conversations or knowledge base entries (idempotency UNIQUEs, append-only messages)
    - When reading or writing `message_turn` (agent turn data)
    - When touching chat availability (`chat_enabled`, `unit_chat_available`, `conversation_insert_guest`)
    - When changing the reply trigger, the conversation status set or who may open a conversation (members refused on their own units)
    - When changing `message_insert_guest` or asking why a guest cannot post into an old thread (chat off, deleted unit, member, or the rate limit `PT429`)
    - When changing `message.to_host`, `guest_message_before_insert` or `guest_conversation_before_insert` (who answers, the rate limits, the lock order)
    - When the tenant token writes `kb_document` (embedding columns, `kb_document_write_guard`, `match_kb`, `stale_kb_documents`)
    - When relying on the conversation UNIQUE (one per guest per unit)
    - When changing `send_guest_message` or the `supabase_realtime` publication for `message`
    - When changing `send_host_message` or `message_host_before_insert` (host messages without a question, the host rate limit, the lock order)
    - When changing `kb_document.confirmed_at`, its triggers, `kb_review_due` or `confirm_kb_entry`
- `supabase/app_docs/unanswered-question-inbox.md`
  - Conditions:
    - When changing `unanswered_question`, its RLS, guard trigger or Realtime publication
    - When changing `record_unanswered_question`, `answer_unanswered_question`, `inbox_questions` or `conversation_host_name`
    - When touching `kb_document.source_unanswered_question_id` or its foreign key
    - When changing direct items (`direct`, `last_direct_message_at`, `unanswered_question_open_direct_key`, `guest_message_to_inbox`)
    - When changing `queue_waiting_question_reminders`, `outbox_questions_waiting_email`, `outbox_host_question_email` or what sets `answered_at`
- `apps/web/app_docs/login.md` - when calling or changing `get_public_unit` (and its
  `chat_available`), `ensure_guest`, `ensure_conversation` or `private.unit_location` (migrations
  `20261213161036_web_login_functions.sql`, `20261214081135_host_profiles_chat_opt_in.sql` and
  `20261214094327_hosts_no_self_chat_drop_closed_status.sql`).
- `supabase/app_docs/plan-limits-cost-tracking.md`
  - Conditions:
    - When changing `plan`, `tenant_quota`, `usage_event` or `llm_call`, or `reserve_reply`, `charge_reply`, `release_reply` or the charge inside `save_assistant_reply`
    - When changing how a model or embedding call is recorded in `llm_call`
    - When a tenant reaches its plan limit or the 80 percent notice, or when changing the Usage card or `admin:usage`
    - When a reservation stays `reserved`, or when changing `sweep_stale_reservations`, `quota_drift` or the `reservation-sweeper`

- `supabase/app_docs/ical-import-schema.md`
  - Conditions:
    - When changing `ical_feed` or `blocked_date`, their RLS or their column privileges
    - When changing `request_ical_sync`, `claim_due_ical_feeds`, `sync_blocked_dates`, `mark_ical_unchanged`, `record_ical_empty_hold`, `record_ical_fetch_failure`, `record_ical_sync_run`, `ical_sync_run_version`, `private.ical_sync_slot`, the `host_ical_feed_failing` outbox kind, `private.reset_ical_feed_cache`, the `property_timezone_resets_ical_cache` trigger, `private.reset_unit_ical_feed_cache`, the `property_unit_check_in_resets_ical_cache` trigger, `degraded_since`, `public_calendar_degraded` or `private.unit_calendar_degraded`
    - When adding a pgTAP test for the iCal tables or functions
    - When changing the conflict step of `sync_blocked_dates` or its `conflicts` and `echoes` result columns
    - When changing the own-UID skip (`private.is_own_unit_export_uid`), `blocked_date.export_fetched_at` or the feed lock of `sync_blocked_dates`
- `supabase/app_docs/seasonal-prices.md`
  - Conditions:
    - When changing `price_period`, its `price_period_no_overlap` constraint, RLS or column privileges
    - When changing how `quote_stay` picks a night's price or the `period` key of its nightly rows
    - When handling the 23P01 overlap error or its "These dates overlap" message on the unit page
    - When changing the guest page price line or `has_seasonal_prices`
    - When changing a unit's currency, `price_period.currency` or `price_period_unit_currency_fkey`
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  - Conditions:
    - When changing `check_availability`, `quote_stay`, `unit_busy_ranges`, `public_busy_days`, `public_calendar_synced_at`, `calendar_degraded`, `public_calendar_degraded`, `private.unit_calendar_degraded`, `private.unit_busy_rows`, `private.unit_busy_runs` or `private.unit_busy_ranges_raw` (access rule, error codes, `'[)'` ranges)
    - When changing how `booking` rows count as busy, or anything else that makes a date busy
    - When writing pgTAP tests for availability or quotes (`check_availability`, `quote_stay`, `availability_isolation`, `public_busy_days`)
- `supabase/app_docs/booking-schema.md`
  - Conditions:
    - When changing `booking`, `booking_event`, their constraints, triggers or RLS
    - When handling `23P01` `booking_no_overlap` or `23503` `booking_unit_fkey`
    - When writing a booking or a status move in M4.3 and later
    - When changing `payment`, `create_booking_hold`, `record_booking_checkout`, `release_booking_hold`, `booking_page` or `guest_booking`
    - When changing the lock order or `sync_blocked_dates`, `quote_stay_raw` or `platform_fee_bps`
    - When changing `apply_booking_payment_event`, `private.confirm_booking_payment`, `booking_guest_names`, `guest_trips` or `outbox_booking_email`
    - When changing the booking transfer columns, `booking_transfer_move` or the transfer functions (`claim_due_transfers`, `record_transfer`, `release_transfer_claim`, `skip_transfer`, `note_transfer_error`)
    - When changing `cancel_booking_by_host` (the cancel email at cancel time) or `record_booking_refund`'s `guest_booking_refunded`
    - When changing `booking_sweeper_failure`, `record_sweeper_failure`, `clear_sweeper_failure` or the sweeper claims (`claim_expired_holds`, `claim_unsettled_bookings`)
    - When changing `settle_late_payment`, `expire_stale_unit_holds`, `booking_of_checkout_session`, the refund `reason` or the amount `record_booking_refund` and `outbox_booking_refund_email` carry
    - When changing `platform_setting`, `private.bookings_enabled`, the per-guest hold cap or `booking_checkout_snapshot`
    - When changing `transfer_failures`, the `failed` transfer status, the `skip_transfer` reasons or `note_transfer_error` outcomes
    - When changing `receive_stripe_connect_event`, `fail_stripe_connect_event` or the `host_payment_check_stuck` outbox kind
    - When changing `record_booking_refund_disputed`, `outbox_refund_disputed_email` or the `outbox_kind_check` list
- `supabase/app_docs/booking-conflict.md`
  - Conditions:
    - When changing `booking_conflict`, its RLS, column privileges, partial unique index `booking_conflict_open_or_kept_key` or reopening after `block_removed`, or its resolutions (`cancelled_and_refunded`, `kept`, `block_removed`)
    - When changing `private.record_booking_conflicts`, the payment conflict alert trigger, `cancel_booking_by_host`, `keep_booking_despite_conflict`, `claim_stale_refunds` and `refund_resends` (the refund re-send claim) or `outbox_booking_conflict_email`
    - When changing `private.open_booking_conflicts` or the conflict check at confirm
    - When changing the echo rule (`private.blocked_date_is_echo`), `ical_export_last_fetched_at`, `export_fetched_at` or the `record_fetch` argument of `ical_export` (own sync fetches)
    - When writing pgTAP tests for booking conflicts or the host cancel
- `apps/web/app_docs/unit-photos.md` (the schema part of unit photos)
  - Conditions:
    - When changing `unit_photo`, its constraints, `unit_photo_before_insert` or its RLS
    - When changing `move_unit_photo`, `get_public_unit_photos` or `private.unit_photo_path_unit` / `private.unit_photo_path_orphan`
    - When writing pgTAP tests for unit photos or the `unit-photos` storage policies
- `apps/web/app_docs/analytics.md` (the `user_profile` part of analytics)
  - Conditions:
    - When changing `user_profile`, its RLS or `set_analytics_consent`
    - When adding a setting that belongs to a login, not to a guest or a tenant
- `supabase/app_docs/backward-compatible-migrations.md`
  - Conditions:
    - When adding a migration, above all one that drops, renames, retypes or tightens something
    - When the CI job `migration-lint` or `old-code-new-schema` fails
    - When changing `.squawk.toml` or a `squawk-ignore` comment
    - When writing a pgTAP test that compares an allowlist or a whole JSON row, or changing `supabase/tests/n1-known-schema-checks.txt`
- `supabase/app_docs/production-migrations.md`
  - Conditions:
    - When changing `.github/workflows/migrations.yml`, `scripts/check-prod-migrations.sh`, `scripts/mask-db-url.sh` or another workflow that touches the production database
    - When a `migrate` or `prod-migration-sync` run fails
    - When renaming either job: Vercel Deployment Checks wait for `migrate`, and the `protect-main` ruleset requires `prod-migration-sync`

## apps/web

- `apps/web/AGENTS.md` - always, for any change under that app
- `apps/web/app_docs/login.md`
  - Conditions:
    - When changing login, the session or the proxy (`src/proxy.ts`, `src/lib/supabase/`)
    - When calling `ensure_guest`, `ensure_conversation` or `get_public_unit`
    - When adding a public read path for unit or property data
    - When changing host or guest profile routing, the account menu, `/host/start`, `/chats` or `src/lib/routes.ts`
    - When running or changing `admin:set-plan`
    - When using or changing the demo seed (`supabase/seed.sql`)
    - When handling a Supabase auth error (401, `PGRST301` to `PGRST303`), `failOnDbError`, `/auth/session-expired` or the issued-at-future retry
- `apps/web/app_docs/host-content-edits.md`
  - Conditions:
    - When changing the dashboard forms or actions for properties, units or knowledge base entries
    - When saving a row with optimistic locking (`updated_at`) or handling the conflict message
    - When changing `get_public_unit` fields or the `/stay/[unitId]` page, or the unit name UNIQUE
    - When changing how a whole-property KB entry is split into unit drafts (`unitDraftBody`, `droppedLines`) or the unit-code warnings
    - When changing the confirm before deleting the original whole-property entry (`codeLines`, `linesMissingFrom`) or when the Split button shows
    - When changing the "Guests see / You receive" payout preview, "I want to receive" or `src/lib/platform-fee.ts`
    - When changing Still true, the To review badge, `/dashboard/kb`, `confirmed_at` or the review rule (`kb_review_due`, `confirm_kb_entry`)
- `apps/web/app_docs/absolute-imports.md`
  - Conditions:
    - When adding or moving files under `apps/web/src/` and choosing import paths
    - When a lint error reports a restricted relative import, or when changing `apps/web/eslint.config.mjs`
- `apps/web/app_docs/guest-messages.md`
  - Conditions:
    - When changing `send_guest_message`, the guest message box or the retry and dedupe logic on `/chats/[conversationId]`
    - When changing the Realtime subscription or the `supabase_realtime` publication for `message`
    - When changing `/chats/[conversationId]` (the thread page, read-only when chat is off or the unit was deleted) or the Realtime reload
    - When changing the shared message box or its sending (`MessageComposer`, `useMessageSending`, `saveMessage`), used by the guest chat and the host inbox
    - When changing who answers a guest message (`to_host`), the "sent to the host" note or the rate limit line (`rate-limit.ts`)
- `apps/web/app_docs/host-inbox.md`
  - Conditions:
    - When changing `/dashboard/inbox`, the answer or dismiss actions, or the dashboard navigation and badge
    - When changing how a host writes without an open question (`sendHostMessageAction`, `send_host_message`, the kept draft)
    - When changing how a host answer is saved as FAQ or sends `kb/changed`
    - When changing the whole-property code warning on the inbox answer form
    - When changing the Dismiss action or its failure handling
    - When changing the host label in the guest chat (`senderLabel`, `conversation_host_name`)
    - When changing the inbox thread or its live refresh and badge (`InboxThread`, `useInboxRefresh`, `subscribeToQuestionChanges`)
    - When a live refresh removes or keeps an inbox answer form (`mergeInboxCards`, drafts)
    - When changing the waiting time in the inbox thread header (`waitingText`) or the `host_questions_waiting` reminder schedule
    - When changing direct items (messages sent on Free) or how later messages attach to an open item
- `apps/web/app_docs/integration-test-fixture.md`
  - Conditions:
    - When writing an integration test that signs up users or creates guests, conversations or messages
    - When changing `tests/integration/fixture-tenant.ts` or the service role exception for tests
    - When a test run changes the local database hashes
    - When an integration test reads or asserts seeded demo data (plan, `chat_enabled`, bookings switch)
    - When changing `REQUIRE_LOCAL_STACK` / `REQUIRE_OTP_CODE` or the CI integration step
- `apps/web/app_docs/host-billing.md`
  - Conditions:
    - When changing the Plan page, Checkout, the Customer Portal or `/api/stripe/webhook`
    - When changing `apply_stripe_event`, `tenant_subscription`, `stripe_event` or who writes `tenant.plan`
    - When running `admin:set-plan` on a subscribed tenant
    - When changing the `tenant_plan_follow_quota` trigger or the `stripe-billing-event` Inngest function (`src/billing/` in the agent)
    - When changing how `/api/stripe/webhook` dispatches between billing and booking events
- `apps/web/app_docs/host-payouts-connect.md`
  - Conditions:
    - When changing `/dashboard/payouts`, Connect onboarding or `/api/stripe/connect-webhook`
    - When changing `apply_stripe_account_state`, the tenant `stripe_account_*` columns or `tenant_can_take_bookings`
    - When changing the agent's `stripe-connect-account` or `stripe-connect-event` functions (`src/connect/`)
    - When changing the Payout column on `/dashboard/bookings` or the Recent payouts list
    - When changing the platform fee (`platform_fee_bps`) or what the host is paid
    - When changing the Connect event order (record first, `failed` outcome) or the `failed` / refund / dispute payout texts

- `apps/web/app_docs/unit-calendars.md`
  - Conditions:
    - When changing the Calendars section of the unit page or its actions
    - When changing Sync now (`notifyIcalSync`) or the duplicate calendar message
    - When using or changing the development iCal fixture route (`/dev/ical/<file>.ics`)
    - When changing the iCal export route `/ical/<token>.ics`, `src/lib/ical-export.ts` or the export link and its rotation
    - When changing `public.ical_export` or the `ical_export_last_fetched_at` stamp, or the own-sync User-Agent check

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  - Conditions:
    - When changing the busy calendar on `/stay/[unitId]` (`src/lib/busy-calendar.ts`, `busy-calendar.tsx`) or "Calendar last updated"
    - When changing the unconfirmed calendar notice (`isCalendarUnconfirmed`, `CALENDAR_UNCONFIRMED_TEXT`) or reading `get_public_unit.timezone` / `has_calendar_feeds`

- `apps/web/app_docs/guest-booking.md`
  - Conditions:
    - When changing `/book/[unitId]`, `/trips/[bookingId]` or the Pay and Pay now actions
    - When changing the Checkout session (`booking-checkout.ts`, its timing or idempotency key) or `BOOKINGS_ENABLED`
    - When testing the booking flow by hand in Stripe test mode
    - When changing the payment branch of `/api/stripe/webhook` or the agent's `stripe-booking-event` job
    - When changing `/dashboard/bookings`, `/trips` or the My trips menu item
    - When changing the host booking page `/dashboard/bookings/[bookingId]`, its cancel with full refund or keep actions, or `booking-refund-events.ts`
    - When changing how a hold past its time reads on `/trips` or `/dashboard/bookings`
    - When changing the host booking page status for a failed or disputed refund (`refundProblemText`, the disputed `eventText`)

- `apps/web/app_docs/ui-shell.md`
  - Conditions:
    - When adding or restyling a page or component in `apps/web` (Radix Themes, `PageHeader`, the centered card)
    - When changing the root layout, the top bar, the account menu markup or the dashboard navigation row
    - When adding a dashboard page that should appear in the navigation (`dashboardNavItems`)
    - When restyling or changing the guest pages (`/stay`, `/chats`, `/book`, `/trips`), the chat bubbles or the trip status badge colours
    - When restyling or changing a host dashboard page or form, `FormMessage`, `FormSelect` or `payoutsStatusColor`
    - When a dashboard component test must drive a Radix Checkbox or Select (`src/testing/radix.ts`)
- `apps/web/app_docs/guest-chats-inbox.md`
  - Conditions:
    - When changing `/chats`, `/chats/[conversationId]`, the conversation list, its previews or the two-pane layout
    - When changing `ChatList`, `ChatHeader` or `MessageBubble`, which the host inbox shares
    - When changing where `startChat` sends the guest or the stay page's "Chat with us" button
    - When changing how a host message is labelled for the guest
- `apps/web/app_docs/stay-listing.md`
  - Conditions:
    - When changing the layout or sections of `/stay/[unitId]`
    - When changing the amenity icons or adding `lucide-react` usage
    - When changing the stay page's booking card or the availability month paging
- `apps/web/app_docs/unit-photos.md`
  - Conditions:
    - When changing unit photo uploads, reordering, alt text or deletion on the host unit page
    - When changing the `unit-photos` bucket, its object paths or its storage policies
    - When changing the stay page photo grid, `images.remotePatterns` or the loopback `unoptimized` rule
- `apps/web/app_docs/analytics.md`
  - Conditions:
    - When adding or changing an analytics event, `capture`, `CaptureOnMount` or the PostHog settings
    - When changing the consent banner, `/privacy`, the `analytics_consent` cookie or what login and sign-out do with it
    - When setting up the PostHog project, or asking why event counts differ from the database
- `apps/web/app_docs/e2e.md`
  - Conditions:
    - When adding or changing an end-to-end flow (`apps/web/e2e/`) or `playwright.config.ts`
    - When changing how the suite runs on a remote target (the staging preview, its bypass cookie, no trace)
    - When changing the CI `e2e` job, or adding a variable to `apps/web/.env.example` (`web-server-env.ts` must set it)
    - When changing `e2e:cleanup` or the `e2e-` names and Stripe connected accounts it deletes
    - When changing a `@stripe` flow or the Stripe key guard (`apps/web/scripts/e2e-stripe-key.ts`)
    - When changing a label, button text or role that a flow uses, or when the `e2e` job fails

## apps/guest-communication-agent

- `apps/guest-communication-agent/AGENTS.md` - always, for any change under that app
- `apps/guest-communication-agent/README.md`
  - Conditions:
    - When you need the stack and what the agent is responsible for

- `apps/guest-communication-agent/ENGINEERING.md`
  - Conditions:
    - When changing the agent loop, a tool or retrieval
    - When adding or changing an Inngest function, a step or a sweeper
    - When choosing between the agent or tenant token and the service role
    - When changing observability, `src/instrumentation.ts` or the production boot checks

- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
  - Conditions:
    - When changing the tenant agent in `src/tenant-agent/` or its Inngest functions (`guest-reply`, `guest-reply-sweeper`, `reservation-sweeper`)
    - When minting or verifying the agent token, or generating or rotating the signing key
    - When changing `save_assistant_reply`, the sweeper or the fallback reply
    - When changing why a run skips a message (`SkipReason`, including `sent_to_host`)
    - When changing the reply model's tool choice or the structured final reply (`reply-model.ts`, `reply-tool.ts`)
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md`
  - Conditions:
    - When changing the embedding job (`embed-kb-entry`), the `kb-embedding-sweeper`, `match_kb` or the `search_knowledge_base` tool
    - When minting a tenant token (no `conversation_id`)
    - When changing who may write `kb_document` columns
    - When changing a `kb/changed` event id or anything that relies on Inngest's event dedupe
- `apps/guest-communication-agent/app_docs/tenant-agent-escalate-to-host.md`
  - Conditions:
    - When changing the `escalate_to_host` tool, `AgentStore.escalate` or the per-turn escalation guard
    - When changing the prompt rule for questions the agent cannot answer
    - When writing an agent integration test that needs its own tenant (`fixture-tenant.ts`)
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
  - Conditions:
    - When changing the `outbox` table, its triggers, `claim_outbox` or the email context functions (`outbox_host_question_email`, `outbox_guest_answer_email`)
    - When adding a new email kind (M4 booking emails reuse this outbox)
    - When changing `mark_messages_read`, `message.read_at` privileges, or the email providers and their env vars
    - When changing the claim's lease or attempts limit, or the production email provider requirement
    - When setting up a Vercel preview or production environment for the agent
    - When writing a test that calls `claim_outbox` while a local worker may be running (`only_tenant`, `as_of`)
    - When changing the booking confirmation emails (`guest_booking_confirmed`, `host_new_booking`)
    - When changing the `host_payout_blocked` email or `outbox_payout_blocked_email`
    - When changing the `host_booking_conflict` or `guest_booking_cancelled` emails
    - When changing the `host_refund_disputed` email or `outbox_refund_disputed_email`
    - When changing the `host_questions_waiting` digest, its schedule (`queue_waiting_question_reminders`), `outbox_questions_waiting_email` or the `waiting-questions-reminder` job
    - When changing the `host_kb_review` email, `queue_kb_review_emails`, `outbox_kb_review_email` or the `kb-review-email` job
    - When changing the guest message preview in host emails (`messagePreview`)
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
  - Conditions:
    - When changing the tenant agent's prompt, model or tools and you need to know whether it regressed
    - When adding an eval case or fixture tenant
    - When reading or updating `evals/baseline.json`
    - When adding an `availability` case or a fixture `calendar` / `pricePeriods`
    - When changing how `--check` compares with the baseline (`compareToBaseline`)
    - When adding a case with `bookingLinks` or a fixture unit with `bookable`
    - When `--check` fails on a drop that looks like noise, or exits 2 on a malformed `evals/baseline.json`
- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`
  - Conditions:
    - When changing the LLM traces sent to PostHog (`src/tenant-agent/reply-traces.ts`, `src/analytics/ai-capture.ts`) or the online evals that read them
    - When changing `src/judges/`, `eval_candidate`, `tenant.eval_consent` or the `eval_judge` purpose
    - When exporting candidates with `eval:export-candidates`

- `apps/guest-communication-agent/app_docs/ical-import-sync.md`
  - Conditions:
    - When changing the iCal scheduler, the per-feed sync, the fetcher, the SSRF guard or the parser (`src/ical/`)
    - When changing the backoff, the empty-feed hold or the failing-feed email
    - When debugging a calendar feed that does not sync
    - When changing how `onFailure` fences a failed run
    - When changing the `ical-feed-sync` concurrency limits or `INNGEST_PLAN_MAX_CONCURRENCY`, or when Inngest Cloud rejects the app sync
    - When changing `conflicts=` or `echo=` in the sync log line, or testing a conflict by hand with `conflict-sample.ics`

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  - Conditions:
    - When changing the `check_availability` or `get_quote` tools, the stale calendar rule or the availability rules and date table in the prompt
    - When changing `check_availability`, `quote_stay`, `public_busy_days` or the busy-range merge in SQL, including adding `booking` rows (M4) or seasonal prices (M3.3)
    - When the agent states a wrong availability or price, or the `/stay/[unitId]` busy calendar looks wrong
    - When changing `private.unit_busy_rows`, `private.unit_busy_runs`, `get_public_unit.timezone` / `has_calendar_feeds` or the stay page's unconfirmed calendar notice
    - When changing the availability guard (`availability-guard.ts`, the stay parser `stay-text.ts`), the structured claims (`send_reply`, `availability_claims`, `reply-tool.ts`) or which replies need a `check_availability` call, the guest's own stays (`ownStays`, `conversation_guest_stays`), the structured-data warning or the too-many-claims log, or the reply output limit and its `-length` retry, or `require_parameters` / `openrouterToolChoice` in `src/lib/openrouter.ts` (which OpenRouter calls require every parameter), or the `cannot_check` claim value
    - When changing the booking link at the end of `get_quote` (`booking-link.ts`, `BOOKINGS_ENABLED`) or `unit_bookable`

- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`
  - Conditions:
    - When changing the reply output check, `kb_document.secret` or `unit-secrets.ts`
    - When a guest reply was withheld or a host asks why a reply became "The host has been asked"
    - When changing how property-wide entries reach the model
    - When the agent refuses a guest asking about another unit's code without searching first, or the other-unit prompt rule changes
    - When changing `match_kb_private_shared` or the private shared entry rule

- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md`
  - Conditions:
    - When changing the `booking-hold-sweeper` cron, `booking-refund` or how `stripe-booking-event` handles `checkout.session.expired`
    - When a guest paid after the hold expired (reconfirm or refund) or got a `guest_booking_refunded` email
    - When touching `confirm_booking_from_sweeper`, `claim_expired_holds` or `payment_after_expiry` rows
    - When changing the refund re-send of the sweeper (`claim_stale_refunds`, `refund_resent`) or a host cancel's refund was not sent
    - When one failing booking blocks the sweep, or when changing `checkBooking`, the sweeper failure backoff or when the refund event is sent
    - When changing the `host_payment_check_stuck` alert or the sweeper's `rawType`/`code` logging
    - When a refund meets a charge already refunded (fully or partly) or disputed in Stripe, or when changing `createOrReuseRefund`, `RefundStripe.charge` or `recordDisputed`

- `apps/guest-communication-agent/app_docs/booking-transfers.md`
  - Conditions:
    - When changing the `booking-transfers` cron or how the host share is transferred to the Connect account
    - When a host was not paid after check-out, was paid twice, or got a `host_payout_blocked` email
    - When touching `claim_due_transfers`, `record_transfer` or the transfer idempotency and group-mismatch guards
    - When changing the charge check before a transfer, the group lookup order or the `failed` state after 3 attempts
    - When changing which reconcile errors count toward `failed` (`NonRetriableError` name check) or a booking stays `pending` after a Stripe outage

- `apps/web/app_docs/analytics.md` (the `booking_paid` part)
  - Conditions:
    - When changing `src/analytics/booking-paid.ts` or the `trackPaid` step of `stripe-booking-event`
    - When a paid booking is missing in PostHog

- `apps/guest-communication-agent/app_docs/inngest-executions-budget.md`
  - Conditions:
    - When adding or changing a scheduled Inngest function, its schedule or its empty-run check
    - When Inngest usage nears the plan's monthly limit
    - When a scheduled job does not run on a Vercel Preview

---

## packages/dev-stack

- `packages/dev-stack/AGENTS.md` - always, for any change under that package
- `packages/dev-stack/app_docs/one-command-local-dev.md`
  - Conditions:
    - When changing root `yarn dev`, its preflight checks or its Supabase steps
    - When adding a local service (iCal sync worker, Stripe CLI forwarding) to `SERVICES`
    - When `yarn dev` refuses to start with a signing key, env file or port message

---

## packages/test-utils

- `packages/test-utils/AGENTS.md` - always, for any change under that package
- `packages/test-utils/README.md`
  - Conditions:
    - When a test in `apps/web` or `apps/guest-communication-agent` needs a helper the other app's
      tests also use
    - When changing how an integration test probes the local stack (`probeFetch`)

---

## packages/unit-names

- `packages/unit-names/AGENTS.md` - always, for any change under that package
- `packages/unit-names/README.md`
  - Conditions:
    - When changing how unit names are normalised or split into words
    - When changing `kb-warnings.ts` or `unit-secrets.ts` name matching

---

## Cross-cutting constraints

- `.adw/project.md`
  - Conditions:
    - When running or changing anything the ADW toolkit does in this repository (its slash commands in `.claude/commands/` read this file first: workspaces, install, build and test commands, reserved ports, protected actions, where plans and docs go)
    - When a change moves a port, adds a workspace, renames a script, or changes an env file the toolkit must copy into a worktree: the profile must change in the same pull request
    - IMPORTANT: the nine `##` headings and their order are a contract with the toolkit (`adws/PROFILE.md`); never rename or reorder them

- `supabase/config.toml`
  - Conditions:
    - When changing local database configuration
    - The local Supabase is this project's own Docker database (`project_id = "host-issebya"`, ports 54530 to 54539; never change them). It holds no real data: plans may run `yarn supabase start`, `yarn supabase db reset` and `yarn supabase test db` against it, as `.adw/project.md` Tests prescribes
    - IMPORTANT: never plan `supabase link`, `supabase db push`, or any `supabase` command with `--linked` or `--db-url`; this repository is not linked to a hosted project. The only two exceptions are `.github/workflows/migrations.yml` (production) and `.github/workflows/staging-e2e.yml` (staging, only `STAGING_SUPABASE_DB_URL`), which GitHub runs

- `docs/staging.md`
  - Conditions:
    - When changing `.github/workflows/staging-e2e.yml`, `scripts/check-staging-secrets.sh`, `scripts/check-staging-grants.sh`, `scripts/print-local-grants.sh` or `scripts/wait-for-vercel-preview.sh`
    - When creating a hosted Supabase project or restoring a backup into a new one: it needs the default grants (step 1, "Default grants")
    - When adding a Stripe webhook event or endpoint: staging has its own (section 5)
    - When a `staging-migrate`, `staging-e2e` or `staging-cleanup` job fails or skips
    - When adding an environment variable to either app: its Preview value belongs in the tables there, and a unit test in `packages/dev-stack` fails until it is

- `scripts/check-no-em-dash.sh` (read the file header)
  - Conditions:
    - When a plan or spec needs to check the no-em-dash rule: run `yarn check:em-dash`, never a recursive grep
    - When changing lefthook pre-commit or the CI `check` job
