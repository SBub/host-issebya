# Chore: UI 1/3: Radix Themes setup and app shell (web)

## Metadata

issue_number: `244`
adw_id: `b499bbfb`
issue_json: `{"number":244,"title":"UI 1/3: Radix Themes setup and app shell (web)"}`

## Chore Description

`apps/web` renders plain, unstyled HTML. The owner needs a demo, so this chore sets up the design
system (`@radix-ui/themes`) and the app shell. Two later issues restyle the guest pages and the
host dashboard on top of it.

Scope:

1. Add `@radix-ui/themes` to `apps/web`. Import `@radix-ui/themes/styles.css` in
   `src/app/layout.tsx` and wrap the body content in
   `<Theme accentColor="teal" grayColor="slate" radius="medium" scaling="100%">`.
2. App shell in the root layout: a top bar with the product name "host-issebya" (a link to `/`) on
   the left and the existing `AccountMenu` on the right, restyled with Radix. Page content goes in
   `<Container size="3">` with padding.
3. Host navigation on `/dashboard` pages: a row of links under the top bar (Dashboard, Inbox,
   Bookings, Payouts, Plan, each only when it shows today), with the current one marked.
4. Restyle `/`, `/login` and `/host/start` as a centered Card with Heading, TextField and Button.
5. A small shared `PageHeader` component (Heading plus optional description Text) that these pages
   use and the next two UI issues reuse.

Rules (from the issue, apply to every step):

- Use only Radix Themes components: Theme, Container, Flex, Grid, Box, Card, Heading, Text, Button,
  TextField, TextArea, Select, Checkbox, Badge, Callout, Table, DataList, Separator, Link. No
  Tailwind, no other UI library, no custom CSS file (a small `globals.css` only if Radix truly
  cannot do it; this plan needs none).
- No behaviour change: server actions, data loading, routes, redirects and RLS stay exactly as
  they are.
- Every user-visible sentence and button label stays exactly as it is today. Form field names
  (`email`, `code`, `name`, the hidden `intent` and `next`) and accessible roles (`role="alert"`,
  link, button, the `nav` landmarks "Account" and "Dashboard") stay.
- Server components stay server components. Radix Themes components can be rendered from them.
- All existing tests pass. Only change a test that matched on markup that had to change, never one
  that matches on text.
- No em-dash (U+2014) anywhere.
- Desktop first, but nothing breaks at 375 px wide (use `wrap="wrap"` on rows and `width="100%"`
  with a `maxWidth` on cards).

Design decisions made in this plan:

- **AccountMenu stays inline, not a DropdownMenu.** The menu is a server component: it renders
  links built by `accountMenuItems` and a "Log out" `<form action={signOut}>`. A Radix
  `DropdownMenu` would hide the links behind a click, turn them into `menuitem` roles, and put the
  server action form inside portaled content that unmounts when it closes. That is a behaviour and
  role change, so it does not "fit the current behaviour" (issue item 2). The menu becomes a
  wrapping `Flex` row: the email as `Text`, each item as a Radix `Link asChild` around `next/link`,
  and "Log out" as a Radix `Button` (`variant="soft"`) inside the same form.
- **The current dashboard link comes from `usePathname` in a small client component.** App Router
  layouts are not re-rendered on client navigation between sibling pages, so the proxy's
  `x-current-path` header read in `dashboard/layout.tsx` would go stale. The layout stays a
  server component, computes the same flags it does today, and passes them to a new client
  component `DashboardNav`. `bookingsEnabled()` is still read on the server; the client gets a
  boolean only.
- **Nav items and the "current" rule are pure functions in `src/lib/routes.ts`.** The web
  `AGENTS.md` says routes and menu items live there, shared by pages and tests.
  `dashboardNavItems` returns the items in the issue's order (Dashboard, Inbox, Bookings, Payouts,
  Plan; today the order is Dashboard, Inbox, Bookings, Plan, Payouts, so this reorders but adds or
  removes nothing). `currentDashboardNavHref` returns the longest item `href` that equals the
  pathname or is a prefix of it followed by `/`. So `/dashboard`, `/dashboard/properties/...`,
  `/dashboard/units/...` and `/dashboard/kb/...` mark Dashboard, `/dashboard/bookings/<id>` marks
  Bookings, and `/dashboard/plan/return` marks Plan. The current link gets
  `aria-current="page"` and a visual mark (Radix `Link weight="bold" underline="always"`; the
  others use `color="gray"`).
- **`PageHeader`** lives at `src/app/page-header.tsx`, next to `account-menu.tsx` (shared
  components sit at the `src/app/` root; imports use `@/app/page-header`). It is a server-safe
  component with no `"use client"`, and it renders
  `<Heading as="h1">` plus, when given, `<Text as="p" color="gray">`. The h1 is kept so the
  heading role and text of `/login` ("Log in") and `/host/start` ("List your property") do not
  change.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md`: repository conventions (Yarn only, conventional commits, lefthook).
- `.adw/project.md`: the profile. Workspace `web` at `apps/web`, filter `--filter=./apps/web`, no
  dev server, no E2E, review from the diff.
- `apps/web/AGENTS.md`: web rules. Routes and menu items live in `src/lib/routes.ts`; `@/`
  imports only (also in `vi.mock` and `await import`); DOM tests are `*.dom.test.tsx`, use
  `@testing-library/react`, call `afterEach(cleanup)` and mock `next/navigation`.
- `apps/web/README.md`: the Pages list and the account menu line; add one line about the shell.
- `docs/conditional-docs.md`: the `## apps/web` section; append the new doc entry at its end.
- `apps/web/app_docs/login.md`: matches the condition "When changing ... the account menu,
  `/host/start` ...". It describes the account menu rendered by the root layout; check its wording
  still holds.
- `apps/web/app_docs/host-inbox.md`: matches "When changing ... the dashboard navigation and
  badge". Its "Navigation and badge" section names `src/app/dashboard/layout.tsx` as rendering the
  nav; update it.
- `apps/web/app_docs/absolute-imports.md`: matches "When adding or moving files under
  `apps/web/src/`"; new files import with `@/`.
- `apps/web/package.json`: gets `@radix-ui/themes` in `dependencies` (via `yarn workspace web add`).
- `apps/web/vitest.config.ts`: the `dom` project (`src/**/*.dom.test.tsx`, jsdom) runs the new
  component tests; no change needed.
- `knip.json`: the `apps/web` entry already treats `src/**/*.test.tsx` as entries; the new
  dependency is imported, so knip needs no change. Every new export must be used.
- `lefthook.yml`: pre-commit runs prettier, lint, typecheck, knip and `yarn check:em-dash`;
  pre-push runs `yarn turbo run test`.
- `apps/web/src/app/layout.tsx`: root layout. It gets the CSS import, `Theme`, the top bar and the
  `Container`.
- `apps/web/src/app/account-menu.tsx`: server component, restyled inline with Radix; logic
  unchanged.
- `apps/web/src/app/page.tsx`: home page, restyled.
- `apps/web/src/app/login/page.tsx` and `apps/web/src/app/login/login-form.tsx`: login page and
  client form, restyled.
- `apps/web/src/app/host/start/page.tsx` and
  `apps/web/src/app/host/start/list-property-form.tsx`: host start page and client form, restyled.
- `apps/web/src/app/dashboard/layout.tsx`: server layout. It keeps its data loading and hands the
  flags to the new `DashboardNav`.
- `apps/web/src/app/dashboard/inbox-badge.tsx`: client badge, restyled as a Radix `Badge`; same
  `aria-label` and same count.
- `apps/web/src/lib/routes.ts` and `apps/web/src/lib/routes.unit.test.ts`: get the dashboard nav
  items and the current-item rule, with their tests.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx`: the model for a DOM test (mocking
  `next/navigation`, `afterEach(cleanup)`, `await import` with `@/`).

### New Files

- `apps/web/src/app/page-header.tsx`: the shared `PageHeader` component.
- `apps/web/src/app/dashboard/dashboard-nav.tsx`: `"use client"`; the dashboard nav row with the
  current link marked and the `InboxBadge` after Inbox.
- `apps/web/src/app/dashboard/dashboard-nav.dom.test.tsx`: DOM test for the nav.
- `apps/web/src/app/login/login-form.dom.test.tsx`: DOM test guarding field names, labels, button
  labels and the alert role of the restyled login form.
- `apps/web/src/app/page-header.dom.test.tsx`: DOM test for `PageHeader`.
- `apps/web/app_docs/ui-shell.md`: feature doc for the design system and app shell.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the dependency

- From the worktree root: `yarn workspace web add @radix-ui/themes` (latest 3.x; it supports
  React 19). Never npm/npx/pnpm/bun. Check that `apps/web/package.json` and `yarn.lock` changed and
  nothing else did.

### 2. Dashboard nav model in `src/lib/routes.ts`

- Add `export type DashboardNavItem = { label: string; href: string };`.
- Add `export function dashboardNavItems({ bookingsEnabled, isOwner, managesPayouts }: { bookingsEnabled: boolean; isOwner: boolean; managesPayouts: boolean }): DashboardNavItem[]`.
  It returns `{ label: "Dashboard", href: "/dashboard" }`, `{ label: "Inbox", href: inboxPath }`,
  then `Bookings` (`bookingsPath`) only if `bookingsEnabled`, `Payouts` (`payoutsPath`) only if
  `managesPayouts`, and `Plan` (`planPath`) only if `isOwner`. Labels are exactly today's link
  texts.
- Add `export function currentDashboardNavHref(pathname: string, items: DashboardNavItem[]): string | null`:
  the longest `href` with `pathname === href || pathname.startsWith(`${href}/`)`, else `null`.
- Add a short comment above each, in the file's style. No em-dash.
- If `DashboardNavItem` is only used inside `routes.ts` and the nav component, keep it exported
  only if knip accepts it (it is used by `dashboard-nav.tsx` props); otherwise drop the `export`.

### 3. `PageHeader` (`src/app/page-header.tsx`)

- No `"use client"`. `export function PageHeader({ title, description }: { title: ReactNode; description?: ReactNode })`.
- Render `<Flex direction="column" gap="1" mb="4"><Heading as="h1" size="6">{title}</Heading>{description ? <Text as="p" color="gray" size="3">{description}</Text> : null}</Flex>`.

### 4. Root layout and top bar (`src/app/layout.tsx`)

- `import "@radix-ui/themes/styles.css";` first, then
  `import { Container, Flex, Link, Separator, Theme } from "@radix-ui/themes";` and
  `import NextLink from "next/link";`.
- Keep `metadata` and `<html lang="en">`. Body content:
  `<Theme accentColor="teal" grayColor="slate" radius="medium" scaling="100%">` containing:
  - `<header>` with `<Container size="3" px="4" py="3">` and a
    `<Flex justify="between" align="center" gap="3" wrap="wrap">`: left
    `<Link asChild size="4" weight="bold" underline="none" highContrast><NextLink href="/">host-issebya</NextLink></Link>`,
    right `<AccountMenu />`.
  - `<Separator size="4" />`.
  - `<Container size="3" px="4" py="5">{children}</Container>`. Pages already render their own
    `<main>`, so do not add a second `main` landmark here.
- The layout stays a server component (no `"use client"`).

### 5. AccountMenu (`src/app/account-menu.tsx`)

- Logic stays the same: `getUser`, `null` without a user, `isMember`/`hasGuestProfile`,
  `accountMenuItems`, `signOut`.
- Markup: keep `<nav aria-label="Account">`, wrapping
  `<Flex align="center" gap="3" wrap="wrap" justify="end">`:
  - `<Text size="2" color="gray">{user.email}</Text>`.
  - Each item: `<Link asChild size="2" key={item.href}><NextLink href={item.href}>{item.label}</NextLink></Link>`
    (import `next/link` as `NextLink`, Radix `Link` from `@radix-ui/themes`).
  - `<form action={signOut}><Button type="submit" size="1" variant="soft">Log out</Button></form>`.
- The `<ul>`/`<li>` list is dropped for a Flex row. Before dropping it, run
  `grep -rn "listitem\|getAllByRole(\"list" apps/web/src apps/web/tests` and check that no test
  relies on the list roles (none does today). If one does, keep the list as
  `<Flex asChild ...><ul>` instead.
- At 375 px the row wraps under the brand (the parent Flex has `wrap="wrap"`).

### 6. DashboardNav (`src/app/dashboard/dashboard-nav.tsx`) and the dashboard layout

- New client component (`"use client"`):
  `export function DashboardNav({ items, openCount }: { items: DashboardNavItem[]; openCount: number })`.
  - `const pathname = usePathname();` (`next/navigation`);
    `const current = currentDashboardNavHref(pathname ?? "", items);`.
  - Render `<nav aria-label="Dashboard">` with `<Flex align="center" gap="4" wrap="wrap" mb="5">`.
    For each item, `<Flex align="center" gap="1" key={item.href}>` holding
    `<Link asChild size="2" weight={isCurrent ? "bold" : "regular"} underline={isCurrent ? "always" : "hover"} color={isCurrent ? undefined : "gray"} highContrast={isCurrent}><NextLink href={item.href} aria-current={isCurrent ? "page" : undefined}>{item.label}</NextLink></Link>`.
    Put `<InboxBadge initialCount={openCount} />` after the item whose `href === inboxPath`.
  - Optionally a `<Separator size="4" mb="4" />` under the row.
- `src/app/dashboard/layout.tsx`: keep every query and early `return children` exactly. Replace
  the inline `<nav>` with
  `<DashboardNav items={dashboardNavItems({ bookingsEnabled: bookingsEnabled(), isOwner, managesPayouts })} openCount={openCount ?? 0} />`
  followed by `{children}`. Remove the now unused imports (`Link`, `InboxBadge`, `bookingsPath`,
  `inboxPath`, `payoutsPath`, `planPath`) so lint and knip stay clean.
- `src/app/dashboard/inbox-badge.tsx`: keep the state, effect, `<= 0` null and the label function.
  Render `<Badge color="red" radius="full" aria-label={openQuestionsLabel(count)}>{count}</Badge>`
  (Radix `Badge` renders a `span`, as today).

### 7. Home page (`src/app/page.tsx`)

- Server component. `<main>` stays the root element. Inside it:
  `<Flex justify="center"><Box width="100%" maxWidth="420px"><Card size="3">` (Radix layout
  props, no inline style).
  - `<PageHeader title="host-issebya" description="host-issebya: guest communication for hosts." />`
    (the sentence is unchanged; the title repeats the product name).
  - `<Flex direction="column" gap="3">` with three
    `<Button asChild size="3" variant=...><NextLink href=...>label</NextLink></Button>`: "Log in"
    (`/login`, solid), "Dashboard" (`/dashboard`, soft) and "List your property"
    (`/host/start`, soft). They are still links (`asChild` keeps the `a` element and its role).

### 8. Login (`src/app/login/page.tsx`, `src/app/login/login-form.tsx`)

- `page.tsx`: the redirect logic is untouched. Render
  `<main><Flex justify="center"><Box width="100%" maxWidth="420px"><Card size="3"><PageHeader title="Log in" /><LoginForm next={next} /></Card></Box></Flex></main>`.
- `login-form.tsx`: `useActionState`, `loginAction`, the hidden inputs and every `disabled={pending}`
  stay. For each step use `<form action={formAction}>` with
  `<Flex direction="column" gap="3">`:
  - Code step: `<Text as="p" size="2">We sent a 6-digit code to {state.email}.</Text>`; the field is
    `<Text as="label" size="2" weight="medium"><Flex direction="column" gap="1">Code<TextField.Root name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required size="3" /></Flex></Text>`;
    `<Button type="submit" size="3" disabled={pending}>Log in</Button>`.
  - Email step: the same label pattern with "Email" and
    `<TextField.Root name="email" type="email" autoComplete="email" defaultValue={state.email} required size="3" />`;
    `<Button type="submit" size="3" disabled={pending}>Send code</Button>`.
  - Error, both steps: `<Callout.Root color="red" role="alert"><Callout.Text>{state.error}</Callout.Text></Callout.Root>`.
    Keep the condition `state.error ? ... : null`.
  - Every attribute above goes onto the native `input` (`TextField.Root` passes input props
    through). Check the labels still name the inputs: the input is inside the `label` element.

### 9. Host start (`src/app/host/start/page.tsx`, `list-property-form.tsx`)

- `page.tsx`: the redirect and `ownsTenant` logic are untouched. Both branches render
  `<main><Flex justify="center"><Box width="100%" maxWidth="420px"><Card size="3"><PageHeader title="List your property" />...</Card></Box></Flex></main>`.
  The owner branch body is
  `<Text as="p">You already have a host profile. <Link asChild><NextLink href="/dashboard">Go to your dashboard</NextLink></Link></Text>`.
- `list-property-form.tsx`: the `already-owner` branch is restyled the same way (same text, same
  link). The form is a `Flex direction="column" gap="3"` with the label pattern from step 8 around
  "Business name" and `<TextField.Root name="name" required maxLength={200} size="3" />`, then
  `<Button type="submit" size="3" disabled={pending}>List your property</Button>`, then the same
  `Callout` `role="alert"` for `state.error`.

### 10. Tests

- `src/lib/routes.unit.test.ts`: add `describe("dashboardNavItems")` (all flags off gives
  Dashboard and Inbox; each flag adds its item; all on gives Dashboard, Inbox, Bookings, Payouts,
  Plan in that order with the `routes.ts` hrefs) and `describe("currentDashboardNavHref")`
  (`/dashboard` gives `/dashboard`; `/dashboard/inbox` gives the inbox path;
  `/dashboard/bookings/<uuid>` gives `/dashboard/bookings`; `/dashboard/plan/return` gives
  `/dashboard/plan`; `/dashboard/properties/new` and `/dashboard/units/<uuid>` give `/dashboard`;
  `/dashboard/inboxes` does not give the inbox path (prefix needs a `/`); `/chats` gives `null`;
  Bookings is not current when it is not in the items).
- `src/app/dashboard/dashboard-nav.dom.test.tsx`: `vi.mock("next/navigation", () => ({ usePathname: () => pathname }))`
  with a mutable `pathname`; `vi.mock("@/app/dashboard/inbox-badge", () => ({ InboxBadge: ({ initialCount }: { initialCount: number }) => <span data-testid="badge">{initialCount}</span> }))`;
  then `await import("@/app/dashboard/dashboard-nav")`; `afterEach(cleanup)`. Cases: the
  `navigation` named "Dashboard" has the links in order with their hrefs; on
  `/dashboard/bookings/<id>` only "Bookings" has `aria-current="page"`; on `/dashboard` only
  "Dashboard" has it; the badge follows the Inbox link.
- `src/app/login/login-form.dom.test.tsx`: `vi.mock("@/app/login/actions", ...)` with `sendCode`
  and `verifyCode` as `vi.fn` returning a chosen `LoginState`; `afterEach(cleanup)`. Cases: the
  email step has `getByLabelText("Email")` with `name="email"`, `type="email"` and required, a
  hidden `intent=send` and `next`, and a "Send code" button; after a submit that returns
  `{ step: "code", email: "a@b.test", next: "/dashboard" }` the text
  "We sent a 6-digit code to a@b.test." shows, with `getByLabelText("Code")` (`name="code"`) and a
  "Log in" button; a returned `error` shows in `getByRole("alert")`. Submit with
  `fireEvent.submit` on the form inside `act`, as `kb-form.dom.test.tsx` does with its actions.
- `src/app/page-header.dom.test.tsx`: the title is the level-1 heading; the description shows only
  when given.
- Run the whole web suite. If an existing test fails only because it matched markup this chore
  changed (not text), update that assertion, and only that one.

### 11. Documentation

- New `apps/web/app_docs/ui-shell.md`: Radix Themes setup (Theme props, the CSS import in the root
  layout), the app shell (top bar, `Container size="3"`), AccountMenu as an inline row (and why it
  is not a DropdownMenu), `DashboardNav` with `dashboardNavItems` and `currentDashboardNavHref`
  (and why it uses `usePathname`, not the `x-current-path` header), the centered-card pattern of
  `/`, `/login` and `/host/start`, `PageHeader` for the next UI issues, the rules (Radix
  components only, text and field names unchanged, 375 px), and the tests. Link issue #244.
- `docs/conditional-docs.md`: append at the end of the `## apps/web` section (after
  `guest-booking.md`):
  `- apps/web/app_docs/ui-shell.md` with conditions: "When adding or restyling a page or
  component in `apps/web` (Radix Themes, `PageHeader`, the centered card)", "When changing the
  root layout, the top bar, the account menu markup or the dashboard navigation row", and "When
  adding a dashboard page that should appear in the navigation (`dashboardNavItems`)".
- `apps/web/app_docs/host-inbox.md` "Navigation and badge": the layout loads the flags and
  `DashboardNav` (`src/app/dashboard/dashboard-nav.tsx`) renders Dashboard, Inbox, Bookings,
  Payouts and Plan (each when allowed), marks the current one, and shows the badge (a Radix
  `Badge`, same `aria-label`). Point to `ui-shell.md`.
- `apps/web/app_docs/login.md`: if its account menu sentence describes list markup, update it to
  the inline row; the items and logic are unchanged.
- `apps/web/AGENTS.md`: add one rule: UI uses `@radix-ui/themes` components only (no Tailwind,
  no other UI library, no CSS file beyond the root `styles.css` import); page titles go through
  `PageHeader`; never change a user-visible text, field name or accessible role while restyling.
  Behavioural rule only, details live in `app_docs/ui-shell.md`.
- `apps/web/README.md`: one line under Pages that every page has a top bar (product name and
  account menu) and that dashboard pages have the navigation row.
- No em-dash in any of these files.

### 12. Validation

- Run every command in `Validation Commands` from the worktree root and fix anything that fails
  without weakening a rule, type or test.

## Test Coverage

- `apps/web/src/lib/routes.unit.test.ts` (`*.unit.test.ts`, Vitest node): `dashboardNavItems` and
  `currentDashboardNavHref`. Catches a wrong item order, a missing or extra item for a role or the
  bookings switch, and the wrong current item on nested pages such as `/dashboard/bookings/<id>`
  or a near-miss prefix such as `/dashboard/inboxes`. Fails today because the functions do not
  exist.
- `apps/web/src/app/dashboard/dashboard-nav.dom.test.tsx` (`*.dom.test.tsx`, Vitest jsdom):
  catches the "Dashboard" navigation landmark, links or hrefs going missing, `aria-current` on the
  wrong link, and the badge moving away from Inbox. Fails today because the component does not
  exist and nothing marks the current page.
- `apps/web/src/app/login/login-form.dom.test.tsx` (`*.dom.test.tsx`): pins the field names,
  labels, hidden inputs, button labels, the code-step sentence and the `alert` role of the
  restyled login form, so the move to `TextField`/`Button`/`Callout` cannot break the login
  integration flow or the owner guides. No test covers the login form markup today.
- `apps/web/src/app/page-header.dom.test.tsx` (`*.dom.test.tsx`): the title is an `h1` and the
  description is optional. It fails without the new component, and it guards the contract the next
  two UI issues rely on.
- No test for the Radix dependency, the CSS import, the top bar layout or the home and host start
  restyle: they are pure presentation with no logic, and `next build` plus typecheck catch a broken
  import or prop. There is no E2E suite (profile Tests: "E2E: none yet") and the profile marks
  `web` as a workspace ADW may not start until E2E exists, so no spec or journey is added. For the
  review phase, the paths to look at (diff-based now; screenshot when E2E exists) are `/`,
  `/login` (email and code steps), `/host/start`, `/dashboard`, `/dashboard/inbox` and
  `/dashboard/bookings/<id>`, at 1280 px and 375 px wide.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn install --immutable` - the lockfile is consistent with the new dependency.
- `yarn turbo run typecheck --filter=./apps/web` - Radix props, `asChild` children and the new
  route functions type-check.
- `yarn turbo run lint --filter=./apps/web` - lint, including the `@/` import rule and unused
  imports removed from the dashboard layout.
- `yarn prettier --check .` - formatting of all changed and new files, docs included.
- `yarn knip` - no unused export (`DashboardNavItem`, `PageHeader`, the nav functions) and the new
  dependency is used.
- `yarn check:em-dash` - no em-dash in tracked files (profile Protected rule, also run by
  lefthook).
- `yarn turbo run test --filter=./apps/web` - every existing web test still passes, plus the new
  unit and DOM tests (integration tests skip without the local stack).
- `yarn turbo run build --filter=./apps/web` - `next build` passes with the global Radix CSS
  import in the root layout and the client/server split (`DashboardNav` is a client component
  rendered from a server layout).

## Notes

- `supabase/` is untouched, so the database checks (`yarn supabase start`, `db reset`,
  `test db`) are not needed for this chore.
- Never start the web dev server (profile: `web` "no (until E2E)"; root `yarn dev` and
  `yarn dev:web` are Protected).
- Commit scope is `web` (Conventional Commits, for example
  `feat(web): add Radix Themes and the app shell`); docs-only commits under `docs/` have no scope.
  No `Co-Authored-By` line (profile Documentation and root `AGENTS.md`).
- Radix Themes components marked `"use client"` internally (Theme, Button, TextField and so on)
  can be rendered from server components. Do not add `"use client"` to `layout.tsx`, `page.tsx`,
  `account-menu.tsx` or `page-header.tsx`.
- Server action props on `<form action={...}>` stay on the native `form` element; Radix is only
  used for the controls inside it.
- Radix layout props (`width`, `maxWidth`, `px`, `py`, `mb`, `gap`, `wrap`) replace any need for a
  CSS file. If a gap truly needs CSS (it should not), the issue allows only a small
  `src/app/globals.css`; explain why in the doc.
- The dashboard nav order changes from "Plan, Payouts" to "Payouts, Plan" as the issue asks. The
  set of links and their visibility rules do not change.
- Later UI issues (guest pages, host dashboard) reuse `PageHeader` and the centered-card pattern
  described in `apps/web/app_docs/ui-shell.md`.
