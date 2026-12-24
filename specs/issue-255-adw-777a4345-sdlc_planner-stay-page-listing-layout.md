# Feature: Stay page like a listing (sections, amenity icons, two-month calendar, booking card)

## Metadata

issue_number: `255`
adw_id: `777a4345`
issue_json: `{"number":255,"title":"UI: stay page like a listing (sections, amenity icons, two-month calendar, booking card)"}`

## Feature Description

The public unit page `/stay/[unitId]` (`apps/web`) shows the unit as one stacked card of text, a
row of amenity badges, the house rules and six month tables. This feature restyles it as a
listing page: a header with the unit name (and the **Chat with us** button when there is a booking
card), a two-column layout on desktop (content about 2/3 on the left, a sticky right column), short
summary lines, description and house rules clamped to about four lines with **Show more** /
**Show less**, a "What this place offers" grid of amenities with icons (first 10, the rest in a
Radix `Dialog`), an availability calendar that shows two months with **<** / **>** paging (one
month at phone width), and a booking card that sends the guest to the existing booking page
`/book/<unitId>?from=...&to=...&guests=...`.

No database, RLS, RPC or server action changes. The page keeps loading exactly the same data
(`get_public_unit`, `public_busy_days` over the same six months, `public_calendar_synced_at`,
`public_calendar_degraded`, `isOwnUnit`). The booking page keeps doing all checks and pricing.

## User Story

As a guest looking at a unit
I want the stay page to read like a holiday-rental listing, with the key facts first, amenities at
a glance, an easy-to-page calendar and a card to pick dates and guests
So that I can quickly decide whether the place fits and go straight to booking it.

## Problem Statement

The stay page is hard to scan: type, price, description, times, amenities and rules sit in one
block or as plain badges, the full description and rules push the calendar far down, six month
tables fill the screen, and there is no way to start a booking from the page; a guest must already
have a `/book/...` link from the agent.

## Solution Statement

Keep the server page as the data loader and split the view into small components:

- Pure, unit-tested helpers in `src/lib/stay-listing.ts` (amenity keyword to icon key, the amenity
  preview, paragraphs and the clamp decision, the booking card's link building) and the month
  window logic added to `src/lib/busy-calendar.ts`.
- `showBookingCard` in `src/lib/stay-view.ts` decides the card: `bookingsEnabled()` and not the
  viewer's own unit.
- Layout with Radix Themes props only: a `Grid` with responsive `columns` and `areas`, so the DOM
  order is summary, right column, details. On phone (one column) the booking card therefore sits
  right after the summary; on desktop the right column spans both rows and its inner `Box` is
  `position="sticky"`.
- Client components only where there is state: `ClampedText` (toggle), `MonthPager` (month window),
  `BookingCard` (dates, guests, navigation). The amenities section stays a server component; Radix
  Themes `Dialog` is already a client component internally and works uncontrolled.
- `lucide-react` (owner approved) is added to `apps/web` for amenity icons only.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repository conventions (Yarn only, Conventional Commits, lefthook).
- `.adw/project.md` - build, test and filter commands; no dev server; no em-dash.
- `apps/web/AGENTS.md` - Radix Themes only, `@/` imports only, `*.dom.test.tsx` rules (mock
  `next/navigation`, `afterEach(cleanup)`), never change a user-visible text while restyling.
- `apps/web/app_docs/ui-shell.md` - Radix setup, `PageHeader`, the guest pages section (stay page,
  busy calendar), `FormSelect`, test helpers `src/testing/radix.ts` and `src/testing/dom-setup.ts`.
  Must be updated.
- `apps/web/app_docs/guest-booking.md` - `/book/[unitId]`, `parseStayQuery`, `bookPath`,
  `BOOKINGS_ENABLED`. Must be updated (the stay page's booking card is a new entry point).
- `apps/web/app_docs/guest-chats-inbox.md` - the stay page's "Chat with us" button (`stayChatView`,
  `startChat`). Must be updated (button placement).
- `apps/web/app_docs/absolute-imports.md` - import path rule for new files under `src/`.
- `apps/web/src/app/stay/[unitId]/page.tsx` - the stay page; restructured layout.
- `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` - availability section; becomes the server
  shell around the new `MonthPager`.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts` - server-render tests of the page; adapted to
  the new markup and extended for the booking card.
- `apps/web/src/app/stay/[unitId]/actions.ts` - `startChat` (unchanged, used by the button).
- `apps/web/src/lib/busy-calendar.ts` - `buildBusyMonths`, `CALENDAR_MONTHS`, texts; gets the
  month window helper.
- `apps/web/src/lib/busy-calendar.unit.test.ts` - extended for the month window.
- `apps/web/src/lib/stay-view.ts` and `apps/web/src/lib/stay-view.unit.test.ts` - `stayChatView`,
  `OWN_PROPERTY_TEXT`; gets `showBookingCard`.
- `apps/web/src/lib/env.ts` - `bookingsEnabled()` (server only, read at call time).
- `apps/web/src/lib/routes.ts` - `bookPath(unitId, stay)`, the only place that builds `/book` URLs.
- `apps/web/src/lib/bookings.ts` - `parseStayQuery` (reused to validate the card's dates and guests).
- `apps/web/src/lib/unit-display.ts` - `formatPrice`, `formatTime`, `guestsText`, `unitTypeLabel`.
- `apps/web/src/lib/profiles.ts` - `isOwnUnit`.
- `apps/web/src/app/page-header.tsx` - `PageHeader` (title h1 plus description).
- `apps/web/src/app/dashboard/form-select.tsx` - `FormSelect`, reused for the guests `Select`
  (hidden input under the real `name`, works in a native GET form).
- `apps/web/src/testing/radix.ts`, `apps/web/src/testing/dom-setup.ts` - jsdom helpers for Radix
  `Select` (`chooseOption`, `optionValues`) and the `ResizeObserver` stub.
- `apps/web/src/app/book/[unitId]/calendar-recheck.dom.test.tsx` - model for a dom test that mocks
  `next/navigation`.
- `apps/web/vitest.config.ts` - node project (`*.unit.test.ts(x)`) and dom project (`*.dom.test.tsx`).
- `apps/web/package.json` - gets `lucide-react`.
- `knip.json` - dead-code check of `apps/web` (new exports must be used).
- `docs/conditional-docs.md` - index; gets the new doc entry at the end of the `## apps/web` section.

### New Files

- `apps/web/src/lib/stay-listing.ts` - pure helpers: `AmenityIconKey`, `amenityIconKey(label)`,
  `AMENITY_PREVIEW_COUNT`, `amenityPreview(list)`, `textParagraphs(text)`, `needsClamp(text)`,
  `nextDay(date)`, `bookingCardHref(input)`.
- `apps/web/src/lib/stay-listing.unit.test.ts` - unit tests of the above.
- `apps/web/src/app/stay/[unitId]/amenity-icon.tsx` - `AMENITY_ICONS: Record<AmenityIconKey, LucideIcon>`
  and `AmenityIcon` (the only file importing `lucide-react`).
- `apps/web/src/app/stay/[unitId]/amenities-section.tsx` - "What this place offers" grid and the
  "Show all N amenities" `Dialog` (server component).
- `apps/web/src/app/stay/[unitId]/clamped-text.tsx` - `"use client"` `ClampedText` with Show more /
  Show less.
- `apps/web/src/app/stay/[unitId]/clamped-text.dom.test.tsx` - toggle test.
- `apps/web/src/app/stay/[unitId]/month-pager.tsx` - `"use client"` `MonthPager` (two months, one at
  phone width, prev/next).
- `apps/web/src/app/stay/[unitId]/month-pager.dom.test.tsx` - paging and bound tests.
- `apps/web/src/app/stay/[unitId]/booking-card.tsx` - `"use client"` `BookingCard`.
- `apps/web/src/app/stay/[unitId]/booking-card.dom.test.tsx` - guests options and navigation test.
- `apps/web/app_docs/stay-listing.md` - feature doc.

## Implementation Plan

### Phase 1: Foundation

Add `lucide-react` to `apps/web`, then the pure helpers and their unit tests: amenity keyword
mapping, amenity preview, paragraphs and clamp decision, month window, booking link building, and
`showBookingCard`. All of them are framework-free and tested on node.

### Phase 2: Core Implementation

Build the components: `AmenityIcon`, `AmenitiesSection` (grid plus Dialog), `ClampedText`,
`MonthPager` (inside the existing `BusyCalendar`), `BookingCard`. Each client component gets a
small dom test.

### Phase 3: Integration

Rewrite the JSX of `page.tsx` into the listing layout (header, summary, sections with `Separator`,
right column), wire `showBookingCard` and the chat button placement, adapt and extend
`page.unit.test.ts`, then update the docs and the index.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add `lucide-react`

- Run `yarn workspace web add lucide-react` from the worktree root (never npm/npx). This updates
  `apps/web/package.json` and `yarn.lock`.
- Check the installed version's exported icon names (`node_modules/lucide-react/dist/lucide-react.d.ts`)
  before step 5: several icons were renamed across versions (for example `ParkingSquare` is now
  `SquareParking`). Use the current names, not deprecated aliases.

### 2. Pure helpers in `src/lib/stay-listing.ts`

- `export type AmenityIconKey` - a string union: `"wifi" | "kitchen" | "parking" | "washer" | "dryer" |
"airConditioning" | "heating" | "tv" | "workspace" | "balcony" | "garden" | "pool" | "crib" |
"coffee" | "dishwasher" | "iron" | "hairDryer" | "towels" | "linens" | "pets" | "elevator" |
"fireplace" | "view" | "check"`.
- `export function amenityIconKey(label: string): AmenityIconKey` - lower-case the label, then test
  an ordered list of `[key, RegExp]` rules and return the first match, else `"check"`. Order matters:
  more specific rules first. Suggested rules (word boundaries where a short keyword could be part of
  another word):
  1. `hairDryer`: `/hair\s*-?\s*dryer|hairdryer|blow\s*dryer/`
  2. `dishwasher`: `/dish\s*-?\s*washer/`
  3. `washer`: `/washer|washing machine|laundry/`
  4. `dryer`: `/dryer|tumble/`
  5. `wifi`: `/wi-?\s?fi|wireless|internet/`
  6. `kitchen`: `/kitchen|kitchenette/`
  7. `parking`: `/parking|garage|carport/`
  8. `airConditioning`: `/air\s*-?\s*condition|\ba\/c\b|aircon/`
  9. `heating`: `/heating|heater/`
  10. `tv`: `/\btv\b|television|netflix|smart tv/`
  11. `workspace`: `/workspace|work space|\bdesk\b/`
  12. `balcony`: `/balcony|terrace|patio/`
  13. `garden`: `/garden|backyard|back yard/`
  14. `pool`: `/\bpool\b|swimming/`
  15. `crib`: `/\bcrib\b|\bcot\b|baby bed/`
  16. `coffee`: `/coffee|espresso|nespresso/`
  17. `iron`: `/\biron(ing)?\b/`
  18. `towels`: `/towel/`
  19. `linens`: `/linen|bedding|sheets/`
  20. `pets`: `/\bpets?\b|pet[\s-]friendly|dogs? allowed/`
  21. `elevator`: `/elevator|\blift\b/`
  22. `fireplace`: `/fireplace|wood stove/`
  23. `view`: `/sea view|ocean view|beach|seaside|sea-view/` (sea or beach view)
- `export const AMENITY_PREVIEW_COUNT = 10;` and
  `export function amenityPreview(amenities: string[]): { shown: string[]; total: number; hasMore: boolean }`
  (first 10, total count, `hasMore` when total > 10).
- `export function textParagraphs(text: string): string[]` - split on line breaks (`/\r?\n/`), trim
  each line's end, drop empty lines. The host's line breaks become paragraphs.
- `export const CLAMP_LINES = 4;` and `export function needsClamp(text: string, charsPerLine = 80): boolean` -
  estimate rendered lines as the sum over `textParagraphs(text)` of `Math.max(1, Math.ceil(len / charsPerLine))`;
  true when the estimate exceeds `CLAMP_LINES`. A pure estimate (no DOM measuring, no effect) so the
  server render already knows whether a toggle exists. Short texts never get a toggle.
- `export function nextDay(date: string): string` - YYYY-MM-DD plus one day, UTC arithmetic (same
  approach as `busy-calendar.ts`).
- `export function bookingCardHref(input: { unitId: string; from: string; to: string; guests: number; today: string; maxGuests: number }): string | null` -
  validate with `parseStayQuery({ from, to, guests: String(guests) })` (real ISO dates, guests 1 to
  100), then require `from >= today`, `to > from`, `guests <= maxGuests`; return
  `bookPath(unitId, stay)` (from `@/lib/routes`, so the order is `from`, `to`, `guests`), else `null`.
  It computes no price.

### 3. Month window in `src/lib/busy-calendar.ts`

- `export function monthWindow(start: number, total: number, shown: number): { start: number; end: number; canPrev: boolean; canNext: boolean }` -
  clamp `start` to `[0, max(0, total - shown)]`, `end = min(total, start + shown)`,
  `canPrev = start > 0`, `canNext = end < total`. Index 0 is the current month (the first month
  `buildBusyMonths` returns), so `<` is disabled at the current month and `>` at the last loaded one.
- `export const MONTHS_SHOWN_WIDE = 2;` and `export const MONTHS_SHOWN_NARROW = 1;`.
- Do not change `busyCalendarRange`, `CALENDAR_MONTHS` (6) or `buildBusyMonths`: the same six months
  are still loaded once on the server.

### 4. `showBookingCard` in `src/lib/stay-view.ts`

- `export function showBookingCard(input: { bookingsEnabled: boolean; isOwnUnit: boolean }): boolean` -
  `input.bookingsEnabled && !input.isOwnUnit`. Logged-out visitors see the card (the booking page
  sends them to login with `next`).

### 5. Unit tests for the helpers

- `src/lib/stay-listing.unit.test.ts`:
  - `amenityIconKey` with `it.each` over every keyword in the issue, case-insensitive variants
    (`"Wi-Fi"`, `"WIFI"`, `"Free wifi"`, `"Fully equipped Kitchen"`, `"Free parking on premises"`,
    `"Washing machine"`, `"Tumble dryer"`, `"Air conditioning"`, `"Central heating"`, `"Smart TV"`,
    `"Dedicated workspace"`, `"Desk"`, `"Balcony"`, `"Terrace"`, `"Patio"`, `"Garden"`,
    `"Backyard"`, `"Pool"`, `"Crib"`, `"Baby cot"`, `"Coffee maker"`, `"Dishwasher"`, `"Iron"`,
    `"Hair dryer"`, `"Towels"`, `"Bed linens"`, `"Pets allowed"`, `"Elevator"`, `"Fireplace"`,
    `"Sea view"`, `"Beach view"`), and the specificity cases: `"Hair dryer"` is `hairDryer` not
    `dryer`, `"Dishwasher"` is `dishwasher` not `washer`, `"Cottage garden"` is `garden` (not
    `crib`), `"Environment friendly"` is `check` (not `iron`), `"Sauna"` is `check`.
  - `amenityPreview`: 3 items (all shown, no more), exactly 10 (no more), 12 (10 shown, total 12,
    `hasMore`).
  - `textParagraphs`: `"a\nb\n\nc"` to `["a","b","c"]`, `\r\n` handled, blank-only text to `[]`.
  - `needsClamp`: a short sentence is false; 5 short lines is true; one 400-character paragraph is
    true; 4 short lines is false.
  - `nextDay`: month and year rollover (`2026-12-31` to `2027-01-01`), leap day (`2028-02-28` to
    `2028-02-29`).
  - `bookingCardHref`: valid input gives `/book/<id>?from=2026-12-22&to=2026-12-25&guests=2`;
    `null` for checkout equal to or before check-in, check-in before today, guests 0 or above
    `maxGuests`, an empty or malformed date.
- `src/lib/busy-calendar.unit.test.ts`: `monthWindow(0, 6, 2)` is `{start:0,end:2,canPrev:false,canNext:true}`;
  `monthWindow(4, 6, 2)` has `canNext:false`; `monthWindow(5, 6, 2)` clamps to start 4;
  `monthWindow(5, 6, 1)` is `{start:5,end:6,canPrev:true,canNext:false}`; `monthWindow(-1, 6, 2)` clamps to 0;
  `monthWindow(0, 1, 2)` has both buttons disabled.
- `src/lib/stay-view.unit.test.ts`: `showBookingCard` true only for `{bookingsEnabled:true, isOwnUnit:false}`.

### 6. `amenity-icon.tsx`

- `src/app/stay/[unitId]/amenity-icon.tsx` (no `"use client"` needed): import named icons from
  `lucide-react` and map every `AmenityIconKey` in a `Record<AmenityIconKey, LucideIcon>` (the type
  makes a missing key a typecheck error). Suggested icons (verify names in step 1): wifi `Wifi`,
  kitchen `CookingPot`, parking `SquareParking`, washer `WashingMachine`, dryer `Wind`,
  airConditioning `AirVent`, heating `Heater`, tv `Tv`, workspace `Laptop`, balcony `Fence`, garden
  `Trees`, pool `Waves`, crib `Baby`, coffee `Coffee`, dishwasher `UtensilsCrossed`, iron `Shirt`,
  hairDryer `Wind`, towels `Bath`, linens `BedDouble`, pets `PawPrint`, elevator `ArrowUpDown`,
  fireplace `Flame`, view `Sun`, check `Check`.
- `export function AmenityIcon({ label }: { label: string })` renders
  `<Icon size={20} aria-hidden="true" />` for `amenityIconKey(label)`. The label text stays the
  accessible content; the icon is decorative. Size and colour through props and Radix tokens only
  (`color="var(--gray-11)"`), no CSS file.

### 7. `amenities-section.tsx` (server component)

- Props: `amenities: string[]`. Render nothing when empty (as today).
- `<section>` with `Heading as="h2" size="5"` "What this place offers".
- The preview (`amenityPreview`) as a `Grid asChild columns="2" gap="3"` around a `<ul>` (`p="0"`
  `m="0"`, list style removed by Radix `Grid` with `asChild`... if a bullet still shows, set
  `style={{ listStyle: "none" }}` inline, as the chat bubbles already do with inline Radix-token
  styles) of `<li>`, each a `Flex align="center" gap="3"` with `AmenityIcon` and `<Text>{label}</Text>`.
  One column at phone width: `columns={{ initial: "1", xs: "2" }}`.
- When `hasMore`: a Radix `Dialog.Root` (uncontrolled) with `Dialog.Trigger` around
  `<Button variant="outline">{`Show all ${total} amenities`}</Button>` and `Dialog.Content maxWidth="480px"`
  holding `Dialog.Title` "What this place offers", the full list in the same `<ul>` markup (one
  column), and `Dialog.Close` around a `Button variant="soft" color="gray"` "Close". `Dialog.Content`
  needs a `Dialog.Title` for accessibility (Radix warns otherwise).

### 8. `clamped-text.tsx` (`"use client"`)

- Props: `text: string`, optional `id` for `aria-controls`.
- Renders `textParagraphs(text)` as `<Text as="p" size="3">` each (spacing `mb="2"` except the last)
  inside a `Box`. When `needsClamp(text)` and collapsed, the `Box` gets an inline style
  `{ maxHeight: "calc(4 * var(--line-height-3))", overflow: "hidden" }` (Radix token, no CSS file);
  the full text is always in the DOM (server render and search include it; existing tests match on it).
- When `needsClamp(text)`: a `Button variant="ghost"` (`mt="2"`, `aria-expanded`, `aria-controls`)
  toggling "Show more" / "Show less" with `useState(false)`. No effect, no DOM measuring.
- When not `needsClamp`: no button, no clamp.
- `clamped-text.dom.test.tsx`: a long text shows "Show more", the box is clamped (style has
  `max-height`), clicking shows "Show less" and removes the clamp, `aria-expanded` follows; a short
  text has no button; `"a\nb"` renders two `<p>`. `afterEach(cleanup)`.

### 9. `month-pager.tsx` (`"use client"`) and `busy-calendar.tsx`

- Move the month `Table` markup from `busy-calendar.tsx` into `MonthPager` unchanged (caption with
  the month label, `WEEKDAYS` header, cells with `data-busy`, `data-past`, `aria-label`, busy days
  in `<s>`, past days gray). Props: `months: CalendarMonth[]` (serializable, computed on the server).
- Months shown: `useSyncExternalStore` on `window.matchMedia("(min-width: 768px)")` (Radix `sm`
  breakpoint); `getServerSnapshot` returns `true` (wide, two months); when `window.matchMedia` is
  not a function (jsdom) treat as wide. `shown = wide ? MONTHS_SHOWN_WIDE : MONTHS_SHOWN_NARROW`.
- `const [start, setStart] = useState(0)`; derive `monthWindow(start, months.length, shown)` during
  render (no effect: when the viewport narrows or widens the clamp happens in render).
- Controls: a `Flex justify="between" align="center"` with
  `IconButton variant="soft" aria-label="Previous month" disabled={!canPrev}` showing `<` and
  `IconButton ... aria-label="Next month" disabled={!canNext}` showing `>` (plain characters: lucide
  is for amenity icons only). Clicking sets `start` to the window start minus or plus one.
- The visible months in `Grid columns={{ initial: "1", sm: "2" }} gap="5"`. As a no-JS fallback,
  the second visible month gets `display={{ initial: "none", sm: "block" }}` on its wrapper, so
  phone width shows one month before hydration too.
- `busy-calendar.tsx` stays a server component: heading `Heading as="h2" size="5"` "Availability",
  "Busy days are taken.", the unconfirmed text inside `Callout.Root color="amber"` with
  `Callout.Text` `{CALENDAR_UNCONFIRMED_TEXT}` (same sentence), the "Calendar last updated ..."
  line, then `<MonthPager months={buildBusyMonths(today, busyDays)} />`. Update its comment (no
  longer "under the chat").
- `month-pager.dom.test.tsx`: with six months, two tables show (captions of index 0 and 1),
  "Previous month" is disabled and "Next month" enabled; four clicks on Next reach the last two
  months and disable Next; Previous goes back one month. With `window.matchMedia` stubbed to
  `matches: false` only one table shows and Next stays enabled until the sixth month. Build the
  months with `buildBusyMonths("2026-12-16", ["2027-01-10"])` and check the busy cell keeps
  `<s>` and `aria-label="2027-01-10 busy"`.

### 10. `booking-card.tsx` (`"use client"`)

- Props: `unitId`, `today` (property date, YYYY-MM-DD), `maxGuests`, `priceText` (the same
  "`from `? price per night" string the summary shows).
- `Card size="3"` containing: the price as `Text size="5" weight="bold"`; a native
  `<form method="get" action={`/book/${unitId}`} onSubmit={...}>` (works without JS, field order
  from, to, guests gives the same URL as `bookPath`):
  - `Grid columns="2" gap="3"`: label pattern (`Text as="label"` around a column `Flex`)
    "Check-in" with `TextField.Root type="date" name="from" required min={today}` and "Checkout"
    with `TextField.Root type="date" name="to" required min={from ? nextDay(from) : nextDay(today)}`.
    Controlled with `useState` so the checkout `min` follows check-in; if a chosen checkout is no
    longer after check-in, clear it in the check-in change handler (event handler, no effect).
  - `FormSelect` (`@/app/dashboard/form-select`) label "Guests", `name="guests"`, options `1` to
    `maxGuests` (`{ value: String(n), label: String(n) }`), `defaultValue="1"`; its hidden input
    submits `guests`.
  - `Button type="submit" size="3"` "Check availability", full width.
- `onSubmit`: `event.preventDefault()`; `const href = bookingCardHref({...})`; when `href` is not
  null, `router.push(href)` (`useRouter` from `next/navigation`). Never computes a total.
- `booking-card.dom.test.tsx` (mock `next/navigation` `useRouter` with a `push` spy,
  `afterEach(cleanup)`): the guests options are `1..4` for `maxGuests: 4` (`optionValues` from
  `@/testing/radix`); `min` of check-in is today; after setting check-in `2026-12-22` the checkout
  `min` is `2026-12-23`; with check-in `2026-12-22`, checkout `2026-12-25`, guests `2`
  (`chooseOption`), submitting pushes `/book/<id>?from=2026-12-22&to=2026-12-25&guests=2`; with
  checkout not after check-in nothing is pushed.

### 11. Rewrite the stay page layout (`page.tsx`)

- Data loading, `failOnDbError` calls, `notFound`, `isOwnUnit`, `stayChatView` stay as they are.
  Add `const bookingCard = showBookingCard({ bookingsEnabled: bookingsEnabled(), isOwnUnit: ownUnit })`
  (`bookingsEnabled` from `@/lib/env`, read at call time).
- Keep every existing sentence: `"<Type>, Up to N guests"` (`unitTypeLabel`, `guestsText`),
  `"[from ]€X per night"`, `"Check-in from HH:MM"`, `"Check-out until HH:MM"`, "House rules",
  "Availability", "Busy days are taken.", "Calendar last updated ...",
  `CALENDAR_UNCONFIRMED_TEXT`, `OWN_PROPERTY_TEXT`, "Chat with us". The heading "Amenities" is
  replaced by "What this place offers" (the issue replaces that section).
- Header: a `Flex justify="between" align="start" gap="3" wrap="wrap"` with
  `<PageHeader title={unit.name} description={unit.property_name} />` (unit name first, as the
  issue's sketch) and, when `bookingCard && view === "start"`, the existing `startChat` form with
  the "Chat with us" `Button`.
- Body: `Grid` with `columns={{ initial: "1", md: "2fr 1fr" }}`, `gapX="8"`, `gapY="5"`,
  `areas={{ initial: '"summary" "aside" "details"', md: '"summary aside" "details aside"' }}`
  (Radix Themes 3.3 `Grid` `areas` and the layout prop `gridArea`). DOM order: summary, aside,
  details, so at phone width the card comes right after the summary.
  - `Box gridArea="summary"`: a column `Flex gap="1"` of short lines: type and guests
    (`Text size="3"`), check-in and check-out as separate `Text`s in a wrapping `Flex gap="3"` (only
    those that exist), the price line in bold. No paragraph.
  - `Box gridArea="aside"`, rendered only when it has content; inside it
    `Box position="sticky" top="5"` holding, in order: the `BookingCard` when `bookingCard`; else
    the "Chat with us" form when `view === "start"`; the `OWN_PROPERTY_TEXT` gray `Callout` when
    `view === "own"`.
  - `Box gridArea="details"`: sections separated by `<Separator size="4" my="6" />`, each title a
    `Heading as="h2" size="5" mb="3"`: "About this place" with `ClampedText` of the description
    (only when there is one; new section title, the description text is unchanged), then
    `AmenitiesSection` (only when there are amenities), then "House rules" with `ClampedText`
    (only when set), then `BusyCalendar`. A separator is only rendered between sections that exist
    (build an array of present sections and interleave separators).
- `md` (1024px) for two columns keeps tablet width in one column; the sticky box only matters on
  desktop.

### 12. Adapt and extend `page.unit.test.ts`

- Keep every text assertion. Adapt only markup-bound ones:
  - The amenity regex becomes a check that "Wi-Fi" and "Kitchen" are in `<li>` items and an `<svg`
    precedes "Wi-Fi" (the icon); "What this place offers" is present; the `noTimes` case asserts
    `not.toContain("What this place offers")` instead of "Amenities".
  - Calendar: with the window starting at the current month the server render shows two tables
    (`<caption>December 2026</caption>`, `<caption>January 2027</caption>`, `/<table[\s>]/g` count
    2), the busy fixture day moves to `2027-01-10` so it is inside the first window; the six-month
    query range assertion is unchanged (still `2026-12-16` to `2027-06-01`).
  - "shows the calendar below the Chat with us button" keeps passing (bookings off: the button is
    in the aside, which precedes the details in the DOM).
- New `describe("booking card")` with `process.env.BOOKINGS_ENABLED` set in `beforeEach` and
  deleted in `afterEach` (as `book/[unitId]/page.unit.test.ts` does) and fake Date `2026-12-16`:
  - on: "Check availability" is present, the form `action="/book/<UNIT_ID>"`, `min="2026-12-16"`,
    the price line inside the card, and "Chat with us" (chat available) appears before the
    "Check availability" form (it moved to the header).
  - off (`BOOKINGS_ENABLED` unset or `"false"`): no "Check availability", no `/book/` in the HTML;
    "Chat with us" still shown when chat is available.
  - own unit with bookings on: no "Check availability", `OWN_PROPERTY_TEXT` shown.
  - logged out with bookings on: the card is shown.
- Long description fixture (add an optional `description` field to the test `Case`): "Show more"
  appears for a long text, not for the default short one.
- Unit with 12 amenities (optional `amenities` in `Case`): "Show all 12 amenities" present and only
  10 `<li>` in the preview grid (the Dialog content is not rendered until opened).

### 13. Documentation

- New `apps/web/app_docs/stay-listing.md`: spec link, layout (Grid areas, sticky aside, phone order),
  the helpers in `stay-listing.ts` and `monthWindow`, the clamp estimate (why no DOM measuring),
  amenity keyword table and the "lucide for amenity icons only" rule, the booking card (GET to
  `bookPath`, no pricing, shown by `showBookingCard`), chat button placement, the tests.
- `apps/web/app_docs/ui-shell.md`, Guest pages: amenities are no longer `Badge`s (icon grid plus
  Dialog), the busy calendar shows a two-month window with paging (one month on phone), the stay
  page uses a two-column `Grid` with `areas`; note `lucide-react` as the single exception to
  "Radix only", for amenity icons. Link the new doc.
- `apps/web/app_docs/guest-booking.md`: the stay page's booking card is an entry point to
  `/book/[unitId]` (shown only when `BOOKINGS_ENABLED` is on and the viewer is not the host).
- `apps/web/app_docs/guest-chats-inbox.md`: "Chat with us" sits in the page header when the booking
  card is shown, in the right column otherwise.
- `docs/conditional-docs.md`: append at the end of the `## apps/web` section:
  `apps/web/app_docs/stay-listing.md` with conditions: when changing the layout or sections of
  `/stay/[unitId]`; when changing the amenity icons or adding `lucide-react` usage; when changing
  the stay page's booking card or the availability month paging.
- `apps/web/AGENTS.md`: amend the UI rule to say `lucide-react` is allowed for stay page amenity
  icons only (keeps the rule book in step with the owner decision).

### 14. Browser review (no E2E suite)

- The profile has no E2E suite and reviews `apps/web` from the diff, the plan and the test output;
  no spec or journey is added (the behaviour is covered by the unit and dom tests above, which are
  deterministic). If the reviewer does open a browser, the path is `/stay/<seeded unit id>`:
  - 1280 px wide: unit name h1 with property name under it, summary lines, sections separated by
    rules, amenity grid in two columns with icons, two months side by side with `<` disabled, right
    column sticky when scrolling (booking card when `BOOKINGS_ENABLED=true`, else "Chat with us").
  - 375 px wide: one column, the card (or chat button) right after the summary, one month in the
    calendar, nothing overflowing.

### 15. Run the validation commands

- Run every command in `Validation Commands`, in order, and fix anything that fails. Run
  `yarn check:em-dash` as well (the plan, docs and code contain no U+2014).

## Testing Strategy

### Unit Tests

- `src/lib/stay-listing.unit.test.ts`: `amenityIconKey`, `amenityPreview`, `textParagraphs`,
  `needsClamp`, `nextDay`, `bookingCardHref`.
- `src/lib/busy-calendar.unit.test.ts`: `monthWindow` start, clamping, prev and next bounds at
  two and one months shown.
- `src/lib/stay-view.unit.test.ts`: `showBookingCard`.
- `src/app/stay/[unitId]/page.unit.test.ts`: server render with the card on, off, own unit and
  logged out; amenities, clamp toggle presence, two-month window; all existing sentences.
- Dom tests: `clamped-text.dom.test.tsx`, `month-pager.dom.test.tsx`, `booking-card.dom.test.tsx`.

### Test Coverage

- `stay-listing.unit.test.ts` (Vitest unit): catches a wrong or missing keyword to icon mapping
  and wrong booking link building (order, encoding, checkout before check-in); none of this exists
  today.
- `busy-calendar.unit.test.ts` (Vitest unit, extended): catches a `<` or `>` that is enabled past
  the current month or the last loaded month.
- `stay-view.unit.test.ts` (Vitest unit, extended): catches the card being shown to the host or
  with bookings off.
- `page.unit.test.ts` (Vitest unit, extended): catches the booking card rendering while
  `BOOKINGS_ENABLED` is off or for the unit's own host, and any lost stay page sentence; fails
  today because there is no "Check availability" and the calendar renders six tables.
- `month-pager.dom.test.tsx`, `booking-card.dom.test.tsx`, `clamped-text.dom.test.tsx` (Vitest
  jsdom): catch broken paging state, a wrong `router.push` URL or guests options, and a toggle that
  does not expand.

### Edge Cases

- No description, no house rules, no amenities, no check-in or check-out time: sections and
  separators omitted, no dangling separator.
- Exactly 10 amenities: no "Show all" button; 11: "Show all 11 amenities".
- Amenity labels with mixed case, hyphens, or keywords inside other words (`cottage`, `environment`).
- Description with Windows line breaks or blank lines; a single very long line.
- `max_guests` of 1: guests select has one option.
- Property time zone ahead of UTC: card `min` and calendar start use the property's today
  (`todayIn`).
- Checkout chosen, then check-in moved to or after it: checkout cleared.
- Viewport resized between phone and desktop with the window at the last month: start clamped in
  render.
- Logged-out visitor with bookings on: card shown; `/book` redirects to login with `next`.
- Chat off and bookings off and not own: no aside rendered, the content still uses the left column.

## Acceptance Criteria

- Desktop: two columns (content about 2/3, right column sticky); phone: one column with the card or
  chat button after the summary.
- Summary as short lines: type and guests, check-in and check-out times, price per night with
  "from" for seasonal prices.
- Description and house rules keep line breaks as paragraphs and show Show more / Show less only
  when longer than about four lines.
- "What this place offers": two-column grid with a lucide icon per item (keyword mapping,
  check icon fallback), first 10 shown, "Show all N amenities" opens a Radix `Dialog` with all.
- Availability: two months (one on phone) with `<` disabled at the current month and `>` at the
  last loaded month; no new data fetch; busy days struck through; unconfirmed callout and texts kept.
- Booking card only when `bookingsEnabled()` and not the own unit; date inputs with `min`, guests
  `Select` 1 to max guests, "Check availability" navigates to
  `/book/<unitId>?from=...&to=...&guests=...`; no total computed. With bookings off, "Chat with us"
  is in the right column.
- Every existing stay page sentence still renders (only "Amenities" becomes "What this place offers").
- `lucide-react` is the only new dependency and is imported only in `amenity-icon.tsx`; no Tailwind,
  no CSS file, no database, RLS or server action change; no em-dash.
- All validation commands pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - types of the new components, the icon record and
  Radix `Grid` `areas` / `gridArea` props.
- `yarn turbo run lint --filter=./apps/web` - `@/` import rule and React lint on the new files.
- `yarn prettier --check .` - formatting of code, plan and docs.
- `yarn knip` - no unused export or dependency (`lucide-react` must be used).
- `yarn check:em-dash` - no U+2014 in tracked files.
- `yarn turbo run test --filter=./apps/web` - unit and dom tests, including the new and adapted ones.
- `yarn turbo run build --filter=./apps/web` - Next build with the new client components and
  `lucide-react`.

## Notes

- New dependency: `lucide-react`, added with `yarn workspace web add lucide-react` (owner approved
  in the issue), for stay page amenity icons only. It is the single exception to "Radix Themes
  only"; `apps/web/AGENTS.md` and `ui-shell.md` record it.
- No `supabase/` change, so the database tests are not part of this run.
- Dependency #253 ("Chat with us" button replacing the chat panel) is already on the base branch
  (merge of PR #254), so nothing is missing.
- The issue sketch writes "Check-out by 11:00" and "Apartment · up to 4 guests"; the plan keeps the
  existing sentences "Check-out until 11:00" and "Apartment, Up to 4 guests" (issue rule 7: tests
  and guides match on them).
- The clamp decision is a character estimate, not a DOM measurement, to avoid an effect and a
  hydration flash; it may show a toggle for text that would just fit, which is harmless.
- The booking card does not check busy days or the 90-day booking window; `/book/[unitId]` reports
  those reasons with its existing texts. A later issue could disable busy days in the date inputs
  using the already loaded busy days.
- `FormSelect` lives under `src/app/dashboard/`; reusing it on a guest page is fine. If more guest
  forms need it, move it to `src/app/form-select.tsx` in a separate change.
