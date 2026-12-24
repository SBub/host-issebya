# Product analytics: PostHog, the consent choice and the event list

**Specifications:**

- specs/issue-270-adw-4eb9e5a1-sdlc_planner-posthog-analytics-consent.md
- specs/issue-296-adw-71d2b4f5-sdlc_planner-show-saved-analytics-choice.md

Issue #270. Browser code: `src/lib/analytics.ts` (the SDK and the event list),
`src/lib/analytics-consent.ts` and `src/lib/analytics-consent-store.ts` (the choice),
`src/app/analytics/` (banner, buttons, components). Server event:
`apps/guest-communication-agent/src/analytics/booking-paid.ts`.

## Rule: analytics decides, the database delivers

Analytics informs product decisions. Emails, bookings and money depend only on the database. No
analytics failure may break a page, a login or a payment job: `capture()` and `sendBookingPaid`
never throw, and a blocked SDK (an ad blocker) turns analytics off for that page load.

## Configuration

| variable                   | value                                                       |
| -------------------------- | ----------------------------------------------------------- |
| `NEXT_PUBLIC_POSTHOG_KEY`  | the PostHog project key, public by design; empty means off  |
| `NEXT_PUBLIC_POSTHOG_HOST` | the ingestion host, `https://eu.i.posthog.com` when not set |

- Set the same values in `apps/web` and `apps/guest-communication-agent`; the agent needs them for
  `booking_paid`.
- Next inlines both at build time, so a change needs a new build (they are in `build.env` of
  `turbo.json`).
- Without a key `posthog-js` is never loaded, nothing is sent, and there is no banner and no
  "Analytics choice" menu item. `/privacy` still opens, without the choice.

## PostHog setup a person must do

Before a production key is set:

1. Create the project in PostHog's EU region.
2. Turn on "Discard client IP data" in the project settings. The SDK cannot keep the IP address from
   reaching PostHog, so only this setting drops it.
3. Have the owner review the wording of `/privacy` (`src/app/privacy/page.tsx`).

## Consent states

| state     | banner | PostHog data on the device                             | identity                                                                      |
| --------- | ------ | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| No choice | shown  | nothing (`memory` persistence)                         | anonymous, no `identify`                                                      |
| Declined  | hidden | nothing (`memory` persistence)                         | anonymous, no `identify`                                                      |
| Accepted  | hidden | ids in `localStorage` and a cookie, `ph_<key>_posthog` | `identify` with the auth user id when logged in; no person properties are set |

Events are sent in all three states. Without consent a full page load starts a new anonymous id, so
those events are counts, not unique visitors, and a funnel across page loads does not join up.

## Where the choice is stored

- **This browser:** the first-party cookie `analytics_consent` (`granted` or `denied`, `httpOnly`,
  `SameSite=Lax`, `Secure` in production, 180 days).
- **A login:** `public.user_profile`, one row per login, written only through
  `set_analytics_consent`. Only that login and the service role can read it.
- **The profile wins** over the cookie (`effectiveConsent`).
- **Changing it:** `/privacy` has the same Accept and Decline buttons and marks the stored choice:
  its button is disabled and solid, the other one stays enabled. A save is confirmed with "Saved. You
  accepted analytics." or "Saved. You declined analytics." and refreshes the current-choice line. A
  signed-in user reaches the page through "Analytics choice" in the profile menu; anyone can use the
  "Privacy" link on the home page or the login card.
- `setAnalyticsConsent` saves the profile first and writes the cookie only after that succeeded, so
  the two never disagree. When the save fails, the buttons say so.
- When the profile cannot be read, the page runs without consent and shows no banner: a choice may
  already exist.
- Why not a column on `guest`: a `guest` row exists only for logins that travel (creating one for a
  host would switch on the guest menu), and hosts can read the `guest` rows of their conversations,
  so they would see a guest's choice.

What login and sign-out do with the choice is in
[login.md](login.md#analytics-consent-at-login-and-sign-out).

## Identity changes

- Turning Accepted on or off, or a change of login, starts a new identity: `reset(true)`, then
  `set_config` with the new persistence, then `identify` when accepted and logged in. `true` also
  replaces the device id, which would otherwise tie the events before and after the change together.
- Leaving Accepted also removes the stored `ph_<key>_` data from local storage, session storage and
  the cookie. A page load without consent removes leftovers too, since the choice may have been
  withdrawn on another device.
- Moving from no choice to Declined does not start a new identity: both are in memory.
- A normal page load with stored consent does not reset, or every load would look like a new
  visitor. The exception is a stored id that belongs to a login that is no longer the current one.

## Events

Eleven events are sent by the browser. `booking_paid` is sent only by the agent and is missing from
`AnalyticsEvents`, so the browser cannot send it. Web paths are under `apps/web/src/app/`.

| event                  | properties                   | fires when                                                                                                          | sent from                                                             |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `unit_viewed`          | `unit_id`                    | the stay page mounts, except for a member of the unit's tenant                                                      | `stay/[unitId]/page.tsx`                                              |
| `dates_selected`       | `unit_id`, `nights`          | a pick completes a new range (check-in and checkout set)                                                            | `stay/[unitId]/booking-card.tsx`                                      |
| `booking_page_opened`  | `unit_id`                    | the booking page mounts with a valid stay, except for the unit's own host                                           | `book/[unitId]/page.tsx`                                              |
| `availability_checked` | `unit_id`, `available`       | the booking page shows its result, again when the stay or the result changes; not for the caller's own hold or unit | `book/[unitId]/page.tsx`                                              |
| `question_asked`       | `unit_id`, `conversation_id` | a guest message is stored; not when the unit was deleted                                                            | `chats/[conversationId]/chat-thread.tsx`                              |
| `chat_limit_hit`       | `unit_id`                    | a message or a new conversation is refused by the rate limit                                                        | `chat-thread.tsx`, `stay/[unitId]/stay-chat-panel.tsx`                |
| `unit_created`         | none                         | the unit page opens after a successful create                                                                       | `dashboard/units/[unitId]/page.tsx`                                   |
| `price_preview_used`   | none                         | the first valid amount in "I want to receive", once per mounted form; never the amount                              | `dashboard/unit-price-fields.tsx`                                     |
| `kb_entry_saved`       | none                         | an entry is created, updated or saved as a split draft; not the inbox's FAQ checkbox                                | `dashboard/kb-form.tsx`, `dashboard/properties/[propertyId]/page.tsx` |
| `inbox_answered`       | `question_age_minutes`       | the host's answer is saved                                                                                          | `dashboard/inbox/inbox-live-refresh.tsx`                              |
| `plan_upgrade_started` | none                         | the host submits "Upgrade to Pro"                                                                                   | `dashboard/plan/plan-forms.tsx`                                       |
| `booking_paid`         | `unit_id`, `nights`          | the webhook job confirms the booking                                                                                | agent, `src/analytics/booking-paid.ts`                                |

- "Check availability" on the stay page only navigates; `/book` computes the result, so
  `availability_checked` is sent there.
- `unit_created` and a `kb_entry_saved` from the new-entry page follow a redirect, so the browser
  learns of the success only from `?created=1` and `?kb=saved`. `CaptureOnMount` counts it once and
  removes the parameter, so a reload does not count again.

### `booking_paid`

- Sent by the step `analytics-booking-paid` of the `stripe-booking-event` job, only for the outcomes
  `confirmed` and `reconfirmed`. A repeated webhook gives `duplicate` or `already_confirmed` and
  sends nothing.
- The event id is a UUIDv5 of the booking id, so PostHog can drop a resent event. The time is the
  Stripe event's.
- The distinct id is the guest's auth user id only when their profile says `granted`. Otherwise it is
  the event id, with no person profile, so the event cannot be joined to the browser events.
- It gives up after 8 seconds and only logs a warning with the booking id and the error name.

### Known undercount

- A booking confirmed by the hold sweeper is not counted. A later webhook for it returns
  `already_confirmed`, so it stays uncounted.
- A send that failed is missing too.

The database is the source for the number of bookings, never PostHog.

## Never sent

- An email, a name, a phone number, message text, any price or amount.
- The query or fragment of a URL: `before_send` cuts them from every property (`/login?next=...`).
- Anything PostHog could collect by itself: autocapture, page views, session replay, surveys, flags,
  heatmaps, performance and exception capture are off.

## How to add an event

1. Add it with its properties to `AnalyticsEvents` in `src/lib/analytics.ts`: ids, counts and
   booleans only, or `NoProperties`.
2. Call `capture()` from a client component after the action succeeded, or render `CaptureOnMount`
   from a server page. Never import `posthog-js` anywhere else.
3. Test it with a mocked `@/lib/analytics`.
4. Add a row to the table above.

An event that only a server knows belongs in the agent, following `booking-paid.ts`: its own step,
after the work is done, and it never throws.

## Tests

In `apps/web`:

- `src/lib/analytics.unit.test.ts`: the SDK lifecycle with a mocked `posthog-js`, the queue, the
  event types and the URL cutting.
- `src/lib/analytics-consent.unit.test.ts`: parsing, which choice wins, the cookie options.
- `src/lib/analytics-consent-store.unit.test.ts`: reading and saving the choice, the login sync and
  the sign-out, including database failures.
- `src/app/analytics/actions.unit.test.ts`: `setAnalyticsConsent`.
- `src/app/analytics/analytics-root.unit.test.ts`: when the banner shows, and `/privacy`.
- `src/app/analytics/analytics-storage.dom.test.tsx`: what is on the device before Accept, after it
  and after Decline.
- `src/app/analytics/capture-on-mount.dom.test.tsx`: one event per mount, the key and `clearParam`.
- `src/app/analytics/consent-banner.dom.test.tsx`: the region, both buttons and a failed save.
- `src/app/analytics/consent-buttons.dom.test.tsx`: the marked choice, the confirmation and refresh
  after a save, and a failed save.
- `tests/integration/analytics-consent.integration.test.ts`: a login saves, changes and reads only
  its own choice (local Supabase).

Elsewhere:

- `apps/guest-communication-agent/tests/analytics/booking-paid.unit.test.ts`: the event id, both
  consent cases, failures and the time limit.
- `supabase/tests/user_profile.test.sql`: the schema, RLS and `set_analytics_consent`.
