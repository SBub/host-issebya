# UI shell: Radix Themes setup, top bar, dashboard navigation, guest pages and host dashboard

**Specifications:**

- specs/issue-244-adw-b499bbfb-sdlc_planner-radix-themes-app-shell.md
- specs/issue-245-adw-8158f85e-sdlc_planner-restyle-guest-pages-radix.md
- specs/issue-246-adw-5e6ebdbc-sdlc_planner-restyle-host-dashboard-radix.md
- specs/issue-270-adw-4eb9e5a1-sdlc_planner-posthog-analytics-consent.md
- specs/issue-298-adw-9aa08e77-sdlc_planner-host-inbox-two-pane-chat.md

Issues #244 (UI 1/3), #245 (UI 2/3) and #246 (UI 3/3).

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
- a `Container size="3" px="4" py="5"` around the page;
- `<AnalyticsRoot />` (`src/app/analytics/analytics-root.tsx`, issue #270) as the last child. It
  renders the `ConsentBanner` only with a PostHog key, no choice yet and a readable profile; see
  `analytics.md`.

The banner is a fixed `region` named "Analytics consent" that does not block the page:

- `zIndex` 15: above the stay page's "Chat with us" button (10), below the open chat panel (20).
- From `sm` it sits at the bottom left, at most 440px wide. On a phone it is 88px from the bottom, so
  the chat button stays in reach.
- Accept and Decline have the same size and variant: refusing is as easy as accepting.

Pages render their own `<main>`; the layout adds no second `main` landmark.

## Account menu

Today the links sit in `src/app/header-nav.tsx`, and the avatar opens the profile menu
(`src/app/profile-menu.tsx`, a `DropdownMenu`). With a PostHog key the profile menu has "Analytics
choice", linking to `/privacy` (issue #270).

The original issue #244 design, a single row without a menu, since replaced:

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

## Guest pages

`/stay/[unitId]`, `/chats`, `/chats/[conversationId]`, `/book/[unitId]`, `/trips` and
`/trips/[bookingId]` are restyled with Radix only. Only the JSX changed: actions, data loading,
redirects, texts, field names, `aria-label`s and roles are as before, and no new `"use client"`.
The exception is the stay page: issue #255 made it a listing with client components
(`clamped-text.tsx`, `month-pager.tsx`, `booking-card.tsx`) and `lucide-react` amenity icons; see
`stay-listing.md`.

- Titles go through `PageHeader`; facts, summaries and list rows are `Card`s. On the stay page,
  amenities are an icon grid plus a `Dialog` with the full list (icons from `lucide-react`, allowed
  for stay amenity icons only).
- `/stay/[unitId]` uses a two-column `Grid` with `areas` and a sticky aside holding the booking
  card; see `stay-listing.md`.
- `src/app/stay/[unitId]/busy-calendar.tsx` renders `MonthPager`, a two-month window (one month on
  phone) paged by `<` and `>`, months as Radix `Table`s; busy days stay struck through (`<s>`) with
  `data-busy` and `aria-label`.
- `src/app/chats/message-bubbles.tsx` (used by `/chats` and the host inbox): message bubbles in a
  `ul`; for the guest viewer, guest right on `--accent-a3`, assistant left on `--gray-a3`, host on
  `--amber-a4` with an amber left border (the host viewer mirrors the sides). `Box` has no background prop, so `bubbleStyle` sets them
  with an inline `style` that uses Radix colour tokens only. In `chat-thread.tsx`, "Typing..." keeps `role="status"`.
- `/chats` and `/chats/[conversationId]` (issue #253) use the two-pane `ChatsLayout`
  (`src/app/chats/chats-layout.tsx`, whose height constant is tied to the one-row top bar of
  `layout.tsx`), the list in a plain scroll box with an `Avatar` letter per row
  (`src/app/chats/chat-list.tsx`), and `src/app/chats/[conversationId]/chat-header.tsx` with the
  phone back link to `/chats?list=1`. `/dashboard/inbox` uses the same components. See
  `guest-chats-inbox.md` and `host-inbox.md`.
- `/book/[unitId]`: summary `Card`, nights in a `Table`, bold total, the hold sentence in a
  `Callout`, a large Pay `Button`, errors in a red `Callout`.
- `src/lib/trip-badges.ts`: `TRIP_VIEW_BADGE_COLOR` and `tripListBadgeColor` give the status
  `Badge` colour on `/trips` and `/trips/[bookingId]`: confirmed green, waiting amber, expired and
  cancelled gray. A held trip has no badge (no status text); its blue is the hold `Callout`.
  A hold past its time is gray, in agreement with `bookingStatusText`.

## Host dashboard

Every `/dashboard/**` page and its forms are restyled with Radix only (bookings, inbox, KB, payouts,
plan, properties, units, calendars, seasonal prices). Only the JSX changed: actions, data loading,
redirects, texts, field names, `aria-label`s and roles are as before.

- Titles go through `PageHeader`; lists, usage and summaries are `Card`s and `Table`s; forms use the
  label pattern above with `TextField`, `TextArea`, `Checkbox` and `Button`.
- `src/app/dashboard/form-message.tsx`: `FormMessage` shows saved as a green `Callout` with
  `role="status"` and errors as a red one with `role="alert"` (the conflict "Reload" is a soft
  `Button`).
- `src/app/dashboard/form-select.tsx`: `FormSelect`, a labelled Radix `Select` for dashboard forms.
  A hidden `input` under the real `name` is what the form submits (Radix's own hidden select has no
  options at server render), and `required` still blocks an unchosen submit. Radix items cannot
  have the value `""`, so an option with the real value `""` uses an internal item value that is
  never submitted.
- `payoutsStatusColor` in `src/lib/connect.ts` gives the Payouts status `Callout` colour next to
  `payoutsStatusText`: unlinked gray, bookings ready green, otherwise amber.
- A Radix `Checkbox` is a button with `aria-checked`, not a native input; a `Select` is a combobox
  trigger.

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
- `src/lib/trip-badges.unit.test.ts`: badge colour per trip state, including a past hold.
- The guest pages' `page.unit.test.ts` files render to markup; assertions on old markup were adapted
  to Radix (regexes instead of exact strings), never on text.
- `src/app/dashboard/form-select.dom.test.tsx`: `FormSelect` submitted value, empty option, `required`.
- `src/testing/dom-setup.ts` (vitest `dom` project setup: a no-op `ResizeObserver`, which Radix
  Checkbox and Select need in jsdom) and `src/testing/radix.ts` (`isTicked`, `chooseOption`,
  `optionValues`) are test-only helpers for Radix controls; never import them from app code.
- Dashboard `*.dom.test.tsx` and `page.unit.test.ts` files were adapted to Radix markup (checkbox via
  `aria-checked`, selects via the helpers above), never by changing texts.
