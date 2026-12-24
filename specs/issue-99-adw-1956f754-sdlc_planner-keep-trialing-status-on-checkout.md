# Bug: a checkout overwrites a stored trialing status with active

## Metadata

issue_number: `99`
adw_id: `1956f754`
issue_json: `{"number":99,"title":"tech debt: The spec's Notes name an out-of-scope gap that this change leaves in place. apply_stripe_event still","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/92 (run 62425327), which merged with this finding recorded as tech_debt rather than blocker. Finding: apply_stripe_event still writes status from a checkout.session.completed, and the web normalizer always sends that event with status 'active'. So when the order is customer.subscription.created (status trialing) followed by checkout.session.completed, the stored status flips from trialing to active, and it stays wrong until the next customer.subscription.updated. The plan does not change (both statuses map to pro), but the Plan page shows the wrong status. Suggested resolution: a new migration (apply_stripe_event_keep_status_on_checkout) that recreates public.apply_stripe_event with the same signature, grants and body as 20261216144726_apply_stripe_event_keep_period_on_checkout.sql, keeping tenant_subscription.status on a checkout for the stored subscription (alternatively only when the stored status is trialing); a pgTAP case in supabase/tests/stripe_billing.test.sql; update the ordering-rules bullet in apps/web/app_docs/host-billing.md. Original issue: #83."}`

## Bug Description

`apps/web/src/lib/stripe-webhook.ts` normalizes a paid `checkout.session.completed` with a
hardcoded `status: "active"` (a Checkout Session carries no subscription status). Stripe usually
sends `customer.subscription.created` first, in the same or an earlier second. For a subscription
that starts with a trial, that event stores `status = 'trialing'`. The checkout then arrives, is not
stale (same or later second, same subscription, not terminal) and `public.apply_stripe_event`
upserts `status = excluded.status`, so the stored status becomes `active`.

- Actual: after `customer.subscription.created` (trialing) then `checkout.session.completed`,
  `tenant_subscription.status` is `active`, and the Plan page shows "active" until the next
  `customer.subscription.updated`.
- Expected: the status stays `trialing`. The plan is `pro` in both cases and must stay `pro`.

## Problem Statement

`apply_stripe_event` trusts the status of a `checkout.session.completed`, which is a value the
normalizer invents, over the real status a `customer.subscription.*` event already stored for the
same subscription.

## Solution Statement

A new migration recreates `public.apply_stripe_event` with the same signature, grants, comment
style and body as `20261216144726_apply_stripe_event_keep_period_on_checkout.sql`, with one change:
a checkout for the stored subscription (`v_keep_period` true) whose stored status is `trialing`
keeps that status. The kept status is the one used for the `tenant.plan` update too.

The narrow rule (keep only `trialing`) is chosen over "always keep the stored status on checkout"
on purpose. During Checkout, Stripe can create the subscription as `incomplete` and the checkout
can arrive before the `customer.subscription.updated` (active). Keeping every stored status would
then leave the tenant on `incomplete`, which maps to `free`, after a paid checkout: a real
regression in the plan, not just the displayed status. With the narrow rule, a checkout still
promotes `incomplete` (or any other non-trialing status) to `active` exactly as today.

No change to the web normalizer, the agent, the function signature or the generated types.

## Steps to Reproduce

1. `yarn supabase start` then `yarn supabase db reset` (local only).
2. In `supabase/tests/stripe_billing.test.sql`, after tenant B's late checkout, call as
   `service_role`: `apply_stripe_event('evt_b6', 'customer.subscription.updated',
'2026-12-01 10:00:03+00', 'cus_b', 'sub_b', 'trialing', '2027-01-01 10:00:00+00', false, null)`
   then `apply_stripe_event('evt_b7', 'checkout.session.completed', '2026-12-01 10:00:03+00',
'cus_b', 'sub_b', 'active', null, false, '00000000-0000-0000-0000-00000000000b')`.
3. `yarn supabase test db`: `tenant_subscription.status` for tenant B is `active`, not `trialing`.

## Root Cause Analysis

In the current function, the upsert's `on conflict (tenant_id) do update` sets
`status = excluded.status` unconditionally, and the `tenant.plan` update computes the plan from
`apply_stripe_event.subscription_status`. Issue #83 taught the function that a checkout carries no
period (`v_keep_period` keeps `current_period_end` and `cancel_at_period_end`), but left status out
of scope (spec `specs/issue-83-adw-62425327-sdlc_planner-preserve-subscription-period-end.md`,
Notes). The checkout's `active` is not information from Stripe about the subscription; it is a
placeholder meaning "paid", so it must not overwrite a more precise stored `trialing`.

## Relevant Files

Use these files to fix the bug:

- `supabase/migrations/20261216144726_apply_stripe_event_keep_period_on_checkout.sql`: the current
  definition of `apply_stripe_event`. Copy it verbatim into the new migration; never edit it.
- `supabase/tests/stripe_billing.test.sql`: pgTAP tests of `apply_stripe_event`; tenant B's
  "checkout after the subscription event" block (issue #83) is where the new cases go.
- `supabase/tests/stripe_event_same_second.test.sql`, `supabase/tests/stripe_event_concurrent.test.sql`:
  other `apply_stripe_event` tests; they start with a checkout on an empty row, so they must keep
  passing unchanged.
- `apps/web/src/lib/stripe-webhook.ts`: the normalizer that hardcodes `status: "active"` for a paid
  checkout (read only, unchanged).
- `apps/web/app_docs/host-billing.md`: the billing feature doc (migration list, ordering rules,
  Tests). Matched by `docs/conditional-docs.md` ("When changing `apply_stripe_event`...").
- `specs/issue-83-adw-62425327-sdlc_planner-preserve-subscription-period-end.md`: the previous fix
  and the Notes entry this issue follows up.
- `docs/design/multi-tenant.md`: D2, D4, D8 (billing, service role only, plan).

### New Files

- `supabase/migrations/<timestamp>_apply_stripe_event_keep_status_on_checkout.sql`, created with
  `yarn supabase migration new apply_stripe_event_keep_status_on_checkout`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing pgTAP cases first

- In `supabase/tests/stripe_billing.test.sql`, directly after the `'a checkout keeps
cancel_at_period_end the subscription event stored'` assertion (end of tenant B's issue #83
  block), add a block headed `-- A checkout keeps a trialing status (issue #99).`:
  - As `service_role`: `evt_b6` `customer.subscription.updated`, `2026-12-01 10:00:03+00`, `cus_b`,
    `sub_b`, `trialing`, `2027-01-01 10:00:00+00`, `false`, `null`; then `evt_b7`
    `checkout.session.completed`, same second `2026-12-01 10:00:03+00`, `cus_b`, `sub_b`,
    `active`, `null`, `false`, hint `'00000000-0000-0000-0000-00000000000b'`. Record the outcomes
    as steps `'b trialing'` and `'b trialing checkout'`; `reset role`.
  - `select is(... step = 'b trialing checkout', 'applied', 'a checkout after a trialing update is applied')`.
  - `select results_eq($$select s.status, t.plan from public.tenant_subscription s join
public.tenant t on t.id = s.tenant_id where s.tenant_id = '...0b'$$, $$values
('trialing'::text, 'pro'::text)$$, 'a checkout keeps the trialing status and pro')`.
- Then add the guard for the narrow rule, headed `-- A checkout still activates any other status.`:
  - As `service_role`: `evt_b8` `customer.subscription.updated`, `2026-12-01 10:00:04+00`, `cus_b`,
    `sub_b`, `incomplete`, `null`, `false`, `null`; then `evt_b9` `checkout.session.completed`,
    `2026-12-01 10:00:04+00`, `cus_b`, `sub_b`, `active`, `null`, `false`, the B hint.
    `reset role`.
  - `select results_eq(... status, plan ..., $$values ('active'::text, 'pro'::text)$$,
'a checkout after an incomplete status activates the subscription and gives pro')`.
- Raise `select plan(64);` by the number of new assertions (3 as written: 64 to 67). Recount
  before saving.
- Run the Database commands from Validation Commands: the `'a checkout keeps the trialing status
and pro'` assertion must fail (status `active`) before step 2; the other new ones pass.

### 2. Add the migration

- `yarn supabase migration new apply_stripe_event_keep_status_on_checkout` (never edit an applied
  migration).
- Header comment in the style of the issue #83 migration: why (the normalizer sends `active` for
  every paid checkout, Stripe usually sends it after `customer.subscription.created`, so a stored
  `trialing` became `active` until the next update), and "Same signature and body as
  `20261216144726_apply_stripe_event_keep_period_on_checkout.sql` except that a checkout for the
  stored subscription keeps a stored `trialing` status." Mention why `incomplete` is not kept.
- Copy the whole `create or replace function public.apply_stripe_event(...)` from the issue #83
  migration, then change only:
  - declare `v_status text := apply_stripe_event.subscription_status;`
  - after `v_keep_period` is computed (inside `if found then`), add:
    `if v_keep_period and v_sub.status = 'trialing' then v_status := v_sub.status; end if;` with a
    one-line comment (a checkout's `active` is a placeholder; it never hides a trial).
  - in the insert `values`, use `v_status` instead of `apply_stripe_event.subscription_status`
    (`status = excluded.status` in the conflict update then carries the kept value).
  - in the `update public.tenant` statement, use `v_status` in both `case` expressions instead of
    `apply_stripe_event.subscription_status`.
  - leave the stale checks on `apply_stripe_event.subscription_status` (the incoming event) as they
    are.
- Recreate the `comment on function` text from the issue #83 migration, appending to the checkout
  sentence "and keeps a stored trialing status (its active is a placeholder)" and adding `#99` to
  the issue list.
- Repeat the `revoke all ... from public, anon, authenticated;` and
  `grant execute ... to service_role;` statements unchanged.

### 3. Update the feature doc

- `apps/web/app_docs/host-billing.md`:
  - after the issue #83 migration paragraph, add one paragraph naming the new migration (issue
    #99): same signature and body except a checkout keeps a stored `trialing` status.
  - extend the checkout ordering-rules bullet: the checkout also keeps a stored `trialing` status,
    because the normalizer always sends `active`; any other stored status (for example
    `incomplete`) still becomes `active`. Keep "every other applied event writes every column".
  - in `## Tests`, extend the `stripe_billing.test.sql` description with "and a checkout keeping a
    stored trialing status".
- `docs/conditional-docs.md` already routes `apply_stripe_event` changes to this doc; no new entry.
- No em-dashes anywhere.

### 4. Browser coverage

- None. The bug lives in a database function; the Plan page only renders the stored status, and
  the pgTAP case proves the stored value. The profile has no E2E suite and no browser review, so
  the reviewer checks the diff, the migration and the pgTAP output.

### 5. Run the Validation Commands

- Run every command below; all must pass, the database tests with the new cases green.

## Test Coverage

pgTAP, `supabase/tests/stripe_billing.test.sql`: a `customer.subscription.updated` with `trialing`
followed by a same-second `checkout.session.completed` (`active`) for the same subscription must
leave `status = 'trialing'` and `plan = 'pro'`. It fails on the current function (status
`active`) and passes after the migration. A companion case (`incomplete` then checkout gives
`active` and `pro`) guards the narrow rule against a future "always keep status" change that would
leave a paid tenant on free.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - start (or reuse) this project's local Supabase.
- `yarn supabase db reset` - rebuild the local database from `supabase/migrations/` with the new
  migration (local only).
- `yarn supabase test db` - run every pgTAP file; before step 2 the new trialing assertion fails,
  after it all pass, including `stripe_event_same_second.test.sql` and
  `stripe_event_concurrent.test.sql` unchanged.
- `yarn turbo run typecheck` - repo-wide typecheck (`supabase/` is not a workspace, so unfiltered).
- `yarn turbo run lint` - repo-wide lint.
- `yarn prettier --check .` - formatting of the doc, spec and SQL-adjacent files.
- `yarn knip` - dead code.
- `yarn turbo run test` - unit and integration tests (the web normalizer and agent billing tests
  must still pass; integration tests run against the local stack).
- `yarn turbo run build` - unfiltered build for a `supabase/`-only change.

## Notes

- Never edit `20261216144726_apply_stripe_event_keep_period_on_checkout.sql` or any earlier
  migration; the fix is a new migration only. No `supabase link`, `db push`, `--linked` or
  `--db-url`. Leave the local Supabase running at the end.
- The signature is unchanged, so the agent's `ApplyStripeEventArgs`, the web normalizer and its
  tests need no update.
- The test uses `customer.subscription.updated` rather than `.created` for the trialing event
  because tenant B already holds `sub_b`; the function treats both types the same (only
  `checkout.session.completed` is special), so the case proves the issue's order.
- Rejected: keeping every stored status on checkout (the issue's first option). It would leave a
  paid tenant on `incomplete` (free) when the checkout arrives before the
  `customer.subscription.updated` to `active`.
- Rejected: changing the normalizer to send no status. A null status makes the function return
  `ignored`, so a checkout arriving first would no longer grant pro; the payload contract with the
  agent would change too.
- Commit with scope `db`, for example
  `fix(db): keep a trialing status when checkout follows the subscription event`. No
  `Co-Authored-By` line.
- No new dependency.
