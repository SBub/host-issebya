# Absolute @/ imports in apps/web

**Specifications:**

- specs/issue-30-adw-8fb8509b-sdlc_planner-enforce-absolute-web-imports.md

## Overview

Code under `apps/web/src/` imports other `src/` modules with the `@/` alias only, never with `./` or `../`. ESLint enforces it, so deep relative paths cannot creep back in.

## How it works

- `apps/web/eslint.config.mjs`: `absoluteImportsConfig`, scoped to `src/**`, sets `no-restricted-imports` (static imports and re-exports) and `no-restricted-syntax` (dynamic `import()` with a relative literal) to error on any specifier matching `^\.{1,2}(/|$)`.
- `apps/web/tsconfig.json`: defines the `@/` alias for `src/`.
- `apps/web/tests/lint/absolute-imports.unit.test.ts`: lints sample code through ESLint to prove relative imports are rejected and `@/` imports pass.
- `apps/web/vitest.config.ts`: includes `tests/**/*.unit.test.ts` so that test runs.
- `apps/web/AGENTS.md`: the rule for agents.

## How to Use

1. In `src/`, write `import { x } from "@/lib/x"`.
2. Use the same `@/` path in `vi.mock` and `await import` specifiers in unit tests. Lint does not check `vi.mock`, so keep it consistent by hand.
3. Run `yarn turbo run lint --filter=./apps/web` to check.

## Configuration

None. `tests/` and `scripts/` are outside the rule, because the `@/` alias only reaches `src/` and they import their own siblings.

## Testing

`yarn turbo run test --filter=./apps/web` runs the lint-rule test; `yarn turbo run lint --filter=./apps/web` checks the code.

## Notes

The rule applies to `apps/web` only, not to other workspaces.
