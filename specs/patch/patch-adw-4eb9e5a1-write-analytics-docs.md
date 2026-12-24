# Patch: Write the analytics docs of spec step 11

## Metadata

adw_id: `4eb9e5a1`
review_change_request: `Issue #1: Spec step 11 (Documentation), which is also item 5 of the issue's Do list, is not on the branch except for the user_profile row in docs/design/multi-tenant.md. apps/web/app_docs/analytics.md does not exist. docs/conditional-docs.md, apps/web/README.md, apps/web/app_docs/ui-shell.md and apps/web/app_docs/login.md are unchanged, and a search of the docs, READMEs and app_docs finds no mention of PostHog. The implementer left this to the document phase on purpose. As the branch stands, two things are written down only in the spec: the setup a person must do in PostHog (an EU project, with 'Discard client IP data' on), and the fact that bookings confirmed by the hold sweeper are not counted. Resolution: This can be fixed on this branch by writing the step 11 docs; no code change is needed. (1) Create apps/web/app_docs/analytics.md with: the three consent states; where the choice is stored (cookie and user_profile) and that the profile wins; the 12-event table with properties and where each is sent; how to add an event; what is never sent; the undercount for bookings confirmed by the hold sweeper; the rule 'analytics decides, the database delivers'; and the PostHog setup a person must do (EU project, 'Discard client IP data' on). Describe the code as built: reset(true) also replaces the device id, moving from no choice to Declined does not start a new identity, and the session-expired sign-out clears the consent cookie too. (2) Add its entry at the end of the apps/web section of docs/conditional-docs.md, plus pointers in the agent and supabase sections. (3) Update apps/web/README.md (/privacy and the two variables), ui-shell.md (banner, menu item) and login.md (consent at login and sign-out). Use no em-dash, then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-270-adw-4eb9e5a1-sdlc_planner-posthog-analytics-consent.md`
**Issue:** The step 11 docs are missing. The PostHog setup a person must do and the hold sweeper undercount are written down only in the spec.
**Solution:** Docs only: create `apps/web/app_docs/analytics.md` from the code on the branch, index it, and update the three existing web docs. `docs/design/multi-tenant.md` is already done.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/analytics.md` (new)
- `docs/conditional-docs.md`
- `apps/web/README.md`
- `apps/web/app_docs/ui-shell.md`
- `apps/web/app_docs/login.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create `apps/web/app_docs/analytics.md`

Read these first and describe them as built; where the spec and the code differ, the code wins: `src/lib/analytics.ts`, `analytics-consent.ts`, `analytics-consent-store.ts`, `src/app/analytics/*` and `src/lib/supabase/proxy.ts` in `apps/web`, and `src/analytics/booking-paid.ts` and `src/bookings/stripe-booking-event.ts` in the agent. Start with a title and a **Specifications** list, like the other app docs. Sections:

- **Rule:** "analytics decides, the database delivers". Analytics informs product decisions; emails, bookings and money depend only on the database. No analytics failure may break a page, a login or a payment job.
- **Configuration:** `NEXT_PUBLIC_POSTHOG_KEY` (public project key) and `NEXT_PUBLIC_POSTHOG_HOST` (default `https://eu.i.posthog.com`), the same values in both apps; the agent needs them for `booking_paid`. No key: `posthog-js` is never loaded, nothing is sent, no banner and no menu item; `/privacy` still opens, without the choice.
- **PostHog setup a person must do**, before a production key is set: create the project in the EU region; turn on "Discard client IP data" in its settings, because the SDK cannot keep the IP from reaching PostHog; have the owner review the wording of `/privacy`.
- **Consent states**, as a table:
  - No choice: banner shown, memory persistence, nothing stored on the device by PostHog, no `identify`. A full page load starts a new anonymous id, so these events are counts, not unique visitors.
  - Declined: the same, without the banner.
  - Accepted: `localStorage+cookie` persistence, and `identify` with the auth user id only (no person properties) when logged in.
- **Where the choice is stored:** the `analytics_consent` cookie (first-party, `httpOnly`, 180 days) and, for a login, `public.user_profile` through `set_analytics_consent`. The profile wins over the cookie. The profile is saved first and the cookie only after that succeeds. If the profile cannot be read, the page runs without consent and shows no banner. Say why it is not a column on `guest` (spec decision 1). Link to `login.md` for login and sign-out.
- **Identity changes:** turning Accepted on or off, or a change of login, calls `reset(true)`, which also replaces the device id, then `set_config`, then `identify` when accepted and logged in. Leaving Accepted also removes the stored `ph_<key>_` data. Moving from no choice to Declined does not start a new identity, since both are in memory. A normal page load with stored consent does not reset.
- **Events:** the 12-event table (event, properties, fires when, sent from) copied from the spec's "Event definitions" and checked against the code. Eleven are sent by the browser; `booking_paid` is sent only by the agent. Note that `unit_created` and a created `kb_entry_saved` are counted from the redirect parameters `?created=1` and `?kb=saved`, which `CaptureOnMount` removes.
- **`booking_paid`:** sent by the step `analytics-booking-paid` of `stripe-booking-event`, only for the outcomes `confirmed` and `reconfirmed`; a repeated webhook sends nothing. The event id is a UUIDv5 of the booking id and the time is the Stripe event's. The distinct id is the auth user id only when the profile says `granted`, otherwise the event id with no person profile. It gives up after 8 seconds and only logs.
- **Known undercount:** a booking confirmed by the hold sweeper is not counted, and a later webhook for it returns `already_confirmed`, so it stays uncounted. Failed sends are missing too. The database is the source for the number of bookings.
- **Never sent:** email, name, phone number, message text, any price or amount. URL queries and fragments are cut in `before_send`. Autocapture, page views, replay, surveys, flags, heatmaps, performance and exception capture are off.
- **How to add an event:** add it with its properties to `AnalyticsEvents` (ids, counts and booleans only); call `capture()` after the action succeeded, or render `CaptureOnMount` from a server page; never import `posthog-js` elsewhere; test with a mocked `@/lib/analytics`; add a row to the table. A server event belongs in the agent, following `booking-paid.ts`.
- **Tests:** one line for each analytics test file on the branch (`git ls-files | grep -E 'analytics|user_profile'`).

### Step 2: Index it in `docs/conditional-docs.md`

- At the end of `## apps/web`, after the `unit-photos.md` entry, add `apps/web/app_docs/analytics.md` with conditions: adding or changing an analytics event, `capture`, `CaptureOnMount` or the PostHog settings; changing the consent banner, `/privacy`, the `analytics_consent` cookie or what login and sign-out do with it; setting up the PostHog project, or asking why event counts differ from the database.
- At the end of `## supabase`, add a pointer to the same doc (the `user_profile` part): when changing `user_profile`, its RLS or `set_analytics_consent`, or adding a setting that belongs to a login.
- At the end of `## apps/guest-communication-agent`, before the `---`, add a pointer (the `booking_paid` part): when changing `src/analytics/booking-paid.ts` or the `trackPaid` step of `stripe-booking-event`, or asking why a paid booking is missing in PostHog.

### Step 3: Update the three web docs

- `apps/web/README.md`: under Pages add `/privacy` (public privacy note; with a PostHog key it also shows the analytics choice and lets anyone change it). Under Local setup, after the billing paragraph, name the two variables, say that an empty key means analytics is off, and link to `app_docs/analytics.md`.
- `apps/web/app_docs/ui-shell.md`:
  - App shell: add `<AnalyticsRoot />` as the last child of the `Theme`. It renders `ConsentBanner` only with a key, no choice and a readable profile. The banner is a fixed `region` named "Analytics consent", `zIndex` 15 (above the "Chat with us" button at 10, below the open chat panel at 20), bottom left and at most 440px wide from `sm`, and 88px from the bottom on a phone so the chat button stays in reach. Accept and Decline have the same size and variant.
  - Account menu: add that the profile menu (`src/app/profile-menu.tsx`, a `DropdownMenu` behind the avatar) has "Analytics choice", linking to `/privacy`, only with a key. That section still describes the older one-row menu and argues against a `DropdownMenu`; mark those bullets as the original issue #244 design, so the new line does not contradict them. Do not rewrite the section further.
- `apps/web/app_docs/login.md`: add the spec to **Specifications** and a short section "Analytics consent at login and sign-out" after "OTP flow":
  - After `verifyOtp` succeeds, `verifyCode` calls `syncConsentAtLogin`: a profile choice is copied to the cookie; without one, the cookie's choice is saved to the profile.
  - `signOut` and the proxy's `/auth/session-expired` both delete the `analytics_consent` cookie, so the next person on a shared device is asked again.
  - Failures are logged and never block login or sign-out.
  - The login card links to `/privacy`. Link to `analytics.md`.

### Step 4: Format and stage

- Run `yarn prettier --write` on the five files.
- `git add` the new doc and this plan before the em-dash check, which reads tracked files only.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting passes
- `yarn check:em-dash` - no em-dash in tracked files, the new doc included
- `git grep -il posthog -- docs/conditional-docs.md apps/web/README.md apps/web/app_docs` - lists the index, the README and `analytics.md`
- `git grep -n "analytics.md" -- docs apps/web` - three entries in the index, and links from the README and `login.md`
- `git diff HEAD --stat` - only the five docs and this plan changed

The spec's typecheck, lint, test, database and build commands are not repeated: no code, SQL or configuration changes. The lefthook hooks still run on commit and push.

## Patch Scope

**Lines of code to change:** 0 lines of code, about 170 lines of markdown in 5 files
**Risk level:** low
**Testing required:** Formatting and em-dash checks, plus a read of the event table and consent states against the code.
