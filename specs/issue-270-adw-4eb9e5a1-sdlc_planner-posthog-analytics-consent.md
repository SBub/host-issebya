# Feature: Product analytics with PostHog, an EU consent banner and booking funnel events

## Metadata

issue_number: `270`
adw_id: `4eb9e5a1`
issue_json: ``{"number":270,"title":"Product analytics: PostHog with an EU consent banner, booking funnel events","body":"## Goal\n\nThere is no product analytics. Booking intent, the booking funnel and the effect of slow host answers cannot be measured, so product decisions (reminders, pricing, a response-time badge) have no numbers. Owner decision: **PostHog, with an EU consent banner**. Analytics is for learning only: no email, booking or money flow may depend on it.\n\n## Do\n\n1. **Setup, off by default.** `posthog-js` in `apps/web`, `posthog-node` where the server sends events. Configuration: `NEXT_PUBLIC_POSTHOG_KEY` (a PostHog project key, public by design) and `NEXT_PUBLIC_POSTHOG_HOST` (default `https://eu.i.posthog.com`). When the key is missing, nothing loads and nothing is sent (local, tests, CI). Add both to the env example files with an empty key.\n2. **Consent banner** (Radix, small, bottom of the page, guest and host pages): \"We use analytics to improve the site. Accept / Decline\", with a link to a short privacy note page. The choice is stored in a first-party cookie (readable by the server) and, for a signed-in user, on their profile (new column, for example `analytics_consent` with `granted | denied | null` and the time). The choice can be changed from the account menu.\n3. **Three states:**\n   - no choice yet, and **Declined**: PostHog runs cookieless (`persistence: 'memory'`, `person_profiles: 'identified_only'`, no `identify`), so events are counts only and nothing is stored on the device;\n   - **Accepted**: persistence on (`localStorage+cookie`) and `identify(<internal user id>)` after login. Never send email, name, phone, message text or prices as person properties.\n4. **One typed capture helper** (`lib/analytics.ts`) with a fixed list of event names and allowed properties (ids, counts, dates as `YYYY-MM-DD`, booleans), so a call with any other property fails the type check. Events:\n   - guest: `unit_viewed` (unit_id), `dates_selected` (unit_id, nights), `availability_checked` (unit_id, available), `booking_page_opened` (unit_id), `question_asked` (unit_id, conversation_id), `chat_limit_hit` (unit_id);\n   - host: `unit_created`, `price_preview_used`, `kb_entry_saved`, `inbox_answered` (question age in minutes), `plan_upgrade_started`;\n   - server: `booking_paid` (unit_id, nights) sent from the Stripe payment webhook path after the booking is confirmed, never from the browser. It uses the same internal user id as `identify` when that user's stored consent is `granted`, otherwise an anonymous event. Its event `uuid` is derived from the booking id (for example a UUIDv5), so a webhook delivered twice is counted once. A PostHog failure is logged and never fails the webhook.\n5. **Docs:** `apps/web/app_docs/analytics.md`: the three states, the event list with properties, where each is sent, and the rule \"analytics decides, the database delivers\".\n\n## Rules\n\n- Tests: with no key nothing is initialised; with no consent or Declined no `identify` and memory persistence; Accept switches to persistence and identifies by internal id; the helper rejects unknown properties (type test); `booking_paid` is sent once for a repeated webhook and never blocks it.\n- No analytics call in any database function, outbox email decision or booking path except the fire-and-forget `booking_paid` after confirmation.\n- Radix Themes; no Tailwind. No em-dashes. Never touch a hosted Supabase project.\n"}``

## Feature Description

PostHog product analytics for guests, hosts and paid bookings. It is off unless a project key is set. A small banner asks for consent. Without consent the SDK keeps everything in page memory, so events are counts only. With consent it stores its id on the device and identifies the login by its internal id. Browser events go through one typed helper; `booking_paid` is sent by the server after the payment webhook confirms the booking. Nothing in the product depends on analytics.

## User Story

As the owner of the platform
I want to see the booking funnel and how hosts use the product, with each visitor's consent respected
So that decisions on reminders, pricing and a response-time badge rest on numbers

## Problem Statement

There are no numbers for booking intent, funnel drop-off or slow host answers. The database records bookings, but not views, selected dates or checks (design D5 sends those to PostHog). EU visitors must be able to accept, refuse and later change their choice, and nothing may be stored on the device before they accept.

## Solution Statement

- **Browser:** `apps/web/src/lib/analytics.ts` owns the typed event list and the only `posthog-js` import (dynamic, only with a key). Server components pass the config, the consent and the user id down as props; one client component applies them.
- **Consent:** a first-party cookie for this browser, plus a new `public.user_profile` row for a login. The profile wins when it holds a choice.
- **Server:** the web webhook route only verifies the Stripe event and hands it to Inngest. The booking is confirmed in the agent's `stripe-booking-event` job, so `posthog-node` and `booking_paid` live in `apps/guest-communication-agent`.

### Decisions the implementer must keep

1. **A new table, not a column on `guest`.** There is no shared profile table. `guest` exists only for logins that travel: creating one for a host would switch on the guest menu (`hasGuestProfile`), and hosts can read the `guest` rows of their conversations, so they would see a guest's consent. `public.user_profile` has one row per login, readable only by that login and the service role. It has no `tenant_id`, for the same reason `guest` has none.
2. **Effective choice = profile choice, else cookie.** At login (`verifyCode`), a profile choice is copied to the cookie; with no profile choice, the cookie's choice is saved to the profile. Sign-out deletes the cookie, so the next person on a shared device is asked again and never inherits the choice. None of this may block login or logout: failures are logged.
3. **No key means no banner and no menu item.** There is nothing to consent to. `/privacy` still opens.
4. **Every change of consent or user starts a new identity.** Call `reset()` before switching, so events from before Accept are never tied to the person, and withdrawal removes the stored id. Do not reset on a normal page load with stored consent, or every load would look like a new visitor.
5. **`booking_paid` is sent only for the outcomes `confirmed` and `reconfirmed`.** A repeated webhook returns `duplicate` or `already_confirmed`, so nothing is sent. The UUIDv5, the Stripe event time as `timestamp` and a stable distinct id cover a retry of the send itself.
6. **A booking confirmed by the hold sweeper is not counted.** The issue limits the event to the webhook path. Write this small undercount in the docs; the database remains the source for the number of bookings.
7. **Only our events.** Autocapture, page views, replay, surveys, flags, heatmaps, web vitals and exception capture are off.

### Event definitions

| event                  | properties                   | fires when                                                                                     | where                                             |
| ---------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `unit_viewed`          | `unit_id`                    | the stay page mounts, except for a member of the unit's tenant                                 | `stay/[unitId]/page.tsx`                          |
| `dates_selected`       | `unit_id`, `nights`          | a pick completes the range (check-in and checkout set)                                         | `booking-card.tsx`                                |
| `booking_page_opened`  | `unit_id`                    | the booking page mounts with a valid stay, except for the unit's own host                      | `book/[unitId]/page.tsx`                          |
| `availability_checked` | `unit_id`, `available`       | the booking page shows its result (`page.bookable`); skipped for the caller's own hold or unit | `book/[unitId]/page.tsx`                          |
| `question_asked`       | `unit_id`, `conversation_id` | a guest message is stored (`sent`)                                                             | `chat-thread.tsx`                                 |
| `chat_limit_hit`       | `unit_id`                    | a message or a new conversation is refused as `limited`                                        | `chat-thread.tsx`, `stay-chat-panel.tsx`          |
| `unit_created`         | none                         | the unit page opens after a successful create                                                  | `dashboard/units/[unitId]/page.tsx`               |
| `price_preview_used`   | none                         | the first valid amount in "I want to receive", once per mounted form; never the amount         | `unit-price-fields.tsx`                           |
| `kb_entry_saved`       | none                         | an entry is created, updated or saved as a split draft; not the inbox's FAQ checkbox           | `kb-form.tsx`, `properties/[propertyId]/page.tsx` |
| `inbox_answered`       | `question_age_minutes`       | the answer is saved                                                                            | `inbox-live-refresh.tsx`                          |
| `plan_upgrade_started` | none                         | the host submits "Upgrade to Pro"                                                              | `plan-forms.tsx`                                  |
| `booking_paid`         | `unit_id`, `nights`          | the webhook job confirms the booking                                                           | agent, `src/analytics/booking-paid.ts`            |

The "Check availability" button only navigates (through login when needed), and `/book` computes the result. That is why `availability_checked` is sent there.

## Relevant Files

Use these files to implement the feature:

**Read first**

- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`, `docs/conditional-docs.md`
- `docs/design/multi-tenant.md`: D2 (isolation tests), D4 (service role jobs), D5 (page views and clicks go to PostHog)
- `apps/web/app_docs/ui-shell.md`, `login.md`, `guest-booking.md`, `stay-listing.md`, `guest-messages.md`, `host-inbox.md`, `host-content-edits.md`, `host-billing.md`, `integration-test-fixture.md`: each covers a file changed here
- `supabase/app_docs/guest-conversation-agent-rls.md`: the login-level `guest` row and the agent token

**Database**

- `supabase/tests/rls_enabled.test.sql`: gets the new table; `supabase/tests/00000-test-helpers.sql` has the login helpers

**Web**

- `src/app/layout.tsx`, `account-menu.tsx`, `header-nav.tsx`, `profile-menu.tsx`: analytics root, banner, menu item
- `src/app/account/actions.ts`, `src/app/login/actions.ts`, `src/app/login/page.tsx`: consent at sign-out and login, privacy link
- `src/lib/env.ts`, `src/lib/routes.ts`: config reader, `privacyPath`, return paths
- `src/app/stay/[unitId]/page.tsx`, `booking-card.tsx`, `stay-chat-panel.tsx`; `src/app/book/[unitId]/page.tsx`; `src/app/chats/[conversationId]/page.tsx`, `chat-thread.tsx`: guest events
- `src/app/dashboard/units/actions.ts`, `units/[unitId]/page.tsx`, `kb/actions.ts`, `kb-form.tsx`, `properties/[propertyId]/page.tsx`, `unit-price-fields.tsx`, `inbox/inbox-live-refresh.tsx`, `plan/plan-forms.tsx`: host events
- `.env.example`, `package.json`, `README.md`

**Agent**

- `src/bookings/stripe-booking-event.ts`: the confirmation, where `booking_paid` is triggered
- `src/lib/supabase.ts` (`createAdminClient`), `.env.example`, `package.json`
- `tests/bookings/stripe-booking-event.unit.test.ts`, `stripe-booking-event.integration.test.ts`

**Root**

- `turbo.json`: both variables join `build.env`, because Next inlines them and the build cache must depend on them

### New Files

- `supabase/migrations/<timestamp>_user_profile_analytics_consent.sql`, `supabase/tests/user_profile.test.sql`
- `apps/web/src/lib/analytics.ts`, `analytics.unit.test.ts`, `apps/web/src/app/analytics/analytics-storage.dom.test.tsx`
- `apps/web/src/lib/analytics-consent.ts` (pure) and `analytics-consent.unit.test.ts`
- `apps/web/src/lib/analytics-consent-store.ts` (server) and `analytics-consent-store.unit.test.ts`
- `apps/web/src/app/analytics/actions.ts`, `actions.unit.test.ts`, `analytics-root.tsx`, `analytics-client.tsx`, `consent-banner.tsx`, `consent-buttons.tsx`, `consent-banner.dom.test.tsx`, `capture-on-mount.tsx`, `capture-on-mount.dom.test.tsx`
- `apps/web/src/app/privacy/page.tsx`
- `apps/web/tests/integration/analytics-consent.integration.test.ts`
- `apps/guest-communication-agent/src/analytics/booking-paid.ts`, `tests/analytics/booking-paid.unit.test.ts`
- `apps/web/app_docs/analytics.md`

## Implementation Plan

### Phase 1: Foundation

Dependencies, environment variables, the `user_profile` table with its RPC and isolation tests, and the consent helpers.

### Phase 2: Core Implementation

The typed helper and SDK lifecycle, the banner, the privacy page, the menu item, and the server-side `booking_paid`.

### Phase 3: Integration

Wire each event into its screen, connect consent to login and logout, then docs and full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Dependencies and environment

- `yarn workspace web add posthog-js` and `yarn workspace guest-communication-agent add posthog-node`.
- Add to both `.env.example` files, with a comment (public project key, empty means off, the agent needs the same values for `booking_paid`): `NEXT_PUBLIC_POSTHOG_KEY=` and `NEXT_PUBLIC_POSTHOG_HOST=https://eu.i.posthog.com`.
- Add both names to `tasks.build.env` in `turbo.json`. Do not add them to `TEST_ENV_KEYS` in `apps/web/vitest.config.ts` or to dev-stack's required variables.
- In `apps/web/src/lib/env.ts` add `posthogConfig(): { key: string; host: string } | null`: read at call time, trimmed; null without a key; the EU host by default.

### 2. Database: `user_profile`

- `yarn supabase migration new user_profile_analytics_consent`. Never edit an applied migration.
- Table `public.user_profile`: `user_id uuid primary key references auth.users (id) on delete cascade`, `analytics_consent text null check (analytics_consent in ('granted', 'denied'))`, `analytics_consent_at timestamptz null`, `created_at timestamptz not null default now()`, and a check that the choice and its time are both null or both set. Comment the table and columns.
- Enable RLS. One policy: `select to authenticated using (user_id = (select auth.uid()))`. Revoke all from `anon` and `authenticated`, then grant `select` to `authenticated`. There are no direct writes.
- `public.set_analytics_consent(consent text) returns void`: `security definer`, `set search_path = ''`. It raises `42501` without `auth.uid()`, refuses null or any other value with `22023`, and upserts the caller's row with `now()`. Revoke from `public` and `anon`; grant execute to `authenticated`.
- `supabase/tests/user_profile.test.sql`: the schema and checks; a user sets, changes and reads their own choice and its time; another user, a host whose tenant has a conversation with that guest, an agent token and anon read nothing; direct insert, update and delete are refused; anon and an agent token cannot call the RPC; invalid and null values are refused; deleting the auth user deletes the row.
- Add `has_table` for `user_profile` to `rls_enabled.test.sql` and raise its plan count.

### 3. Consent helpers

- `analytics-consent.ts` (pure): `type AnalyticsConsent = "granted" | "denied"`, `ANALYTICS_CONSENT_COOKIE = "analytics_consent"`, `parseConsent(value: unknown)` (anything else is null), `effectiveConsent(profile, cookie)`, and the cookie options: `path: "/"`, `sameSite: "lax"`, `httpOnly: true`, `secure` in production, `maxAge` 180 days.
- `analytics-consent-store.ts` (server):
  - `loadAnalyticsState(supabase)` returns `{ consent, userId, askable }`. On a database error, log the code and return consent null with `askable: false`: the page renders, runs cookieless and shows no banner.
  - `saveProfileConsent(supabase, consent)` calls the RPC.
  - `syncConsentAtLogin(supabase)` applies decision 2 and never throws.
- Unit tests for parsing, precedence, both sync directions, and a database error that does not throw.

### 4. The typed helper and SDK lifecycle

- `src/lib/analytics.ts` exports a type map with exactly the 11 browser events of the table above. `booking_paid` is not in it, so the browser cannot send it.
- `capture(event, properties)`: events without properties take no second argument. Reject extra keys for variables as well as literals, for example with `P & Record<Exclude<keyof P, keyof AnalyticsEvents[E]>, never>`. It never throws.
- `configureAnalytics({ config, consent, userId })`:
  - With `config` null: drop queued events, never import `posthog-js`, ignore later captures.
  - Otherwise import `posthog-js` once with `await import`. Events captured before it is ready wait in a small bounded queue (effects of child components run before the root's). State changes during the import apply the latest state. A failed import (an ad blocker) drops the queue silently.
  - Init options: `api_host`, `person_profiles: "identified_only"`, `persistence` (`"localStorage+cookie"` when granted, else `"memory"`), `cross_subdomain_cookie: false`, `autocapture: false`, `capture_pageview: false`, `capture_pageleave: false`, `disable_session_recording: true`, `disable_surveys: true`, `advanced_disable_flags: true`, `disable_external_dependency_loading: true`, and the options that turn off heatmaps, dead clicks, rage clicks, performance and exception capture. Check each name against the installed types.
  - Before a not-granted init, remove leftovers of an earlier consent: the `ph_<key>_` entries in local and session storage and the `ph_<key>_posthog` cookie.
  - Granted with a user: `identify(userId)` with no properties. Granted without a user: if the stored state is still identified, `reset()`.
  - On a change of consent or user after init: `reset()`, then `set_config({ persistence })`, then `identify` when granted with a user. An unchanged state does nothing.
- `before_send` cuts `?` and `#` with everything after them from every URL value in `properties`, `$set` and `$set_once`. `/login?next=` and `/book?from=` must not leave the browser with their query.
- `analytics.unit.test.ts` (mocked `posthog-js`): no key means no import and no init; null and denied give memory persistence and no `identify`; granted with a user persists and calls `identify` with exactly the id; Accept calls `reset`, `set_config`, `identify` in that order; Decline after Accept resets and returns to memory; queued events are sent once; URLs are cut. Type tests use `// @ts-expect-error` for an unknown property, an unknown event, a missing property, a wrong type, an extra key in a variable, and `booking_paid`. `yarn turbo run typecheck` enforces them, since tests are in the tsconfig.
- `analytics-storage.dom.test.tsx` uses the real SDK with a stubbed network: cookieless capture leaves `document.cookie`, `localStorage` and `sessionStorage` empty; Accept stores; Decline empties them again.

### 5. Banner, privacy page and menu

- `analytics/actions.ts`: `setAnalyticsConsent(choice)` validates the value, sets the cookie, saves the profile for a signed-in user and calls `revalidatePath("/", "layout")`. If the profile save fails, log it and return an error so the UI says the choice was not saved; set the cookie only after the profile save succeeds, so the two never disagree.
- `analytics-root.tsx` (server, inside `Theme` in the root layout) calls `createClient()` and `loadAnalyticsState`, then renders `AnalyticsClient` and, when a key is set, `askable` is true and there is no choice, `ConsentBanner`. `AnalyticsClient` renders nothing and calls `configureAnalytics` in an effect (the SDK is an external system).
- `consent-banner.tsx`: `role="region"`, `aria-label="Analytics consent"`, the text "We use analytics to improve the site.", a "Privacy" link, and Accept and Decline with the same size and variant, so refusing is as easy as accepting. No focus trap and no page block.
- Position: fixed, `zIndex` 15 (above the chat button's 10, below the chat panel's 20). From `sm` up: bottom left, at most 440px wide. On a phone: full width with 16px margins and `bottom: 88px`, so "Chat with us" stays usable.
- `/privacy`: `PageHeader` and a short plain note: what is counted, what is stored only after Accept, that no email, name, phone, message text or price is sent, that PostHog processes the data in the EU, and how to change the choice. With a key it shows the current choice and the same buttons (`consent-buttons.tsx`).
- Add `privacyPath` to `routes.ts`. Add "Analytics choice" to the profile menu, linking there, only with a key; pass the flag through `AccountMenu` and `HeaderNav`. Add a small "Privacy" link on the login card and at the end of the home page, so a logged-out visitor can change the choice too.
- `signOut` deletes the consent cookie. `verifyCode` calls `syncConsentAtLogin` after the code is accepted and before the redirect.
- Tests: the banner's text, link and both choices, and the error line; the action with a signed-in user, a visitor, an invalid value and a failed save; the menu item with and without a key.

### 6. Guest events

- `capture-on-mount.tsx`: a client component taking a typed event and its properties. It captures once per mount, guarded by a ref because Strict Mode runs effects twice, and renders nothing. An optional `clearParam` removes that query parameter with `window.history.replaceState`.
- Stay page: `unit_viewed` unless `ownUnit`. `BookingCard`: `dates_selected` with `nightsBetween` when a pick completes the range.
- Booking page: `booking_page_opened` and `availability_checked`, the second keyed by stay and result, so a recheck that changes the answer is sent. Do not touch `payForStay`, `PayForm` or any trip action.
- `ChatThread` gets `unitId: string | null` from both callers. After `deliver`: `sent` captures `question_asked`, `limited` captures `chat_limit_hit`; nothing without a unit id. `StayChatPanel` captures `chat_limit_hit` when opening a chat is limited.

### 7. Host events

- `createUnitAction` and `createKbAction` redirect, so the browser never sees the success. Redirect to `unitPath(id)?created=1` and `propertyPath(id)?kb=saved`, built by helpers in `routes.ts`. The two pages read `searchParams` and render `CaptureOnMount` with `clearParam` on an exact match, so a reload does not count twice. Update the action tests' expected paths.
- `KbForm`: capture `kb_entry_saved` when the update action or a split draft returns `saved`.
- `InboxLiveRefresh.answerAction`: on `saved`, capture `inbox_answered` with whole minutes since `question.created_at`, never negative.
- `UnitPriceFields` and `UpgradeForm`: as in the event table. The upgrade event fires on submit, before the browser leaves for Stripe.
- Extend the existing DOM tests with a mocked `@/lib/analytics`: exact arguments, nothing on errors, and no amount in `price_preview_used`.

### 8. Server event `booking_paid`

- `src/analytics/booking-paid.ts` in the agent:
  - `bookingPaidEventId(bookingId)`: UUIDv5 (SHA-1 from `node:crypto`) of `booking_paid:<booking id>` under a fixed namespace constant.
  - A loader with the service client: `property_unit_id`, `start_date`, `end_date`, the guest's `user_id`, and that user's `analytics_consent`.
  - `sendBookingPaid({ bookingId, paidAt })`: returns without a key, before any database read. It sends only `unit_id` and `nights`, with `uuid` and `timestamp: paidAt` (the Stripe event's `created`). When consent is `granted`, `distinctId` is the auth user id. Otherwise `distinctId` is the event uuid with `options: { process_person_profile: false }`, so the payload holds no user, guest or booking id.
  - Use `captureImmediate` with a 3 second `requestTimeout` and one retry, and an overall time limit. Log failures from both a rejection and the client's `error` event, with the booking id and error name only. It never throws.
- `applyBookingPaymentEvent` takes a new dependency `trackPaid(bookingId, paidAt)`. Call it last, after the outcome is logged, only for `confirmed` and `reconfirmed`, inside a try/catch that warns and still returns the outcome. The Inngest function passes `step.run("analytics-booking-paid", ...)`, so a replay does not send again.
- Do not touch the hold sweeper, the outbox, any booking RPC or the web webhook routes.
- Unit tests: the UUIDv5 function against the RFC 9562 vector (DNS namespace, `www.example.com`, `2ed6657d-e927-568b-95e1-2665a8aea6a2`) and stable per booking; no key means no read and no send; the granted, denied and missing-consent payloads; a rejected, failing or hanging client resolves within the limit; each outcome calls `trackPaid` or not; a throwing `trackPaid` still returns `confirmed`.
- Integration test: extend `stripe-booking-event.integration.test.ts` so the first delivery tracks once, and the redelivery and a second event id track nothing. Also run the loader against the local stack with consent granted and with no profile row.

### 9. Web integration test

- `analytics-consent.integration.test.ts` on a fixture tenant: a user saves, changes and reads their consent; another user cannot read it; anon is refused. Clean up with `cleanupFixture`, as `apps/web/AGENTS.md` requires.

### 10. Browser review notes (no E2E suite exists)

- The profile says E2E is none and ADW may not start `web`, so no spec and no screenshots: the DOM tests and the diff are the evidence. When a person checks it with a test key, open `/`, `/stay/<unitId>`, `/privacy` and `/dashboard` at 375px and 1280px. The banner must not cover "Chat with us", and must be gone after either choice and after a reload.

### 11. Documentation

- `apps/web/app_docs/analytics.md`: the three states, where the choice is stored and which one wins, the event table with the place each is sent, how to add an event, what is never sent, the sweeper undercount, and the rule "analytics decides, the database delivers": analytics informs decisions, while emails, bookings and money depend only on the database.
- In the same doc, the PostHog project setup a person must do: an EU project, and "Discard client IP data" turned on, since the SDK cannot prevent the IP from reaching PostHog.
- Add its entry at the end of the `apps/web` section in `docs/conditional-docs.md`, and a pointer in the agent's and `supabase` sections. Update `apps/web/README.md` (`/privacy`, the variables), `ui-shell.md` (banner, menu item), `login.md` (consent at login and sign-out), and `docs/design/multi-tenant.md` (`user_profile`, one row per login, no `tenant_id`).

### 12. Validate

- Run every command under `Validation Commands` and fix what fails.

## Testing Strategy

### Unit Tests

Consent parsing and precedence, the SDK lifecycle with a mocked `posthog-js`, the consent action, login and sign-out, the redirect paths, and `booking_paid` with a fake client. Type tests run through the type check.

### Test Coverage

- `analytics.unit.test.ts` (Vitest unit): catches loading without a key, `identify` without consent, a wrong Accept order, and URLs sent with their query.
- `@ts-expect-error` cases (typecheck): catch a helper that accepts an unlisted property such as an email or a price.
- `analytics-storage.dom.test.tsx` (Vitest jsdom, real SDK): catches an SDK upgrade that stores something on the device without consent.
- `consent-banner.dom.test.tsx`, `capture-on-mount.dom.test.tsx` and extended component tests (Vitest jsdom): catch a missing choice, a double count and an event sent on failure.
- `booking-paid.unit.test.ts` and `stripe-booking-event.unit.test.ts` (Vitest unit): catch an analytics failure that fails the job, and a user id sent without consent.
- `stripe-booking-event.integration.test.ts` (Vitest, local Supabase): catches a repeated webhook counted twice.
- `analytics-consent.integration.test.ts` (Vitest, local Supabase) and `user_profile.test.sql` (pgTAP): catch one login reading or writing another's consent.
- No test for the docs, the env examples and `turbo.json`: they have no behaviour of their own.

### Edge Cases

- Consent changes while the SDK is still loading, or the SDK is blocked.
- Accept while logged out, then login; the profile already says Declined.
- Consent withdrawn on another device while this browser still holds stored ids.
- Sign-out on a shared device, then another person logs in.
- The profile read fails: the page renders, cookieless, without the banner.
- The conversation's unit was deleted, so there is no unit id.
- A late payment (`reconfirmed`), a refused payment (`refund_required`), a redelivery (`duplicate`).
- PostHog is down or hangs while a payment is processed.

## Acceptance Criteria

- Without `NEXT_PUBLIC_POSTHOG_KEY`, `posthog-js` is never loaded, no request is made, and no banner or menu item shows.
- With no choice or Declined, cookies, local storage and session storage hold nothing from PostHog, and `identify` is never called.
- Accept turns on persistence and identifies by the auth user id with no person properties. Decline afterwards removes the stored data.
- The choice is in the cookie and, for a signed-in user, in `user_profile` with its time. It can be changed through the account menu, and by a logged-out visitor on `/privacy`.
- No other user, host, agent token or anonymous caller can read a person's consent.
- A call with an unlisted event or property fails `typecheck`, and `booking_paid` cannot be sent from the browser.
- All 12 events fire as defined in the table, and only then.
- A webhook delivered twice gives one `booking_paid`. A PostHog failure is logged, and the job still returns its outcome.
- No analytics call exists in a database function, an outbox decision or the booking path, other than `booking_paid` after confirmation.
- All validation commands pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn install --immutable` - the lockfile matches the two new dependencies
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types, including the type tests of the helper
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule
- `yarn prettier --check .` - formatting
- `yarn knip` - no unused exports, files or dependencies
- `yarn check:em-dash` - no em-dash in tracked files (stage new files first)
- `yarn supabase start` - the local database, idempotent
- `yarn supabase db reset` - applies the new migration to the local database only
- `yarn supabase test db` - pgTAP, including `user_profile` isolation
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, DOM and integration tests, run after the reset so the integration tests see the new table
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build without a PostHog key

## Notes

- New libraries: `posthog-js` (web) and `posthog-node` (agent). On 2026-12-23 the latest versions were 1.467.8 and 6.13.4. `posthog-node` needs Node 22.22 or later; the repository pins 24.14.0. The agent's `engines` field says `>=22.13.0`: raise it to `>=22.22.0`.
- Checked in the source of posthog-js 1.467.8: with `persistence: "memory"` it does not use session storage, and `set_config({ persistence })` moves the current properties to the new store and clears the old one. That move is why `reset()` must come first.
- PostHog's docs promise only eventual deduplication by `uuid`. Not sending on a repeated webhook is the real guarantee; the uuid is the second line.
- `user_profile` is named for the login, not for analytics, so later login-level settings can use it.
- The legal wording of `/privacy` needs the owner's review before a production key is set.
- The command's arguments arrived shifted by one place; the issue number and adw_id above come from the issue JSON and the branch name.
