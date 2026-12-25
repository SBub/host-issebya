# Bug: `/privacy` does not show that the analytics choice was saved, or which choice is current

## Metadata

issue_number: `296`
adw_id: `71d2b4f5`
issue_json: ``{"number":296,"title":"Privacy page: show that the analytics choice was saved and mark the current choice","body":"## Why\n\nOn `/privacy`, a visitor clicks **Accept** (or **Decline**) and nothing visible happens. The choice is saved, but the page gives no sign of it: the buttons stay the same and the line \"You have not chosen yet.\" (or the old choice) does not change until a reload. The owner found this on production and thought the button was broken.\n\n`apps/web/src/app/analytics/consent-buttons.tsx` only shows a message when saving fails. On success it shows nothing, and the server page text above it is not refreshed.\n\n## Scope\n\n- After a successful save, show a short confirmation next to the buttons: \"Saved. You accepted analytics.\" or \"Saved. You declined analytics.\" (`role=\"status\"`, so screen readers announce it).\n- Mark the current choice: the button for the saved choice is disabled (and shows it is the current one, for example the solid variant), the other one stays enabled so the visitor can change their mind. Do the same when the page loads with a choice already saved: pass the current consent from `privacy/page.tsx` into `ConsentButtons`.\n- Refresh the \"Your current choice\" line on the page after saving (for example `router.refresh()` after the action, or revalidate the path in the server action).\n- The cookie banner, which uses the same component or action, keeps its current behaviour of closing after a choice. Check it still works.\n- Unit or component tests for: success shows the saved text and disables the chosen button; failure still shows the existing error text; initial state from the page disables the saved choice.\n\n## Out of scope\n\nNo change to what is stored or to PostHog loading.\n\n## Acceptance\n\n- On `/privacy`, clicking Accept shows \"Saved. You accepted analytics.\", Accept becomes disabled, Decline stays enabled, and the current-choice line says \"You accepted analytics.\" without a reload.\n- Typecheck, lint, knip and all tests pass.\n"}``

## Bug Description

On `/privacy` a visitor clicks **Accept** or **Decline**.

- **Actual:** the choice is stored, but there is no confirmation and both buttons look the same as
  before. The issue also reports that the current-choice line keeps its old text until a reload.
- **Expected:** "Saved. You accepted analytics." (or "Saved. You declined analytics.") appears next
  to the buttons in a `role="status"` element, the button of the saved choice is disabled and marked
  as current, the other button stays enabled, and the current-choice line shows the new choice
  without a reload. A page that loads with a stored choice marks that choice from the start.

## Problem Statement

`ConsentButtons` has no output for a successful save and does not know the stored choice, so it can
neither confirm a save nor mark the current choice.

## Solution Statement

- `ConsentButtons` takes a required prop `consent: AnalyticsConsent | null`. `/privacy` passes the
  stored choice; the banner passes `null`, because it only shows while there is no choice.
- `ConsentButtons` remembers the choice it saved. The current choice is `saved ?? consent`: its
  button is disabled and solid, the other one is soft and enabled.
- After a save it shows the confirmation and calls `router.refresh()`. After a failure it shows the
  existing error text, hides an earlier confirmation, and leaves the current choice as it was.
- The sentences "You accepted analytics." and "You declined analytics." move from the page to
  `src/lib/analytics-consent.ts`, so the line and the confirmation share one source.
- The server action, the cookie, the profile and PostHog loading do not change.

## Steps to Reproduce

1. Open `/privacy` in a deployment with `NEXT_PUBLIC_POSTHOG_KEY` set and no `analytics_consent`
   cookie. (ADW never starts the `web` server; the component tests below reproduce the bug instead.)
2. Click **Accept** under "Your choice".
3. No confirmation appears, and Accept is still enabled and looks the same as Decline.
4. Reload: the line says "You accepted analytics.", but the two buttons still look the same.

## Root Cause Analysis

- `consent-buttons.tsx` keeps only `pending` and `failed`. A success sets `failed` to `false`, which
  renders nothing.
- `privacy/page.tsx` loads the stored choice but renders `<ConsentButtons />` without it, so the
  buttons cannot reflect it, even after a reload.
- **The line, not fully explained.** `setAnalyticsConsent` already calls
  `revalidatePath("/", "layout")`. In the installed Next (16.2.10) that makes the action response
  carry a new render of the page, which the client router applies. The banner closes through the
  same mechanism. By reading the code, the line should therefore already update, and the reported
  stale line was not reproduced while planning. The plan adds the `router.refresh()` the issue
  suggests as a second, explicit refresh, because production was reported stale and no E2E suite
  exists to prove otherwise. Keep `revalidatePath`: the banner depends on it.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `.adw/project.md`: repository rules, protected actions, validation commands.
- `apps/web/AGENTS.md`: Radix Themes only, `@/` imports only, `*.dom.test.tsx` conventions, never
  change an accessible name while restyling.
- `docs/conditional-docs.md`: its conditions point to `apps/web/app_docs/analytics.md` for a change
  to `/privacy` or the banner. That entry already covers this change; no new entry is needed.
- `apps/web/app_docs/analytics.md`: describes the choice, the buttons and the tests; update it.
- `apps/web/app_docs/ui-shell.md`: UI conventions to follow.
- `apps/web/src/app/analytics/consent-buttons.tsx`: the component to fix.
- `apps/web/src/app/privacy/page.tsx`: passes the stored choice and uses the shared sentences.
- `apps/web/src/app/analytics/consent-banner.tsx`: passes `consent={null}`.
- `apps/web/src/lib/analytics-consent.ts`: the shared sentences (no server-only import, so client
  and server can both use it).
- `apps/web/src/app/analytics/actions.ts`: read only; its revalidation stays.
- `apps/web/src/app/analytics/consent-banner.dom.test.tsx`: needs a `next/navigation` mock.
- `apps/web/src/app/analytics/analytics-root.unit.test.ts`: renders the banner and `/privacy`; needs
  the same mock and gets the initial-state test.

### New Files

- `apps/web/src/app/analytics/consent-buttons.dom.test.tsx`: component tests of the fix.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing component tests

Create `apps/web/src/app/analytics/consent-buttons.dom.test.tsx`, modelled on
`consent-banner.dom.test.tsx` (`Theme` wrapper, `afterEach(cleanup)`, hoisted mock of
`@/app/analytics/actions`). Mock `next/navigation` with `useRouter: () => ({ refresh })`, `refresh`
being a hoisted `vi.fn()` that is cleared after each test. Cases:

- With `consent={null}`, both buttons are enabled and have the same class, and there is no status.
- For Accept and Decline (`it.each`): clicking shows exactly "Saved. You accepted analytics." or
  "Saved. You declined analytics." in `role="status"`, disables the clicked button, leaves the other
  enabled, and calls `refresh` once.
- With `consent="denied"`, Decline is disabled and has the class `rt-variant-solid`, Accept is
  enabled, and there is no status. Then clicking Accept swaps the two.
- A change of the `consent` prop from `null` to `"granted"` (`rerender`) disables Accept. This is
  what happens when the visitor uses the banner while `/privacy` is open.
- With `consent="granted"`, a failed Decline shows "Your choice was not saved. Please try again." in
  `role="alert"`, shows no status, leaves Accept disabled and Decline enabled, and does not call
  `refresh`.
- A failure after a success hides the confirmation and keeps the saved choice disabled.

### 2. Share the sentences

- In `src/lib/analytics-consent.ts`, export
  `CONSENT_TEXT: Record<AnalyticsConsent, string>` with the two sentences now in `CHOICE_TEXT`.
- In `src/app/privacy/page.tsx`, remove `CHOICE_TEXT`, use `CONSENT_TEXT`, and drop the
  `AnalyticsConsent` type import if it is no longer used.

### 3. Fix `ConsentButtons`

In `src/app/analytics/consent-buttons.tsx`:

- Add the prop `{ consent }: { consent: AnalyticsConsent | null }`, `useRouter()` and the state
  `saved: AnalyticsConsent | null`. Derive `const current = saved ?? consent`; do not copy the prop
  into state and do not use an effect.
- In `choose`, on success set `saved` to the choice, clear `failed` and call `router.refresh()`; on
  failure only set `failed`. Keep `router.refresh()` outside the `try`, so it cannot be mistaken for
  a failed save.
- Each button: `disabled={pending || current === choice}` and
  `variant={current === choice ? "solid" : "soft"}`. Keep the names "Accept" and "Decline".
- Radix gives disabled solid and disabled soft buttons the same grey, so the variant alone is not
  visible. Give the current button the solid colours back with
  `style={{ background: "var(--accent-9)", color: "var(--accent-contrast)" }}`, with a one-line
  comment saying why.
- Below the buttons: the existing alert when `failed`; otherwise, when `saved` is set,
  `<Text as="p" role="status" size="2">` with `Saved. ${CONSENT_TEXT[saved]}`.
- Update the comment above the component: the buttons are equal until there is a choice.

### 4. Pass the stored choice

- `src/app/privacy/page.tsx`: `<ConsentButtons consent={state.consent} />`.
- `src/app/analytics/consent-banner.tsx`: `<ConsentButtons consent={null} />`.

### 5. Update the existing tests

- `consent-banner.dom.test.tsx`: mock `next/navigation`. Keep every existing assertion unchanged,
  including the equal buttons.
- `analytics-root.unit.test.ts`: mock `next/navigation`. Extend the `/privacy` test with a stored
  `denied`: in the HTML the Decline button has the `disabled` attribute and the Accept button does
  not. The existing `AnalyticsRoot` tests keep proving that the banner goes away once a choice is
  stored, and `actions.unit.test.ts` that saving revalidates the layout; do not change either.

### 6. Update the documentation

In `apps/web/app_docs/analytics.md`:

- Add this plan under "Specifications".
- Under "Changing it", say that `/privacy` marks the stored choice (disabled, solid), confirms a save
  and refreshes the line.
- Add `consent-buttons.dom.test.tsx` to "Tests".

### 7. Browser evidence

No E2E spec: the profile says E2E is `none`, and its Review section has every workspace reviewed from
the diff, the plan and the test output, so no screenshots are taken. After deployment the owner can
check `/privacy` once at desktop and phone width: click Accept, then Decline, and see the
confirmation, the marked button and the line change without a reload. On another page without a
stored choice, the banner must still close after a click.

### 8. Validate

Run every command in `Validation Commands`.

## Test Coverage

- `consent-buttons.dom.test.tsx` (Vitest jsdom): catches a save without a confirmation, an unmarked
  or wrongly marked choice, a missing refresh, and a failure shown as a success. Fails before the fix.
- `analytics-root.unit.test.ts` (Vitest unit): catches `/privacy` not passing the stored choice to
  the buttons. The new assertion fails before the fix.
- `consent-banner.dom.test.tsx` (Vitest jsdom): regression cover for the banner.
- Not covered: the line changing in a real browser. The tests prove that the refresh is requested and
  that the page renders the stored choice, not that Next applies it; that needs E2E.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace web vitest run --project dom src/app/analytics/consent-buttons.dom.test.tsx` - fails after step 1 (reproduces the bug), passes after step 4
- `yarn turbo run typecheck --filter=./apps/web` - types, including the new required prop at both call sites
- `yarn turbo run lint --filter=./apps/web` - lint, including the `@/` import rule
- `yarn prettier --check .` - formatting
- `yarn knip` - no unused exports or files
- `yarn check:em-dash` - no em-dash in tracked files (stage new files first)
- `yarn turbo run test --filter=./apps/web` - all unit, DOM and integration tests of the app
- `yarn turbo run build --filter=./apps/web` - the app builds

## Notes

- No new library, no database change, no environment change.
- The banner may show the confirmation for a moment before it closes. That is harmless and does not
  justify a second mode of the component.
- Known limit: `saved` wins over the prop until the page is left. If the choice is changed in another
  tab and this page then refreshes without a reload, the buttons can lag behind the line.
- Commit scope: `web`, for example `fix(web): show the saved analytics choice on the privacy page`.
- The command's arguments arrived shifted by one place; the issue number and adw_id above come from
  the issue JSON and the branch name.
