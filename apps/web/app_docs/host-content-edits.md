# Host edits: property, units and knowledge base

**Specifications:**

- specs/issue-26-adw-fdfdfa55-sdlc_planner-host-edits-property-units-kb.md
- specs/issue-29-adw-4a5aab06-sdlc_planner-fix-reload-after-save-conflict.md
- specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md
- specs/issue-143-adw-64b8880e-sdlc_planner-fix-other-unit-secret-check.md
- specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md
- specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md
- specs/patch/patch-adw-0869f9c7-complete-step-9-docs.md
- specs/issue-175-adw-8b22b6b3-sdlc_planner-kb-split-never-copy-unnamed-codes.md
- specs/issue-180-adw-5da71b43-sdlc_planner-kb-split-never-prefill-codes.md
- specs/issue-185-adw-bd287073-sdlc_planner-kb-split-keep-codes-safe.md
- specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md
- specs/patch/patch-adw-4e21d490-add-booking-ical-export-docs.md
- specs/issue-263-adw-94c3ecfe-sdlc_planner-platform-fee-payout-preview.md
- specs/issue-279-adw-d745eeb0-sdlc_planner-kb-review-confirmations.md
- specs/patch/patch-adw-d745eeb0-complete-step-7-docs.md

## Overview

The host dashboard (`/dashboard`) lets a host create and edit properties, units and knowledge base
entries, instead of relying on the seed or raw PostgREST calls. Every edit uses optimistic locking, unit
names are unique per property, and the public unit page shows the public listing fields. RLS stays the
real guard; the UI only hides what RLS would refuse.

## How it works

- Property: the owner creates, the owner and staff edit name, address and time zone.
- Unit: the owner creates and deletes (after a confirmation), the owner and staff edit name, type,
  description, max guests, nightly price and currency, check-in and check-out times, amenities, house
  rules and `chat_enabled`. A unit with bookings cannot be deleted: the database refuses it
  (`23503` from `booking_unit_fkey`, `on delete restrict`, issue #160) and the delete form
  (`src/app/dashboard/units/delete-unit-form.tsx`, a `useActionState` form) shows the plain message
  "This unit has bookings, so it cannot be deleted." (`UNIT_HAS_BOOKINGS_TEXT` in
  `src/lib/db-errors.ts`) instead of an error page. The dashboard has no property delete, so the
  same rule for a property (its units' bookings restrict it) has no message of its own yet.
- Knowledge base (`kb_document`): title and body for a whole property (`property_unit_id` null) or one
  unit. The owner and staff add and edit, the owner deletes. No embeddings or `content_hash` yet (M1.4).
- Optimistic locking: each form carries the row's `updated_at` exactly as Postgres returned it. The save
  is `UPDATE ... WHERE id = $id AND updated_at = $loaded RETURNING ...`. Zero rows means a conflict
  ("Someone else changed this. Reload to see their version.") or a deleted row, and the user's input is kept.
- Reload: the conflict message's Reload button calls `router.refresh()`. Once the server returns a newer
  `updated_at` than the one the form holds, the form switches to the server's values and version
  (`formView` in `apps/web/src/lib/form-state.ts`); until then the user's input is kept.
- A missing or blank `loaded_updated_at` returns "This form is out of date. Reload and try again."
  (`STALE_FORM_TEXT` in `apps/web/src/lib/optimistic-update.ts`) without a database call.
- `tenant_id` is never read from a form: on create it comes from the caller's owned membership
  (property) or from the parent property row re-read under RLS (unit, kb entry).

### Platform fee and payout preview (issue #263)

- The platform fee is 10 percent of the price the guest sees, taken from the host's side: the guest
  pays the listed price. Fee = `floor(total_cents * bps / 10000)` in whole cents, payout = total - fee.
- Under the nightly price of the unit form and of every seasonal price form, a grey line follows the
  typed price: "Guests see €108.00 per night · You receive €97.20 per night after the 10% platform
  fee." It uses the unit's currency (on the unit form, the chosen one). An empty or invalid price
  has no line.
- "I want to receive (optional)" on the unit form suggests the smallest price that pays at least that
  amount ("Set your price to €111.11 to receive €100.00 per night"); **Use this price** fills the
  price field without saving. The input has no `name`, so the amount is never submitted.
- Per-night amounts are a preview. The fee of a stay is truncated once, on its total, so nights times
  the per-night payout can differ from the real payout by some cents. The booking page shows the
  exact amounts.
- The rate is never written in the app. The pages read it with `loadPlatformFeeBps`
  (`src/lib/platform-fee-loader.ts`, RPC `public.platform_fee_bps()`) and pass `feeBps` to the forms.
  A failed read fails the page; there is no default rate, so apply the migration before deploying.
- The helpers are in `src/lib/platform-fee.ts` (`payoutPreview`, `priceForPayout`, the texts), integer
  arithmetic only. `UnitPriceFields` and `PeriodPriceField` hold the typed price inside the keyed
  form, so the line restarts with the form after a response or a Reload.
- Tests: `platform-fee.unit.test.ts`, `platform-fee-loader.unit.test.ts`,
  `payout-preview.dom.test.tsx`, and `tests/integration/platform-fee.integration.test.ts`, which
  compares the helper with the fee stored by real holds.

### Codes and passwords in knowledge base entries (issue #130)

- Checkbox "Contains codes or passwords (the assistant never sends them to guests of other units)"
  in `apps/web/src/app/dashboard/kb-form.tsx`, form value `secret`. `parseKbForm` in
  `src/lib/form-values.ts` reads it as `secret: values.secret === "on"`; `src/lib/host-content.ts`
  writes it to `kb_document.secret` (migration `20261217102704_kb_document_secret.sql`). The agent
  uses only entries marked this way to find each unit's codes; see
  `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`.
- Mixed entry warning: `mixedUnitCodesWarning({ body, appliesTo, units })` in
  `src/lib/kb-warnings.ts` returns `MIXED_UNIT_CODES_WARNING` ("This entry is shown to guests of
  every unit. Put each unit's codes in that unit's own entry. Tick 'Contains codes or passwords' so
  the assistant never sends them to other units.") when all of these hold, otherwise null:
  - "Applies to" is the whole property (`appliesTo === ""`) and the property has at least two
    units;
  - the body mentions at least one unit (issue #143: one is enough, the entry still reaches every
    unit's guests): a unit's full name, or a word of its name
    (2+ characters) that is in no other unit name of the property, case-insensitive, diacritics
    stripped, whole words only (the agent's matching in `unit-secrets.ts`);
  - the body looks like it holds codes, the exported `looksLikeCodes(body, units)`: a word with a
    run of 3 or more digits that is not a word of a unit name, or one of the whole words `code`,
    `password`, `passcode`, `pin`, `key box`, `keybox`, `senha`, `codigo` (so `código` too), and
    since issue #185 the Wi-Fi and network words `wi-fi`, `wifi`, `network`, `rede`, so a Wi-Fi
    line such as "Sea View Wi-Fi: SeaNet, moonlight." counts as a code and is never copied into a
    split draft.
- The warning is live and never blocks the save: `KbFields` keeps the inputs uncontrolled and
  mirrors `body` and `applies_to` in state from their `onChange` handlers, then renders the text
  as `<p role="status">` under "Applies to". It shows on the new entry page while typing and on the
  entry page of a saved mixed entry. Live, not only after save, because the create action
  redirects to the property page, where a save-time warning would never be seen.
- Pre-tick (issues #136, #143): the checkbox is controlled in `KbFields`. `secretChoice` starts
  `null` and the box shows
  `secretChoice ?? (values.secret === "on" || (prefillSecret && looksLikeCodes(body, units)))`,
  derived during render, no effect. `KbForm` sets `prefillSecret` only for a new entry not yet
  submitted (`initialUpdatedAt === undefined && state.values === undefined`; the edit page always
  passes `initialUpdatedAt`). So a new entry ticks while the body looks like codes, until the host
  clicks it; then their choice wins and typing never unticks it. On the edit page, and after any
  submit (saved, error, conflict), the box shows the stored or submitted value, so an entry saved
  unticked stays unticked. The keyed remount resets the choice. A price such as `€120` also
  pre-ticks a new entry, the safe direction.
- Property page (issue #136): `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx`
  (`existingEntryWarning`) renders the warning as `<p role="status">` inside the entry's `<li>` for
  an entry with `secret = false` that trips `mixedUnitCodesWarning`. Ticked and unit-scoped entries
  show nothing, and the body is never rendered. `KbSummary` and the `loadPropertyForEdit` select in
  `src/lib/host-content.ts` now load `body` and `secret` (the same RLS-scoped query).

### Unit entries instead of parsing (issue #149)

The agent no longer works out which unit a code in a whole-property entry belongs to. Unit codes
go in unit entries, and a ticked whole-property entry is never sent to the assistant (see
`apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`). The form steers
hosts there; `src/lib/kb-warnings.ts` is web-only.

- `namedUnits(body, units)`: the units a body names (full name or distinctive word, as above),
  in the order of `units`.
- Split warning: `splitEntryUnits({ body, appliesTo, units })` returns the named units when the
  entry applies to the whole property, the property has two or more units, the body names two or
  more of them and `looksLikeCodes` holds; otherwise `[]`. `KbFields` then shows
  `SPLIT_ENTRY_WARNING` ("Codes for one unit belong in that unit's own entry. Split this entry so
  each unit's guests get only their code.") as `<p role="status">`, in place of the mixed entry
  warning.
- **Split into unit entries**: a button under the split warning, shown only when `KbForm` gets a
  `splitAction`. It opens a "New unit entries" section after the main form with one new entry form
  per named unit: title `<title> (<unit name>)`, the body from `unitDraftBody(body, unit, units)`,
  "Applies to" that unit, the box ticked, button `Create entry for <unit name>`. The button is
  hidden while a split has drafts on screen, saved or not (`KbForm` passes no `onSplit` then), so
  a second click can never show saved drafts as unsaved again; it comes back once every draft is
  discarded, and a new split starts the count again (issue #185). The host can still edit each
  draft before saving.
- `unitDraftBody(body, unit, units)` in `src/lib/kb-warnings.ts` splits the body on newlines. A
  code-like line or sentence (`looksLikeCodes`) is never copied into any draft, whatever unit it
  names. A non-code line goes into a unit's draft only if it contains that unit's full normalized
  name and no other unit's full name; for a line containing several full unit names, each sentence
  is judged this way. A distinctive word of a unit name alone never counts, and lines following a
  kept line (continuation lines) are no longer copied. A draft therefore opens with only the
  unit's non-code lines, often empty, and never with a code: the host adds each code from the
  dropped-lines list.
- `droppedLines(body, units)`: every line or sentence the split copies into no draft (every
  code-like line, and every non-code line not tied to exactly one unit's full name). When it is
  not empty, the "New unit entries" section shows, above the drafts, `DROPPED_LINES_NOTICE`
  ("These lines were not copied. Codes are never copied automatically: add each code to its
  unit's entry yourself. Keep shared lines in the original whole-property entry, unticked:") as
  `<p role="status">`, followed directly by the list of those lines.
- `otherUnitsWarning({ body, appliesTo, units })`: for a unit entry whose body names another unit,
  returns "This entry is only for <unit>, but it mentions <others>. Remove other units' codes.".
  Shown live in `KbFields` and on the property page
  (`src/app/dashboard/properties/[propertyId]/page.tsx`) for unit entries.
- `DELETE_ORIGINAL_NOTICE` ("Delete the original whole-property entry so its codes are not kept
  twice."): shown once at least one split draft is saved and no unsaved draft is left (a failed
  save does not count; discarding every draft without saving any shows no offer; a new split
  starts again), only when editing a stored whole-property entry. Each unsaved draft has a
  **Discard this draft** button that drops it from the screen (nothing stored is deleted), so an
  unneeded empty draft does not block the offer. The "Delete original entry" button shows with the
  notice only when `KbForm` gets a `deleteAction`. The delete is confirmed (issue #185): `KbForm`
  collects the original's code lines with `codeLines` (exported from `src/lib/kb-warnings.ts`,
  every code-like line or sentence, split like `droppedLines`), both from the body at split time
  and from the stored body, and keeps each saved draft's submitted body.
  `linesMissingFrom(lines, bodies)` returns the lines found in no saved draft body (case,
  diacritics and spacing ignored, each line once). When that list is empty, **Delete original
  entry** submits `deleteAction` directly. Otherwise the click shows `UNSAVED_CODES_NOTICE`
  ("These lines are in no unit entry yet:") as `<p role="status">`, the list of missing lines,
  `DELETE_ANYWAY_QUESTION` ("Delete the original anyway?"), a **Delete anyway** button that
  submits `deleteAction`, and a **Cancel** button that hides the confirm. A discarded draft's code
  counts as missing, so the only copy of a code is never deleted in one click. `KbForm` also renders the edit page's **Delete
  entry** button from `deleteAction`, hidden while unsaved drafts are open and while the delete
  offer shows; `src/app/dashboard/kb/[kbId]/page.tsx` passes `deleteKbAction` bound to the entry,
  for owners only (owner only under RLS), and no longer renders its own delete form. The new-entry
  page passes no `deleteAction`.
- The name helpers (`normalize`, `isWordChar`, `nameWords`) come from `packages/unit-names`,
  shared with the agent's other-unit secret check.
- `createKbDraftAction(propertyId, prev, formData)` in `src/app/dashboard/kb/actions.ts` saves a
  draft like `createKbAction` (same parsing, errors and `kb/changed` event) but returns "Saved."
  instead of redirecting, so the other drafts stay on screen; a saved draft's button is disabled
  so it is not created twice. Both share `createKb`. It is bound with the property id as
  `splitAction` in `src/app/dashboard/properties/[propertyId]/kb/new/page.tsx` and
  `src/app/dashboard/kb/[kbId]/page.tsx`.
- Ticked shared notice: when "Applies to" is the whole property and the box is ticked, `KbFields`
  shows `TICKED_SHARED_NOTICE` ("A ticked whole-property entry is never sent to guests. The
  assistant will ask you instead.").
- Pre-tick: now only for a new entry that applies to a unit
  (`prefillSecret && appliesTo !== "" && looksLikeCodes(body, units)`), so a shared front door
  code is never hidden from every guest by default.
- Checkbox label: "Contains codes or passwords (only this unit's guests get them; a
  whole-property entry with this ticked is never sent)".
- `MIXED_UNIT_CODES_WARNING` is now "This entry is shown to guests of every unit. Put each unit's
  codes in that unit's own entry." (the tick advice is gone, since ticking hides the entry from
  every guest). The property page shows it as before.

### Knowledge base review (issue #279)

An entry no host has confirmed for 6 months is due for review: the dashboard marks it, and the
hosts get one email a month about it.

- `updated_at` is when the text or settings last changed; optimistic locking and the embedding
  sweeper's order depend on it. `confirmed_at` is when a host last edited or confirmed the entry.
  Triggers set it, never the client (see `supabase/app_docs/guest-conversation-agent-rls.md`).
- What sets each:

  | action                             | `updated_at` | `confirmed_at` |
  | ---------------------------------- | ------------ | -------------- |
  | Create                             | now          | now (default)  |
  | Save, even without a change        | now          | now            |
  | Still true                         | kept         | now            |
  | Embedding save                     | kept         | kept           |
  | Source question of the FAQ deleted | now          | kept           |

- The rule: an entry is due when `confirmed_at` is 6 months old or older. The interval is written
  only in `private.kb_review_due`. The pages read it as the PostgREST computed field
  `kb_review_due`, and the monthly email uses the same helper. Never copy it to TypeScript.
- **Still true** (owners and staff): `confirmKbAction` calls `confirmKbEntry`, which calls the RPC
  `confirm_kb_entry` (security invoker, so RLS decides). It returns the entry's property id; null
  is a 404. It sends no `kb/changed`, because there is nothing to embed. An edit form opened before
  the confirmation still saves.
- `KbEntryList` (`src/app/dashboard/kb-entry-list.tsx`) is shared by the property page and
  `/dashboard/kb` (`kbListPath`). Due entries sort first, then by title. A due row has the
  "To review" badge, "Last confirmed 14 March 2026" (en-GB, UTC) and Still true next to Edit. The
  count ("3 entries to review") is above the list, and is not shown at zero.
- `/dashboard/kb` lists every entry of the caller's tenants (`loadKbEntries`), never selects the
  body, and has no Add or Delete. It is linked from "Your listings" on the dashboard and from the
  email.
- The entry edit page always shows "Last confirmed ...", due or not.
- The monthly email (`host_kb_review`): see
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.

Files:

- `supabase/migrations/20261223141059_kb_document_confirmed_at.sql`: `confirmed_at`, its triggers,
  the review rule, `confirm_kb_entry` and the monthly email's functions (issue #279).
- `apps/web/src/lib/kb-review.ts`: the "Last confirmed ..." and count texts, no rule.
- `apps/web/src/app/dashboard/kb-entry-list.tsx`: the shared entry list with Still true.
- `supabase/migrations/20261214124533_property_updated_at_unique_unit_name.sql`: `property.updated_at`
  with the `moddatetime` trigger, and `property_unit_property_id_name_key` UNIQUE `(property_id, name)`.
  Fails clearly (23505, lists the pairs) if duplicates exist.
- `supabase/migrations/20261214124536_public_unit_fields.sql`: recreates `get_public_unit` with a fixed
  column list that adds `type, description, max_guests, nightly_price_cents, currency, check_in_time,
check_out_time, amenities, house_rules`. Never returns `ical_export_token`, `content_hash`,
  `embedded_hash`, `embedding`, `tenant_id`.
- `supabase/migrations/20261216225247_availability_quote_follow_ups.sql`: recreates `get_public_unit`
  again with two more columns, `timezone` and `has_calendar_feeds` (issue #114); still never returns
  the iCal token, hashes, embeddings or `tenant_id`.
- `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql`: recreates `get_public_unit`
  with one more column, `has_seasonal_prices` (a seasonal price not yet ended in the property's time
  zone, issue #127); the stay page then says "from <price> per night". Still never returns the iCal
  token, hashes, embeddings or `tenant_id`.
- `supabase/seed.sql`: richer demo units and a second host (`host-b@test.local`, tenant "Second Host").
- `apps/web/src/lib/host-content.ts`: data functions shared by the server actions and the integration test.
  Currency refusal (issue #127): `updateUnit` returns `currency_locked` when the currency changes
  while the unit has seasonal prices; the unit action shows `seasonalCurrencyText(currency)` and
  keeps the form values.
- `apps/web/src/lib/optimistic-update.ts`: `updateWithVersion`. Passes `updated_at` through untouched
  (no `Date` round trip, which would lose microseconds and make every save a conflict). An optional
  `scope` adds equality filters to both the update and the re-read, so a row outside it is
  `not_found`, never a conflict.
- `apps/web/src/lib/form-values.ts`, `form-state.ts`, `db-errors.ts`, `permissions.ts`, `timezones.ts`,
  `unit-display.ts`: form parsing and validation, action state, error mapping (including the duplicate
  unit name message), owner versus staff helpers, IANA zone options, public page formatting. Price
  cap (issue #127): `MAX_PRICE_CENTS` (100000 per night) and the shared message
  `NIGHTLY_PRICE_TEXT`, used by the unit form (input `max={100000}`) and the seasonal price form.
- `apps/web/src/lib/routes.ts`: dashboard content paths (`propertyPath`, `newUnitPath`, `unitPath`,
  `kbPath`, ...).
- `apps/web/src/app/dashboard/properties/`, `units/`, `kb/`: pages and server actions.
- `apps/web/src/app/dashboard/property-form.tsx`, `unit-form.tsx`, `kb-form.tsx`: client forms using `useActionState`.
- `apps/web/src/app/stay/[unitId]/page.tsx`: renders the public listing fields.

## How to Use

1. Sign in as a host and open `/dashboard`.
2. Create a property (owner), then add units and knowledge base entries from the property page.
3. Edit any item and save. On a conflict, click Reload: the form shows the latest saved version; reapply the change and save.
4. Open `/stay/<unitId>` to see the public listing.
5. Open Knowledge base next to "Your listings" (`/dashboard/kb`) to review entries: click Still true
   when an entry marked "To review" is still correct, or Edit to change it. Saving confirms it too.

## Configuration

None. The time zone defaults to the browser's zone on create.

## Testing

- pgTAP: `supabase/tests/host_b_isolation.test.sql`, `unit_name_unique.test.sql`, `optimistic_update.test.sql`, `get_public_unit.test.sql`.
- Vitest unit tests next to each lib, action and page (`*.unit.test.ts`).
- `apps/web/src/lib/kb-warnings.unit.test.ts`: the mixed entry warning rule (one named unit next
  to a code is enough, none for a single-unit property), its tick sentence and `looksLikeCodes`.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` (jsdom): the warning for a saved mixed
  whole-property entry, hidden after choosing one unit or typing plain text, the `secret` checkbox
  checked from its initial value, pre-ticked for a code body on a new entry, a manual untick
  respected, a stored untick shown unticked on edit and kept after "Saved.", a new entry's
  submitted untick kept after an error, and `secret=on` sent only when checked.
- Issue #149: `kb-warnings.unit.test.ts` covers `namedUnits`, `splitEntryUnits` and the new
  `MIXED_UNIT_CODES_WARNING` copy; `kb-form.dom.test.tsx` covers the split warning and button (and
  no button without a split action), one prefilled ticked draft per named unit saved through the
  split action with the others kept on screen, the never-sent notice for a ticked whole-property
  entry, and the pre-tick only for unit entries; `src/app/dashboard/kb/actions.unit.test.ts`
  covers `createKbDraftAction` (saves, notifies and stays on the page; errors like
  `createKbAction`, without notifying).
- Issue #175: `kb-warnings.unit.test.ts` covers the two leaking layouts (`## Garden` + blank line +
  `Key box: 6047`, and `Garden code` + `6047`), the shared two-unit line, unnamed follow-on lines
  (now dropped) and `droppedLines`; `kb-form.dom.test.tsx` covers the dropped-lines notice and list above the
  drafts and the delete offer shown only once no unsaved draft is left;
  `src/app/dashboard/inbox/answer-form.dom.test.tsx` covers the whole-property code warning (see
  `host-inbox.md`).
- Issue #180: `kb-warnings.unit.test.ts` ("codes never prefilled (issue #180)") covers that no
  code line reaches any draft (a unit named by one word, a unit's full name, the line under a unit
  line, a code after a heading and blank line), full names only, and no continuation lines;
  `kb-form.dom.test.tsx` covers drafts opened with no code, Delete entry hidden while drafts are
  unsaved, Discard this draft per unsaved draft, the delete offer after saving and discarding, no
  offer when every draft is discarded, and no Delete entry without a delete action or on a new
  entry.
- Issue #185: `kb-warnings.unit.test.ts` covers the Wi-Fi and network words in `looksLikeCodes`
  ("counts Wi-Fi and network words as code words (issue #185)"), a Wi-Fi sentence copied into no
  draft and listed as dropped ("Wi-Fi words count as codes (issue #185)"), `codeLines` and
  `linesMissingFrom` (case, diacritics and spacing ignored, each missing line once);
  `kb-form.dom.test.tsx` ("KbForm delete the original") covers the confirm when a code line is in
  no saved entry, only the missing code lines listed, the direct delete when every code line is
  saved, a discarded draft's code counted as missing, and Split into unit entries hidden while a
  split is open.
- Issue #279: pgTAP `supabase/tests/kb_review.test.sql` (what confirms, who may, the rule, the
  email, the grants) and `kb_review_backfill.test.sql`; `src/lib/kb-review.unit.test.ts` (the
  texts); `src/app/dashboard/kb-entry-list.dom.test.tsx` (badge, date, count, Still true, Delete);
  `src/app/dashboard/kb/page.unit.test.ts` (`/dashboard/kb`); new cases in
  `src/app/dashboard/kb/actions.unit.test.ts` (`confirmKbAction`), the property page test and
  `host-content.integration.test.ts` (the computed field, and a form opened before Still true
  still saves). A due entry is covered by pgTAP only, because no client can write an old
  `confirmed_at`.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.unit.test.ts`: the warning only for an
  unticked mixed whole-property entry.
- `apps/web/tests/integration/host-content.integration.test.ts`: real lost-update race, duplicate name,
  staff versus owner, against the local Supabase.
- The integration tests (`host-content.integration.test.ts`, `login.integration.test.ts`) delete the
  properties they create in a `finally` block, which cascades their units, kb entries and conversations,
  so repeated runs leave the `property` and `property_unit` counts unchanged.

## Notes

- The change also touches the database (`supabase/`); this doc sits with `apps/web`, which holds most of it.
- Hosted-style rename of existing duplicates is deliberately not done; local data is rebuilt by `supabase db reset`.
