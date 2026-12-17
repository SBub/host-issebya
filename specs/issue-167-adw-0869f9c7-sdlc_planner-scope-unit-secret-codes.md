# Bug: Unit secrets at the edges: split drafts copy every code, inbox FAQ saves codes to the whole property, shared name helpers

## Metadata

issue_number: `167`
adw_id: `0869f9c7`
issue_json: `{"number":167,"title":"Unit secrets at the edges: split drafts copy every code, inbox FAQ saves codes to the whole property, shared name helpers"}`

## Bug Description

Follow-ups from the code review of PR #158 (issue #149). Codes leak where they enter the knowledge
base, at two edges, plus one duplication of helper code.

1. **Split drafts copy every code.** On a whole-property entry that names two or more units with
   codes, "Split into unit entries" opens one draft per named unit. Each draft is prefilled with
   the full original body (`apps/web/src/app/dashboard/kb-form.tsx:80`, `body: draft.body`),
   ticked and scoped to its unit. `mixedUnitCodesWarning` and `splitEntryUnits`
   (`apps/web/src/lib/kb-warnings.ts:96` and `:108`) return nothing for a unit entry, so no
   warning appears. If the host saves the drafts unedited, the Sea View entry holds Garden's 6047.
   The model gets it with every Sea View question, and the agent's output check cannot help: both
   entries hold both codes, so every value counts as the guest's own
   (`apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts`, `findOtherUnitSecrets`,
   `own.has(value)`). After saving the drafts, the original whole-property entry still holds every
   code and nothing prompts the host to delete it.
   - Expected: each draft holds only the lines or sentences that name its unit (plus lines that
     name no unit), never a line naming another unit; empty when nothing can be selected. A unit
     entry whose body names another unit shows a non-blocking warning. After a draft is saved, the
     original entry offers to be deleted.
2. **Inbox FAQ saves codes to the whole property, unticked.** The inbox answer form starts with
   **Applies to** on whole property (`apps/web/src/app/dashboard/inbox/answer-form.tsx:41`), has no
   "Contains codes or passwords" box, and `public.answer_unanswered_question`
   (`supabase/migrations/20261216061402_answer_question_client_id_scope.sql:127-140`) inserts the
   FAQ without `secret`. A Garden guest's key-box question escalates by design; the host answers
   "6047" with "Save to knowledge base" on, and from then on every unit's guests get 6047.
   - Expected: Applies to defaults to the conversation's unit (when it has one), the form has the
     same secret box, pre-ticked when the FAQ answer looks like codes, and the RPC stores `secret`.
3. **Duplicated unit-name helpers.** `normalize`, `isWordChar` and `nameWords` are copied in
   `unit-secrets.ts:78-90` (agent) and `kb-warnings.ts:35-58` (web) and can drift apart, so the web
   warnings and the agent's check disagree on what a unit name is.

## Problem Statement

- The split helper prefills every unit draft with every unit's codes, and nothing warns that a
  unit entry mentions another unit.
- The inbox answer path writes a host's code into a whole-property, unticked FAQ by default, and
  the RPC cannot store `secret` at all.
- The two copies of the unit-name helpers are not shared.

## Solution Statement

1. In `apps/web/src/lib/kb-warnings.ts` add a pure `unitDraftBody(body, unit, units)` that selects
   for one unit only the lines (or, inside a line naming several units, the sentences) that name
   that unit, plus lines that name no unit and do not sit under another unit's heading; returns
   `""` when no selected piece names the unit. `KbForm` uses it for each draft. Add
   `otherUnitsWarning` for unit entries, shown live in the form and on the property page. Add the
   delete-the-original notice in `KbForm` after a draft saves, with a Delete button when the edit
   page passes a delete action (owners only).
2. In the inbox answer form default **Applies to** to the conversation's unit, add a controlled
   "Contains codes or passwords" box (`faq_secret`) pre-ticked while the FAQ answer looks like codes
   (reusing `looksLikeCodes`) and the scope is the unit, carry it through `parseAnswerForm` and
   `answerQuestion`, and add a new migration that replaces `answer_unanswered_question` with an
   extra `faq_secret boolean default false` argument written to `kb_document.secret`, same grants,
   same client id idempotency.
3. Move `normalize`, `isWordChar` and `nameWords` into a new tiny library workspace
   `packages/unit-names` (modelled on `packages/pricing` and `packages/test-utils`), imported by
   both `kb-warnings.ts` and `unit-secrets.ts`, with its own unit test.

## Steps to Reproduce

Split drafts (unit layer, before the fix):

1. Property with units "Apartment 1A" and "Apartment 1B"; new entry, Applies to whole property,
   body `Apartment 1A: code 5813. Apartment 1B: code 6047.`
2. Click "Split into unit entries". Both drafts hold the full body: the 1A draft contains 6047 and
   the 1B draft contains 5813. No warning on either draft. The existing DOM test
   `kb-form.dom.test.tsx` "opens one prefilled, ticked form per named unit" asserts exactly this
   (`toBe(MIXED.body)`).

Inbox FAQ:

1. A guest of unit A asks for the key box code; the question lands in `/dashboard/inbox`.
2. The answer form shows Applies to = "Whole property", no secret box.
3. Answer "Key box code 6047", keep "Save to knowledge base" on, send. The new `kb_document` row
   has `property_unit_id = null` and `secret = false`. In SQL:
   `select public.answer_unanswered_question(q, 'Key box 6047', cid, true, null, null, unit_a, true)`
   fails today (no 8-argument function).

## Root Cause Analysis

- `KbForm.startSplit` builds every draft as `{ unit, title, body }` with the same `body` and the
  draft form sets `body: draft.body`. The split only decides _which units_ get a draft
  (`splitEntryUnits`), never _which text_ each one gets. The warnings were designed only for
  whole-property entries (`appliesTo !== ""` returns early), so a unit entry naming another unit is
  silent.
- `AnswerForm` initialises `scope` to `WHOLE_PROPERTY_SCOPE` and never offers a secret box;
  `AnswerValue.faq` has no `secret`; `answerQuestion` sends no secret; and the RPC's `insert into
public.kb_document` lists no `secret` column, so the column default `false` applies. A
  whole-property unticked FAQ reaches every unit's guests through `match_kb`.
- When #135 / #149 added the web warnings, the name helpers were copied rather than shared because
  the agent and web are separate workspaces with no common library.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - conventions
  (`@/` imports, DOM tests named `*.dom.test.tsx` with `afterEach(cleanup)` and a mocked
  `next/navigation`, writes through server actions, comments).
- `docs/design/multi-tenant.md` - D3 and D9 (inbox answers, FAQ), per-unit knowledge base.
- `docs/conditional-docs.md` - index; matching entries below.
- `apps/web/app_docs/host-content-edits.md` - KB form, secret box, split helper (issues #130, #143,
  #149). Update.
- `apps/web/app_docs/host-inbox.md` - inbox answer form and FAQ save. Update.
- `supabase/app_docs/unanswered-question-inbox.md` - `answer_unanswered_question`. Update.
- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md` - output check rule
  and `unit-secrets.ts`. Update the helper location.
- `apps/web/src/lib/kb-warnings.ts` - `looksLikeCodes`, `namedUnits`, `splitEntryUnits`,
  `mixedUnitCodesWarning`, copy constants; gains `unitDraftBody`, `otherUnitsWarning`,
  `DELETE_ORIGINAL_NOTICE`; imports the shared helpers.
- `apps/web/src/lib/kb-warnings.unit.test.ts` - unit tests to extend.
- `apps/web/src/app/dashboard/kb-form.tsx` - split drafts, live warnings, delete notice.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` - DOM tests to update and extend.
- `apps/web/src/app/dashboard/kb/[kbId]/page.tsx` - edit page; passes the delete action to
  `KbForm`.
- `apps/web/src/app/dashboard/kb/actions.ts` - `deleteKbAction` (owner only, redirects to the
  property page), `createKbDraftAction`. Read only.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx` and `page.unit.test.ts` -
  `existingEntryWarning` on the property page list.
- `apps/web/src/app/dashboard/inbox/answer-form.tsx` - scope default and secret box.
- `apps/web/src/lib/inbox-form.ts` and `apps/web/src/lib/inbox.unit.test.ts` (or the
  `inbox-form` unit test if present) - `parseAnswerForm`, `AnswerValue`.
- `apps/web/src/lib/inbox.ts` - `answerQuestion` RPC call.
- `apps/web/src/app/dashboard/inbox/actions.unit.test.ts` - action tests that assert the RPC
  arguments.
- `apps/web/next.config.ts` - needs `transpilePackages: ["unit-names"]` like the agent has for
  `pricing`.
- `apps/web/package.json`, `apps/guest-communication-agent/package.json` - add the workspace
  dependency.
- `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts` - drop the copies, import the
  shared helpers.
- `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts` - must stay green.
- `supabase/migrations/20261216061402_answer_question_client_id_scope.sql` - current function body
  to copy (never edit it).
- `supabase/migrations/20261217102704_kb_document_secret.sql` - `kb_document.secret` and its
  column grants (`grant insert (secret)` to authenticated, so a security-invoker insert may set it).
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants` (conversation A on unit A,
  conversation B without unit), `tests.authenticate_as`.
- `supabase/tests/answer_unanswered_question_client_id_scope.test.sql` - model for the new pgTAP
  test.
- `packages/pricing/*`, `packages/test-utils/*` - models for the new library workspace
  (`main: ./src/index.ts`, `typecheck`, `test: vitest run`, `vitest.config.ts`, the four-file docs).
- `knip.json` - add the new workspace like `packages/test-utils`.
- `.adw/project.md` - Workspaces table must list the new workspace (root `AGENTS.md`: keep in step).

### New Files

- `packages/unit-names/package.json`, `tsconfig.json`, `vitest.config.ts`, `README.md`,
  `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `src/index.ts`, `src/unit-names.unit.test.ts`.
- `supabase/migrations/<timestamp>_answer_question_faq_secret.sql` (created with
  `yarn supabase migration new answer_question_faq_secret`).
- `supabase/tests/answer_unanswered_question_faq_secret.test.sql` - pgTAP.
- `apps/web/src/app/dashboard/inbox/answer-form.dom.test.tsx` - DOM tests for the answer form.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Shared unit-name helpers (`packages/unit-names`)

- Create `packages/unit-names` modelled on `packages/test-utils`: `package.json` with
  `"name": "unit-names"`, `"private": true`, `"type": "module"`, `"main"` and `"types"`
  `./src/index.ts`, scripts `typecheck` (`tsc --noEmit`) and `test` (`vitest run`), dev
  dependencies `typescript` and `vitest` at the versions test-utils pins; `tsconfig.json` and
  `vitest.config.ts` copied from test-utils; `README.md` (what it is: the unit-name normalisation
  shared by the web warnings and the agent's output check), `AGENTS.md` (rule: pure functions only,
  no I/O, never log a body; both `apps/web/src/lib/kb-warnings.ts` and
  `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts` depend on it, so a change here
  changes both), `CLAUDE.md` containing only `@AGENTS.md`.
- `src/index.ts`: move, unchanged, `normalize(text)` (NFD, strip `\p{M}`, lower case),
  `isWordChar(char: string | undefined)` and `nameWords(name)`, exported, with the one-line comment
  "Lower case without diacritics, so "Codigo" with an accent and "codigo" compare equal." kept.
- `src/unit-names.unit.test.ts`: `normalize("Código")` is `"codigo"`, `isWordChar` true for `"a"`,
  `"7"`, `"ç"`, false for `" "`, `"-"`, `undefined`; `nameWords("Sea View 2-B")` is
  `["sea", "view", "2", "b"]`, `nameWords("  ")` is `[]`.
- Add the dependency: `yarn workspace web add unit-names@workspace:*` and
  `yarn workspace guest-communication-agent add unit-names@workspace:*` (updates `yarn.lock`).
- `apps/web/next.config.ts`: add `transpilePackages: ["unit-names"]`.
  `apps/guest-communication-agent/next.config.ts`: `transpilePackages: ["pricing", "unit-names"]`.
- `knip.json`: add `"packages/unit-names": { "entry": ["src/**/*.unit.test.ts"], "project":
["src/**/*.ts"] }`.
- `.adw/project.md` Workspaces table: add row
  `| unit-names | packages/unit-names | none (library) | - | - | - | no |` and a bullet: "`unit-names`
  holds the unit-name normalisation (`normalize`, `isWordChar`, `nameWords`) shared by the web KB
  warnings and the agent's other-unit secret check." Do not rename or reorder headings.
- `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts`: delete the three local copies
  and `import { isWordChar, nameWords, normalize } from "unit-names";`. No behaviour change.
- `apps/web/src/lib/kb-warnings.ts`: delete the three local copies and import them from
  `unit-names`; keep `hasWholeWord` local.

### 2. Draft body selection and unit-entry warning (`kb-warnings.ts`)

- Add `export function unitDraftBody<T extends { id: string; name: string }>(body: string, unit: T,
units: T[]): string`. Rule (state it in the header comment of the file):
  - Split `body` into lines on `\n` (keep `\r` out by splitting on `/\r?\n/`).
  - Track a "heading" unit: a line that names exactly one unit (`namedUnits(line, units)`) and does
    not `looksLikeCodes(line, units)` sets the heading to that unit; a blank line clears it; any
    other line that names one or more units also clears it.
  - For each line: names no unit: keep it only when there is no heading or the heading is `unit`;
    names only `unit`: keep; names only other units: drop; names `unit` and another unit: split it
    into sentences on `/(?<=[.!?;])\s+/u` and keep only the sentences whose `namedUnits` is exactly
    `[unit]` (sentences naming no unit inside such a line are dropped, since they may belong to the
    other unit).
  - Join the kept pieces (sentences of one line with a space, lines with `\n`), collapse runs of 3+
    newlines to 2, trim.
  - Return `""` when no kept line or sentence names `unit` (nothing can be selected for it).
  - Never logs anything.
- Add `export function otherUnitsWarning({ body, appliesTo, units }: EntryDraft<{ id: string;
name: string }>): string | null`: `null` when `appliesTo === ""` or the unit is not in `units`;
  otherwise `others = namedUnits(body, units).filter((u) => u.id !== appliesTo)`; `null` when empty,
  else `` `This entry is only for ${unit.name}, but it mentions ${others.map((u) => u.name).join(", ")}. Remove other units' codes.` ``
  (the issue's copy, verbatim apart from the joined names).
- Add `export const DELETE_ORIGINAL_NOTICE = "Delete the original whole-property entry so its codes
are not kept twice.";`.
- Update the header comment bullet list with the three additions.

### 3. `KbForm`: per-unit drafts, live unit-entry warning, delete the original

- `kb-form.tsx`, in `KbFields` `onClick` of "Split into unit entries": build drafts as
  `splitUnits.map((unit) => ({ unit, title, body: unitDraftBody(body, unit, units) }))`.
- `KbFields`: `const warning = splitUnits.length > 0 ? null : (mixedUnitCodesWarning({ body,
appliesTo, units }) ?? otherUnitsWarning({ body, appliesTo, units }));` (still a non-blocking
  `<p role="status">`).
- `KbForm`: add prop `deleteAction?: () => Promise<void>` (the original entry's delete; only the edit
  page passes it). Add `const [draftSaved, setDraftSaved] = useState(false);` and wrap the split
  action passed to each draft (no `useEffect`):
  `async function saveDraft(prev, formData) { const next = await splitAction(prev, formData); if
(next.status === "saved") setDraftSaved(true); return next; }`.
- Between the main `</form>` and the split `<section>`, when `draftSaved && initialUpdatedAt !==
undefined && initial.applies_to === ""` (the original is a saved whole-property entry) render
  `<p role="status">{DELETE_ORIGINAL_NOTICE}</p>` and, when `deleteAction` is given,
  `<form action={deleteAction}><button type="submit">Delete original entry</button></form>`. On the
  new-entry page the original is not saved yet, so nothing is shown there.
- `apps/web/src/app/dashboard/kb/[kbId]/page.tsx`: pass
  `deleteAction={canDelete(role) ? deleteKbAction.bind(null, entry.id) : undefined}` to `KbForm`.
  Staff still see the notice, without the button (RLS refuses their delete anyway).
- Update the `KbFields` comment to say drafts hold only their unit's text.

### 4. Property page warning for unit entries

- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx` `existingEntryWarning`: when
  `entry.property_unit_id` is set, return `otherUnitsWarning({ body: entry.body, appliesTo:
entry.property_unit_id, units })` (ticked or not, since ticked unit entries are the ones that leak
  into the output check's "own" set); otherwise keep today's logic (null when secret, else
  `mixedUnitCodesWarning`).
- `page.unit.test.ts`: add a case where a unit entry of unit 1A names unit 1B and the HTML contains
  the other-unit warning text.

### 5. Inbox: form, parsing and RPC call

- `apps/web/src/lib/inbox-form.ts`: add `"faq_secret"` to `ANSWER_FIELDS`; `AnswerValue.faq` gains
  `secret: boolean`; `parseAnswerForm` sets `secret: values.faq_secret === "on"`.
- `apps/web/src/lib/inbox.ts` `answerQuestion`: add `faq_secret: value.faq?.secret ?? false` to the
  RPC arguments.
- `apps/web/src/app/dashboard/inbox/answer-form.tsx`:
  - `const [scope, setScope] = useState(() => unit?.id ?? WHOLE_PROPERTY_SCOPE);`
  - `const [secretChoice, setSecretChoice] = useState<boolean | null>(null);`
    `const secret = secretChoice ?? (scope !== WHOLE_PROPERTY_SCOPE && looksLikeCodes(faqBody, unit
? [unit] : []));` (same rule as `KbForm`: a shared front door code is never pre-ticked on a
    whole-property FAQ; the host's click wins).
  - Inside the FAQ fieldset, after Applies to: a checkbox `name="faq_secret"`, `checked={secret}`,
    `onChange={(e) => setSecretChoice(e.target.checked)}`, with the same label text as `KbForm`
    ("Contains codes or passwords (only this unit's guests get them; a whole-property entry with this
    ticked is never sent)"). When `scope === WHOLE_PROPERTY_SCOPE && secret`, show
    `<p role="status">{TICKED_SHARED_NOTICE}</p>`.
  - Update the component comment.
- Update the existing unit tests that assert the RPC arguments or the parsed value
  (`apps/web/src/lib/inbox.unit.test.ts`, `apps/web/src/app/dashboard/inbox/actions.unit.test.ts`)
  for the new `faq_secret` / `secret` field, and add a parse case: `faq_secret=on` gives
  `secret: true`, absent gives `false`.

### 6. Migration: `answer_unanswered_question` stores `secret`

- `yarn supabase migration new answer_question_faq_secret`, then write in the new file:
  - Header comment: issue #167, why (an inbox FAQ answered with a unit's code was saved unticked),
    what changes (new last argument `faq_secret boolean default false`, written to
    `kb_document.secret`; body otherwise copied from `20261216061402`; grants re-applied to the new
    signature).
  - `drop function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid);`
    (a second overload would make PostgREST calls ambiguous).
  - `create function public.answer_unanswered_question(question_id uuid, answer text,
client_message_id uuid, save_to_kb boolean, faq_title text default null, faq_body text default
null, faq_unit_id uuid default null, faq_secret boolean default false) returns jsonb language
plpgsql security invoker set search_path = ''` with the body copied verbatim from
    `20261216061402`, except the `kb_document` insert lists `secret` and inserts
    `coalesce(answer_unanswered_question.faq_secret, false)`. All three client id lookups, the
    `for update` lock, the 23505 refusal and both `on conflict ... do nothing` clauses stay as they
    are.
  - `comment on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text,
uuid, boolean)`: the previous comment plus "and marks it secret when asked (issue #167)".
  - `revoke all on function ...(uuid, text, uuid, boolean, text, text, uuid, boolean) from public,
anon;` and `grant execute on function ...(same) to authenticated;`.
- Never edit an applied migration.

### 7. pgTAP: `supabase/tests/answer_unanswered_question_faq_secret.test.sql`

- Model on `answer_unanswered_question_client_id_scope.test.sql`: `begin; select plan(N); select
tests.seed_two_tenants();`, insert two guest messages and two open questions on conversation A
  (unit A), authenticate as the tenant A owner (`...00a1`).
- Assert:
  1. Q1 answered with `save_to_kb = true`, `faq_unit_id = unit A`, `faq_secret = true` (named
     arguments) returns `answered`; its `kb_document` has `secret = true` and
     `property_unit_id = unit A`.
  2. Repeating the same call (same client id) returns the same `kb_document_id` and there is still
     exactly one `kb_document` with `source_unanswered_question_id = Q1` (idempotency kept).
  3. Q2 answered without `faq_secret` (the old seven arguments) stores `secret = false`.
  4. `to_regprocedure('public.answer_unanswered_question(uuid,text,uuid,boolean,text,text,uuid)')`
     is null (no ambiguous overload left).
  5. `has_function_privilege('authenticated', 'public.answer_unanswered_question(uuid,text,uuid,boolean,text,text,uuid,boolean)', 'execute')`
     is true and the same for `anon` is false.
- `select * from finish(); rollback;`

### 8. DOM and unit tests (web)

- `apps/web/src/lib/kb-warnings.unit.test.ts`, new `describe("unitDraftBody")` with units
  "Apartment 1A" / "Apartment 1B":
  - one line, two sentences `Apartment 1A: code 5813. Apartment 1B: code 6047.` gives
    `Apartment 1A: code 5813.` for 1A and `Apartment 1B: code 6047.` for 1B; neither contains the
    other's code.
  - lines `Wifi password: sunflower` / `Apartment 1A key box 5813` / `Apartment 1B key box 6047`
    gives the wifi line plus the 1A line for 1A (shared lines kept).
  - heading layout `Apartment 1A` / `Key box 5813` / blank / `Apartment 1B` / `Key box 6047` gives
    `Apartment 1A\nKey box 5813` for 1A and never `6047`.
  - `Apartment 1A and Apartment 1B share code 6047` (one sentence naming both) gives `""`.
- `describe("otherUnitsWarning")`: unit 1A entry naming 1B returns
  `This entry is only for Apartment 1A, but it mentions Apartment 1B. Remove other units' codes.`;
  null for a whole-property entry, for a 1A entry naming only 1A, and for a body naming no unit.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx`:
  - change "opens one prefilled, ticked form per named unit" to expect each draft body to be that
    unit's sentence only (`Apartment 1A: code 5813.` / `Apartment 1B: code 6047.`), and that no
    draft body contains the other unit's code.
  - add: a unit entry (applies to 1A) whose body names Apartment 1B shows the other-unit warning,
    and the submit button stays enabled.
  - add: rendered as an edit (`initialUpdatedAt` set, `applies_to: ""`) with `splitAction` and a
    `deleteAction` mock, after one draft submits with a `saved` result the
    `DELETE_ORIGINAL_NOTICE` status and a "Delete original entry" button appear; before the save
    they do not; without `deleteAction` the notice shows but no button; on a new entry (no
    `initialUpdatedAt`) no notice.
- New `apps/web/src/app/dashboard/inbox/answer-form.dom.test.tsx` (mock `next/navigation`,
  `afterEach(cleanup)`, a `vi.fn` action):
  - with `unit = { id, name: "Garden" }`, Applies to is the unit id; with `unit = null` it is
    `property`.
  - typing `Key box code 6047` in the answer ticks "Contains codes or passwords" and a submit sends
    `faq_secret=on` and `faq_scope=<unit id>`.
  - plain text (`Yes, there is a pool.`) leaves it unticked; the host's untick stays while they type
    more codes.
  - switching Applies to whole property with a code answer leaves it unticked, and ticking it then
    shows `TICKED_SHARED_NOTICE`.

### 9. Documentation

- `apps/web/app_docs/host-content-edits.md`: split drafts hold only their unit's lines/sentences
  (rule summary), the other-unit warning, the delete-the-original notice; mention `unit-names`.
- `apps/web/app_docs/host-inbox.md`: FAQ scope defaults to the conversation's unit, `faq_secret`
  box and its pre-tick rule.
- `supabase/app_docs/unanswered-question-inbox.md`: new `faq_secret` argument and migration name.
- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`: the name helpers now
  live in `packages/unit-names`.
- `docs/conditional-docs.md`: add a `packages/unit-names/README.md` entry (in the packages section,
  or a new section for it, appended at its end) with conditions "When changing how unit names are
  normalised or split into words" and "When changing `kb-warnings.ts` or `unit-secrets.ts` name
  matching". Specs filename lists in the app docs get this spec appended where they keep one.
- No em-dash (U+2014) anywhere; check with `grep -rnP "\x{2014}" specs packages/unit-names apps/web/src apps/web/app_docs supabase/migrations supabase/tests supabase/app_docs`.

### 10. Browser coverage

- The profile has no E2E suite (`E2E: none yet`) and the review phase reviews `apps/web` from the
  diff, plan and test output, so no spec and no screenshots. The DOM tests in step 8 render the
  exact UI states (draft bodies, warning, delete notice, answer form scope and box) and replace
  browser evidence. Nothing changes in `guest-communication-agent` behaviour (import move only).

### 11. Validation

- Run every command in `Validation Commands`.

## Test Coverage

- `apps/web/src/lib/kb-warnings.unit.test.ts` (`*.unit.test.ts`): `unitDraftBody` never puts
  another unit's code into a draft and `otherUnitsWarning` fires for a unit entry naming another
  unit; both functions do not exist today, and the draft case is the leak.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` (`*.dom.test.tsx`): the existing test currently
  asserts the full body in every draft and is changed to assert per-unit bodies, so it fails on the
  unfixed form; new cases cover the unit-entry warning and the delete-the-original notice.
- `apps/web/src/app/dashboard/inbox/answer-form.dom.test.tsx` (`*.dom.test.tsx`): Applies to
  defaults to the unit and a code answer submits `faq_secret=on`; fails today (scope `property`, no
  box).
- `supabase/tests/answer_unanswered_question_faq_secret.test.sql` (pgTAP): the RPC stores
  `secret = true` with `faq_secret`, keeps idempotency and grants, and leaves no old overload; fails
  today (no 8-argument function).
- `packages/unit-names/src/unit-names.unit.test.ts` (`*.unit.test.ts`): pins the shared helpers;
  the agent's existing `unit-secrets.unit.test.ts` and web's `kb-warnings.unit.test.ts` prove both
  consumers still behave the same after the move.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

Before the fix, `yarn turbo run test --filter=./apps/web` with the updated
`kb-form.dom.test.tsx`, `kb-warnings.unit.test.ts` and the new `answer-form.dom.test.tsx` fails
(full body in every draft, no `unitDraftBody`, scope `property`), and `yarn supabase test db` fails
on the new pgTAP file; after the fix all pass.

- `yarn install --immutable` - the lockfile already holds the new workspace dependency.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent --filter=./packages/unit-names` - types of the moved helpers, new props and the `faq_secret` field.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent --filter=./packages/unit-names` - `@/` imports, lint rules.
- `yarn prettier --check .` - formatting.
- `yarn knip` - the new workspace is wired and no helper copy or export is left unused.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent --filter=./packages/unit-names` - unit and DOM tests above, the agent's `unit-secrets.unit.test.ts` unchanged and green.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent --filter=./packages/unit-names` - both Next apps build with `transpilePackages: ["unit-names"]`.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including the new `answer_unanswered_question_faq_secret.test.sql` and the existing `answer_unanswered_question*.test.sql` (old seven-argument calls still work through the default).
- `grep -rnP "\x{2014}" specs packages/unit-names apps/web apps/guest-communication-agent/src supabase .adw docs` - must print nothing (no em-dashes).

## Notes

- New workspace `packages/unit-names` (no external library): added to both apps with
  `yarn workspace <name> add unit-names@workspace:*`. The issue allowed either a shared module or a
  test running both copies; a cross-app test would have to import one app's `src/` from the other,
  so the shared library (same pattern as `pricing`) is the cleaner, permanent fix.
- `findOtherUnitSecrets` is unchanged: once each unit entry holds only its own codes, the output
  check works as designed. This plan fixes the inputs, not the check.
- The draft selection is deliberately conservative: a sentence naming no unit inside a line that
  names several units, and a no-unit line under another unit's heading, are dropped from the draft.
  A host can always type more into a draft; a missing line costs an escalation, an extra line a
  leaked code.
- The delete-the-original notice is only shown on the edit page, where the original exists; on the
  new-entry page the original is not saved, so there is nothing to delete.
- `apps/web` stays anon-key only; the delete goes through the existing `deleteKbAction` (owner only
  under RLS). Never log a KB body, an answer or a draft body in any new code.
- No paid eval runs; the agent's behaviour does not change (the eval baseline is regenerated in
  #145).
