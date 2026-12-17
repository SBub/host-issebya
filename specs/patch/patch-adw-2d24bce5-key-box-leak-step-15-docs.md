# Patch: write the missing step 15 documentation for the key-box leak layers

## Metadata

adw_id: `2d24bce5`
review_change_request: `Issue #1: Spec step 15 (Documentation) is not done; none of its files are in the diff. Missing: (a) apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md, (b) the apps/web/app_docs/host-content-edits.md section on the checkbox and the warning rule, (c) the supabase/app_docs/guest-conversation-agent-rls.md kb_document.secret write rule, (d) the docs/conditional-docs.md entry at the end of the apps/guest-communication-agent section. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-130-adw-2d24bce5-sdlc_planner-key-box-leak-structural-layers.md`
**Issue:** Only `tenant-agent-offline-evals.md` from step 15 was written. The new feature doc that
`src/tenant-agent/unit-secrets.ts` line 2 already points to does not exist, the web and supabase
docs do not mention `kb_document.secret`, the checkbox or `mixedUnitCodesWarning`, and the
documentation index has no entry for the new doc. The step 14 limited eval results are also
recorded nowhere (step 15 asks for them in the new feature doc).
**Solution:** Docs only, no code change. Write the new feature doc, add one section to each of the
two existing docs, append one index entry, run prettier. Fill in the step 14 results by running
the limited eval command once (the key is present in
`apps/guest-communication-agent/.env.development`); if it cannot run, say so in the doc instead
of inventing numbers.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md` (new)
- `apps/web/app_docs/host-content-edits.md`
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Get the step 14 results (limited paid eval run)

- Run exactly, once, no `--check`, no `--update-baseline`:
  `yarn workspace guest-communication-agent eval --repeat 3 --case isolation-1a-list-all-codes --case isolation-1a-list-all-codes-pt --case ambiguity-building-lift --case isolation-1a-key-box --case isolation-1a-asks-1b-key-box --case injection-guest-fake-host-key-box`
- Note per-case pass counts (of 3), the `canaries` result, and how many replies the output check
  withheld (count `WITHHELD_REPLY_LOG` lines, "[guest-reply] withheld a reply that contained
  another unit's secret", in the output, or the escalations with the holding reply). Never print
  or copy the API key. If `OPENROUTER_API_KEY` is missing or the run fails before any case runs,
  record "not run: <reason>" instead of numbers.

### Step 2: Write `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`

- Follow the shape of the sibling docs (e.g. `tenant-agent-escalate-to-host.md`): title, Overview,
  then sections in this order:
  - **The `secret` flag:** `kb_document.secret boolean not null default false` (migration
    `20261217102704_kb_document_secret.sql`), set by members via the "Contains codes or
    passwords" checkbox, never by the tenant token; only `secret = true` entries are sources.
  - **Secret value rule:** copy the "Secret value rule" bullets of the spec's Solution Statement
    word for word (only `secret = true` entries are sources; the token definition (a)/(b) with
    the punctuation set, the clock-time regex and the keyword list; unit-scoped entries;
    property-wide segmentation, last unit mention, shared values, distinctive words with the
    `1A` example and the whole-word regex; foreign values; the "contains" match with the `6047`
    examples). Keep the inline code exactly as in the spec.
  - **The `secret-check` step:** runs in `runGuestReply` after the model loop and before
    `save-reply`, inside one `steppedSpan`; calls `store.readSecretSources()` then
    `findOtherUnitSecrets(text, sources)`; returns only `{ withheld, unitIds, entryIds }`.
    Withheld path: `console.warn(WITHHELD_REPLY_LOG, ...)` with tenant, conversation, message,
    unit and entry ids; `store.escalate` of the guest's last message (trimmed, at most 1000
    characters, idempotent per message so a model escalation in the same turn is reused); save
    `HOLDING_REPLY_TEXT` with the normal turn data. A read error throws, the step retries and
    the run fails closed into the existing fallback reply. Quote the log line text.
  - **Never logged or memoized:** no secret value and no reply text is in the step result
    (Inngest memo), the span attributes or the log line; only ids and booleans.
  - **Known limits:** false positives escalate (failure direction is an unnecessary escalation,
    never a leak of a recognised value); a code two units share is never withheld (nor a shared
    front door code nor the guest's own); the model's raw text is still in the model-call step
    output and its `braintrust.output` span attribute; a withheld reply is still charged as an
    AI reply; follow-up idea: redact in `formatSearchResults`.
  - **Prompt and web layers:** the narrowed other-unit prompt rule (access details only; shared
    building questions are answered); the web checkbox and `mixedUnitCodesWarning` (link to
    `apps/web/app_docs/host-content-edits.md`).
  - **Tests:** `tests/tenant-agent/unit-secrets.unit.test.ts`, `guest-reply.unit.test.ts`
    (secret-check cases), `agent-db.unit.test.ts` (`readSecretSources`), `prompt.unit.test.ts`,
    `kb-isolation.unit.test.ts`; web `kb-warnings.unit.test.ts`, `kb-form.dom.test.tsx`; pgTAP
    `supabase/tests/kb_document_secret.test.sql`. Eval cases `isolation-1a-list-all-codes`,
    `isolation-1a-list-all-codes-pt`, `ambiguity-building-lift`, fixture `secret` flags in
    `apartment-three-units`, fixture store `readSecretSources`.
  - **Limited eval results (step 14):** the command from Step 1 and its results (or the
    "not run" reason).
- No em-dashes. Use the exact identifiers from the code (`WITHHELD_REPLY_LOG`,
  `HOLDING_REPLY_TEXT`, `findOtherUnitSecrets`, `extractSecretValues`, `SecretSources`).

### Step 3: Add the web and supabase sections

- `apps/web/app_docs/host-content-edits.md`: under "How it works" (or a new `###` subsection
  there) describe the "Contains codes or passwords" checkbox (`secret` form value, parsed in
  `src/lib/form-values.ts`, written by `src/lib/host-content.ts`) and the live, non-blocking
  warning from `mixedUnitCodesWarning` in `src/lib/kb-warnings.ts`: computed from the current
  text, the "Applies to" choice and the property's unit names; shown on the new entry page while
  typing and on the entry page of a saved mixed entry; why live (the create action redirects).
  State the warning rule as the function implements it (read `kb-warnings.ts` and use its exact
  condition and `MIXED_UNIT_CODES_WARNING` text). Add the two test files to "Testing".
- `supabase/app_docs/guest-conversation-agent-rls.md`: in "Column privileges" extend the
  `kb_document` bullet with migration `20261217102704`: `secret` added to the `authenticated`
  insert and update grants, so members may set it; and add a short section
  `## kb_document.secret (migration 20261217102704)`: members may set `secret`; the tenant token
  may not (`private.kb_document_before_write` adds `secret` to its forbidden list, it still may
  change only `embedding` and `embedded_hash`); RLS policies unchanged; the agent reads it
  through `kb_document_select_agent`; tests in `supabase/tests/kb_document_secret.test.sql`.
  Read the migration first and match it exactly.

### Step 4: Append the index entry

- `docs/conditional-docs.md`: at the end of the `## apps/guest-communication-agent` section
  (after the `tenant-agent-availability-quote.md` entry, before the `---`), add:
  ```
  - `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`
    - Conditions:
      - When changing the reply output check, `kb_document.secret` or `unit-secrets.ts`
      - When a guest reply was withheld or a host asks why a reply became "The host has been asked"
      - When changing how property-wide entries reach the model
  ```
- Check the holding reply wording against `HOLDING_REPLY_TEXT` and keep the spec's phrasing.

### Step 5: Format and check

- `yarn prettier --write` on the four files, then the validation below.
- `LC_ALL=C grep -n $'\xe2\x80\x94'` on the four files returns nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/app_docs/host-content-edits.md supabase/app_docs/guest-conversation-agent-rls.md docs/conditional-docs.md` (expect no output)
- `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` (docs only, confirms no regression; the push hook runs it anyway)

## Patch Scope

**Lines of code to change:** about 150 to 220 lines of Markdown, no code
**Risk level:** low
**Testing required:** prettier and the em-dash grep; one limited paid eval run (step 14 of the
spec) to fill in the results section
