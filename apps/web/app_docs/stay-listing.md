# Stay page: listing layout with booking card

**Specifications:**

- specs/issue-255-adw-777a4345-sdlc_planner-stay-page-listing-layout.md
- specs/patch/patch-adw-777a4345-stay-listing-docs.md

## Overview

Issue #255. `/stay/[unitId]` reads as a listing: a main column with the summary (type, guests,
check-in and check-out times, price), the description, the amenities, the house rules and the
availability, and a right column with the booking card. Data loading, the public RPCs and
`startChat` are unchanged.

## Layout

- `src/app/stay/[unitId]/page.tsx` uses a two-column Radix `Grid` (`columns` `"2fr 1fr"` from
  `md`) with `areas` and `gridArea`: `"summary aside" "details aside"` on a wide screen.
- The aside is wrapped in `Box position="sticky" top="5"`, so the card stays in view while the
  details scroll.
- On a phone the grid is a single column in DOM order: summary, aside, details
  (`"summary" "aside" "details"`), so the card follows the summary. Without an aside the areas are
  `"summary" "details"`.
- The details sections (About this place, What this place offers, House rules, Availability) are
  separated by a `Separator`; a section with no content is left out.
- The photo grid between the page header and the two-column grid (`photo-grid.tsx`) is described
  in `apps/web/app_docs/unit-photos.md`.

## Helpers

- `src/lib/stay-listing.ts` (pure, no React, no `next/*`):
  - `amenityIconKey(label)`: the icon key of a free-text amenity label.
  - `AMENITY_PREVIEW_COUNT` (10) and `amenityPreview(amenities)`: the first ten, the total and
    whether there are more.
  - `textParagraphs(text)`: the host's line breaks as paragraphs, blank lines dropped.
  - `needsClamp(text, charsPerLine = 80)`: whether the text runs over four estimated lines.
  - `nextDay(date)`: a `YYYY-MM-DD` date plus one day, in UTC.
  - `bookingCardHref(input)`: the `/book/<unitId>` link, or `null` when the dates or guests are
    not a valid stay (unparseable, check-in before today, checkout not after check-in, more guests
    than `maxGuests`).
- `src/lib/busy-calendar.ts`: `monthWindow(start, total, shown)` gives the visible slice of the
  loaded months and whether `<` and `>` are enabled; `MONTHS_SHOWN_WIDE` (2) and
  `MONTHS_SHOWN_NARROW` (1).
- `src/lib/stay-view.ts`: `showBookingCard({ bookingsEnabled, isOwnUnit })`.

## Description clamp

`src/app/stay/[unitId]/clamped-text.tsx` (client) renders the description and the house rules
as paragraphs, limited to about four lines with a Show more / Show less button (`aria-expanded`,
`aria-controls`). Whether the toggle exists comes from `needsClamp`, a character estimate (chars
per line), not a DOM measurement: the server render already knows, so nothing shifts after
hydration and no effect is needed. The full text is always in the DOM; only its height is limited.

## Amenities

- `src/app/stay/[unitId]/amenities-section.tsx`: "What this place offers", an icon grid of the
  first `AMENITY_PREVIEW_COUNT` amenities and, when there are more, a "Show all N amenities"
  button opening a Radix `Dialog` with the full list.
- `src/app/stay/[unitId]/amenity-icon.tsx` maps an `AmenityIconKey` to a `lucide-react` icon. The
  icon is decorative (`aria-hidden`); the label next to it is the accessible content.
- Rule: `lucide-react` is allowed for the stay page amenity icons only, the single exception to
  "Radix only" (see `apps/web/AGENTS.md`). `amenity-icon.tsx` is the only file that imports it.

The keywords `amenityIconKey` matches (lower-cased label, first rule wins, so the more specific
rules come first):

| Keywords                             | Icon key          |
| ------------------------------------ | ----------------- |
| hair dryer, hairdryer, blow dryer    | `hairDryer`       |
| dishwasher, dish washer              | `dishwasher`      |
| washer, washing machine, laundry     | `washer`          |
| dryer, tumble                        | `dryer`           |
| wifi, wi-fi, wireless, internet      | `wifi`            |
| kitchen, kitchenette                 | `kitchen`         |
| parking, garage, carport             | `parking`         |
| air conditioning, a/c, aircon        | `airConditioning` |
| heating, heater                      | `heating`         |
| tv, television, netflix, smart tv    | `tv`              |
| workspace, work space, desk          | `workspace`       |
| balcony, terrace, patio              | `balcony`         |
| garden, backyard, back yard          | `garden`          |
| pool, swimming                       | `pool`            |
| crib, cot, baby bed                  | `crib`            |
| coffee, espresso, nespresso          | `coffee`          |
| iron, ironing                        | `iron`            |
| towel                                | `towels`          |
| linen, bedding, sheets               | `linens`          |
| pet, pets, pet-friendly, dog allowed | `pets`            |
| elevator, lift                       | `elevator`        |
| fireplace, wood stove                | `fireplace`       |
| sea view, ocean view, beach, seaside | `view`            |
| anything else (fallback)             | `check`           |

## Availability

`src/app/stay/[unitId]/busy-calendar.tsx` keeps the server-side six months of busy days
(`buildBusyMonths`, the public calendar RPCs) and renders `MonthPager`
(`src/app/stay/[unitId]/month-pager.tsx`, client): two months at a time, one at phone width
(Radix `sm` breakpoint, read with `useSyncExternalStore` on `matchMedia`), paged by `<` and `>`.
Paging is bounded by the current month and the last loaded month and fetches nothing. Months are
Radix `Table`s; busy days keep `<s>`, `data-busy` and `aria-label`. Before hydration a phone
already shows only the first month (the second is hidden below `sm`).

## Booking card

`src/app/stay/[unitId]/booking-card.tsx` (client) shows the page's price text, check-in and
checkout dates and a guests select (1 to `max_guests`), and "Check availability" goes to
`bookPath` with `from`, `to` and `guests`, built by `bookingCardHref`. Without JavaScript the GET
form to `/book/<unitId>` builds the same URL. Changing check-in clears a checkout that is no
longer after it. The card computes no pricing: the price text comes from the page and
`/book/[unitId]` stays the source of truth for the stay check and the total (see
`guest-booking.md`). It is shown only when `showBookingCard` is true: `BOOKINGS_ENABLED` is on and
the viewer is not the unit's host. Logged-out visitors see it; the booking page sends them to
login.

## Chat button

"Chat with us" (`stayChatView` `start`) sits in the page header, next to the title, when the
booking card is shown, and in the right column otherwise. Without the card the right column holds
the chat button, "This is your property" (`own`), or nothing (`none`). See `guest-chats-inbox.md`.

## Tests

- `src/lib/stay-listing.unit.test.ts`: the icon keyword rules and their order, the preview at
  exactly ten and over, paragraphs, the clamp threshold, `nextDay` across months, years and leap
  days, and the `bookingCardHref` link and its rejected stays.
- `src/lib/busy-calendar.unit.test.ts`: `monthWindow` disables `<` at the current month and `>`
  at the last loaded month, and clamps a start out of range.
- `src/lib/stay-view.unit.test.ts`: `showBookingCard` only with bookings on and not on the own
  unit.
- `src/app/stay/[unitId]/page.unit.test.ts`: the clamped description, ten of twelve amenities,
  the card with "Chat with us" in the header, no card while bookings are off or on the own unit,
  the card for a logged-out visitor.
- `src/app/stay/[unitId]/clamped-text.dom.test.tsx`: Show more / Show less toggles a long text,
  no toggle for a short one, one paragraph per line.
- `src/app/stay/[unitId]/month-pager.dom.test.tsx`: two months paged between the current and the
  last loaded month, one month at phone width.
- `src/app/stay/[unitId]/booking-card.dom.test.tsx`: guests 1 to max and dates from today, the
  push to the booking page, a stale checkout cleared and no navigation.
