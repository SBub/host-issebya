# Chore: Keep every Inngest concurrency limit within the free plan maximum of 5

## Metadata

issue_number: `291`
adw_id: `35c0c59b`
issue_json:

````json
{
  "number": 291,
  "title": "Inngest sync fails in production: ical-feed-sync concurrency is above the free plan limit of 5",
  "body": "## Why (production is blocked)\n\nThe first production deploy cannot sync with Inngest Cloud. `PUT https://host-issebya-agent.vercel.app/api/inngest` answers:\n\n```\n{\"message\":\"The function 'ical-feed-sync' has higher concurrency limits (10) than your plan limit of 5\",\"modified\":false}\n```\n\nInngest rejects the whole app, so no function runs in production (guest replies, outbox emails, reminders, sweepers, iCal sync, online evals). Our Inngest account is on the free Hobby plan, where every concurrency limit must be at most 5.\n\n`src/ical/ical-feed-sync.ts` sets `concurrency: [{ limit: 50 }, { limit: 10, key: \"event.data.source\" }]`. Every other function already uses 1 or 5.\n\n## Scope\n\n- In `ical-feed-sync`, lower both limits so neither is above 5 (for example `[{ limit: 5 }, { limit: 3, key: \"event.data.source\" }]`; keep the per-source limit below the overall one so it still means something). Keep the `singleton` per feed and update the LANDMINE comment and any doc that states 50 or 10.\n- Add one exported constant for the plan ceiling (for example `INNGEST_PLAN_MAX_CONCURRENCY = 5` next to the client in `src/lib/inngest.ts`) and a unit test that walks every function registered in `src/app/api/inngest/route.ts` and fails if any concurrency limit (object or array form) is above that ceiling. This keeps a future function from silently breaking production sync again.\n- Update tests that assert the old iCal limits.\n\n## Out of scope\n\nNo change to other functions' limits, no database changes.\n\n## Acceptance\n\n- The new test passes, and fails if a limit of 6 is added to any function.\n- Typecheck, lint, knip and all tests pass.\n- After merge and release, `PUT /api/inngest` on production returns `\"modified\":true` (checked by Claude after the release).\n"
}
````

## Chore Description

Inngest Cloud rejects the sync of the whole `host-issebya-agent` app because `ical-feed-sync` asks
for concurrency limits of 50 and 10, while the account's free Hobby plan allows at most 5 per limit.
One function over the ceiling stops every function in production.

- Lower the two limits of `ical-feed-sync` to 5 overall and 3 per `event.data.source`.
- Export the plan ceiling as `INNGEST_PLAN_MAX_CONCURRENCY` from `src/lib/inngest.ts`.
- Add a unit test that checks every registered function against that ceiling.
- Correct the comment and the docs that state 50 or 10.

No other function's limit changes, and there is no database change. The workspace is
`apps/guest-communication-agent`.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/AGENTS.md`: the workspace rules, mainly the comment rule (landmines
  only, no history).
- `apps/guest-communication-agent/src/ical/ical-feed-sync.ts`: `icalFeedSyncFunction` holds the
  limits and the comments above them (around line 238).
- `apps/guest-communication-agent/src/lib/inngest.ts`: the Inngest client; the ceiling constant goes
  here.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: the registered functions. Read only.
- `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts`: already mocks `serve` and
  reads the registered functions, so the new test belongs here.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: step 2 of "How sync works" states
  50 and 10; the Testing section describes what is tested.
- `apps/guest-communication-agent/ENGINEERING.md`: section 1 describes the route, the app id and the
  test that pins them. `docs/conditional-docs.md` already sends anyone adding an Inngest function
  here.
- `docs/design/multi-tenant.md`: the iCal "Job" list (around line 682) says "overall (for example 50)".
- `docs/conditional-docs.md`: read only. Its entries for the two docs above already cover this change,
  so no new entry is needed.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the plan ceiling constant

- In `apps/guest-communication-agent/src/lib/inngest.ts`, after the client, add:

  ```ts
  // LANDMINE: the Inngest plan's maximum for any concurrency limit. One function above it makes
  // Inngest Cloud reject the sync of the whole app, so no function runs.
  export const INNGEST_PLAN_MAX_CONCURRENCY = 5;
  ```

### 2. Add the guard test and see it fail

- In `apps/guest-communication-agent/tests/app/inngest-route.unit.test.ts`:
  - Add `import type { InngestFunction } from "inngest";` and
    `import { INNGEST_PLAN_MAX_CONCURRENCY } from "@/lib/inngest";`.
  - Change the `functions` type in the `serve` mock from `{ id(): string }[]` to
    `InngestFunction.Any[]`. The two existing tests stay as they are.
  - Add this helper and test. `concurrency` can be absent, a number, one object or an array of
    objects, and the helper covers all four:

    ```ts
    function concurrencyLimits(fn: InngestFunction.Any): number[] {
      const { concurrency } = fn.opts;
      if (concurrency === undefined) {
        return [];
      }
      return [concurrency]
        .flat()
        .map((option) => (typeof option === "number" ? option : option.limit));
    }

    // Inngest Cloud rejects the whole app when one limit is above the plan's maximum.
    it("keeps every concurrency limit within the Inngest plan", () => {
      const functions = serve.mock.calls[0]?.[0].functions ?? [];
      const limits = functions.flatMap((fn) =>
        concurrencyLimits(fn).map((limit) => ({ id: fn.id(), limit })),
      );

      // Proves the walk reads both the array and the object form.
      expect(limits).toContainEqual({ id: "guest-reply", limit: 5 });
      expect(limits).toContainEqual({ id: "booking-hold-sweeper", limit: 1 });
      expect(limits.filter(({ limit }) => limit > INNGEST_PLAN_MAX_CONCURRENCY)).toEqual([]);
    });
    ```

- Run `yarn workspace guest-communication-agent test tests/app/inngest-route.unit.test.ts`. The new
  test must fail and list `ical-feed-sync` with 50 and 10.

### 3. Lower the iCal limits

- In `apps/guest-communication-agent/src/ical/ical-feed-sync.ts`, replace the first comment and the
  `concurrency` line with:

  ```ts
  // 5 feeds at once overall (INNGEST_PLAN_MAX_CONCURRENCY), 3 per platform so one slow platform
  // cannot take every slot.
  concurrency: [{ limit: 5 }, { limit: 3, key: "event.data.source" }],
  ```

- Keep `singleton`, `retries` and `onFailure` unchanged. Keep the existing LANDMINE comment about two
  constraints being Inngest's maximum: it is still true and names no number that changes.
- Run the test from step 2 again; all three tests in the file must pass.

### 4. Check that the guard catches a limit of 6

- Temporarily set `{ limit: 6 }` on one object-form function (`booking-transfers`) and run the test:
  it must fail and name that function. Revert, then do the same with one entry of an array-form
  function (`online-eval-score`) and revert.
- Confirm with `git diff --stat` that neither file is left changed.

### 5. Update the docs

- `apps/guest-communication-agent/app_docs/ical-import-sync.md`:
  - Step 2 of "How sync works": change "50 runs overall and 10 per `event.data.source`" to "5 runs
    overall and 3 per `event.data.source`", and say that 5 is the Inngest plan's maximum
    (`INNGEST_PLAN_MAX_CONCURRENCY` in `src/lib/inngest.ts`).
  - Add the capacity this gives: at the design's 3,000 feeds every 15 minutes (about 3.3 per
    second), 5 slots keep up only if a run holds its slot for 1.5 seconds or less on average. Past
    that, runs queue and feeds sync late, and the fix is a higher Inngest plan.
  - Testing section: add that `tests/app/inngest-route.unit.test.ts` checks the limits against the
    plan's maximum.
- `apps/guest-communication-agent/ENGINEERING.md`, section 1, after the paragraph on the app id: add
  that no concurrency limit may be above `INNGEST_PLAN_MAX_CONCURRENCY`, because Inngest Cloud then
  rejects the sync of the whole app, and that the same test checks every registered function. Raise
  the constant only when the Inngest plan changes.
- `docs/design/multi-tenant.md`, the iCal "Job" list: change "overall (for example 50)" to "overall
  (5, the maximum of the free Inngest plan)" and "per source (throttle Airbnb separately)" to "per
  source (3, throttle Airbnb separately)".
- Rewrap changed paragraphs to the surrounding line width. Do not write an em-dash.

### 6. Run the validation commands

- Run every command under `Validation Commands` and fix any failure without weakening a rule or test.

## Test Coverage

- `tests/app/inngest-route.unit.test.ts`, "keeps every concurrency limit within the Inngest plan"
  (unit, Vitest): fails when any registered function has a limit above the plan's maximum. Nothing
  catches this today; it only shows when the production sync is rejected. It fails without this change.
- No existing test asserts the old iCal limits (`tests/ical/ical-feed-sync.unit.test.ts` does not
  mention concurrency), so there is none to update.
- No separate test for the exact iCal values 5 and 3: it would only repeat the configuration.
- No E2E spec, journey or screenshots: nothing visible to a user changes, and the profile has no E2E
  suite.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: the test's new types and the
  constant compile.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: lint rules pass.
- `yarn prettier --check .`: code and docs are formatted.
- `yarn knip`: the new export is used and nothing is dead.
- `yarn check:em-dash`: no em-dash in tracked files.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: the new guard and every existing
  test pass.
- `yarn turbo run build --filter=./apps/guest-communication-agent`: the app still builds.

## Notes

- Before this plan was written, the guard test was tried against the current code: it typechecks,
  lints, and fails with `ical-feed-sync` at 50 and 10. The scratch file was removed.
- `online-eval-score` uses a limit of 2, not 1 or 5 as the issue says. It is within the ceiling and
  stays unchanged.
- The failure handlers Inngest registers from `onFailure` carry no concurrency setting, so the walk
  over the registered functions covers every limit that is sent.
- The root `README.md` estimates about 30 AI replies running at once. Whether the free plan also caps
  the account's total concurrency was not checked; it is a capacity question outside this issue.
- The last acceptance point (`PUT /api/inngest` in production returns `"modified":true`) is checked
  after the release, not in this run.
- No new dependency and no `supabase/` change, so the database tests are not needed.
