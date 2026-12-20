# Patch: Do spec step 11 (UI shell documentation) for issue 244

## Metadata

adw_id: `b499bbfb`
review_change_request: `Issue #1: Spec step 11 (Documentation) was not done. Missing: (a) apps/web/app_docs/ui-shell.md, (b) its entry in the apps/web section of docs/conditional-docs.md, (c) the stale "Navigation and badge" section of apps/web/app_docs/host-inbox.md, (d) the Radix/PageHeader behavioural rule in apps/web/AGENTS.md, (e) the Pages line about the top bar and dashboard navigation row in apps/web/README.md, (f) a re-check of the account menu wording in apps/web/app_docs/login.md. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-244-adw-b499bbfb-sdlc_planner-radix-themes-app-shell.md`
**Issue:** The branch implemented steps 1 to 10 (code and tests) but none of step 11. There is no
feature doc for the Radix Themes shell, no index entry, `host-inbox.md` still says
`src/app/dashboard/layout.tsx` renders a "Dashboard, Inbox" navigation, `apps/web/AGENTS.md` has
no UI rule, `apps/web/README.md` does not mention the top bar or the dashboard navigation row, and
`login.md` was not checked against the new inline account menu.
**Solution:** Docs only. Write `apps/web/app_docs/ui-shell.md` from the shipped code, append its
index entry, rewrite the three host-inbox navigation lines, add one AGENTS rule, one README line,
and a small wording fix in `login.md`. No code, test or config change.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/ui-shell.md` (new)
- `docs/conditional-docs.md`
- `apps/web/app_docs/host-inbox.md`
- `apps/web/app_docs/login.md`
- `apps/web/AGENTS.md`
- `apps/web/README.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

Write every sentence from the shipped code (`apps/web/src/app/layout.tsx`, `account-menu.tsx`,
`page-header.tsx`, `page.tsx`, `login/*`, `host/start/*`, `dashboard/layout.tsx`,
`dashboard/dashboard-nav.tsx`, `dashboard/inbox-badge.tsx`, `src/lib/routes.ts` and the new tests),
not from the spec alone. Never type the em-dash character (U+2014); use a colon, comma or
parentheses instead.

### Step 1: Create `apps/web/app_docs/ui-shell.md`

- Header in the style of the other app_docs (see `host-payouts-connect.md`): title
  `# UI shell: Radix Themes setup, top bar and dashboard navigation`, a `**Specifications:**` list
  with `specs/issue-244-adw-b499bbfb-sdlc_planner-radix-themes-app-shell.md`, then
  `Issue #244 (UI 1/3).`
- `## Radix Themes setup`: `@radix-ui/themes` is the only UI library; `src/app/layout.tsx` imports
  `@radix-ui/themes/styles.css` first (the only CSS import, no Tailwind, no `globals.css`) and
  wraps the body in `<Theme accentColor="teal" grayColor="slate" radius="medium" scaling="100%">`.
  Radix components ship `"use client"` internally, so server components render them directly;
  `layout.tsx`, `page.tsx`, `account-menu.tsx` and `page-header.tsx` stay server components.
  Layout is done with Radix props (`width`, `maxWidth`, `px`, `py`, `mb`, `gap`, `wrap`).
- `## App shell`: a `<header>` holding `Container size="3" px="4" py="3"` with a wrapping
  `Flex justify="between"`: the product name `host-issebya` (Radix `Link asChild` around
  `next/link` to `/`) on the left, `<AccountMenu />` on the right; then `Separator size="4"`, then
  `Container size="3" px="4" py="5"` around the page. Pages render their own `<main>`; the layout
  adds no second `main` landmark.
- `## Account menu`: `src/app/account-menu.tsx` keeps its logic (`getUser`, nothing without a
  session, `isMember`/`hasGuestProfile`, `accountMenuItems`, `signOut`) and renders
  `<nav aria-label="Account">` with one wrapping `Flex` row: the email as gray `Text`, each item as
  a Radix `Link asChild` around `next/link`, and "Log out" as a soft Radix `Button` inside the
  native `<form action={signOut}>`. The former `ul`/`li` list is gone. Why not a `DropdownMenu`:
  it would hide the links behind a click, change their role to `menuitem`, and put the server
  action form in portaled content that unmounts on close, a behaviour and role change.
- `## Dashboard navigation`: `src/app/dashboard/layout.tsx` (server) computes the flags as before
  (`bookingsEnabled()`, owner, payouts manager) and passes
  `dashboardNavItems({ bookingsEnabled, isOwner, managesPayouts })` and the open-question count to
  the client component `DashboardNav` (`src/app/dashboard/dashboard-nav.tsx`). Items, in order:
  Dashboard and Inbox always, Bookings when bookings are enabled, Payouts for a payouts manager,
  Plan for an owner. `currentDashboardNavHref(pathname, items)` picks the longest href equal to
  the path or a prefix of it followed by `/` (so `/dashboard/bookings/<id>` marks Bookings,
  `/dashboard/inboxes` does not mark Inbox, `/dashboard/units/<id>` marks Dashboard), else `null`.
  The current link is bold, always underlined, high contrast and has `aria-current="page"`; the
  others are gray. The `InboxBadge` follows the Inbox link. Why `usePathname`: App Router layouts
  are not re-rendered on client navigation between sibling pages, so the proxy's `x-current-path`
  header read on the server would go stale. Add a new dashboard page to the navigation in
  `dashboardNavItems`, never by hard-coding a link.
- `## Centered card and PageHeader`: `/`, `/login` and `/host/start` render
  `<main><Flex justify="center"><Box width="100%" maxWidth="420px"><Card size="3">` with
  `PageHeader` first. `PageHeader` (`src/app/page-header.tsx`) renders the title as a level-1
  `Heading` and an optional gray one-line description; later UI issues use it for every page
  title. Form fields use the label pattern `Text as="label"` around a column `Flex` with the label
  text and `TextField.Root` (input attributes pass through to the native `input`); errors show in
  `Callout.Root color="red" role="alert"`; server actions stay on the native `form`.
- `## Rules`: Radix Themes components only; page titles through `PageHeader`; never change a
  user-visible text, field name or accessible role while restyling (tests match on text and
  roles); nothing breaks at 375 px wide (`wrap="wrap"` on rows, `width="100%"` plus `maxWidth` on
  cards).
- `## Tests`: `src/lib/routes.unit.test.ts` (`dashboardNavItems`, `currentDashboardNavHref`),
  `src/app/dashboard/dashboard-nav.dom.test.tsx` (link order and hrefs, `aria-current`, badge
  after Inbox; mocks `next/navigation` and `InboxBadge`), `src/app/login/login-form.dom.test.tsx`
  (labels, field names, hidden inputs, code step, `alert`), `src/app/page-header.dom.test.tsx`.

### Step 2: Index entry in `docs/conditional-docs.md`

- Append at the end of the `## apps/web` section, right after the `apps/web/app_docs/guest-booking.md`
  entry and before `## apps/guest-communication-agent`, keeping one blank line on each side:
  ```
  - `apps/web/app_docs/ui-shell.md`
    - Conditions:
      - When adding or restyling a page or component in `apps/web` (Radix Themes, `PageHeader`, the centered card)
      - When changing the root layout, the top bar, the account menu markup or the dashboard navigation row
      - When adding a dashboard page that should appear in the navigation (`dashboardNavItems`)
  ```

### Step 3: Rewrite "Navigation and badge" in `apps/web/app_docs/host-inbox.md`

- Replace only the first bullet (lines 25 to 26, "`src/app/dashboard/layout.tsx` renders a
  navigation (Dashboard, Inbox) ...") with: `src/app/dashboard/layout.tsx` loads the flags for a
  logged-in user with a membership and renders `DashboardNav` (`src/app/dashboard/dashboard-nav.tsx`):
  Dashboard, Inbox, Bookings, Payouts and Plan, each only when allowed (`dashboardNavItems`),
  with the current page marked (`aria-current="page"`); otherwise it renders the page alone
  (pages keep their own redirects). See `app_docs/ui-shell.md`.
- In the `inbox-badge.tsx` bullet, state that the badge is a Radix `Badge` placed after the Inbox
  link, keeping the existing `aria-label` sentence ("N open questions", "1 open question")
  unchanged. Leave the other bullets as they are.

### Step 4: `apps/web/app_docs/login.md`, `apps/web/AGENTS.md`, `apps/web/README.md`

- `login.md` line 67 to 70 lists the items, not list markup; change only "It shows the email, ..."
  to "It shows, in one wrapping row, the email, ..." and append "Markup: `app_docs/ui-shell.md`."
  Items and logic text stay unchanged.
- `AGENTS.md`: add one bullet after the `@/` import rule: "UI uses `@radix-ui/themes` components
  only: no Tailwind, no other UI library, no CSS file beyond the `styles.css` import in the root
  layout. Page titles go through `PageHeader`. Never change a user-visible text, field name or
  accessible role while restyling. Details: `app_docs/ui-shell.md`."
- `README.md`: under `## Pages`, after the account menu line, add: "- Every page has a top bar
  (the product name and the account menu); dashboard pages also have the navigation row
  (Dashboard, Inbox and, when allowed, Bookings, Payouts, Plan)."

### Step 5: Format and check

- Run `yarn prettier --write` on the six files, then the Validation commands.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the new and changed Markdown files.
- `yarn check:em-dash` - no em-dash in any tracked file (run after `git add` of the new
  `ui-shell.md`, since the check reads tracked files only).
- `yarn knip` - unchanged (docs only), still clean.
- `grep -n -i "radix\|PageHeader" apps/web/AGENTS.md` and
  `grep -n "ui-shell.md" docs/conditional-docs.md apps/web/app_docs/host-inbox.md apps/web/app_docs/login.md apps/web/AGENTS.md`
  - each finds the new text.
- `yarn turbo run test --filter=./apps/web` - unchanged code, suite still passes (lefthook runs it
  on push).

## Patch Scope

**Lines of code to change:** about 110 lines of Markdown (about 90 new in `ui-shell.md`, about 20
across the other five files); no code.
**Risk level:** low
**Testing required:** Formatting and em-dash checks; the web test suite as a regression guard.
