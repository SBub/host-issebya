# web agent rules

- Anon key and the user's session only (`@supabase/ssr`). Never import, read or name the service
  role key in app code (`src/`). The only exceptions are the local-only admin scripts
  `scripts/admin-set-plan.ts` and `scripts/admin-usage.ts`: they read the key from
  `yarn supabase status -o env`, refuse a non-local URL, and nothing under `src/` ever imports
  `scripts/`. The end-to-end tests have two more: `e2e/support/` (creates users, reads
  login codes and marks an `e2e-` tenant as ready for bookings, nothing else) and `scripts/e2e-cleanup*.ts` (refuses a non-local URL unless
  `E2E_ALLOW_CLEANUP=staging`). Nothing under `src/` ever imports `e2e/` either.
- Protected paths, the host landing page and the account menu items live in `src/lib/routes.ts`,
  shared by the proxy, the pages and the tests; never hard-code them elsewhere.
- Every write goes through a server action that calls an RPC or an RLS-checked table as the
  logged-in user. Never write from a client component. The single exception is the unit photo
  uploader (`src/app/dashboard/units/[unitId]/photos/photo-uploader.tsx`): it uploads its file to
  the `unit-photos` bucket with the user's session (and removes that object again when its row was
  never written); the storage policies decide, and the `unit_photo` row is always written by a
  server action.
- Never send `tenant_id` or `property_id` from the browser. The browser sends ids of what the user
  picked (a unit id); the database derives the rest (`ensure_conversation`).
- Never filter by tenant in code where RLS already decides (`from("tenant").select()` has no tenant
  filter on purpose).
- Every `?next=` value goes through `safeNextPath` (`src/lib/safe-next.ts`) before any redirect.
- Read env through `supabaseEnv()` at call time, never at module top level, so `next build`
  passes without env.
- Validate route ids with `isUuid` before they reach Postgres, so a bad id is a 404, not a
  database error.
- A Supabase error in a loader, page or server action goes through `failOnDbError`
  (`src/lib/supabase/db-failure.ts`), never a bare `throw`, so an auth error signs the user out
  instead of crashing the page.
- Next 16: the session refresh lives in `src/proxy.ts` (the former `middleware.ts`).
- Integration tests (`tests/**/*.integration.test.ts`) run only against a local Supabase
  (`127.0.0.1` or `localhost`) and must skip when it is not running. They read the anon URL and
  key from `yarn supabase status -o env` (or `apps/web/.env.development`), never the service
  role key. The single exception is `tests/integration/fixture-tenant.ts`: test-only and
  local-only, it reads the key from `yarn supabase status -o env`, refuses a non-local URL, is used
  only to create fixture tenants, to delete them and the users a test created, and to set the
  local `platform_setting.bookings_enabled` switch (`holdBookingsEnabled`, restored in `afterAll`),
  and is never imported from `src/`.
- Every integration test that creates users, guests, conversations or messages chats on a fixture
  tenant (`createFixtureTenant`), never on a seeded unit, records every user and tenant it creates,
  and deletes them in `afterAll` with `cleanupFixture` (or `deleteFixture` when no email lookup is
  needed), asserting no leftovers. A seeded user never calls `ensure_guest` or
  `ensure_conversation`.
- Integration tests never assert values a person can change by using the app locally (a seeded
  tenant's plan, a seeded unit's `chat_enabled`, the bookings switch): create a fixture tenant and
  assert its values. Details:
  [app_docs/integration-test-fixture.md](app_docs/integration-test-fixture.md#never-assert-mutable-demo-data).
- Integration tests report a skip through `skipOrFail` (`tests/integration/local-supabase.ts`),
  which fails instead under `REQUIRE_LOCAL_STACK=1` (CI). `localSupabase()` probes the stack
  through `probeFetch` (`test-utils`, retries), never a single short-timeout fetch.
- End-to-end tests (`e2e/*.spec.ts`, Playwright) take every name from `testNames` / `namesFor`
  (`e2e/support/namespace.ts`), so all their data starts with `e2e-<runId>`, and never use or change
  seeded data. Find elements by role, label or text only, never by CSS, and never use a fixed sleep
  (`waitForTimeout`). A flow that needs Stripe is tagged `@stripe` and calls `skipWithoutStripe`
  (`e2e/support/stripe.ts`) before each test; never use a live key. Details: [app_docs/e2e.md](app_docs/e2e.md).
- Component tests that need a DOM are named `*.dom.test.tsx` (the jsdom project in
  `vitest.config.ts`), use `@testing-library/react`, call `afterEach(cleanup)` and mock
  `next/navigation`. Every other test runs on node.
- Import from `src` with the `@/` alias only (`@/lib/...`, `@/app/...`), never `./` or `../`. Lint
  enforces it under `src/` (`apps/web/eslint.config.mjs`). This also applies to `vi.mock` and
  `await import` specifiers in unit tests, which lint does not check.
- UI uses `@radix-ui/themes` components only: no Tailwind, no other UI library, no CSS file beyond
  the `styles.css` import in the root layout. The single exception is `lucide-react`, for the stay
  page's amenity icons only, imported only in `src/app/stay/[unitId]/amenity-icon.tsx`. Page titles go through `PageHeader`. Never change a
  user-visible text, field name or accessible role while restyling. Details:
  `app_docs/ui-shell.md`.
