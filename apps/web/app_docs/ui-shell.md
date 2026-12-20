# UI shell: Radix Themes setup, top bar and dashboard navigation

**Specifications:**

- specs/issue-244-adw-b499bbfb-sdlc_planner-radix-themes-app-shell.md

Issue #244 (UI 1/3).

## Radix Themes setup

- `@radix-ui/themes` is the only UI library. `src/app/layout.tsx` imports
  `@radix-ui/themes/styles.css` first; it is the only CSS import (no Tailwind, no `globals.css`).
- The body is wrapped in
  `<Theme accentColor="teal" grayColor="slate" radius="medium" scaling="100%">`.
- Radix components ship `"use client"` internally, so server components render them directly:
  `layout.tsx`, `page.tsx`, `account-menu.tsx` and `page-header.tsx` stay server components.
- Layout is done with Radix props (`width`, `maxWidth`, `px`, `py`, `mb`, `gap`, `wrap`), not
  with CSS.

## App shell

`src/app/layout.tsx` renders, inside the `Theme`:

- a `<header>` holding `Container size="3" px="4" py="3"` with a wrapping `Flex justify="between"`:
  the product name `host-issebya` (a Radix `Link asChild` around `next/link` to `/`) on the left,
  `<AccountMenu />` on the right;
- a `Separator size="4"`;
- a `Container size="3" px="4" py="5"` around the page.

Pages render their own `<main>`; the layout adds no second `main` landmark.

## Account menu

- `src/app/account-menu.tsx` keeps its logic: `getUser`, nothing without a session,
  `isMember`/`hasGuestProfile`, `accountMenuItems` and `signOut`.
- It renders `<nav aria-label="Account">` with one wrapping `Flex` row: the email as gray `Text`,
  each item as a Radix `Link asChild` around `next/link`, and "Log out" as a soft Radix `Button`
  inside the native `<form action={signOut}>`. The former `ul`/`li` list is gone.
- Why not a `DropdownMenu`: it would hide the links behind a click, change their role to
  `menuitem`, and put the server action form in portaled content that unmounts on close. That is
  a behaviour and role change, not a restyle.

## Dashboard navigation

- `src/app/dashboard/layout.tsx` (server) computes the flags as before (`bookingsEnabled()`,
  owner, payouts manager) and passes
  `dashboardNavItems({ bookingsEnabled, isOwner, managesPayouts })` and the open-question count to
  the client component `DashboardNav` (`src/app/dashboard/dashboard-nav.tsx`). Without a user or
  a membership it renders the page alone (pages keep their own redirects).
- Items, in order (`dashboardNavItems` in `src/lib/routes.ts`): Dashboard and Inbox always,
  Bookings when bookings are enabled, Payouts for a payouts manager, Plan for an owner.
- `currentDashboardNavHref(pathname, items)` picks the longest href equal to the path or a prefix
  of it followed by `/`, else `null`. So `/dashboard/bookings/<id>` marks Bookings,
  `/dashboard/inboxes` does not mark Inbox, and `/dashboard/units/<id>` marks Dashboard.
- The current link is bold, always underlined, high contrast and has `aria-current="page"`; the
  others are gray. The `InboxBadge` follows the Inbox link.
- Why `usePathname`: App Router layouts are not re-rendered on client navigation between sibling
  pages, so the proxy's `x-current-path` header read on the server would go stale.
- Add a new dashboard page to the navigation in `dashboardNavItems`, never by hard-coding a link.

## Centered card and PageHeader

- `/`, `/login` and `/host/start` render
  `<main><Flex justify="center"><Box width="100%" maxWidth="420px"><Card size="3">` with
  `PageHeader` first.
- `PageHeader` (`src/app/page-header.tsx`) renders the title as a level-1 `Heading` and an
  optional gray one-line description. Later UI issues use it for every page title.
- Form fields use the label pattern: `Text as="label"` around a column `Flex` with the label text
  and `TextField.Root` (input attributes pass through to the native `input`).
- Errors show in `Callout.Root color="red" role="alert"`.
- Server actions stay on the native `form`.

## Rules

- Radix Themes components only.
- Page titles go through `PageHeader`.
- Never change a user-visible text, field name or accessible role while restyling: the tests
  match on text and roles.
- Nothing breaks at 375 px wide: `wrap="wrap"` on rows, `width="100%"` plus `maxWidth` on cards.

## Tests

- `src/lib/routes.unit.test.ts`: `dashboardNavItems` and `currentDashboardNavHref`.
- `src/app/dashboard/dashboard-nav.dom.test.tsx`: link order and hrefs, `aria-current`, the badge
  after Inbox. Mocks `next/navigation` and `InboxBadge`.
- `src/app/login/login-form.dom.test.tsx`: labels, field names, hidden inputs, the code step and
  the `alert`.
- `src/app/page-header.dom.test.tsx`: the level-1 heading and the optional description.
