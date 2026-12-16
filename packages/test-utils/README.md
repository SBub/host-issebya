# test-utils

Shared helpers for the tests of `apps/web` and `apps/guest-communication-agent`. Test code
only: app `src/` never imports it.

It exports `probeFetch`, the retrying `fetch` the integration tests use to check that the local
Supabase stack is answering (3 attempts of 5 s each by default, 1 s apart), plus its defaults
`PROBE_ATTEMPTS` and `PROBE_TIMEOUT_MS`. Other suites load the same local stack at the same time,
so one short timeout would skip (or, under `REQUIRE_LOCAL_STACK=1`, fail) on a stack that is up.

There is no build step: `package.json` points `main`/`types` straight at `src/index.ts`, and
consumers import the TypeScript source through the workspace.

## Usage

```ts
import { probeFetch } from "test-utils";

await probeFetch(`${url}/auth/v1/health`, { headers: { apikey: anonKey } });
```

## Who consumes this

- **`apps/web`** - `tests/integration/local-supabase.ts` probes the local stack before the
  integration tests run.
- **`apps/guest-communication-agent`** - `tests/tenant-agent/local-stack.ts` and
  `tests/outbox/local-service-stack.ts` probe the local stack the same way.

Both apps take it as a `devDependency` (`workspace:*`), so a fix here reaches both test suites at
once, with no copy to keep in sync.

## Tests

`yarn workspace test-utils test` runs the unit tests in `src/**/*.unit.test.ts` (Vitest).
