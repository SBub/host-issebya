# Chore: UI 2/3: restyle the guest pages with Radix Themes (stay, chats, book, trips)

## Metadata

issue_number: `245`
adw_id: `8158f85e`
issue_json: `{"number":245,"title":"UI 2/3: guest pages with Radix Themes (stay, chat, book, trips)"}`

## Chore Description

Restyle the guest-facing pages of `apps/web` with Radix Themes (`@radix-ui/themes` 3.3.0) on top of
the app shell that issue #244 added (merged in `67a349c`: `Theme` in `src/app/layout.tsx`,
`PageHeader`, the centered card, the label and red `Callout` patterns, all described in
`apps/web/app_docs/ui-shell.md`). These pages open the demo video.

Pages in scope:

- `/stay/[unitId]` (`page.tsx`, `busy-calendar.tsx`, `chat-thread.tsx`): unit title through
  `PageHeader`, the facts in a `Card`, amenities as `Badge`s, the "Availability" months as a
  responsive `Grid` of Radix `Table`s with busy days still struck through (`<s>`), the chat as a
  `Card` panel with message bubbles: guest right, assistant left, host messages on a clearly
  different yellow (amber) background. "Typing..." stays visible.
- `/chats` and `/chats/[conversationId]`: the list as `Card`s, the history with the same bubbles
  (it reuses `ChatThread`).
- `/book/[unitId]` (`page.tsx`, `pay-form.tsx`, `calendar-recheck.tsx`): a summary `Card` (unit,
  dates, guests), the nights in a Radix `Table`, the total in bold, the cancellation policy as
  `Text`, the hold sentence in a `Callout`, a large Pay `Button`, errors in a red `Callout`.
- `/trips` and `/trips/[bookingId]` (`page.tsx`, `pay-now-form.tsx`): the status as a `Badge`
  (Confirmed green, Waiting amber, Held blue, Cancelled and Expired gray), the total, the Pay now
  button where it exists today.

Hard rules (from the issue and `apps/web/AGENTS.md`):

- Radix Themes components only. No Tailwind, no other UI library, no new CSS file. Colours that
  Radix props cannot express (the bubble backgrounds) are set with an inline `style` object that
  uses only Radix colour tokens (`var(--accent-a3)`, `var(--gray-a3)`, `var(--amber-a4)`,
  `var(--amber-9)`, `var(--radius-3)`), exactly like the existing `HOST_MESSAGE_STYLE` already
  does with raw hex values today. No `globals.css` is needed.
- No behaviour change: server actions, data loading, `failOnDbError` calls, routes, redirects,
  `notFound()` calls, RLS, `useActionState`, timers, realtime and read receipts stay exactly as
  they are. Only the returned JSX changes.
- Every user-visible sentence and button label stays byte-for-byte the same (including "Pay ...",
  "Pay now ...", "Opening payment...", "Chat with us", "Send", "Retry", "Typing...",
  "No messages yet.", "Total ...", "My chats", "My trips"). No new user-visible text is added
  (so the trip page's held state gets no new "Held" word: its blue is the hold sentence's
  `Callout`). Form field names, hidden inputs, `aria-label`s and roles (`status`, `alert`) stay.
- Server components stay server components (no new `"use client"`); Radix components render
  from them (ui-shell doc). Client components stay the same three (`chat-thread.tsx`,
  `pay-form.tsx`, `pay-now-form.tsx`, plus the null-rendering `calendar-recheck.tsx` and
  `hold-refresh.tsx`).
- Desktop first, nothing breaks at 375 px: `wrap="wrap"` on rows, `width="100%"` plus `maxWidth`,
  the calendar grid collapses to one column.
- Existing tests pass; a test is changed only where it matched on markup that Radix had to change
  (a class attribute now sits inside a tag), never on text. Every such update keeps the assertion
  meaningful (a negative `not.toContain` on an exact old markup string must become a regex, or it
  would pass trivially).
- No em-dash anywhere.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md` - repo conventions (Yarn only, Conventional Commits, lefthook).
- `apps/web/AGENTS.md` - web rules: Radix only, `PageHeader` for titles, never change text, field
  names or roles, `@/` imports only, `*.dom.test.tsx` conventions.
- `apps/web/app_docs/ui-shell.md` - the #244 shell: `Theme` settings (accent teal, gray slate),
  `PageHeader`, `Link asChild` around `next/link`, label pattern, red `Callout role="alert"`,
  375 px rule. The patterns this chore reuses.
- `apps/web/app_docs/guest-messages.md` - the guest chat (`ChatThread`, sender labels, host reply
  style, typing and slow-reply indicator, read receipts) so nothing of its behaviour moves.
- `apps/web/app_docs/guest-booking.md` - `/book`, `/trips`, Pay and Pay now, hold sentences and
  the trip page views (`tripView`, `isPayNowOpen`).
- `specs/issue-244-adw-b499bbfb-sdlc_planner-radix-themes-app-shell.md` - how the previous UI issue
  restyled and which tests it updated.
- `apps/web/src/app/page-header.tsx` - `PageHeader({ title, description })`: level-1 `Heading`
  plus optional gray `Text`.
- `apps/web/src/app/login/login-form.tsx`, `apps/web/src/app/host/start/page.tsx` - worked
  examples of the Radix patterns (Card, Callout, Button inside a native form).
- `apps/web/src/app/stay/[unitId]/page.tsx` - stay page (server). Restyle.
- `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` - Availability months (server). Restyle.
- `apps/web/src/app/stay/[unitId]/chat-thread.tsx` - chat thread (client), shared with
  `/chats/[conversationId]`. Restyle to bubbles.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` - matches on `<li>Wi-Fi</li>`,
  `<strong>Tenant A (host)</strong>: ...`, `<strong>You</strong>: Hello A`, `SEND_BUTTON =
'<button type="submit">Send</button>'`, `/<table>/g` (6), `<caption>December 2026</caption>`,
  `indexOf("<caption>December 2026")`, `data-busy="true" aria-label="2027-02-10 busy"><s>10</s>`,
  `not.toContain("disabled")`. Markup updates needed (see step 8).
- `apps/web/src/app/chats/page.tsx`, `apps/web/src/app/chats/page.unit.test.ts` - chats list
  (server) and its text/href test (no markup match, should pass unchanged).
- `apps/web/src/app/chats/[conversationId]/page.tsx`,
  `apps/web/src/app/chats/[conversationId]/page.unit.test.ts` - history page; the test has
  `not.toContain('<button type="submit">Send</button>')`, which must become a regex.
- `apps/web/src/app/book/[unitId]/page.tsx`, `pay-form.tsx`, `calendar-recheck.tsx`,
  `page.unit.test.ts`, `calendar-recheck.dom.test.tsx` - booking page; the test matches
  `<a href="/trips/${holdId}">Go to your booking</a>` exactly (markup update needed).
- `apps/web/src/app/trips/page.tsx`, `apps/web/src/app/trips/page.unit.test.ts` - trips list; the
  test matches `<h1>My trips</h1>` (markup update needed once `PageHeader` renders it).
- `apps/web/src/app/trips/[bookingId]/page.tsx`, `pay-now-form.tsx`, `hold-refresh.tsx`,
  `page.unit.test.ts`, `hold-refresh.dom.test.tsx` - trip page.
- `apps/web/src/lib/booking-lists.ts` - `bookingStatusText` and the private
  `BOOKING_STATUS_TEXT` (hold "Waiting for payment", confirmed, expired, cancelled; a hold past
  its time reads "Expired" through `holdIsPast`).
- `apps/web/src/lib/bookings.ts` - `TripView` (`waiting | held | confirmed | expired |
cancelled`), `tripView`, `holdIsPast`, the booking texts.
- `apps/web/src/lib/chat-thread.ts` - `senderLabel`, `STATUS_TEXT`, `TYPING_TEXT`,
  `SLOW_REPLY_TEXT`, `RETRY_TEXT` (unchanged).
- `apps/web/vitest.config.ts`, `knip` config at the root, `lefthook.yml` - test projects, dead code
  (a new export must be used), hooks.
- `docs/conditional-docs.md` - index; add the new doc at the end of the `apps/web` section.
- `node_modules/@radix-ui/themes/dist/esm/components/table.js` - verified facts: `Table.Root`
  renders `<div class="rt-TableRoot">` + a `ScrollArea` + `<table class="rt-TableRootTable">`
  with the children inside the table (so a native `<caption>` child stays a caption);
  `Table.Cell` renders `<td class="rt-TableCell" ...props>` (class first, then the props, so
  `data-busy="true" aria-label="..."><s>10</s>` still appears verbatim). `BaseButton` renders
  `disabled` only when it is truthy. `TextArea` passes every prop (including `aria-label`,
  `maxLength`, `value`, `onChange`) to the inner native `textarea`.

### New Files

- `apps/web/src/lib/trip-badges.ts` - pure mapping from a booking state to a Radix `Badge` colour,
  shared by `/trips` and `/trips/[bookingId]`.
- `apps/web/src/lib/trip-badges.unit.test.ts` - unit test of that mapping.
- `apps/web/app_docs/guest-pages-ui.md` - feature doc of the restyled guest pages.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Badge colour mapping (`src/lib/trip-badges.ts`)

- Add, with a short comment and no `next/*` or React import:
  - `export type TripBadgeColor = "green" | "amber" | "blue" | "gray";` (all valid Radix `Badge`
    `color` values; assignable to the prop without a cast).
  - `export const TRIP_VIEW_BADGE_COLOR: Record<Exclude<TripView, "held">, TripBadgeColor>` =
    `{ confirmed: "green", waiting: "amber", expired: "gray", cancelled: "gray" }` (import
    `type TripView` from `@/lib/bookings`). `held` has no status text today, so it has no badge;
    its blue is the hold `Callout` (step 7).
  - `export function tripListBadgeColor(status: string, holdExpiresAt: string | null, now: Date):
TripBadgeColor`: `hold` past its time (`holdIsPast`) is `gray` (it reads "Expired"),
    `hold` otherwise `amber` (it reads "Waiting for payment"), `confirmed` `green`, `expired` and
    `cancelled` and any unknown status `gray`. It must agree with `bookingStatusText`, so use the
    same `holdIsPast` from `@/lib/bookings`.
- Both exports are used by steps 6 and 7 (knip).

### 2. Chat bubbles (`src/app/stay/[unitId]/chat-thread.tsx`, client)

- Keep every hook, handler, the reducer, realtime, read receipts and the timers untouched.
- Replace `HOST_MESSAGE_STYLE` with a `bubbleStyle(role)` (or a `Record` keyed by role, default
  assistant) returning a `CSSProperties` built from Radix tokens only:
  guest `{ background: "var(--accent-a3)", borderRadius: "var(--radius-3)" }`,
  assistant `{ background: "var(--gray-a3)", borderRadius: "var(--radius-3)" }`,
  host `{ background: "var(--amber-a4)", borderLeft: "3px solid var(--amber-9)",
borderRadius: "var(--radius-3)" }` (clearly yellow, distinct from both others).
- The list: `<Flex asChild direction="column" gap="2" p="0" m="0"><ul>` (the flex container drops
  the bullets; `p="0" m="0"` remove the default list indent). Each message:
  `<Flex asChild justify={message.role === "guest" ? "end" : "start"}><li key data-role={message.role}>`
  holding `<Box px="3" py="2" maxWidth="80%" style={bubbleStyle(message.role)}>`. Keep `key` and
  `data-role` on the `li`.
- Bubble content, text unchanged: `<Text as="p" size="2"><Strong>{senderLabel(...)}</Strong>:
{message.content}</Text>` (the `: ` stays directly after the label), then the status as
  `<Text as="span" size="1" color="gray"> {status}</Text>` when present, then for `failed` a
  `<Button type="button" size="1" variant="soft" onClick={() => handleRetry(message)}>{RETRY_TEXT}</Button>`.
  Text wraps inside the bubble (`maxWidth="80%"`), so long messages do not overflow at 375 px.
- "No messages yet." as `<Text as="p" color="gray" size="2">`.
- Indicator: `<Text as="p" role="status" color="gray" size="2">` with the same text; it stays
  rendered whenever `indicator` is set (visible "Typing...").
- Send form: keep the native `<form onSubmit={handleSubmit}>`. Inside it a
  `<Flex gap="2" align="end" mt="3" wrap="wrap">` holding a `<Box flexGrow="1" minWidth="200px">`
  around `<TextArea aria-label="Message" maxLength={GUEST_MESSAGE_MAX_LENGTH} value={draft} onChange={...} />`,
  then `<Button type="submit">Send</Button>`. No `disabled` prop (none today).

### 3. Availability calendar (`src/app/stay/[unitId]/busy-calendar.tsx`, server)

- `<section>` stays. Heading `<Heading as="h2" size="4" mb="2">Availability</Heading>`, the three
  sentences as `<Text as="p" size="2" color="gray">` (the unconfirmed sentence may use
  `color="amber"`; same text).
- Months in `<Grid columns={{ initial: "1", sm: "2", md: "3" }} gap="4" mt="3">`; each month a
  `<Table.Root key size="1" variant="ghost">` whose first child is the native
  `<caption>{month.label}</caption>` (keeps the table's accessible name; Radix has no caption
  component), then `Table.Header`/`Table.Row`/`Table.ColumnHeaderCell scope="col"` for weekdays,
  `Table.Body`/`Table.Row` (same `key`) and `Table.Cell` for days. Blank cells stay empty
  `Table.Cell`. Day cells keep `data-busy`, `data-past` and `aria-label` exactly as today; the
  busy content stays `<s>{cell.day}</s>` as the only child (visibly struck through); add
  `justify="center"` on cells if the prop is available, otherwise leave default alignment.
- Past days may get gray text only through a Radix prop on a wrapper `Text`; do not wrap the busy
  `<s>` (keeps the exact `><s>10</s>` markup). If wrapping non-busy past days in
  `<Text color="gray">` is done, do it only for non-busy cells.

### 4. Stay page (`src/app/stay/[unitId]/page.tsx`, server)

- Data loading, `failOnDbError`, `stayChatView`, `startChat` binding: unchanged.
- `<main>` stays the root. `PageHeader title={unit.property_name} description={unit.name}`.
- Facts in `<Card size="2" mb="4">` with `<Flex direction="column" gap="1">` of
  `<Text as="p">` lines: the type and guests line, the price line (`weight="bold"`), description,
  check-in, check-out; texts identical.
- Amenities (only when present): `<section>` with `<Heading as="h2" size="4" mb="2">Amenities</Heading>`
  and `<Flex asChild wrap="wrap" gap="2" p="0" m="0"><ul>` of `<li key><Badge variant="soft"
color="gray">{amenity}</Badge></li>`.
- House rules: `<section>`, `Heading as="h2" size="4"`, `<Text as="p">`.
- `OWN_PROPERTY_TEXT` in `<Callout.Root color="gray" mb="4"><Callout.Text>` (no role added).
- Chat panel (`thread` and `history` views): `<Card size="2" asChild mb="4"><section>` (or a
  `section` inside the `Card`) with `<Heading as="h2" size="4" mb="3">Your conversation</Heading>`
  and `ChatThread` unchanged in props; `CHAT_OFF_TEXT` as `<Text as="p" color="gray" mt="3">`.
- `start` view: the native `<form action={startChat.bind(null, unit.id)}>` with
  `<Button type="submit" size="3">Chat with us</Button>`.
- `BusyCalendar` stays last (below the chat; a test checks the order).
- Order and conditions of every block exactly as today. Wrap the content in
  `<Flex direction="column" gap="4">` only if it keeps that order.

### 5. Chats (`src/app/chats/page.tsx`, `src/app/chats/[conversationId]/page.tsx`, server)

- List: `PageHeader title="My chats"` in both branches (no guest, list). Each conversation a
  `<Card key asChild>` around nothing interactive extra: `<Card key size="2"><Flex justify="between"
align="center" gap="3" wrap="wrap">` with the existing link as `<Link asChild weight="medium"><NextLink
href=...>{unit.property_name}, {unit.name}</NextLink></Link>` (rename the `next/link` import to
  `NextLink`, as in `account-menu.tsx`; same href and text; the deleted-unit link to
  `/chats/<id>` with "Unit no longer listed" stays) and the status as
  `<Text color="gray" size="2">({conversation.status})</Text>`. Cards in
  `<Flex direction="column" gap="3">`. "No chats yet." as `<Text as="p" color="gray">`.
  Keep the comment about deleted units.
- History page: `PageHeader title="My chats" description="Unit no longer listed"`, then
  `<Card size="2">` with `ChatThread` (same props) and `CHAT_OFF_TEXT` as gray `Text`.
- Note: `/chats` kept no `ul`/`li` in its test; the `ul` becomes the `Flex` of Cards (the
  "list as Cards" the issue asks for). The test matches only hrefs and text.

### 6. Trips list (`src/app/trips/page.tsx`, server)

- `PageHeader title="My trips"`. "No trips yet." as gray `Text`.
- Each trip a `<Card key size="2">` in a `<Flex direction="column" gap="3">`, inside
  `<Flex justify="between" align="center" gap="3" wrap="wrap">`: left `<Flex direction="column"
gap="1">` with the unit link (`Link asChild` around `NextLink`, same href and text) and the
  dates `<Text size="2" color="gray">` (same string); right
  `<Badge size="2" color={tripListBadgeColor(trip.status, trip.hold_expires_at, now)}>`
  `{bookingStatusText(trip.status, trip.hold_expires_at, now)}</Badge>`.

### 7. Trip page (`src/app/trips/[bookingId]/page.tsx` server, `pay-now-form.tsx` client)

- `PageHeader title={booking.unit_name}`. Summary `<Card size="2" mb="4">` with
  `<Flex direction="column" gap="1">`: the check-in/out line, the guests line, the total
  `<Text as="p" weight="bold" size="4">{`Total ${totalText}`}</Text>`.
- Held and Pay now open: `<Callout.Root color="blue" mb="3"><Callout.Text>` with the
  "Your dates are held until ..." sentence (blue = Held), then `PayNowForm`.
- Held with the window closed: keep `role="status"`: `<Callout.Root color="gray" role="status">
<Callout.Text>{paymentWindowClosedText(...)}</Callout.Text></Callout.Root>`.
- Other views: `<Text as="p" role="status"><Badge size="2" color={TRIP_VIEW_BADGE_COLOR[view]}>
{STATE_TEXT[view]}</Badge></Text>`. `STATE_TEXT` unchanged.
- `HoldRefresh` unchanged.
- `PayNowForm`: native form kept; `<Button type="submit" size="3" disabled={pending}>` same label
  logic; the message as `<Callout.Root color="red" role="alert" mt="3"><Callout.Text>`.

### 8. Booking page (`src/app/book/[unitId]/page.tsx` server, `pay-form.tsx`, `calendar-recheck.tsx` clients)

- Invalid link branch: `<main>` with `<Callout.Root color="red"><Callout.Text>
{BOOKING_LINK_INVALID_TEXT}</Callout.Text></Callout.Root>` (no role, as today).
- Main branch: `PageHeader title={unit.property_name} description={unit.name}`; summary
  `<Card size="2" mb="4">` with the check-in/out line and the guests line as `<Text as="p">`.
- Price (when `quote`): `<section>` with `<Heading as="h2" size="4" mb="2">Price</Heading>`, a
  `<Table.Root size="1" variant="surface">` with `Table.Body` and one `Table.Row key={night.date}`
  per night holding one `Table.Cell` with the exact current string
  (`Wed, 6 Jan 2027: €150.01 (Summer)`; the issue's Table is honoured without splitting a
  user-visible sentence the test matches), then `<Text as="p" weight="bold" size="4" mt="2">`
  `{`Total ${totalText}`}`.
- Cancellation policy: `<section>`, `Heading as="h2" size="4"`, `<Text as="p">` same text.
- Own hold: `<Text as="p">{OWN_HOLD_TEXT}</Text>` then `<Link asChild><NextLink
href={tripPath(...)}>{OWN_HOLD_LINK_TEXT}</NextLink></Link>`.
- Bookable: hold sentence in `<Callout.Root color="blue" mb="3"><Callout.Text>`, then `PayForm`.
- Not bookable: `bookingReasonText(page.reason)` in `<Callout.Root color="amber"><Callout.Text>`
  (no role, as today).
- `CalendarRecheck` stays where it is.
- `PayForm`: hidden inputs unchanged (same names and values); `<Button type="submit" size="4"
disabled={pending}>` with the same label logic; the message as `<Callout.Root color="red"
role="alert" mt="3"><Callout.Text>`.
- `CalendarRecheck`: the gave-up sentence as `<Text as="p" role="status" color="gray">`; logic
  unchanged.

### 9. Update tests that matched on markup (text untouched)

Run `yarn turbo run test --filter=./apps/web` first and change only what fails because a tag now
carries a class. Expected updates:

- `src/app/stay/[unitId]/page.unit.test.ts`:
  - `"<li>Wi-Fi</li>"` to `toMatch(/<li><span[^>]*>Wi-Fi<\/span><\/li>/)`.
  - `"<strong>Tenant A (host)</strong>: Yes, there is a crib."` to
    `toMatch(/<strong[^>]*>Tenant A \(host\)<\/strong>: Yes, there is a crib\./)`; same for
    `<strong>You</strong>: Hello A`.
  - `SEND_BUTTON` becomes a regex `/<button[^>]*type="submit"[^>]*>Send<\/button>/` used with
    `toMatch` / `not.toMatch` (both the positive and the negative case).
  - `html.match(/<table>/g)` to `html.match(/<table[\s>]/g)` (still 6).
  - `<caption>December 2026</caption>` and `May 2027` stay as they are if the caption stays
    native (it does); `indexOf("<caption>December 2026")` stays valid too.
  - `data-busy="true" aria-label="2027-02-10 busy"><s>10</s>` stays valid (verified: `Table.Cell`
    puts `class` before the props).
  - `not.toContain("disabled")` must still pass (no `disabled` prop on the Send button; Radix
    adds `data-disabled` only when disabled). If a Radix class name ever contains `disabled`,
    narrow it to `not.toMatch(/\sdisabled(=|\s|>)/)`; do not drop it.
- `src/app/chats/[conversationId]/page.unit.test.ts`: `not.toContain('<button type="submit">Send</button>')`
  to `not.toMatch(/<button[^>]*type="submit"[^>]*>Send<\/button>/)` (otherwise it would pass
  trivially).
- `src/app/book/[unitId]/page.unit.test.ts`: `` `<a href="/trips/${holdId}">Go to your booking</a>` ``
  to a regex ``new RegExp(`<a[^>]*href="/trips/${holdId}"[^>]*>Go to your booking</a>`)``.
- `src/app/trips/page.unit.test.ts`: `"<h1>My trips</h1>"` to `toMatch(/<h1[^>]*>My trips<\/h1>/)`.
- Any other failure must be read carefully: if it is about text, the markup is wrong, fix the
  page, not the test.

### 10. Add the new unit test (`src/lib/trip-badges.unit.test.ts`)

- See Test Coverage. Use `vitest` `describe/it/expect`, `@/lib/trip-badges` import.

### 11. Documentation

- Create `apps/web/app_docs/guest-pages-ui.md` (no em-dash): `**Specifications:**` with this
  spec; per page the Radix structure used; the bubble rule (guest right `--accent-a3`, assistant
  left `--gray-a3`, host left `--amber-a4` with an amber left border, tokens only, inline style
  because `Box`/`Card` have no background prop); the calendar (`Grid` of `Table.Root`, native
  `caption`, `<s>` as the busy cell's only child); the badge colours and `trip-badges.ts`; why
  held has no badge (no new text); the tests updated on markup and the regex convention.
- Append to the `apps/web` section of `docs/conditional-docs.md`, after the `ui-shell.md` entry:
  `apps/web/app_docs/guest-pages-ui.md` with conditions: "When restyling or changing the markup
  of `/stay`, `/chats`, `/book` or `/trips`", "When changing the chat bubble colours or the
  host-vs-assistant distinction in `ChatThread`", "When changing booking status badge colours
  (`trip-badges.ts`)".
- Add one line in `apps/web/app_docs/ui-shell.md` under Rules or the PageHeader section pointing
  to `guest-pages-ui.md` for the guest pages (optional, keeps the two docs linked).

### 12. Run the validation commands

- Run every command in `Validation Commands`; fix failures at their cause.

## Test Coverage

- `apps/web/src/lib/trip-badges.unit.test.ts` (Vitest unit, `*.unit.test.ts`): asserts
  `TRIP_VIEW_BADGE_COLOR` is `confirmed` green, `waiting` amber, `expired` and `cancelled` gray,
  and `tripListBadgeColor` gives `confirmed` green, `hold` with a future or null
  `hold_expires_at` amber, `hold` past its time gray (and agrees with `bookingStatusText`
  reading "Expired"), `expired`, `cancelled` and an unknown status gray. Fails without this
  change (the module does not exist) and catches a wrong or drifting status colour, which no
  current test covers.
- The existing page unit tests (`stay`, `chats`, `chats/[conversationId]`, `book`, `trips`,
  `trips/[bookingId]`) and DOM tests (`calendar-recheck`, `hold-refresh`) keep guarding that every
  text, href, field name, hidden input, role and the calendar's busy markup survive the
  restyle; their markup-only updates are listed in step 9.
- The visual result itself (bubble alignment and colours, grid, 375 px) has no automated layer:
  the profile has no E2E and no browser review yet ("E2E: none yet"; `web` is not started by
  ADW). No E2E spec or `e2e/*.md` journey is added. For a manual or future review, the paths to
  screenshot at 1280 px and 375 px wide are: `/stay/<unitId>` (signed out, with a thread
  containing guest, assistant and host messages, and with "Typing..."), `/chats`,
  `/chats/<deleted-unit conversation id>`, `/book/<unitId>?from=...&to=...&guests=2` (bookable,
  not bookable, own hold, pay error), `/trips` (confirmed, waiting, expired), `/trips/<bookingId>`
  (held with Pay now, window closed, waiting, confirmed, cancelled).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - the Radix props (`color`, `maxWidth`,
  `columns`, `asChild`) and the new module type-check.
- `yarn turbo run lint --filter=./apps/web` - `@/` import rule, security and React lint.
- `yarn prettier --check .` - formatting of every changed file, spec and doc included.
- `yarn knip` - the new exports are used, no dead imports (e.g. a removed `next/link` default
  import name).
- `yarn turbo run test --filter=./apps/web` - every page, DOM and the new unit test pass.
- `yarn turbo run build --filter=./apps/web` - `next build` compiles the server/client split.
- `yarn check:em-dash` - no em-dash in any tracked file (also run by lefthook).

## Notes

- Dependency check: #244 is merged on the base branch (`67a349c`, `@radix-ui/themes` ^3.3.0 in
  `apps/web/package.json`, `PageHeader` and the ui-shell doc present). No new dependency.
- Do not run any dev server (`yarn dev`, `yarn workspace web dev`): Protected section. No
  `supabase/` change, so the database steps do not apply.
- Import names: `Link` from `@radix-ui/themes` and `NextLink` from `next/link` where both are
  needed, as `account-menu.tsx` does.
- `Strong`, `Table`, `Callout`, `Badge`, `DataList` exist in Radix Themes 3.3.0; `DataList` was
  considered for the stay facts and the nights, but it would split current sentences into
  label/value pairs or add labels (new visible text), so `Card` + `Text` and a one-column
  `Table` keep the text exact. Record this in the doc.
- Inline `style` with Radix CSS variables is the one non-prop styling used (bubbles only); it
  replaces the existing hex-valued `HOST_MESSAGE_STYLE`, so no CSS file is added.
- `Table.Root` wraps the table in a Radix `ScrollArea`, so a month never overflows the page at
  375 px; the `Grid` drops to one column below `sm`.
- Commit scope: `web` changes as `chore(web): ...`; the spec as a scopeless `chore: ...`.
  No `Co-Authored-By` line (repo rule overrides).
