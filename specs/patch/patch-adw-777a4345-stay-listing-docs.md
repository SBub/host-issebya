# Patch: Document the stay page listing layout (spec step 13)

## Metadata

adw_id: `777a4345`
review_change_request: `Issue #1: Spec step 13 (Documentation) is not in the diff. The only doc change is the lucide-react exception in apps/web/AGENTS.md. Missing: (a) ui-shell.md Guest pages update, (b) guest-booking.md stay page booking card entry point, (c) guest-chats-inbox.md "Chat with us" placement, (d) new apps/web/app_docs/stay-listing.md and its docs/conditional-docs.md entry. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-255-adw-777a4345-sdlc_planner-stay-page-listing-layout.md`
**Issue:** Step 13 was not done. `apps/web/app_docs/ui-shell.md` (Guest pages) still says amenities are `Badge`s and that `busy-calendar.tsx` is a responsive 1/2/3 column `Grid` of six months, both now wrong; it does not note `lucide-react` or link a stay doc. `guest-booking.md` does not mention the stay page booking card as an entry point to `/book/[unitId]`. `guest-chats-inbox.md` "## Stay page" does not say where "Chat with us" sits. `stay-listing.md` and its index entry do not exist.
**Solution:** Documentation-only patch: edit the three existing docs, add `apps/web/app_docs/stay-listing.md`, append its entry at the end of the `## apps/web` section of `docs/conditional-docs.md`, then format and run the em-dash check. No code changes. Read the code named below before writing each fact so the docs match it.

## Files to Modify

- `apps/web/app_docs/ui-shell.md`
- `apps/web/app_docs/guest-booking.md`
- `apps/web/app_docs/guest-chats-inbox.md`
- `apps/web/app_docs/stay-listing.md` (new)
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Write `apps/web/app_docs/stay-listing.md`

- Follow the shape of the other `apps/web/app_docs/*.md` (for example `guest-chats-inbox.md`): title `# Stay page: listing layout with booking card`, a spec link to `specs/issue-255-adw-777a4345-sdlc_planner-stay-page-listing-layout.md`, then sections:
  - `## Overview`: `/stay/[unitId]` reads as a listing: main column (description, amenities, availability) and a right column with the booking card.
  - `## Layout`: `src/app/stay/[unitId]/page.tsx` uses a two-column Radix `Grid` with `areas` / `gridArea`, the aside wrapped in `Box position="sticky" top="5"`; the phone order (single column) as coded there.
  - `## Helpers`: `src/lib/stay-listing.ts` (`amenityIconKey`, `AMENITY_PREVIEW_COUNT`, `amenityPreview`, `textParagraphs`, `needsClamp`, `nextDay`, `bookingCardHref`), `monthWindow` with `MONTHS_SHOWN_WIDE` (2) and `MONTHS_SHOWN_NARROW` (1) in `src/lib/busy-calendar.ts`, `showBookingCard` in `src/lib/stay-view.ts`.
  - `## Description clamp`: `clamped-text.tsx` decides from a character estimate (`needsClamp`, chars per line) instead of measuring the DOM, so the server render already knows whether the toggle exists and nothing shifts after hydration.
  - `## Amenities`: `amenities-section.tsx` icon grid (first `AMENITY_PREVIEW_COUNT`) plus a `Dialog` with the full list; `amenity-icon.tsx` maps `AmenityIconKey` to a `lucide-react` icon. Table of the keywords to icon keys, copied from `amenityIconKey` in `stay-listing.ts` (fallback key included). Rule: `lucide-react` is allowed for stay page amenity icons only (the single exception to "Radix only", see `apps/web/AGENTS.md`).
  - `## Availability`: `busy-calendar.tsx` renders `MonthPager` (`month-pager.tsx`): a two-month window, one month on phone, paged by `<` and `>`, bounded by the current month and the last loaded month; busy days keep `<s>`, `data-busy` and `aria-label`.
  - `## Booking card`: `booking-card.tsx` does a GET to `bookPath` (built by `bookingCardHref`: from, to, guests), computes no pricing (the price text comes from the page; `/book/[unitId]` stays the source of truth), shown only when `showBookingCard` is true (`BOOKINGS_ENABLED` on and the viewer is not the host).
  - `## Chat button`: "Chat with us" sits in the page header when the booking card is shown and in the right column otherwise (as coded in `page.tsx`).
  - `## Tests`: `stay-listing.unit.test.ts`, `busy-calendar.unit.test.ts`, `stay-view.unit.test.ts`, `page.unit.test.ts`, and the dom tests `clamped-text.dom.test.tsx`, `month-pager.dom.test.tsx`, `booking-card.dom.test.tsx`, one line each on what they catch.

### Step 2: Fix `apps/web/app_docs/ui-shell.md` (Guest pages)

- Adjust the intro sentence "restyled with Radix only ... no new `"use client"`" so it no longer contradicts the stay page (issue #255 added client components and `lucide-react` there); point to `stay-listing.md`.
- Line 81: replace "amenities are `Badge`s" with: on the stay page, amenities are an icon grid plus a `Dialog` (icons from `lucide-react`, allowed for stay amenity icons only).
- Lines 82-83: replace the busy-calendar bullet: `busy-calendar.tsx` renders `MonthPager`, a two-month window (one month on phone) paged by `<` and `>`, months as Radix `Table`s; busy days stay struck through (`<s>`) with `data-busy` and `aria-label`.
- Add a bullet: `/stay/[unitId]` uses a two-column `Grid` with `areas` and a sticky aside holding the booking card; see `stay-listing.md`.

### Step 3: Update `guest-booking.md` and `guest-chats-inbox.md`

- `guest-booking.md`, end of `## Overview`: add a paragraph: the stay page booking card (`src/app/stay/[unitId]/booking-card.tsx`) is a second entry point; it does a GET to `bookPath` with the chosen dates and guests, computes no pricing, and is shown only when `showBookingCard` is true (`BOOKINGS_ENABLED` on and the viewer is not the unit's host). Link `stay-listing.md`.
- `guest-chats-inbox.md`, `## Stay page`: add one sentence: "Chat with us" sits in the page header when the booking card is shown and in the right column otherwise (see `stay-listing.md`).

### Step 4: Index entry and checks

- Append at the end of the `## apps/web` section of `docs/conditional-docs.md` (after the last apps/web entry, before the `---` that precedes `## packages/dev-stack`... confirm the section boundary first), in the existing format:
  ```
  - `apps/web/app_docs/stay-listing.md`
    - Conditions:
      - When changing the layout or sections of `/stay/[unitId]`
      - When changing the amenity icons or adding `lucide-react` usage
      - When changing the stay page's booking card or the availability month paging
  ```
- Run `yarn prettier --write .` then `yarn check:em-dash`. Write no U+2014 anywhere.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn check:em-dash`
- `yarn knip`
- `yarn turbo run typecheck --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/web`
- `yarn turbo run test --filter=./apps/web`
- `yarn turbo run build --filter=./apps/web`

## Patch Scope

**Lines of code to change:** about 120 lines of Markdown (about 90 new in `stay-listing.md`, about 30 across the other four files); no code.
**Risk level:** low
**Testing required:** formatting and em-dash checks; the apps/web checks are re-run only to confirm no regression.
