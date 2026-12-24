# Chore: update the availability-guard summary in tenant-agent-guest-reply.md for issue #177

## Metadata

issue_number: `182`
adw_id: `348dc1e8`
issue_json: `{"number":182,"title":"tech debt: apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md lines 46-52 still describe the g","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/181 (run 4b2ac7a7). Edit the availability-guard bullet of tenant-agent-guest-reply.md: issues #141, #168 and #177; dates from the reply, get_quote or the newest of the last 10 guest messages that names a stay; a stay claim is held when nothing was checked or when it names a date outside every checked window; amenity-only answers are sent untouched. Keep the pointer to tenant-agent-availability-quote.md. Then run yarn prettier --check . and yarn check:em-dash. Original issue: #177"}`

## Chore Description

The `availability-guard` bullet in the step list of
`apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` (lines 46 to 57) still
describes the guard as it was after issues #141 and #168:

- it cites "(issues #141 and #168)";
- it says the dates come from "the reply, the guest's message or `get_quote`";
- it says a claim is escalated when it "names no stay to check".

Since issue #177 (already merged on `develop`, see the "Availability guard" section of
`tenant-agent-availability-quote.md`), the known stays come from the reply, `get_quote` or the
newest of the last 10 guest messages that names a stay; a stay claim is held (escalated, with
`HOLDING_REPLY_TEXT`) when nothing was checked in this run (unless the reply only asks for dates)
or when it names a date outside every checked window; and a clause about an amenity (parking,
check-in, pool...) is not a stay claim, so an amenity-only answer is sent untouched.

The chore rewrites only that bullet so the summary matches the canonical doc, keeping the pointer
`Details: tenant-agent-availability-quote.md`. No code changes.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - the file to edit; the
  `availability-guard` bullet at lines 46 to 57 of the step list.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the canonical,
  already updated description of the guard ("Availability guard" section, decision order (1) to
  (7), `AMENITY_PATTERN`, `GUEST_HISTORY`); the source of truth for the new wording. Read only, do
  not edit.
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - read only, to confirm
  the wording (the decision order, `GUEST_HISTORY = 10`, the amenity rule) if anything is unclear.
- `docs/conditional-docs.md` - documentation index; the entry for `tenant-agent-guest-reply.md`
  already exists and its conditions still apply, so no change is needed.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules (read before editing).
- `AGENTS.md`, `.adw/project.md` - repo conventions (no em-dash, Yarn only, commit scope).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the canonical wording

- Read the "Availability guard" section of
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (decision order
  (1) to (7)) and, if needed, `src/tenant-agent/availability-guard.ts`, so the summary matches it.

### 2. Rewrite the `availability-guard` bullet

- In `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`, edit only the bullet
  that starts `` - `availability-guard`, `availability-guard-<i>`, `model-call-guard` ``:
  - change "(issues #141 and #168)" to "(issues #141, #168 and #177)";
  - replace "(dates from the reply, the guest's message or `get_quote`)" with
    "(dates from the reply, `get_quote` or the newest of the last 10 guest messages that names a
    stay)";
  - replace "when the check cannot confirm, or a claim names no stay to check, the question is
    escalated and `HOLDING_REPLY_TEXT` is saved" with wording that says the question is escalated
    and `HOLDING_REPLY_TEXT` is saved when the check cannot confirm, when a stay claim has nothing
    checked in this run (unless the reply only asks for dates), or when it names a date outside
    every checked window;
  - add one sentence that a clause about an amenity (parking, check-in, pool and the like) is not
    a stay claim, so an amenity-only answer is sent untouched;
  - keep the rest of the bullet unchanged (the regenerated reply guarded inline, the host-only
    top match case, the secret check and `save-reply` using the reply actually sent) and keep the
    closing `Details: tenant-agent-availability-quote.md.` pointer.
- Suggested result (wrap to the file's existing ~100-column width, 4-space continuation indent):

  ```
    - `availability-guard`, `availability-guard-<i>`, `model-call-guard` (issues #141, #168 and
      #177): after the tool loop and before `secret-check`, `decideAvailabilityGuard` decides
      whether the final reply may be sent. A quote or a stay claim (dates from the reply,
      `get_quote` or the newest of the last 10 guest messages that names a stay) whose stay
      `check_availability` did not check in this run is re-checked server-side
      (`availability-guard-<i>`) and the reply is regenerated once with `toolChoice` `none`
      (`model-call-guard`). The question is escalated and `HOLDING_REPLY_TEXT` is saved when the
      check cannot confirm, when a stay claim has nothing checked in this run (unless the reply
      only asks for dates), or when it names a date outside every checked window. A clause about an
      amenity (parking, check-in, pool and the like) is not a stay claim, so an amenity-only
      answer is sent untouched. The regenerated reply is guarded again inline (no new step) and
      held with `HOLDING_REPLY_TEXT` when it would need another check or escalation. When a
      host-only entry is the top match, no guard check (`availability-guard-<i>`) and no
      `model-call-guard` run, and the secret check withholds and escalates. The secret check and
      `save-reply` use the reply actually sent. Details: `tenant-agent-availability-quote.md`.
  ```

- Never write the em-dash character (U+2014).

### 3. Format and checks

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
  if `yarn prettier --check .` reports the file, then run the Validation Commands.

## Test Coverage

No test needed: the change is documentation only (one Markdown bullet in an `app_docs` file); no
code, schema or behaviour changes, and no test layer of this project checks doc prose. The
formatter and the em-dash check below cover the file.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn prettier --check .` - the edited Markdown is formatted.
- `yarn check:em-dash` - no em-dash in any tracked file (also run by lefthook and CI).
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - no regression in the workspace (doc-only change, expected unchanged).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - no regression in the workspace.
- `yarn knip` - dead-code check stays green (no code touched).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unit tests stay green (no code touched).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - build stays green.

## Notes

- Issue #177's code and its canonical doc are already on `develop`
  (`tenant-agent-availability-quote.md` "Availability guard"); this chore only brings the summary
  in `tenant-agent-guest-reply.md` in line with it.
- No `supabase/` change, so the database tests do not run. No UI change, so no E2E or screenshots.
- `docs/conditional-docs.md` needs no change: the entry for `tenant-agent-guest-reply.md` exists
  and its conditions are unchanged.
- Commit as `docs(guest-communication-agent): ...` or with the workspace scope per
  `.adw/project.md` (e.g. `chore(guest-communication-agent): update availability guard summary for issue 177`).
