# Chore: keep the stored renewal date when checkout.session.completed follows the subscription event

## Metadata

issue_number: `83`
adw_id: `62425327`
issue_json: `{"number":83,"title":"tech debt: In apply_stripe_event, the upsert into tenant_subscription overwrites every column. Meanwhile normal","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/82 (run 2e804397), merged with this finding recorded as tech_debt. In apply_stripe_event, the upsert into tenant_subscription overwrites every column, while normalizeStripeEvent always sends checkout.session.completed with current_period_end null and cancel_at_period_end false. Stripe usually emits customer.subscription.created before checkout.session.completed, so the checkout event erases the stored renewal date. Suggested resolution: a new migration that recreates public.apply_stripe_event and, for checkout.session.completed on the same stripe_subscription_id, keeps the stored current_period_end and cancel_at_period_end; a pgTAP case in supabase/tests/stripe_billing.test.sql. Original issue: #60."}`

## Chore Description

`public.apply_stripe_event` (latest definition in
`supabase/migrations/20261216133707_apply_stripe_event_relookup_customer.sql`) ends with an upsert
into `public.tenant_subscription` whose `on conflict (tenant_id) do update` sets every column from
`excluded`. The web normalizer (`apps/web/src/lib/stripe-webhook.ts`, `normalizeStripeEvent`) does
not know the period of a Checkout Session, so it always sends `checkout.session.completed` with
`current_period_end: null` and `cancel_at_period_end: false`.

Stripe usually emits `customer.subscription.created` (which carries the real period end) before
`checkout.session.completed`, with the checkout `created` in the same or a later second. The stale
check only rejects an event strictly older than the stored `stripe_event_created`, so the checkout
event applies second and overwrites `current_period_end` with null (and `cancel_at_period_end`
with false). The Plan page then shows "Subscription: active." with no renewal date until the next
`customer.subscription.updated`.

Fix (the issue's primary resolution, database side only): add a new migration that recreates
`public.apply_stripe_event` with the same signature, grants and body, except that when the incoming
event is `checkout.session.completed` and a `tenant_subscription` row already exists for the same
`stripe_subscription_id`, the stored `current_period_end` and `cancel_at_period_end` are kept.
Every other column (`status`, `stripe_event_created`, `updated_at`, `stripe_subscription_id`) is
still written as today, and every other event type still writes every column (a
`customer.subscription.*` event is authoritative for the period, including setting it to null).

The web normalizer is not changed: the checkout payload stays as it is, so the web workspace, the
agent event schema and their tests are untouched. The rule is keyed on the event type, not on
`coalesce`, because the checkout sends `cancel_at_period_end = false` (never null), so a
`coalesce` would not keep a stored `true`.

The reverse order (checkout first, then `customer.subscription.created`) already works: the
subscription event writes the real period end. A checkout for a different subscription id than the
stored one keeps today's behaviour (it writes its own nulls), because the stored period belongs to
another subscription.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - profile: migrations are added with `yarn supabase migration new <name>`, an
  applied migration is never edited, database tests run with `yarn supabase start`,
  `yarn supabase db reset`, `yarn supabase test db`, commit scope `db`, no em-dashes.
- `AGENTS.md` - repository conventions (Yarn only, Conventional Commits, lefthook).
- `docs/conditional-docs.md` - index; its `apps/web/app_docs/host-billing.md` entry matches
  ("When changing `apply_stripe_event`, `tenant_subscription` ..."), and the `supabase/config.toml`
  entry confirms the local-only database commands.
- `apps/web/app_docs/host-billing.md` - the feature doc for Stripe billing: its "Data model"
  section lists the migrations that define `apply_stripe_event`, its "apply_stripe_event" section
  lists the outcomes and ordering rules, its "Specifications" list and "Known limits". Must be
  updated to describe the new rule and migration.
- `docs/design/multi-tenant.md` - D2, D4, D8 (the decisions the billing feature follows); read for
  context only, nothing to change.
- `supabase/migrations/20261216133707_apply_stripe_event_relookup_customer.sql` - the current
  definition of `public.apply_stripe_event`; the new migration copies it verbatim and changes only
  the upsert values (and the comment). Never edit it.
- `supabase/migrations/20261216113459_stripe_billing_subscription.sql` - creates
  `tenant_subscription` and the first `apply_stripe_event`; read only, never edit.
- `supabase/tests/stripe_billing.test.sql` - pgTAP file for billing (`select plan(60);`); the new
  case is added here and the plan count raised.
- `supabase/tests/stripe_event_same_second.test.sql` and
  `supabase/tests/stripe_event_concurrent.test.sql` - other `apply_stripe_event` tests; they only
  use null period ends, so they must keep passing unchanged (regression check).
- `apps/web/src/lib/stripe-webhook.ts` - `normalizeStripeEvent`, the source of the null/false
  checkout fields; read only, not changed.
- `apps/guest-communication-agent/src/billing/stripe-billing-event.ts` - calls the RPC with the
  named parameters (`event_type` included); read only, confirms the signature must stay the same.

### New Files

- `supabase/migrations/<timestamp>_apply_stripe_event_keep_period_on_checkout.sql` - created with
  `yarn supabase migration new apply_stripe_event_keep_period_on_checkout`; recreates
  `public.apply_stripe_event`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Install check

- Make sure `supabase/signing_keys.json` exists in the worktree (copied from the main checkout per
  the profile's Install section); every `yarn supabase` command fails without it. If it is
  missing in the main checkout too, report it instead of inventing one.

### 2. Create the migration

- Run `yarn supabase migration new apply_stripe_event_keep_period_on_checkout`. Do not edit
  `20261216113459_stripe_billing_subscription.sql` or
  `20261216133707_apply_stripe_event_relookup_customer.sql`.
- Fill the new file with a header comment (plain hyphens, no em-dashes) in the style of the #85
  migration: why (issue #83: `checkout.session.completed` carries no period, Stripe usually sends
  it after `customer.subscription.created`, so the full overwrite erased the renewal date) and
  "Same signature and body as 20261216133707_apply_stripe_event_relookup_customer.sql except that
  a checkout for the stored subscription keeps current_period_end and cancel_at_period_end."
- Then `create or replace function public.apply_stripe_event(...)` copied verbatim from
  `20261216133707_apply_stripe_event_relookup_customer.sql` (same parameters, `returns text`,
  `language plpgsql volatile security invoker set search_path = ''`, `#variable_conflict
use_column`, same lookups, locks, stale rules and outcomes), with only these changes:
  - Declare `v_keep_period boolean := false;`.
  - Right after the `select * into v_sub ... for update;`, inside the existing `if found then`
    block (before the stale checks; `found` is reset by later statements), set
    `v_keep_period := apply_stripe_event.event_type = 'checkout.session.completed'
   and v_sub.stripe_subscription_id = apply_stripe_event.subscription_id;`
    with a short comment: the checkout carries no period, so it never erases what a
    `customer.subscription.*` event stored for the same subscription.
  - In the upsert's `do update set`, replace the two lines with
    `current_period_end = case when v_keep_period then tenant_subscription.current_period_end else excluded.current_period_end end,`
    `cancel_at_period_end = case when v_keep_period then tenant_subscription.cancel_at_period_end else excluded.cancel_at_period_end end,`
    (reference the target table as `tenant_subscription`, as allowed in `ON CONFLICT DO UPDATE`;
    keep every other `set` line unchanged).
- Recreate the `comment on function public.apply_stripe_event(text, text, timestamptz, text, text,
text, timestamptz, boolean, uuid)` with the current text plus one sentence: "A
  checkout.session.completed for the stored subscription keeps current_period_end and
  cancel_at_period_end (it carries no period)." and add `#83` to the issue list
  ("issues #60, #83, #85, D2, D4, D8").
- Repeat the `revoke all ... from public, anon, authenticated;` and
  `grant execute ... to service_role;` statements exactly as in the #85 migration.

### 3. Add the pgTAP case to `supabase/tests/stripe_billing.test.sql`

- Change the existing `'b subscribes'` call (`evt_b2`, `customer.subscription.created`,
  `'2026-12-01 10:00:00+00'`, `cus_b`, `sub_b`, `active`) to pass
  `'2027-01-01 10:00:00+00'` as `current_period_end` instead of `null` (cancel stays `false`); its
  existing assertion (`'applied'`) is unchanged.
- Directly after the `'B subscribes'` assertion, add a block with a comment
  "-- Checkout after the subscription event keeps the renewal date (issue #83)." that, as the
  service role, records:
  - `('b checkout', public.apply_stripe_event('evt_b3', 'checkout.session.completed',
'2026-12-01 10:00:01+00', 'cus_b', 'sub_b', 'active', null, false,
'00000000-0000-0000-0000-00000000000b'))`
  - and, in the second half described below, a cancel case on the same subscription: `('b cancel at end',
public.apply_stripe_event('evt_b4', 'customer.subscription.updated',
'2026-12-01 10:00:02+00', 'cus_b', 'sub_b', 'active', '2027-01-01 10:00:00+00', true, null))`
    followed by `('b late checkout', public.apply_stripe_event('evt_b5',
'checkout.session.completed', '2026-12-01 10:00:02+00', 'cus_b', 'sub_b', 'active', null,
false, '00000000-0000-0000-0000-00000000000b'))` (same second, so not stale; models a
    checkout delivered after a same-second update).
  - `reset role;`
- Order the block in two halves so each state is asserted before the next events run:
  - First half: service role, `evt_b3` (`b checkout`), `reset role`, then as postgres:
    - `select is((select result from outcome where step = 'b checkout'), 'applied', 'a checkout after the subscription event is applied');`
    - `results_eq` on `select current_period_end, cancel_at_period_end, stripe_event_created from public.tenant_subscription where tenant_id = '00000000-0000-0000-0000-00000000000b'`
      expecting `values ('2027-01-01 10:00:00+00'::timestamptz, false, '2026-12-01 10:00:01+00'::timestamptz)`,
      description 'a checkout keeps the renewal date the subscription event stored'.
  - Second half: service role, `evt_b4` (`b cancel at end`) then `evt_b5` (`b late checkout`),
    `reset role`, then as postgres:
    - `select is((select result from outcome where step = 'b late checkout'), 'applied', 'a same-second checkout after an update is applied');`
    - `results_eq` on `select current_period_end, cancel_at_period_end from public.tenant_subscription where tenant_id = '00000000-0000-0000-0000-00000000000b'`
      expecting `values ('2027-01-01 10:00:00+00'::timestamptz, true)`, description
      'a checkout keeps cancel_at_period_end the subscription event stored'.
- Raise `select plan(60);` to `select plan(64);` (four new assertions).
- Check the rest of the file still holds: later sections only assert B's `tenant_id` visibility
  and B's quota after `plan = 'free'`, so the new B rows do not change them.

### 4. Update the feature doc `apps/web/app_docs/host-billing.md`

- "Specifications" list: add
  `specs/issue-83-adw-62425327-sdlc_planner-preserve-subscription-period-end.md`; header line
  "Issues #60 (M2.4), #85 and #83."
- "Data model": add a paragraph naming the new migration (issue #83) that replaces
  `apply_stripe_event` with the same signature and body except the checkout rule.
- "apply_stripe_event": add one bullet under the ordering rules: a `checkout.session.completed`
  for the stored subscription keeps `current_period_end` and `cancel_at_period_end` (the checkout
  carries no period; Stripe usually sends it after `customer.subscription.created`); every other
  applied event writes every column.
- "Tests": mention that `stripe_billing.test.sql` also covers the checkout-after-subscription
  order.
- No em-dashes. No change to `docs/conditional-docs.md` is needed (the existing entry already
  covers `apply_stripe_event`), and no new doc file is created.

### 5. Run the Validation Commands

- Run every command below from the worktree root, in order, and fix any failure at its cause
  (never weaken a test or rule).

## Test Coverage

- pgTAP, `supabase/tests/stripe_billing.test.sql`: `customer.subscription.created` with a period
  end, then `checkout.session.completed` one second later for the same subscription; asserts the
  stored `current_period_end` is kept. Without the new migration the full overwrite sets it to
  null, so the test fails today.
- pgTAP, same file: a `customer.subscription.updated` with `cancel_at_period_end = true`, then a
  same-second `checkout.session.completed`; asserts `cancel_at_period_end` stays `true` (and the
  period end stays). Catches a fix that only used `coalesce` (the checkout sends `false`, not
  null).
- Existing `stripe_event_same_second.test.sql`, `stripe_event_concurrent.test.sql`, the agent's
  `stripe-billing-event.integration.test.ts` and the web `billing.integration.test.ts` act as
  regression checks: they use null period ends and the same signature, so they must pass unchanged.
- No web or agent unit test is added: no TypeScript changes; the behaviour lives entirely in SQL
  and pgTAP is the cheapest layer that exercises it.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

The change is `supabase/`-only plus a doc under `apps/web/app_docs/`, so the profile's rule is the
unfiltered form for build, and the Tests commands are scoped to `./apps/web` (the doc's workspace)
where a filter applies.

- `yarn turbo run typecheck --filter=./apps/web` - no TypeScript changed; confirms nothing broke.
- `yarn turbo run lint --filter=./apps/web` - lint stays clean.
- `yarn prettier --check .` - the new migration, test and doc are formatted (lefthook runs it).
- `yarn knip` - no dead code introduced (lefthook runs it).
- `yarn turbo run test --filter=./apps/web` - web unit and integration tests (integration runs
  against the local stack once it is up).
- `yarn turbo run build` - unfiltered build, as the profile prescribes for a `supabase/`-only change.
- `yarn supabase start` - starts (or reuses) this project's local Docker database only.
- `yarn supabase db reset` - local only: applies every migration including the new one; fails on a
  SQL error in it.
- `yarn supabase test db` - runs every pgTAP file; the new cases in `stripe_billing.test.sql` must
  pass and the plan count must match.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the agent's
  `stripe-billing-event` integration test calls the recreated function against the reset local
  database.

## Notes

- Never edit `20261216113459_stripe_billing_subscription.sql` or
  `20261216133707_apply_stripe_event_relookup_customer.sql`; the fix is a new migration only. No
  `supabase link`, `db push`, `--linked` or `--db-url`. Leave the local Supabase running at the end.
- The function signature is unchanged, so the generated database types (if any) and the agent's
  `ApplyStripeEventArgs` need no update, and the grants are reapplied as before.
- Out of scope, worth a follow-up issue if wanted: the checkout also hardcodes
  `status = 'active'`, so it can overwrite a stored `trialing` with `active` in the same order.
  Both map to `pro`, so the plan is unaffected; only the displayed status differs.
- Rejected alternative (from the issue): making the normalizer send null and treating null as
  "keep" in SQL. It would change web and agent payloads and tests, and would make a
  `customer.subscription.*` event unable to clear the period end; the event-type rule is smaller.
- Commit with scope `db`, for example
  `fix(db): keep the renewal date when checkout follows the subscription event`; the doc change
  rides along (or use no scope if the committer treats it as multi-workspace). No
  `Co-Authored-By` line.
