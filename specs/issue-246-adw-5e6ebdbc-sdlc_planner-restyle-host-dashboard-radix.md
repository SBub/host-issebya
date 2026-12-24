# Chore: UI 3/3: restyle the host dashboard with Radix Themes

## Metadata

issue_number: `246`
adw_id: `5e6ebdbc`
issue_json: `{"number":246,"title":"UI 3/3: host dashboard with Radix Themes"}`

## Chore Description

Restyle every page under `/dashboard` in `apps/web` with Radix Themes (`@radix-ui/themes` 3.3.0)
on top of the shell from #244 (merged in `67a349c`: `Theme` in `src/app/layout.tsx`, `PageHeader`,
the label pattern, the red `Callout role="alert"`, the dashboard navigation row) and in the same
style as the guest pages of #245 (merged in `ad1542c`). Both are described in
`apps/web/app_docs/ui-shell.md`.

Pages in scope (issue #246):

- `/dashboard`: one `Card` per tenant, properties and units as `Card`s, the main actions
  (Add property, Turn chat on/off) as `Button`s.
- `/dashboard/inbox`: one `Card` per open question (unit, time, guest question, question for you),
  a `TextArea` for the answer, the "Save to knowledge base" `Checkbox`, the Send answer `Button`.
- `/dashboard/bookings`: a Radix `Table` (unit, dates, guests, total, status `Badge`, payout,
  guest). `/dashboard/bookings/[bookingId]`: the facts in a `DataList`, the cancel and refund
  action as a red `Button`, keep as a neutral `Button`.
- `/dashboard/properties/new`, `/dashboard/properties/[propertyId]`,
  `/dashboard/properties/[propertyId]/units/new`, `/dashboard/properties/[propertyId]/kb/new`,
  `/dashboard/units/[unitId]`, `/dashboard/kb/[kbId]`: forms with `TextField`, `TextArea`,
  `Select`, `Checkbox`; the unit's Calendars section as a `Card` with the linked calendars
  ("Last synced", "Last error") and the busy ranges in a `Table`; the Seasonal prices section as a
  `Card`.
- `/dashboard/payouts`, `/dashboard/payouts/return`, `/dashboard/plan`, `/dashboard/plan/return`:
  the status as a `Callout` ("Ready to receive payouts" green, "Stripe needs more information..."
  amber), the actions as `Button`s.

Hard rules (issue and `apps/web/AGENTS.md`):

- Radix Themes components only (the list in the issue). No Tailwind, no other UI library, no CSS
  file. Native elements with no Radix equivalent stay native: `form`, `details`/`summary`, `time`,
  `q`, `ol`/`ul`/`li` where a list is the right semantics, `progress` (UsageCard) and hidden inputs.
- No behaviour change: server actions, `useActionState`, data loading, `failOnDbError`, redirects,
  `notFound()`, RLS, realtime, the inbox merge logic, the KB split logic, the optimistic locking
  (`loaded_updated_at`, keyed forms) stay exactly as they are. Only JSX changes, plus one shared
  client component (`FormSelect`, step 2) that keeps every submitted name and value.
- Every user-visible sentence, label and button text stays byte for byte (including "Turn chat
  on", "Send answer", "Dismiss", "Remove", "Save to knowledge base", "Contains codes or passwords
  (only this unit's guests get them; a whole-property entry with this ticked is never sent)",
  "Split into unit entries", "Discard this draft", "Delete original entry", "Delete anyway",
  "Cancel and refund <guest>", "Keep this booking (I will cancel on <source>)", "Sync now",
  "Link calendar", "Copy", "Yes, make a new link", "Yes, delete this unit", "Set up payouts",
  "Continue setup", "Opening Stripe...", "Refresh status", "Checking...", "Open Stripe dashboard",
  "Upgrade to Pro", "Opening checkout...", "Manage billing", "Opening billing...", "Reload",
  "Last synced: ...", "Last error: ...", "Choose a country"). No new visible text (no new
  column headers, no new labels).
- Form field names, hidden inputs and their values, `aria-label`s, `id`/`htmlFor`, `role="status"`
  and `role="alert"`, the `region`s (`aria-labelledby`) and the heading levels stay.
- Server components stay server components (no new `"use client"` on a page or section); the
  existing client components stay client components.
- Existing tests pass. A test changes only where it matched on markup that Radix had to change
  (a tag now carries a class, a native `select`/`checkbox` became a Radix control, a Radix
  component now needs a `Theme` ancestor or `ResizeObserver`), never on text. A negative
  assertion on an exact old markup string becomes a regex so it does not pass trivially.
- Desktop first; nothing breaks at 375 px (`wrap="wrap"`, `width="100%"` plus `maxWidth`,
  `Grid columns={{ initial: "1", sm: "2" }}`; `Table.Root` scrolls horizontally on its own).
- No em-dash anywhere.

### Verified Radix facts this plan relies on (probed in the jsdom and node test projects)

- `Checkbox` renders `<button role="checkbox" aria-checked>` plus, inside a `form`, a hidden native
  `<input type="checkbox" aria-hidden name=... value="on">` kept in sync, so `FormData` still gets
  `name=on` when ticked and nothing when not. The accessible name comes from a wrapping `label`.
  The button has no `.checked` property. It uses `ResizeObserver` (`useSize`), which jsdom lacks.
- `Select.Root` renders `<button role="combobox">` (named by a wrapping `label`) plus a hidden
  native `<select aria-hidden>` that holds the options after mount and submits under `name`.
  `fireEvent.change` on that hidden select updates the Radix value. At server render the hidden
  select has no options and the trigger is empty unless `Select.Trigger` gets children (they are
  passed to `Select.Value`).
- `Select.Item` must not have `value=""` (Radix throws). The KB "Whole property" option submits
  `applies_to=""`, and the payouts country starts at `""`.
- `Select.Content` calls `useThemeContext()`, which throws "must be used within a `Theme`" in both
  server rendering and jsdom when no `Theme` ancestor exists. The app always has one (root
  layout); the tests that render a form with a `Select` do not.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md` - repo conventions (Yarn only, Conventional Commits, lefthook, docs).
- `apps/web/AGENTS.md` - Radix only, `PageHeader` for titles, never change text, field names or
  roles, `@/` imports only, `*.dom.test.tsx` conventions, `failOnDbError`.
- `apps/web/app_docs/ui-shell.md` - the shell, `PageHeader`, the label pattern, red `Callout`,
  `Link asChild` around `next/link`, 375 px rule, guest pages (the style to match).
- `apps/web/app_docs/host-inbox.md` - inbox cards, answer and dismiss, closed cards, drafts.
- `apps/web/app_docs/host-content-edits.md` - property, unit and KB forms, optimistic locking,
  KB split and delete confirm, unit-code warnings.
- `apps/web/app_docs/unit-calendars.md` - Calendars section, Sync now, export link and rotation.
- `apps/web/app_docs/guest-booking.md` - `/dashboard/bookings` and the booking page actions.
- `apps/web/app_docs/host-payouts-connect.md` - Payouts page, status texts, Recent payouts.
- `apps/web/app_docs/host-billing.md` - Plan page and its return page.
- `specs/issue-245-adw-8158f85e-sdlc_planner-restyle-guest-pages-radix.md` - the previous restyle,
  its markup-only test updates and regex convention.
- `apps/web/src/app/page-header.tsx` - `PageHeader({ title, description })`.
- `apps/web/src/app/login/login-form.tsx` - worked example of the label pattern and red `Callout`.
- `apps/web/src/lib/trip-badges.ts` - `tripListBadgeColor(status, holdExpiresAt, now)`; reused for
  the host bookings status `Badge` (same statuses, agrees with `bookingStatusText`).
- `apps/web/src/lib/connect.ts`, `apps/web/src/lib/connect.unit.test.ts` - `payoutsStatusText`;
  gets the status colour next to it.
- `apps/web/vitest.config.ts` - the `dom` project gets a setup file.
- `knip.json` (root) - `apps/web` entries already include `src/**/*.test.tsx`; `src/testing/**`
  is in `project`.

Dashboard files to restyle (all under `apps/web/src/app/dashboard/`):

- `form-message.tsx` (client) - outcome line of every dashboard form.
- `page.tsx`, `usage-card.tsx` (server) - dashboard home.
- `inbox/page.tsx` (server), `inbox/inbox-live-refresh.tsx`, `inbox/answer-form.tsx` (client).
- `bookings/page.tsx` (server), `bookings/[bookingId]/page.tsx` (server),
  `bookings/[bookingId]/booking-actions.tsx` (client).
- `property-form.tsx`, `unit-form.tsx`, `kb-form.tsx` (client).
- `properties/new/page.tsx`, `properties/[propertyId]/page.tsx`,
  `properties/[propertyId]/units/new/page.tsx`, `properties/[propertyId]/kb/new/page.tsx`,
  `kb/[kbId]/page.tsx`, `units/[unitId]/page.tsx` (server).
- `units/delete-unit-form.tsx` (client).
- `units/[unitId]/calendars/calendars-section.tsx` (server), `ical-feed-form.tsx`,
  `export-link.tsx` (client).
- `units/[unitId]/prices/seasonal-prices-section.tsx` (server), `price-period-form.tsx` (client).
- `payouts/page.tsx`, `payouts/return/page.tsx`, `payouts/recent-transfers.tsx` (server),
  `payouts/payouts-forms.tsx` (client).
- `plan/page.tsx`, `plan/return/page.tsx` (server), `plan/plan-forms.tsx` (client).
- Not touched: `layout.tsx`, `dashboard-nav.tsx`, `inbox-badge.tsx` (done in #244), every
  `actions.ts`.

Tests that need markup-only updates (details in step 13):

- `inbox/answer-form.dom.test.tsx`, `kb-form.dom.test.tsx`, `form-reload.dom.test.tsx`,
  `inbox/inbox-live-refresh.dom.test.tsx`, `payouts/payouts-status.dom.test.tsx`,
  `payouts/recent-transfers.dom.test.tsx`, `units/[unitId]/calendars/export-link.dom.test.tsx`
  (render inside `Theme`; Checkbox and Select interactions).
- `inbox/inbox-live-refresh.unit.test.tsx`, `units/[unitId]/page.unit.test.ts`,
  `properties/[propertyId]/page.unit.test.ts` (server render inside `Theme`; one negative
  `<article>` assertion).
- `bookings/page.unit.test.ts` (`<h1>`, `<th>`, `<td>` exact strings).
- `bookings/[bookingId]/page.unit.test.ts` (text only; expected to pass unchanged).

### New Files

- `apps/web/src/app/dashboard/form-select.tsx` - shared client `FormSelect`: label, Radix `Select`,
  hidden input carrying the real name and value.
- `apps/web/src/app/dashboard/form-select.dom.test.tsx` - its DOM test.
- `apps/web/src/testing/dom-setup.ts` - jsdom setup: a no-op `ResizeObserver` when missing.
- `apps/web/src/testing/radix.ts` - test-only helpers for Radix controls in jsdom.
- `apps/web/app_docs/host-dashboard-ui.md` - feature doc of the restyled dashboard.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Test harness for Radix controls (`src/testing/dom-setup.ts`, `src/testing/radix.ts`, `vitest.config.ts`)

- `src/testing/dom-setup.ts`: if `globalThis.ResizeObserver` is undefined, assign a class with
  no-op `observe`, `unobserve`, `disconnect` (comment: jsdom has no `ResizeObserver`; Radix
  `Checkbox` and `Select` measure themselves with it). Nothing else.
- `vitest.config.ts`: in the `dom` project add `setupFiles: ["./src/testing/dom-setup.ts"]`.
  Touch nothing else (env keys, includes).
- `src/testing/radix.ts` (test-only, never imported from app code), using `fireEvent` from
  `@testing-library/dom`:
  - `isTicked(checkbox: HTMLElement): boolean` - `checkbox.getAttribute("aria-checked") === "true"`.
  - `chooseOption(trigger: HTMLElement, value: string): void` - finds the hidden native `select`
    Radix renders next to the trigger (`trigger.parentElement?.querySelector("select")`, throw a
    clear error when missing) and fires `change` with `{ target: { value } }`.
  - `optionValues(trigger: HTMLElement): string[]` - the `value`s of that hidden select's options.
  - Comment that the hidden select is Radix's own form bubble and that every value here is the
    real option value except the internal empty-option value of `FormSelect` (step 2).
- Every export is used by a test in step 13 (knip).

### 2. Shared `FormSelect` (`src/app/dashboard/form-select.tsx`, client)

Why: Radix `Select.Item` cannot have `value=""`, its hidden select has no options at server render
(so a pre-hydration submit would drop the field and the page HTML would not show the chosen
value), and the KB form must keep submitting `applies_to=""` for the whole property. One component
solves all of this without changing any submitted name or value.

- Props: `label: ReactNode`, `name: string`, `options: { value: string; label: string }[]`,
  optional `value`, `defaultValue`, `onValueChange(value: string)`, `required`, `placeholder`.
- Keeps `const [own, setOwn] = useState(defaultValue)`; `current = value ?? own` (controlled when
  `value` is given). On change: `setOwn(next)` and `onValueChange?.(next)`.
- Internal empty value: a module constant (for example `EMPTY_ITEM = "__empty__"`) used only as
  the Radix item value for an option whose real value is `""`; map real to item value and back
  (`toItem`, `fromItem`). Never submitted.
- Renders:
  - `<Text as="label" size="2" weight="medium"><Flex direction="column" gap="1">{label}`
    `<Select.Root value={toItem(current ?? "")} onValueChange={...} required={required}>`
    `<Select.Trigger placeholder={placeholder}>{selected label}</Select.Trigger>`
    `<Select.Content>{options.map(... <Select.Item key value={toItem(o.value)}>{o.label}</Select.Item>)}</Select.Content>`
    `</Select.Root></Flex></Text>`.
    `Select.Root` has **no** `name`. The trigger children are the label of the current option
    (so the server HTML shows the chosen value, e.g. "Europe/Lisbon"); when nothing is chosen
    (payouts country) the children are `undefined` and the placeholder shows.
    `Select.Root` is always controlled with a string: `toItem(current ?? "")`, where `toItem("")`
    is `EMPTY_ITEM` when an option with value `""` exists and `""` otherwise (Radix shows `""` as
    the placeholder). Never pass `undefined`, so Radix never flips between controlled and
    uncontrolled.
  - Next to it `<input type="hidden" name={name} value={current ?? ""} />`: this is what the form
    submits, before and after hydration.
- `required` goes on `Select.Root` (the Radix hidden select is unnamed but still takes part in
  constraint validation), so an unchosen required country still blocks the submit as today.
- Comment the why in two or three lines (empty value, server HTML, hidden input).

### 3. Form outcome line (`form-message.tsx`, client)

- Saved: `<Callout.Root color="green" role="status" size="1" mt="2"><Callout.Text>{message}</Callout.Text></Callout.Root>`.
- Error or conflict: `<Callout.Root color="red" role="alert" size="1" mt="2"><Callout.Text>{message}`
  then for a conflict `{" "}<ReloadButton />`.
- `ReloadButton`: `<Button type="button" size="1" variant="soft" onClick={() => router.refresh()}>Reload</Button>`.
- Return `null` without a message, as today.

### 4. Dashboard home (`page.tsx`, `usage-card.tsx`, server)

- Data loading and redirects untouched. `PageHeader title="Dashboard"`.
- Tenants in `<Flex direction="column" gap="5">`; each tenant `<Card key size="3" asChild><section>`
  (keeps the `section`) with: `<Heading as="h2" size="5">{tenant.name}</Heading>`, a wrapping
  `Flex gap="3"` of `<Text as="p" color="gray" size="2">Plan: {tenant.plan}</Text>` and, when a role
  exists, `<Text as="p" color="gray" size="2">Your role: {role}</Text>`; then `UsageCard`.
- Properties: `<Heading as="h3" size="4" mt="4" mb="2">Properties</Heading>`; list as
  `<Grid asChild columns={{ initial: "1", sm: "2" }} gap="3" p="0" m="0"><ul>` of
  `<li key><Card size="1"><Link asChild weight="medium"><NextLink href=...>{property.name}</NextLink></Link></Card></li>`
  (rename the `next/link` default import to `NextLink`). "No properties yet." as gray `Text as="p"`.
  "Add property": `<Button asChild variant="soft" mt="3"><NextLink href={newPropertyPath}>Add property</NextLink></Button>`
  (still a link, same href and text).
- Units: `Heading as="h3"` as above; "AI chat needs a paid plan." in
  `<Callout.Root color="amber" size="1" mb="2"><Callout.Text>` (no role, as today). Each unit
  `<li key><Card size="1"><Flex justify="between" align="center" gap="3" wrap="wrap">` with left
  `<Flex direction="column" gap="1">` holding the unit `Link asChild`/`NextLink` (same href
  `/stay/<id>`, same text) and `<Text size="2" color="gray">AI chat: {on|off}</Text>` (text
  "AI chat: on" unchanged), right the native `<form action={setChatEnabled.bind(...)}>` (drop the
  inline `display: inline` style) with `<Button type="submit" size="2" variant={on ? "soft" : "solid"}>`
  and the same label logic. Same `Grid asChild ... <ul>` wrapper. "No units yet." gray `Text`.
- `UsageCard`: `<Box mt="3">`, `<Heading as="h3" size="3" mb="1">Usage</Heading>`,
  `<Text as="p" size="2">Replies this month: {used} of {included}</Text>` (same string), the native
  `<progress>` unchanged (value, max, aria-label) with `style={{ width: "100%", maxWidth: "320px" }}`
  only if needed for width (inline style, no CSS file; skip it if the default looks fine), the
  message as `<Text as="p" size="2" color="amber">` (same text). Loading and `failOnDbError`
  untouched.

### 5. Inbox (`inbox/page.tsx` server, `inbox/inbox-live-refresh.tsx`, `inbox/answer-form.tsx` client)

- Page: `PageHeader title="Inbox"`; `InboxLiveRefresh` unchanged in props.
- `InboxLiveRefresh`: all state, effects, `answerAction`, `dismissAction` untouched.
  - Empty: `<Text as="p" color="gray">{EMPTY_INBOX_TEXT}</Text>`.
  - Cards in `<Flex direction="column" gap="4">` (wrap the `cards.map` result; still return the
    cards in the same order). Each `<Card key size="3" asChild><article>` (keeps `article`, which
    the DOM test counts) with:
    - tenant name (when shown) as `<Text as="p" size="1" color="gray" weight="medium">`;
    - `<Flex justify="between" align="baseline" gap="3" wrap="wrap">` with
      `<Heading as="h2" size="4">{unit_name ?? DELETED_UNIT_TEXT}</Heading>` and
      `<Text as="p" size="2" color="gray"><time dateTime=...>{formatCreatedAt(...)} UTC</time></Text>`;
    - closed note: `<Callout.Root color="amber" role="status" size="1" my="2"><Callout.Text>{closedQuestionNote(...)}</Callout.Text></Callout.Root>`
      (the DOM test reads `within(card).getByRole("status").textContent`; Callout.Root holds only
      the `Callout.Text`, so `textContent` stays the note);
    - "Guest asked: " and "Question for you: " lines as `<Text as="p" size="2">` with
      `<Strong>`-free text and the native `<q>` kept: `Guest asked: <q>...</q>` exactly as today;
    - `<details>`/`<summary>` kept; summary text in `<Text size="2" color="gray">`; `ContextList`
      keeps the `ol`/`li`, the `li` content as `<Text size="2"><Strong>{label}</Strong>: {content}</Text>`;
    - `<Separator size="4" my="3" />` then `AnswerForm` (props unchanged);
    - actions row `<Flex gap="2" mt="3" wrap="wrap" align="center">`: closed
      `<Button type="button" variant="soft" color="gray" onClick=...>Remove</Button>`; open: the
      native `<form action={dismissAction(id)}>` with
      `<Button type="submit" variant="soft" color="gray">Dismiss</Button>`; the failure as
      `<Callout.Root color="red" role="alert" size="1"><Callout.Text>{DISMISS_FAILED_TEXT}</Callout.Text></Callout.Root>`.
- `AnswerForm`: hooks, state, `secret` and `scope` logic untouched. Native `<form action={formAction}>`
  and the hidden `client_message_id` input kept. Inside `<Flex direction="column" gap="3">`:
  - Answer: label pattern `<Text as="label" size="2" weight="medium"><Flex direction="column" gap="1">Answer<TextArea name="answer" required maxLength={MAX_ANSWER} value onChange /></Flex></Text>`
    (same handler, `onDraftChange` call kept).
  - Save to knowledge base: `<Text as="label" size="2"><Flex gap="2" align="center"><Checkbox name="save_to_kb" checked={saveToKb} onCheckedChange={(checked) => setSaveToKb(checked === true)} />Save to knowledge base</Flex></Text>`.
  - FAQ `fieldset`/`legend` kept (semantics); `<Card variant="surface" asChild><fieldset>` with
    `<legend>` as `<Text weight="bold" size="2">FAQ</Text>` inside it is fine; inside a column
    `Flex gap="3"`: Question `TextField.Root name="faq_title" required maxLength value onChange`
    (label pattern, label "Question"); Answer `TextArea name="faq_body"` (label "Answer"); Applies
    to `<FormSelect label="Applies to" name="faq_scope" value={scope} onValueChange={setScope} options=[{ value: WHOLE_PROPERTY_SCOPE, label: "Whole property" }, ...(unit ? [{ value: unit.id, label: unit.name }] : [])] />`;
    the secret box as a Radix `Checkbox name="faq_secret" checked={secret} onCheckedChange={(checked) => setSecretChoice(checked === true)}`
    in an `align="start"` label row with the exact sentence.
  - The two status lines as `<Callout.Root color="amber" role="status" size="1"><Callout.Text>`
    (warning) and `<Callout.Root color="gray" role="status" size="1"><Callout.Text>`
    (`TICKED_SHARED_NOTICE`); same conditions. Their `textContent` must equal the text exactly
    (the tests compare with `toEqual`), so put nothing else in the Callout.
  - `<Box><Button type="submit" disabled={pending || closed}>Send answer</Button></Box>` then
    `FormMessage`.

### 6. Bookings list (`bookings/page.tsx`, server)

- Guards and loading untouched. `PageHeader title="Bookings"`. "No bookings yet." gray `Text`.
- `<Table.Root variant="surface" size="2">` with `Table.Header`/`Table.Row`/
  `Table.ColumnHeaderCell scope="col"` for the same eight headers in the same order (Unit,
  Check-in, Check-out, Guests, Total, Status, Payout, Guest), `Table.Body`, `Table.Row key`, and:
  - Unit: `<Table.RowHeaderCell>` is not used (keep `td`): `<Table.Cell>` with
    `<Link href={bookingPath(id)}>{unit_name}</Link>` (Radix `Link` renders a plain `<a>`, as
    today; no `next/link` switch) and, when `has_conflict`, `{" "}<Badge color="red">Conflict</Badge>`
    (the word appears once, the test counts it).
  - Dates, guests, total, payout, guest: plain `Table.Cell` with the same strings and no wrapper
    element inside (the test matches `<td ...>Sent Wed, 10 Feb 2027, €360.02</td>` and
    `<td ...>After check-out</td>`).
  - Status: `<Table.Cell><Badge color={tripListBadgeColor(status, hold_expires_at, now)}>{bookingStatusText(...)}</Badge></Table.Cell>`
    (import from `@/lib/trip-badges`; confirmed green, waiting amber, expired/cancelled and a past
    hold gray).
- Still no `form` on this page.

### 7. Booking page (`bookings/[bookingId]/page.tsx` server, `booking-actions.tsx` client)

- Loading, `notFound`, `failOnDbError`, `cancelAction`, labels untouched.
- "All bookings": `<Link href={bookingsPath} size="2">All bookings</Link>` in `<Box mb="3">`
  (plain anchor as today).
- `PageHeader title={`${unit_name}, ${formatStayDate(start)} to ${formatStayDate(end)}`}` with the
  exact same text (build the same string the `h1` renders today).
- Facts in `<Card size="2" mb="4"><DataList.Root>` with five `DataList.Item`s:
  `DataList.Label` Guest, Guests, Total, Status, Payout and `DataList.Value` with the same values.
  Status value: the refund sentence (refund pending branch) as plain text; otherwise
  `<Badge color={tripListBadgeColor(status, hold_expires_at, now)}>{bookingStatusText(...)}</Badge>`.
  `DataList.Root orientation={{ initial: "vertical", sm: "horizontal" }}` so labels stack at 375 px.
- Open conflicts: `<Card size="2" mb="4" asChild><section>` with `<Heading as="h2" size="4" mb="2">Open conflicts</Heading>`,
  each conflict a `<Callout.Root color="amber" mb="2"><Callout.Text>{conflictText}</Callout.Text></Callout.Root>`
  followed by a `<Flex gap="2" wrap="wrap">` holding the `BookingActionForm`s in the same order
  and conditions (cancel red, keep neutral). Keep the `ul`/`li` if simpler with
  `Flex asChild direction="column" gap="3" p="0" m="0"`.
- Payment notices: same `section` + `Card`, `Heading as="h2"`, each notice in an amber `Callout`
  inside the list item.
- Paid-out sentence and `REFUNDED_OUTSIDE_APP_TEXT` as `<Callout.Root color="gray" mb="3"><Callout.Text>`
  (no role, as today). The standalone cancel form unchanged in condition.
- History: `section`, `Heading as="h2" size="4"`, "No events yet." gray `Text`, the `ol`/`li`
  kept with `<Text size="2">` and the same string.
- `BookingActionForm`: add a prop `color?: "red"` (or `destructive?: boolean`); the page passes it
  for the cancel and refund forms only. `<Button type="submit" color={color} variant={color ? "solid" : "soft"} disabled={pending || state.status === "saved"}>{label}</Button>`
  inside a `Flex direction="column" gap="2"` with `FormMessage`. Label rendered once (no
  `aria-label` copy; the test counts "Cancel and refund Ana").

### 8. Property, unit and KB forms (`property-form.tsx`, `unit-form.tsx`, `kb-form.tsx`, client)

All logic, state, keys (`key={view.key}`), hidden `loaded_updated_at`, `formView`, split and delete
logic untouched. Every field uses the label pattern (`Text as="label" size="2" weight="medium"`
around a column `Flex gap="1"` with the exact label text, then the control). Fields sit in a
`<Flex direction="column" gap="3" maxWidth="640px">`; paired fields (Nightly price + Currency,
Check-in + Check-out) in a `<Grid columns={{ initial: "1", sm: "2" }} gap="3">`. The submit is
`<Box><Button type="submit" disabled={...}>{submitLabel}</Button></Box>` then `FormMessage`.

- `PropertyForm`: Name and Address `TextField.Root` (`name`, `required`, `maxLength`,
  `defaultValue` as today); Time zone `<FormSelect label="Time zone" name="timezone" value={timezone} onValueChange={(zone) => setPicked({ key: view.key, zone })} options={timeZoneOptions(timezone).map((zone) => ({ value: zone, label: zone }))} />`.
- `UnitForm`: Name, Max guests (`type="number" min max step required`), Nightly price
  (`type="number" min max step="0.01" required`), Check-in and Check-out (`type="time"`) as
  `TextField.Root` with the same attributes and `defaultValue`s; Description, Amenities (one per
  line), House rules as `TextArea` (`resize="vertical"`, same attributes); Type
  `<FormSelect label="Type" name="type" defaultValue={view.values.type} options={UNIT_TYPES.map(...UNIT_TYPE_LABELS)} />`;
  Currency `<FormSelect label="Currency" name="currency" defaultValue={view.values.currency} options={CURRENCIES...} />`;
  AI chat on: `Checkbox name="chat_enabled" defaultChecked={view.values.chat_enabled === "on"}` in
  a label row with "AI chat on". `FormSelect` sits inside the keyed form, so a remount resets it.
- `KbForm` / `KbFields`:
  - Title `TextField.Root` and Text `TextArea` (`rows`/`resize="vertical"`), same
    `defaultValue` and `onChange` mirrors.
  - Applies to: `<FormSelect label="Applies to" name="applies_to" value={appliesTo} onValueChange={setAppliesTo} options=[{ value: "", label: "Whole property" }, ...units] />`
    (controlled by the existing `appliesTo` state, which already starts at `values.applies_to`
    and resets with the keyed form; the hidden input submits `""` for the whole property).
  - Split warning and other warnings as `<Callout.Root color="amber" role="status" size="1"><Callout.Text>`;
    "Split into unit entries" `<Button type="button" variant="soft">`.
  - Secret box: Radix `Checkbox name="secret" checked={secret} onCheckedChange={(checked) => setSecretChoice(checked === true)}`
    with the exact sentence; `TICKED_SHARED_NOTICE` as a gray `Callout role="status"`.
  - Delete original flow: `DELETE_ORIGINAL_NOTICE` and `UNSAVED_CODES_NOTICE` as
    `Callout role="status"` (amber); "Delete original entry" (both the form and the confirm
    button), "Delete anyway" and "Delete entry" as `Button color="red"`; "Cancel" as
    `Button type="button" variant="soft" color="gray"`; the missing and dropped lines keep their
    `ul`/`li` inside `<Card variant="surface">` with `Text size="2"`; `DELETE_ANYWAY_QUESTION` as
    `Text as="p" weight="medium"`. Same conditions and order.
  - Split section: `<section aria-labelledby="split-heading">` kept with
    `<Heading as="h2" id="split-heading" size="4">New unit entries</Heading>`; each draft a
    `<Card key size="2" mb="3">` around the nested `KbForm` and
    `<Button type="button" variant="soft" color="gray">Discard this draft</Button>`. The drafts stay
    sibling forms, never nested (`form form` stays 0).
  - Group the edit-page buttons in `<Flex gap="2" wrap="wrap" mt="3">` where they are adjacent.

### 9. Property, unit and KB pages (server)

- Back links: `<Box mb="3"><Link asChild size="2"><NextLink href=...>Back to ...</NextLink></Link></Box>`,
  same href and text.
- Titles through `PageHeader`: "Add a property", `property.name`, `Add a unit to ${name}`,
  `Add a knowledge base entry to ${name}`, `unit.name`, `entry.title` (same strings).
- Forms in `<Card size="3" mb="5">`.
- `properties/new`: "Only owners can add a property." as `<Callout.Root color="gray"><Callout.Text>`;
  "Back to the dashboard" link after it, as today.
- `properties/[propertyId]`:
  - Units: `<Card size="3" mb="5" asChild><section>`, `Heading as="h2" size="4"`, units as
    `Grid asChild ... <ul>` of `li` > `Card size="1"` with the `Link asChild`/`NextLink` and
    `<Text size="2" color="gray">AI chat: on|off</Text>`; "No units yet."; "Add unit" as
    `<Button asChild variant="soft" mt="3"><NextLink href=...>Add unit</NextLink></Button>`.
  - Knowledge base: same section card; each entry `<li key><Card size="1"><Flex justify="between" align="center" gap="3" wrap="wrap">`
    with the link and `<Text size="2" color="gray">({unit name | One unit | Whole property})</Text>`
    (same text including parentheses), and the native delete form (no inline style) with
    `<Button type="submit" size="1" color="red" variant="soft">Delete</Button>` (renders `>Delete<`,
    the test matches it); the warning as `<Callout.Root color="amber" role="status" size="1" mt="2"><Callout.Text>`
    (the test checks its position between "Key boxes" and "Safes", which the order keeps).
    "Add entry" as a soft `Button asChild` link.
- `units/[unitId]`: "Public page" as `Link asChild`/`NextLink` (same href) under the
  `PageHeader`; `UnitForm` in a `Card`; then `SeasonalPricesSection`, `CalendarsSection`; the
  delete `details` kept inside `<Card size="2" mt="5">` with `<summary>` text in
  `<Text weight="medium" color="red">Delete unit</Text>`, the two sentences as `Text as="p"`, and
  `DeleteUnitForm`.
- `DeleteUnitForm`: `<Button type="submit" color="red" disabled={pending}>Yes, delete this unit</Button>` + `FormMessage`.

### 10. Calendars and seasonal prices (server sections, client forms)

- `CalendarsSection`: `<Card size="3" mt="5" asChild><section aria-labelledby="calendars-heading">`
  with `<Heading as="h2" id="calendars-heading" size="5" mb="2">Calendars</Heading>`, the intro as
  `<Text as="p" size="2" color="gray">` (same sentence), `IcalFeedForm`, then:
  - "No calendar linked yet." gray `Text`; feeds as `<Flex asChild direction="column" gap="3" p="0" m="0"><ul>`
    of `<li key><Card variant="surface" size="2">` with `<Text as="p"><Strong>{label}</Strong> ({host})</Text>`,
    `<Text as="p" size="2">Last synced: {...}</Text>`, `<Text as="p" size="2">Last error: {...}</Text>`
    (exact strings; do not split into label/value, the tests match "Last synced: 16 Dec 2026, 10:15"),
    the degraded text as `<Callout.Root color="amber" size="1" mt="2"><Callout.Text>` after
    "Last error" (the test checks that order), and `<Flex gap="2" mt="2" wrap="wrap">` holding the
    Sync now form (`Button size="1" variant="soft"`) and the Remove form
    (`Button size="1" variant="soft" color="red"`).
  - `<Heading as="h3" size="3" mt="4" mb="2">Blocked dates (next 90 days)</Heading>`; empty sentence
    gray `Text`; ranges as `<Table.Root size="1" variant="surface">` with `Table.Body` and one
    `Table.Row key` per range holding one `Table.Cell` with the exact current string
    (`2026-12-20 to 2026-12-23 (checkout), Airbnb`). No header row (it would add new visible text;
    same choice as the nights table in #245).
  - `<Heading as="h3" size="3" mt="4" mb="2">Export</Heading>`, `ExportLink`, the `details` kept:
    summary text, the sentence as `Text as="p" size="2"`, the native form with
    `<Button type="submit" size="1" color="red" variant="soft">Yes, make a new link</Button>`.
- `IcalFeedForm`: keyed form kept; From `<FormSelect label="From" name="source" defaultValue={values.source ?? "airbnb"} options={ICAL_SOURCES...ICAL_SOURCE_LABELS} />`;
  Calendar link (iCal) `TextField.Root name="url" type="url" required maxLength placeholder defaultValue`;
  layout `<Flex direction="column" gap="3" maxWidth="640px">`; `Button` "Link calendar"; `FormMessage`.
- `ExportLink`: `<Flex direction="column" gap="2">`; `<Text as="label" htmlFor="ical-export-url" size="2" weight="medium">Export link for other platforms</Text>`;
  `<Flex gap="2" align="center" wrap="wrap"><Box flexGrow="1" minWidth="220px"><TextField.Root id="ical-export-url" type="text" readOnly value={url} onFocus={...} /></Box><Button type="button" variant="soft" onClick={onCopy}>Copy</Button></Flex>`;
  the status as `<Text role="status" size="2" color={copy === "failed" ? "red" : "green"}> {COPY_TEXT[copy]}</Text>`
  (same leading space and condition); the sentence as gray `Text as="p" size="2"`. Verify the
  `id` reaches the native `input` (the DOM test uses `getByLabelText`); if Radix puts it on the
  wrapper instead, wrap the `TextField.Root` in `Text as="label"` with the label text instead of
  `htmlFor` and keep the `id` on the input via the props that do reach it.
- `SeasonalPricesSection`: `<Card size="3" mt="5" asChild><section aria-labelledby="seasonal-prices-heading">`,
  `Heading as="h2" id size="5"`, intro gray `Text`, the add form, "No seasonal prices yet.", periods
  as `Flex asChild ... <ul>` of `li` > `Card variant="surface"` with
  `<Text as="p"><Strong>{name}</Strong>: {dates}, {price} per night</Text>` (same string), the
  Edit `details` kept, and the Delete form with `Button size="1" variant="soft" color="red"`.
- `PricePeriodForm`: Name (`TextField.Root`, with the hint "Guests may see this name." as
  `<Text size="1" color="gray">` right under it instead of `<small>`), Start date and End date
  (`type="date"`), Nightly price (`inputMode="decimal"`), the label texts unchanged; `Button`;
  `FormMessage`.

### 11. Payouts and plan (`payouts/*`, `plan/*`)

- Add to `src/lib/connect.ts`, next to `payoutsStatusText`:
  `export function payoutsStatusColor(state: PayoutsState): "gray" | "green" | "amber"` - not
  linked `gray`, linked and `bookingsReady === true` `green`, every other linked state `amber`
  (comment: matches the three `payoutsStatusText` branches).
- `PayoutsStatus`: `<Callout.Root color={payoutsStatusColor(state)} role="status" mb="4"><Callout.Text>{payoutsStatusText(state)}</Callout.Text></Callout.Root>`
  (the DOM test compares `getByRole("status").textContent` exactly, so nothing else inside);
  `LINK_EXPIRED_TEXT` as `<Callout.Root color="amber" mb="3"><Callout.Text>` (no role, as today);
  forms in `<Flex direction="column" gap="3" align="start">`.
- `OnboardingForm`: country as
  `<FormSelect label="Country of your bank account" name="country" required placeholder="Choose a country" options={CONNECT_COUNTRIES.map(code => ({ value: code, label: CONNECT_COUNTRY_NAMES[code] }))} />`
  (no `defaultValue`: nothing chosen shows the placeholder; the hidden input submits `""`, and
  `required` still blocks the submit until a country is chosen). Submit `Button` with the same
  label logic, `FormMessage`.
- `ButtonForm`: `<Button type="submit" variant="soft" disabled={pending}>` same labels.
- Payouts page: `PageHeader title="Payouts"`. `RecentTransfers`: `<Card size="3" mt="5" asChild><section aria-labelledby="recent-payouts">`,
  `<Heading as="h2" id="recent-payouts" size="4">Recent payouts</Heading>`, sentence gray `Text`,
  "No payouts yet." gray `Text`, the table as `Table.Root variant="surface"` with the same three
  `ColumnHeaderCell scope="col"` and cells (drop the `overflowX` div: `Table.Root` scrolls).
- Payouts return: keep the `<meta httpEquiv="refresh">` exactly; `PageHeader title="Payouts"`;
  status as `<Callout.Root color={sent ? "blue" : "red"} role="status"><Callout.Text>` (same
  text); "Back to payouts" as `Button asChild variant="soft"` around `NextLink` (still a link).
- Plan page: `PageHeader title="Plan"`; `<Card size="3">` with `Text as="p"` "Plan: {name}"
  (weight bold) and `<Callout.Root color={tenant.plan === "free" ? "gray" : "green"} size="1" my="3"><Callout.Text>{subscriptionLabel(subscription)}</Callout.Text></Callout.Root>`
  (no role, as today), `UsageCard`, then the forms in `<Flex gap="3" mt="4" wrap="wrap">`.
- `UpgradeForm`: hidden `request_id` unchanged; `<Button type="submit" size="3" disabled={pending}>`
  same labels. `ManageBillingForm`: `<Button type="submit" variant="soft" disabled={pending}>`.
- Plan return: `PageHeader` with the same two titles; status as
  `<Callout.Root color={success ? "green" : "gray"} role="status">`; "Back to your plan" as a soft
  `Button asChild` link.

### 12. Remove leftovers

- No `style={{ display: "inline" }}` forms, no `<small>`, no `<strong>` (use `Strong`), no bare
  `<button>`, `<input>` (except hidden inputs), `<select>`, `<textarea>`, `<table>`, `<dl>` left
  in `src/app/dashboard/**` non-test files. Check with
  `git grep -nE '<(button|select|textarea|table|dl|small|strong)[ >]|<input (?!type="hidden")' -- 'apps/web/src/app/dashboard/*.tsx' ':!*test*'`
  (use `-P` for the lookahead) and fix each hit.
- Every `next/link` default import that is now used with Radix `Link`/`Button asChild` is named
  `NextLink`; no unused imports (lint and knip).

### 13. Update tests that matched on markup (text untouched)

Run `yarn turbo run test --filter=./apps/web` and change only what fails because of the markup.
Expected updates:

- DOM tests rendering a component with a Radix `Select` or `Checkbox` render it inside `Theme`:
  `render(ui, { wrapper: Theme })` (import `Theme` from `@radix-ui/themes`); `rerender` keeps the
  wrapper. Files: `inbox/answer-form.dom.test.tsx`, `inbox/inbox-live-refresh.dom.test.tsx`,
  `kb-form.dom.test.tsx`, `form-reload.dom.test.tsx`, `payouts/payouts-status.dom.test.tsx`.
  Others only if they fail for the same reason.
- `inbox/answer-form.dom.test.tsx`:
  - `secretBox()` returns `HTMLElement`; every `secretBox().checked` becomes `isTicked(secretBox())`
    (same expected booleans). `fireEvent.click(secretBox())` stays.
  - `scope()` returns the Radix trigger (`getByRole("combobox", { name: /Applies to/ })`, still the
    same role and name). `scope().value` becomes the submitted value read from
    `document.querySelector('input[name="faq_scope"]')` (a small `scopeValue()` helper); every
    `fireEvent.change(scope(), { target: { value: "property" } })` becomes
    `chooseOption(scope(), "property")`.
  - `formData.get("faq_secret")` / `get("faq_scope")` assertions stay as they are.
- `kb-form.dom.test.tsx`:
  - `screen.getByRole("combobox")` + `fireEvent.change` becomes
    `chooseOption(screen.getByRole("combobox", { name: /Applies to/ }), unitId)`.
  - `(form.elements.namedItem("applies_to") as HTMLSelectElement).value` becomes
    `as HTMLInputElement` (the hidden input); value expectations unchanged.
  - `(form.elements.namedItem("secret") as HTMLInputElement).checked`: `namedItem` now returns
    Radix's hidden checkbox input; keep it if it passes, else use
    `isTicked(within(form).getByRole("checkbox", { name: /Contains codes/ }))`.
  - Every `getByRole("textbox", { name: /Text/ })` and `textarea[name="body"]` query keeps working
    (TextArea passes `name` and the label still names it).
- `form-reload.dom.test.tsx`: only the `Theme` wrapper; `input(name)` still finds the native
  inputs (`TextField.Root` passes `name`), `getByLabelText("Name")` still matches.
- `inbox/inbox-live-refresh.dom.test.tsx`: only the `Theme` wrapper (render and rerender, and the
  error boundary case). `article` queries, `textarea[name="answer"]`, roles stay valid.
- `payouts/payouts-status.dom.test.tsx`: `getByLabelText(/Country of your bank account/) as HTMLSelectElement`
  and `select.options` become
  `optionValues(screen.getByRole("combobox", { name: /Country of your bank account/ }))`, still
  expected to contain `"DE"`. `getByRole("status").textContent` assertions unchanged.
- `inbox/inbox-live-refresh.unit.test.tsx`: wrap each `renderToStaticMarkup` element in `<Theme>`;
  `not.toContain("<article>")` becomes `not.toMatch(/<article[\s>]/)` (the article now has a
  class, so the old string would pass trivially).
- `units/[unitId]/page.unit.test.ts` and `properties/[propertyId]/page.unit.test.ts`:
  `renderToStaticMarkup(createElement(Theme, null, await Page(...)))` (`createElement` from
  `react`; these are `.ts` files). `value="..."` assertions stay valid (native inputs and hidden
  inputs keep `value`); `"Europe/Lisbon"` is in the HTML through the `FormSelect` trigger label
  and hidden input; `>Delete<` still matches the Radix button.
- `bookings/page.unit.test.ts`: `"<h1>Bookings</h1>"` to `toMatch(/<h1[^>]*>Bookings<\/h1>/)`;
  `'<th scope="col">Payout</th>'` to `toMatch(/<th[^>]*scope="col"[^>]*>Payout<\/th>/)`;
  `"<td>Sent Wed, 10 Feb 2027, €360.02</td>"` and `"<td>After check-out</td>"` to
  `toMatch(/<td[^>]*>Sent Wed, 10 Feb 2027, €360\.02<\/td>/)` and
  `toMatch(/<td[^>]*>After check-out<\/td>/)`. `not.toContain("<form")` stays (still true and
  still meaningful). `html.match(/Conflict/g)` stays at 1.
- Any failure about a text means the markup is wrong: fix the component, not the test.

### 14. New tests

- `form-select.dom.test.tsx` and the `payoutsStatusColor` cases (see Test Coverage).

### 15. Documentation

- Create `apps/web/app_docs/host-dashboard-ui.md` (no em-dash): `**Specifications:**` with this
  spec; per page the Radix structure; `FormSelect` (why: no empty Radix item, server HTML, hidden
  input submits; `Select.Root` unnamed; `required` still validates); the Radix `Checkbox` hidden
  input; the status colours (bookings `Badge` through `tripListBadgeColor`, payouts
  `payoutsStatusColor`, plan subscription `Callout`); destructive actions `color="red"` (cancel and
  refund, delete, remove, make a new link); why "Last synced:"/"Last error:" and the blocked dates
  stay one sentence each (text-matching tests, no new headers); the test harness (`Theme` wrapper,
  `src/testing/dom-setup.ts`, `src/testing/radix.ts` helpers) and the markup-only test updates.
- `docs/conditional-docs.md`, end of the `## apps/web` section: entry for
  `apps/web/app_docs/host-dashboard-ui.md` with conditions: "When restyling or changing the markup
  of any `/dashboard` page or form", "When adding a select to a dashboard form (`FormSelect`) or
  testing a Radix `Select` or `Checkbox` in jsdom (`src/testing/radix.ts`)", "When changing the
  booking, payouts or plan status colours".
- `apps/web/app_docs/ui-shell.md`: one line linking to `host-dashboard-ui.md` for the dashboard
  pages.
- `apps/web/AGENTS.md`: one rule line under the UI rule: "A select in a form goes through
  `FormSelect` (`src/app/dashboard/form-select.tsx`), never a bare Radix `Select` (an empty
  option value throws, and the server HTML would miss the value). Tests that render a Radix
  `Select` wrap it in `Theme`."

### 16. Run the validation commands

- Run every command in `Validation Commands`; fix failures at their cause.

## Test Coverage

- `apps/web/src/app/dashboard/form-select.dom.test.tsx` (Vitest jsdom, `*.dom.test.tsx`, rendered
  inside `Theme`, `afterEach(cleanup)`): a `FormSelect` inside a `form` with options
  `[{ value: "", label: "Whole property" }, { value: "u1", label: "Garden" }]`:
  - `defaultValue=""`: the trigger (role `combobox`, named by its label) shows "Whole property",
    and `new FormData(form).get(name)` is `""` (not the internal empty item value);
  - `chooseOption(trigger, "u1")` makes the trigger show "Garden" and FormData give `"u1"`;
  - controlled: `onValueChange` is called with the real value and the hidden input follows `value`;
  - `required` with no value: the form is invalid (`form.checkValidity()` is `false`), and valid
    after choosing an option;
  - server render (`renderToStaticMarkup` inside `Theme`): the HTML contains the chosen label and
    `<input type="hidden" name=... value="u1">`.
    Fails without this change (the component does not exist) and catches a select that submits the
    wrong value, drops the field before hydration or loses `required`, none of which any test covers.
- `apps/web/src/lib/connect.unit.test.ts` (Vitest unit): `payoutsStatusColor` gives gray for not
  linked, green for ready, amber for linked but not ready (`bookingsReady` false and null). Fails
  without the new function; catches the green/amber mapping the issue asks for.
- The existing page unit tests and DOM tests (inbox, KB, unit, property, bookings, booking, payouts,
  export link, reload) keep guarding every text, field name, submitted value, role, order and
  condition through the restyle; their markup-only updates are listed in step 13. The answer-form
  and KB tests now also prove the Radix `Checkbox` and `Select` still submit `faq_secret`,
  `faq_scope` and `applies_to` exactly as before.
- The visual result (cards, table, colours, 375 px) has no automated layer: the profile has no E2E
  ("E2E: none yet") and `web` is not started by ADW, so no E2E spec or `e2e/*.md` journey is added.
  For the review phase or a manual check, screenshot at 1280 px and 375 px wide: `/dashboard` (one
  and two tenants, free plan), `/dashboard/inbox` (empty, two cards, a closed card, FAQ open),
  `/dashboard/bookings`, `/dashboard/bookings/<id>` (open conflict, refund pending),
  `/dashboard/properties/new`, `/dashboard/properties/<id>` (KB warnings),
  `/dashboard/properties/<id>/units/new`, `/dashboard/properties/<id>/kb/new` (split drafts),
  `/dashboard/units/<id>` (feeds, degraded feed, blocked dates, seasonal prices, delete open),
  `/dashboard/kb/<id>`, `/dashboard/payouts` (not set up, needs information, ready),
  `/dashboard/payouts/return`, `/dashboard/plan` (free and pro), `/dashboard/plan/return?result=success`.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - Radix props (`color`, `columns`, `asChild`,
  `orientation`, `onCheckedChange`), `FormSelect` props and the test helpers type-check.
- `yarn turbo run lint --filter=./apps/web` - `@/` import rule, React and security lint.
- `yarn prettier --check .` - formatting of every changed file, spec and docs included.
- `yarn knip` - the new exports (`FormSelect`, `payoutsStatusColor`, the `src/testing` helpers and
  setup file) are used; no dead imports left by the `next/link` renames.
- `yarn turbo run test --filter=./apps/web` - every page, DOM and unit test passes, including the
  new ones.
- `yarn turbo run build --filter=./apps/web` - `next build` compiles the server/client split.
- `yarn check:em-dash` - no em-dash in any tracked file.

## Notes

- Dependency check: #244 (`67a349c`) and #245 (`ad1542c`) are merged on the base branch:
  `@radix-ui/themes` ^3.3.0 in `apps/web/package.json`, `PageHeader`, `DashboardNav`,
  `trip-badges.ts` and `ui-shell.md` are present. No new dependency.
- Never start a dev server (`yarn dev`, `yarn workspace web dev`). No `supabase/` change, so the
  database steps do not apply.
- `Progress` is not in the issue's component list, so the UsageCard keeps the native `progress`
  (same role `progressbar` and `aria-label`).
- Radix `Link` without `asChild` renders a plain `<a>`: used where the page has a plain anchor
  today (bookings), so navigation stays a full page load there; `next/link` links stay `next/link`
  through `Link asChild` / `Button asChild` (a `Button asChild` around a link keeps role `link`).
- `DataList` is used only on the booking page, where the current markup is already a `dl`. It is
  not used for "Last synced"/"Last error" or the blocked dates, because splitting those sentences
  would change text the tests match.
- If a Radix `Checkbox`'s hidden input does not carry `defaultChecked` into the server HTML, that
  only matters before hydration; the form reads the hidden input after hydration. Do not add a
  second hidden input for checkboxes (it would submit the field twice).
- The `fieldset`/`legend` of the inbox FAQ stays native for its grouping semantics; style only
  through Radix children.
- Commit scope: `chore(web): ...` for `apps/web`, a scopeless `chore: ...` for the spec and
  `docs/`. No `Co-Authored-By` line (repo rule).
