# Bug: Stripe billing follow-ups (first-link race, customer idempotency key, ordering tests)

## Metadata

issue_number: `85`
adw_id: `04f43181`
issue_json: `{"number":85,"title":"M2.4 follow-ups: first-link race, customer idempotency key, ordering tests","body":"Small follow-ups from the code review of PR #82 (M2.4 billing). The two big ones (two subscriptions per tenant, same-second event ordering) are tracked separately and are NOT part of this issue. 1. Race on the first customer link loses an event (apply_stripe_event re-lookup in a NEW migration, Inngest concurrency key on the customer id, pgTAP case). 2. Customer creation idempotency key (search Stripe by metadata.tenant_id and reuse; drop the email from the keyed parameters or hash them into the key). 3. Tests: pgTAP same `created` second for the same subscription (document current behavior), pgTAP two concurrent calls with the same event id (second returns duplicate). Acceptance: yarn test, pgTAP and lint pass. No em-dashes. No edits to applied migrations. Stripe test mode only; no real keys committed."}`

## Bug Description

Three follow-ups from the review of PR #82 (M2.4, Stripe Billing):

1. **First customer link loses an event.** `public.apply_stripe_event` links a Stripe customer to a
   tenant from the tenant hint (`client_reference_id` / `metadata.tenant_id`) when no tenant has
   that customer yet. Two events for a not-yet-linked customer (typically
   `checkout.session.completed` and `customer.subscription.created`, sent by Stripe within the same
   second) can run at the same time, because the agent's `stripe-billing-event` Inngest function
   has no concurrency key. Both miss the lookup by `stripe_customer_id`. The first links the
   customer with `UPDATE public.tenant ... WHERE stripe_customer_id IS NULL`. The second one's
   `UPDATE` waits on the first one's row lock, re-checks its `WHERE` after the first commits, finds
   `stripe_customer_id` no longer null, matches nothing, and the function returns
   `unknown_customer`. Its event id is already stored in `public.stripe_event` with outcome
   `unknown_customer`, so a Stripe redelivery is a `duplicate` and the event is lost for good.
   - Expected: the second call sees the link the first one made and applies the event to that
     tenant (`applied` or `ignored`).
   - Actual: `unknown_customer`, event lost (the tenant can stay on `free` after paying).
2. **Customer creation idempotency key.** `startCheckoutSession` in
   `apps/web/src/lib/billing-checkout.ts` creates a Stripe customer with the fixed idempotency key
   `customer-<tenant>` whenever the tenant has no linked customer. The customer is linked only by
   the webhook, so:
   - An abandoned Checkout older than 24 hours (Stripe's idempotency window) followed by a retry
     creates a second, orphan customer for the same tenant, and so on for every later attempt.
   - If the owner's email changes within 24 hours, Stripe rejects the reused key with different
     parameters (`idempotency_error`) and the owner sees "Could not start the checkout".
   - Expected: an existing customer for the tenant is reused; a changed email never breaks the
     checkout.
3. **Missing tests.** Nothing documents what happens to two events of one subscription with the same
   `created` second, nor proves that two concurrent calls with the same event id give `duplicate`.

## Problem Statement

- `apply_stripe_event` decides `unknown_customer` from a lookup that a concurrent first link can make
  stale, and the Inngest function lets two events of one customer run in parallel.
- `startCheckoutSession` relies only on a 24-hour idempotency key whose parameters include a
  mutable email to avoid duplicate customers.
- The same-second and concurrent-duplicate behaviours of `apply_stripe_event` are not pinned by
  pgTAP.

## Solution Statement

1. **Database (new migration, never edit `20261216113459_stripe_billing_subscription.sql`):**
   `create or replace function public.apply_stripe_event(...)` with the same signature and body,
   plus one change: when the hint `UPDATE` links nothing, look the tenant up again by
   `stripe_customer_id` before deciding `unknown_customer`. Under read committed each statement takes
   a new snapshot, so this lookup sees the link a concurrent call committed while this call's
   `UPDATE` waited on the row lock. Re-state the comment, `revoke` and `grant`.
2. **Agent:** give `stripe-billing-event` `concurrency: { limit: 1, key: "event.data.customer_id" }`
   (the field is `customer_id`, see `src/billing/events.ts`), exported as a constant
   `STRIPE_BILLING_CONCURRENCY` the way `GUEST_REPLY_CONCURRENCY` is, so a unit test pins it. With
   this, events of one customer never run at once (and an event without a hint, such as a
   `customer.subscription.created` without metadata, no longer races the checkout that links it);
   the database re-lookup is the safety net for any other caller.
3. **Web:** in `startCheckoutSession`, when `customerId` is null:
   - search Stripe first: `stripe.customers.search({ query: "metadata['tenant_id']:'<tenant>'", limit: 1 })`
     and reuse `data[0].id` when found;
   - otherwise create the customer with an idempotency key that includes a hash of the keyed
     parameters: `customer-<tenant>-<first 16 hex of sha256(JSON.stringify(params))>` (new exported
     helper `customerIdempotencyKey(tenantId, params)`). Same params within 24 hours returns the same
     customer (covers Stripe search's indexing delay); a changed email gives a new key instead of an
     `idempotency_error`.
   - Extend the `BillingStripe` type with `customers.search`.
4. **pgTAP:** a new dblink-based concurrency test file (pattern of
   `supabase/tests/outbox_claim_concurrent.test.sql`) for the first-link race and the concurrent
   duplicate event id, and a new sequential test file for the same-second behaviour.

## Steps to Reproduce

1. `yarn supabase start` then `yarn supabase db reset` (local only).
2. Commit a tenant with no `stripe_customer_id` (through a dblink session, as in
   `outbox_claim_concurrent.test.sql`).
3. Session `s1`: `begin; set local role service_role;` then
   `select public.apply_stripe_event('evt_race_1', 'checkout.session.completed', <T>, 'cus_race', null, null, null, false, <tenant>);`
   and keep the transaction open (it holds the tenant row lock and the link).
4. Session `s2`: `dblink_send_query` of
   `select public.apply_stripe_event('evt_race_2', 'customer.subscription.created', <T>, 'cus_race', 'sub_race', 'active', null, false, <tenant>)`
   (autocommit, `set role service_role` first). Wait until `pg_stat_activity` shows `s2`'s pid with
   `wait_event_type = 'Lock'`.
5. Commit `s1`, then `dblink_get_result('s2')`.
6. Observed before the fix: `unknown_customer`, `stripe_event.evt_race_2.outcome = 'unknown_customer'`,
   no `tenant_subscription`, tenant still `free`. Re-sending `evt_race_2` returns `duplicate`.
7. Web: call `startCheckoutSession` twice with `customerId: null` and different `ownerEmail` values
   against the fake Stripe of `billing-checkout.unit.test.ts`; the key is `customer-<tenant>` both
   times (real Stripe rejects the second), and no search is made for an existing customer.

## Root Cause Analysis

- `apply_stripe_event` reads `v_tenant` once by customer id, then tries the hint `UPDATE`. When a
  concurrent transaction links the same customer between that read and the `UPDATE`, Postgres's read
  committed `UPDATE` waits for the lock, re-evaluates `stripe_customer_id IS NULL` against the new
  row version, and updates nothing. `v_tenant` stays null and the function records a final
  `unknown_customer`. The `stripe_event` insert at the top makes that final: a redelivery is a
  `duplicate`. The comment "The tenant row lock serialises every event of a tenant, the first one
  included" is only true after the link; before it the two calls do not know they share a tenant.
- The Inngest function has no concurrency key, so nothing upstream prevents the overlap; Stripe sends
  `checkout.session.completed` and `customer.subscription.created` almost together.
- `startCheckoutSession` uses idempotency as the only dedupe for customers. Stripe idempotency keys
  expire after 24 hours and must be reused with identical parameters; the parameters contain the
  email, which can change, and the customer is persisted on the tenant only by a later webhook.

## Relevant Files

Use these files to fix the bug:

- `.adw/project.md` - profile: commands, protected actions (no edits to applied migrations, local
  Supabase only), documentation locations.
- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - conventions (`@/`
  imports, comments only for landmines, no service role in web `src/`).
- `docs/conditional-docs.md` - index; the `apps/web/app_docs/host-billing.md` entry matches this
  task (apply_stripe_event, Checkout, the `stripe-billing-event` function).
- `apps/web/app_docs/host-billing.md` - feature doc of M2.4; update the idempotency keys, the
  `apply_stripe_event` and test sections.
- `docs/design/multi-tenant.md` - D2 (UNIQUE event id, customer), D4 (billing is a service role
  system job). Read only.
- `supabase/migrations/20261216113459_stripe_billing_subscription.sql` - the applied migration that
  defines `apply_stripe_event`. Read only; copy its body into the new migration.
- `supabase/tests/stripe_billing.test.sql` - existing billing pgTAP (must keep passing; the "foreign
  hint" case must stay `unknown_customer`).
- `supabase/tests/outbox_claim_concurrent.test.sql` - model for a dblink concurrency test (fixture
  committed through a `setup` connection, cleanup at start and end, container host name and local
  password).
- `supabase/tests/00000-test-helpers.sql` - pgTAP helpers.
- `apps/guest-communication-agent/src/billing/stripe-billing-event.ts` - the Inngest function; add
  the concurrency constant and option.
- `apps/guest-communication-agent/src/billing/events.ts` - event schema (`customer_id` field name).
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `GUEST_REPLY_CONCURRENCY`
  pattern to copy.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts` - add the
  concurrency assertion.
- `apps/web/src/lib/billing-checkout.ts` - customer search, new key helper, extended
  `BillingStripe` type.
- `apps/web/src/lib/billing-checkout.unit.test.ts` - fake Stripe gains `customers.search`; new
  cases.
- `apps/web/src/app/dashboard/plan/actions.ts` - caller of `startCheckoutSession` (no change
  expected; passes the real `Stripe` client, which must still satisfy `BillingStripe`).

### New Files

- `supabase/migrations/<timestamp>_apply_stripe_event_relookup_customer.sql` - created with
  `yarn supabase migration new apply_stripe_event_relookup_customer`.
- `supabase/tests/stripe_event_concurrent.test.sql` - dblink tests: first-link race, concurrent
  duplicate event id.
- `supabase/tests/stripe_event_same_second.test.sql` - same subscription, same `created` second.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing concurrency pgTAP test first

- Create `supabase/tests/stripe_event_concurrent.test.sql`, modelled on
  `outbox_claim_concurrent.test.sql` (same `LANDMINE` comment about dblink, same connection string
  `host=supabase_db_host-issebya port=5432 dbname=postgres user=postgres password=postgres`,
  `create extension if not exists dblink with schema extensions;`).
- Fixture through the `setup` connection, deleted at the start and at the end:
  - `delete from public.stripe_event where event_id like 'evt_race_%' or event_id like 'evt_dup_%'`;
  - `delete from public.tenant where id in ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000c4')`
    (cascades `tenant_subscription`);
  - insert both tenants `(id, name)` with no customer. Check the ids are unused by
    `tests.seed_two_tenants()` and other tests (`grep -rn 0000000000c3 supabase/tests`) and pick free
    ones if not.
- Helper inside the file: a `do` block (or a temp function) that polls
  `pg_stat_activity` for a given pid until `wait_event_type = 'Lock'`, with `pg_sleep(0.05)` and a
  hard limit of about 10 s that raises an exception, so a broken setup fails instead of hanging.
  Get each session's pid with `dblink('<conn>', 'select pg_backend_pid()')` before sending.
- **Case A, first link race (fails before the fix):**
  - `holder`: `begin`, `set local role service_role`, `select public.apply_stripe_event('evt_race_1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_race', null, null, null, false, '<c3>')`
    (links the customer, outcome `ignored`, keeps the transaction open).
  - `racer`: `set role service_role` (session level, autocommit), then `dblink_send_query` of
    `select public.apply_stripe_event('evt_race_2', 'customer.subscription.created', '2026-12-01 10:00:00+00', 'cus_race', 'sub_race', 'active', null, false, '<c3>')`.
  - Wait until the racer's pid waits on a lock, then `dblink_exec('holder', 'commit')`.
  - Read the racer result with `dblink_get_result('racer') as t (outcome text)`.
  - Assertions: the outcome is `applied`; through `setup`, `tenant.stripe_customer_id = 'cus_race'`
    and `plan = 'pro'` for `<c3>`; `tenant_subscription` for `<c3>` holds `sub_race`;
    `stripe_event.evt_race_2.outcome = 'applied'`.
  - Read committed state through a dblink `setup` query, not the test transaction, so the snapshot is
    current.
- **Case B, concurrent duplicate event id (documents current behaviour, passes before and after):**
  - `holder` again: `begin`, `set local role service_role`, `select public.apply_stripe_event('evt_dup_1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_dup', 'sub_dup', 'active', null, false, '<c4>')`,
    keep open (holds the uncommitted `stripe_event` primary key).
  - `racer`: `dblink_send_query` of the same call with the same `evt_dup_1`.
  - Wait for the racer's lock wait, commit the holder, read the racer result.
  - Assertions: holder outcome `applied`, racer outcome `duplicate`, exactly one `stripe_event` row
    for `evt_dup_1` with outcome `applied`.
- Disconnect every connection, then delete the fixture through `setup`, `select * from finish(); rollback;`.
- Run `yarn supabase test db` and confirm case A fails with `unknown_customer` (proves the bug) and
  case B passes.

### 2. Write the same-second pgTAP test

- Create `supabase/tests/stripe_event_same_second.test.sql` (plain transaction, `tests.seed_two_tenants()`,
  `set_config('role', 'service_role', true)` as in `stripe_billing.test.sql`, the `outcome` temp table
  pattern).
- Link tenant A with `evt_ss_1` (`checkout.session.completed`, `2026-12-02 10:00:00+00`, `cus_ss`,
  `sub_ss`, `active`, hint A).
- Two `customer.subscription.updated` events for `sub_ss` with the same `created`
  `2026-12-02 10:00:05+00`: `evt_ss_2` `past_due` then `evt_ss_3` `active`.
- Assert both are `applied` and the stored status is the one that arrived last (`active`), with a
  test description that says so: "two events in the same second both apply; the last to arrive
  wins (ordering within one second is out of scope, see issue 85)".
- Assert the reverse direction too with `evt_ss_4` `unpaid` then `evt_ss_5` `active` at
  `10:00:10`: both applied, stored `active`, plan `pro`. Keep the case count small (about 6 tests).
- This file documents existing behaviour, so it passes before and after the fix; say so in a header
  comment.

### 3. Add the database fix in a new migration

- `yarn supabase migration new apply_stripe_event_relookup_customer`.
- Header comment: issue #85, what changes and why (the concurrent first link), lock-free reasoning:
  read committed takes a new snapshot per statement.
- `create or replace function public.apply_stripe_event(` with the exact same nine parameters,
  `returns text`, `language plpgsql volatile security invoker set search_path = ''`, and the body
  copied verbatim from `20261216113459_stripe_billing_subscription.sql` except this block:

  ```sql
  if v_tenant is null and apply_stripe_event.tenant_hint is not null then
    update public.tenant t
      set stripe_customer_id = apply_stripe_event.customer_id
      where t.id = apply_stripe_event.tenant_hint and t.stripe_customer_id is null
      returning t.id into v_tenant;

    -- A concurrent call may have linked the customer after the lookup above: the update then
    -- waited for its row lock and matched nothing. This statement sees that committed link.
    if v_tenant is null then
      select t.id into v_tenant
      from public.tenant t
      where t.stripe_customer_id = apply_stripe_event.customer_id;
    end if;
  end if;
  ```

- Re-state `comment on function ...` (mention that a customer linked by a concurrent call is found
  again before `unknown_customer`), and the `revoke all ... from public, anon, authenticated;` /
  `grant execute ... to service_role;` lines with the full signature.
- No change to the "foreign hint" behaviour: the re-lookup searches the event's customer, which is
  linked to no tenant there, so the result stays `unknown_customer`.
- `yarn supabase db reset` then `yarn supabase test db`: case A now passes, every other file still
  passes.

### 4. Add the Inngest concurrency key in the agent

- In `apps/guest-communication-agent/src/billing/stripe-billing-event.ts`:
  - `export const STRIPE_BILLING_CONCURRENCY: { limit: number; key: string } = { limit: 1, key: "event.data.customer_id" };`
    with a one-line comment: one run per Stripe customer at a time, so the first customer link never
    races (issue #85).
  - Pass `concurrency: STRIPE_BILLING_CONCURRENCY` to `inngest.createFunction`.
- In `tests/billing/stripe-billing-event.unit.test.ts`, import the constant and add
  `it("runs one event per Stripe customer at a time", ...)` asserting
  `toEqual({ limit: 1, key: "event.data.customer_id" })`, and that the key names a field of
  `billingStripeEventDataSchema` (`expect(Object.keys(billingStripeEventDataSchema.shape)).toContain("customer_id")`),
  so a rename of the field breaks the test.

### 5. Reuse or idempotently create the Stripe customer in web

- In `apps/web/src/lib/billing-checkout.ts`:
  - Extend `BillingStripe.customers` with
    `search(params: { query: string; limit?: number }): Promise<{ data: { id: string }[] }>;`.
    Confirm with `yarn turbo run typecheck --filter=./apps/web` that the real `Stripe` client from
    `stripeClient()` still satisfies the type in `actions.ts`.
  - Add `export function customerIdempotencyKey(tenantId: string, params: { email?: string; metadata: Record<string, string> }): string`
    returning `customer-${tenantId}-${sha256(JSON.stringify(params)).slice(0, 16)}` using
    `createHash` from `node:crypto`.
  - Add a small `findOrCreateCustomer({ stripe, tenantId, ownerEmail })`: search
    `metadata['tenant_id']:'${tenantId}'` with `limit: 1`; return `data[0].id` when present; else
    `customers.create(params, { idempotencyKey: customerIdempotencyKey(tenantId, params) })`.
    Comment (landmine): Stripe search is eventually consistent (a new customer can be missing for
    about a minute), so the keyed create stays as the short-term guard; the customer is linked to the
    tenant only by the webhook.
  - `startCheckoutSession` uses `customerId ?? (await findOrCreateCustomer(...))`. Nothing else
    changes (the Checkout key stays `checkout-<tenant>-<request_id>`).
- In `apps/web/src/lib/billing-checkout.unit.test.ts`:
  - The fake gets `customers.search`, recording `{ op: "customers.search", params }` and returning
    the customers it holds whose metadata `tenant_id` matches the quoted id in the query (keep a
    `byTenant` map filled by `create`, plus a way to seed an existing customer and a flag to simulate
    search lag by returning nothing).
  - Update "creates the customer once with the tenant id, idempotently": key is now
    `customerIdempotencyKey(TENANT, { email: "owner@test.local", metadata: { tenant_id: TENANT } })`
    and starts with `customer-${TENANT}-`.
  - New: "reuses an existing customer found by tenant id" (seeded `cus_existing`, no
    `customers.create`, session uses `cus_existing`, search query equals
    `metadata['tenant_id']:'${TENANT}'`).
  - New: "a changed email gives a new customer key" (two keys differ for two emails, same for same
    params; with search lag on, two starts with different emails both succeed against a fake that
    throws when one key is reused with different params, as Stripe does).
  - New: "a retry during search lag reuses the same customer" (search returns nothing, same email,
    same key, one customer).
  - "reuses a stored customer" also asserts no `customers.search` call.

### 6. Update the feature doc

- `apps/web/app_docs/host-billing.md`:
  - Add `specs/issue-85-adw-04f43181-sdlc_planner-stripe-billing-follow-ups.md` under
    Specifications.
  - Data model / apply_stripe_event: mention the new migration and the re-lookup before
    `unknown_customer`; the Lock order paragraph says the first link is safe both through the
    re-lookup and the Inngest concurrency key (one run per `customer_id`).
  - Idempotency keys: a new customer is first searched by `metadata.tenant_id`, otherwise created with
    `customer-<tenant>-<params hash>`.
  - Tests: add `supabase/tests/stripe_event_concurrent.test.sql` and
    `supabase/tests/stripe_event_same_second.test.sql`.
  - Known limits: two events of one subscription in the same `created` second apply in arrival
    order (tracked separately).
- `docs/conditional-docs.md`: no new doc, so no new entry; the existing `host-billing.md` entry
  already covers these conditions.
- No em-dashes anywhere (`rg -n "\x{2014}"` over the changed files returns nothing).

### 7. Run the validation commands

- Run every command in `Validation Commands` below and fix anything that fails without weakening a
  test, a type, a rule or an RLS policy.

## Test Coverage

- `supabase/tests/stripe_event_concurrent.test.sql` case A (pgTAP, dblink): a second
  `apply_stripe_event` for the same not-yet-linked customer, blocked behind a concurrent first link,
  returns `applied` for that tenant. Fails before the migration (`unknown_customer`), passes after.
- `supabase/tests/stripe_event_concurrent.test.sql` case B and
  `supabase/tests/stripe_event_same_second.test.sql` (pgTAP): pin the concurrent duplicate event id
  (`duplicate`) and the same-second arrival-order behaviour. They document current behaviour and pass
  before and after, as the issue asks.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts` (Vitest unit):
  `STRIPE_BILLING_CONCURRENCY` is `{ limit: 1, key: "event.data.customer_id" }` and names a real
  schema field. Fails before (the constant does not exist).
- `apps/web/src/lib/billing-checkout.unit.test.ts` (Vitest unit): an existing customer is found by
  tenant id and reused, and a changed email never reuses a key with different params. Both fail
  before (no search, fixed `customer-<tenant>` key).
- Browser coverage: none. The change is server-side (a server action helper, a webhook-driven
  Inngest function and a database function); the Plan page renders nothing new. The profile has no
  E2E suite and the review phase reviews from the diff, the plan and the test output.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn supabase start` - local stack for the database tests (idempotent).
- `yarn supabase db reset` - rebuilds the local database from `supabase/migrations/` (local only).
  Run once before step 3 to see case A fail (reproduces the bug), and again after the migration.
- `yarn supabase test db` - every pgTAP file, including the two new ones; case A must pass after the
  fix, and `stripe_billing.test.sql` must still pass.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - the new
  `BillingStripe.customers.search` type is satisfied by the real Stripe client.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, `@/`
  imports.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused exports (the new constant and helpers are used by code and tests).
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit and
  integration tests (the agent's `stripe-billing-event.integration.test.ts` and web's
  `billing.integration.test.ts` against the local stack).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps
  build.
- `rg -n "\x{2014}" supabase/migrations supabase/tests apps/web/src/lib apps/web/app_docs apps/guest-communication-agent/src/billing apps/guest-communication-agent/tests/billing specs/issue-85-*`
  - must print nothing (no em-dashes).
- `git diff --stat origin/develop -- supabase/migrations/20261216113459_stripe_billing_subscription.sql`
  - must print nothing (the applied migration is untouched).

## Notes

- Out of scope (tracked separately): two subscriptions per tenant, and correct ordering of two events
  in the same `created` second. The same-second test only documents today's arrival-order result.
- No new dependency: `node:crypto` is built in and `stripe` (`^23.3.0`) already has
  `customers.search`.
- Stripe customer search is eventually consistent (new customers can take up to about a minute to be
  searchable) and is not available for some accounts (for example India); the hashed idempotency key
  covers the short window, the search covers everything after 24 hours. If search ever throws, the
  checkout fails as before with "Could not start the checkout" (logged with the error type).
- The search query embeds the tenant id; it comes from the database (`loadOwnedTenant`, a uuid), never
  from the form, so it cannot inject a query clause.
- An Inngest concurrency key that evaluates to null (an event without `customer_id`) puts all such
  events into one shared queue with limit 1; they only ever produce `unknown_customer`, so this is
  harmless.
- The dblink test needs the container host `supabase_db_host-issebya` and the local default password,
  exactly like `outbox_claim_concurrent.test.sql`; local Docker only, no real data. Clean the fixture
  at the start too, in case a previous run aborted.
- Stripe test mode only; no keys in any tracked file. Commits: `fix(db): ...`,
  `fix(guest-communication-agent): ...`, `fix(web): ...`, or no scope for the multi-workspace change.
