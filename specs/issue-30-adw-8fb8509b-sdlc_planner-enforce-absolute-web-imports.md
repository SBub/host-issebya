# Chore: apps/web: absolute @/ imports only, enforced by lint

## Metadata

issue_number: `30`
adw_id: `8fb8509b`
issue_json: `{"number":30,"title":"apps/web: absolute @/ imports only, enforced by lint","body":"Blocked by #29 ... (see GitHub issue 30)"}`

## Chore Description

`apps/web/src` uses a mix of relative imports (for example `../../../../unit-form`) and the `@/`
alias. Deep relative paths are hard to read and break when files move. This chore:

1. Replaces every relative module specifier under `apps/web/src` (`./` and `../`) with the
   `@/...` alias. The alias already exists in `apps/web/tsconfig.json` (`@/*` maps to `./src/*`)
   and `apps/web/vitest.config.ts` (`@` maps to `src`). This covers static `import` and
   `export ... from`, and also dynamic `await import("./...")` and `vi.mock("./...")` in unit
   tests, so no relative specifier is left in `src`.
2. Adds an ESLint rule, scoped to `apps/web` only (in `apps/web/eslint.config.mjs`, not in the
   shared `eslint.config.base.mjs`) and to files under `src/`. With the rule, any new relative
   static import, re-export or dynamic import fails lint.
3. Adds a unit test that runs ESLint programmatically and shows that a relative import fails
   lint and an `@/` import passes. This meets the "Lint fails on a new relative import (show it in
   a test)" acceptance criterion.
4. No behavior change. Every rewritten specifier resolves to the same file as before.

Scope of `apps/web/tests`: the issue asks to convert tests "where they import from src". The
integration tests already import `src` code through `@/` (for example
`tests/integration/login.integration.test.ts` imports `@/lib/profiles`). Their remaining
relative imports point at siblings in `tests/integration/` (`./demo-seed`, `./local-supabase`)
or at `scripts/` (`../../scripts/local-supabase-env`). The `@/` alias only maps to `src/`, so
those cannot use it and stay as they are. The same is true of `apps/web/scripts/`, which is outside
the issue's scope and is not covered by the rule. Its one import into `src`
(`scripts/admin-set-plan-args.ts`: `../src/lib/uuid`) is left untouched (see Notes).

Current inventory (59 relative specifiers in `apps/web`; the ones in `src` are listed below):

`src/lib`:

- `src/lib/form-state.ts:1` `./form-values` -> `@/lib/form-values`
- `src/lib/form-values.ts:1-3` `./timezones`, `./unit-display`, `./uuid` -> `@/lib/timezones`, `@/lib/unit-display`, `@/lib/uuid`
- `src/lib/host-content.ts:2-5` `./db-errors`, `./form-values`, `./optimistic-update`, `./permissions` -> `@/lib/...`
- `src/lib/optimistic-update.ts:2` `./db-errors` -> `@/lib/db-errors`
- Unit tests: `src/lib/db-errors.unit.test.ts`, `form-state.unit.test.ts` (2), `form-values.unit.test.ts`,
  `optimistic-update.unit.test.ts`, `permissions.unit.test.ts`, `timezones.unit.test.ts`,
  `unit-display.unit.test.ts`: `./<name>` -> `@/lib/<name>`

`src/app`:

- `src/app/layout.tsx:3` `./account-menu` -> `@/app/account-menu`
- `src/app/account-menu.tsx:5` `./account/actions` -> `@/app/account/actions`
- `src/app/login/page.tsx:4` `./login-form` -> `@/app/login/login-form`
- `src/app/login/login-form.tsx:4` `./actions` -> `@/app/login/actions`
- `src/app/host/start/page.tsx:5` `./list-property-form` -> `@/app/host/start/list-property-form`
- `src/app/host/start/list-property-form.tsx:5` `./actions` -> `@/app/host/start/actions`
- `src/app/stay/[unitId]/page.tsx:7` `./actions` -> `@/app/stay/[unitId]/actions`
- `src/app/stay/[unitId]/actions.unit.test.ts:39` `await import("./actions")` -> `await import("@/app/stay/[unitId]/actions")`
- `src/app/stay/[unitId]/page.unit.test.ts:71` `vi.mock("./actions", ...)` -> `vi.mock("@/app/stay/[unitId]/actions", ...)`; `:79` `await import("./page")` -> `await import("@/app/stay/[unitId]/page")`
- `src/app/dashboard/page.tsx:8` `./actions` -> `@/app/dashboard/actions`
- `src/app/dashboard/unit-form.tsx:7`, `kb-form.tsx:6`, `property-form.tsx:7` `./form-message` -> `@/app/dashboard/form-message`
- `src/app/dashboard/kb/[kbId]/page.tsx:9-10` `../../kb-form` -> `@/app/dashboard/kb-form`; `../actions` -> `@/app/dashboard/kb/actions`
- `src/app/dashboard/kb/actions.unit.test.ts:25` `await import("./actions")` -> `await import("@/app/dashboard/kb/actions")`
- `src/app/dashboard/units/[unitId]/page.tsx:9-10` `../../unit-form` -> `@/app/dashboard/unit-form`; `../actions` -> `@/app/dashboard/units/actions`
- `src/app/dashboard/units/[unitId]/page.unit.test.ts:12` `vi.mock("../actions", ...)` -> `vi.mock("@/app/dashboard/units/actions", ...)`; `:22` `await import("./page")` -> `await import("@/app/dashboard/units/[unitId]/page")`
- `src/app/dashboard/units/actions.unit.test.ts:26` `await import("./actions")` -> `await import("@/app/dashboard/units/actions")`
- `src/app/dashboard/properties/new/page.tsx:7-8` `../../property-form` -> `@/app/dashboard/property-form`; `../actions` -> `@/app/dashboard/properties/actions`
- `src/app/dashboard/properties/[propertyId]/page.tsx:9-11` `../../kb/actions` -> `@/app/dashboard/kb/actions`; `../../property-form` -> `@/app/dashboard/property-form`; `../actions` -> `@/app/dashboard/properties/actions`
- `src/app/dashboard/properties/[propertyId]/page.unit.test.ts:12-13` `vi.mock("../actions")` -> `vi.mock("@/app/dashboard/properties/actions")`; `vi.mock("../../kb/actions")` -> `vi.mock("@/app/dashboard/kb/actions")`; `:23` `await import("./page")` -> `await import("@/app/dashboard/properties/[propertyId]/page")`
- `src/app/dashboard/properties/actions.unit.test.ts:23` `await import("./actions")` -> `await import("@/app/dashboard/properties/actions")`
- `src/app/dashboard/properties/[propertyId]/kb/new/page.tsx:7-8` `../../../../kb-form` -> `@/app/dashboard/kb-form`; `../../../../kb/actions` -> `@/app/dashboard/kb/actions`
- `src/app/dashboard/properties/[propertyId]/units/new/page.tsx:7-8` `../../../../unit-form` -> `@/app/dashboard/unit-form`; `../../../../units/actions` -> `@/app/dashboard/units/actions`

The implementer must regenerate this list with the grep in step 1 and must not rely on it alone.

## Relevant Files

Use these files to resolve the chore:

- `AGENTS.md` - repo conventions (Yarn only, conventional commits, lefthook, no em-dashes).
- `.adw/project.md` - workspace `web` at `apps/web`; build/test/lint commands and filters.
- `docs/conditional-docs.md` - documentation index; the `## apps/web` section says to always read
  `apps/web/AGENTS.md`. No feature doc entry matches an import-style chore, so none is added.
- `apps/web/AGENTS.md` - workspace rules; gains one rule line about `@/` imports.
- `apps/web/eslint.config.mjs` - the web app's flat ESLint config; the rule is added here so it
  stays scoped to `apps/web`.
- `eslint.config.base.mjs` - shared building blocks (read only; must NOT change, since the rule is
  web-only).
- `apps/web/tsconfig.json` - defines `@/*` -> `./src/*` (read only, already correct).
- `apps/web/vitest.config.ts` - defines the `@` alias for Vitest and the `test.include` globs; gains
  a `tests/**/*.unit.test.ts` glob for the new lint test.
- `knip.json` - `apps/web` entry already includes `tests/**/*.ts`; read only, confirms the new test
  file and its `eslint` import (a web devDependency) are fine for knip.
- `apps/web/package.json` - `eslint` 9.39 is already a devDependency; no new dependency.
- Every `apps/web/src` file listed in the Chore Description inventory.

### New Files

- `apps/web/tests/lint/absolute-imports.unit.test.ts` - Vitest unit test that lints sample source
  text through the real `apps/web` ESLint config and asserts relative imports fail and `@/`
  imports pass.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Take the inventory

- Run from the worktree root:
  `grep -rnE "['\"]\.\.?/" apps/web/src`
  and keep the output. Every hit is a module specifier to rewrite (static import, re-export,
  `await import(...)` or `vi.mock(...)`). If a hit is not a module specifier (a plain string),
  leave it and note it.

### 2. Rewrite `src/lib` specifiers

- In each `src/lib/*.ts` file from the inventory, replace `"./<name>"` with `"@/lib/<name>"`.
  Keep the named imports, `type` modifiers and their order the same.

### 3. Rewrite `src/app` specifiers

- Change every `src/app/**` specifier to the absolute form in the inventory. The target path is
  the file's directory under `src`, joined with the relative path and prefixed with `@/`. Keep
  the dynamic route segment directories literally (`[unitId]`, `[propertyId]`, `[kbId]`).
  TypeScript and Vite resolve brackets in paths without escaping.
- In unit tests, change the `vi.mock(...)` specifiers and the `await import(...)` specifiers
  together, so the mocked module id and the code under test point at the same resolved file.
  Vitest matches mocks by resolved path, so either form works, but they must stay consistent.
- Do not change any other code. After the edits, `grep -rnE "['\"]\.\.?/" apps/web/src` must
  return nothing.

### 4. Add the lint rule, scoped to `apps/web/src`

- In `apps/web/eslint.config.mjs`, append one config object after the spread configs:
  ```js
  const RELATIVE_IMPORT_MESSAGE =
    "Use the @/ alias (apps/web/tsconfig.json) instead of a relative import.";

  const absoluteImportsConfig = {
    files: ["src/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: "^\\.{1,2}(/|$)", message: RELATIVE_IMPORT_MESSAGE }] },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression[source.value=/^\\.{1,2}(\\/|$)/]",
          message: RELATIVE_IMPORT_MESSAGE,
        },
      ],
    },
  };

  const eslintConfig = [...nextConfig, ...securityAndFormatConfig, absoluteImportsConfig];
  ```
- `no-restricted-imports` covers `import ... from`, side-effect `import "./x"` and
  `export ... from`. The `regex` pattern option is supported by the installed ESLint 9.39. Use
  it instead of gitignore-style `group` globs, which do not reliably match `./` prefixes.
- `no-restricted-syntax` covers dynamic `import("./x")`. Neither rule is configured by
  `eslint-config-next` or `eslint.config.base.mjs` (checked), so nothing is overridden.
- Add a short comment above the object that says why it exists and that it applies only to
  `src/`, because `tests/` and `scripts/` have no alias for their own siblings.
- Do not touch `eslint.config.base.mjs`; the rule must not reach `apps/guest-communication-agent`.

### 5. Add the lint unit test

- In `apps/web/vitest.config.ts`, add `"tests/**/*.unit.test.ts"` to `test.include`, keeping the
  existing globs.
- Create `apps/web/tests/lint/absolute-imports.unit.test.ts`:
  - `import { fileURLToPath } from "node:url";`, `import { ESLint } from "eslint";`,
    `import { describe, expect, it } from "vitest";` (no relative imports).
  - `const webRoot = fileURLToPath(new URL("../..", import.meta.url));`
  - `const eslint = new ESLint({ cwd: webRoot });` (loads `apps/web/eslint.config.mjs`).
  - Helper `ruleIdsFor(code, filePath)` that calls
    `eslint.lintText(code, { filePath: path.join(webRoot, filePath) })` and returns the
    `ruleId`s of messages.
  - Cases (filePath `src/lib/lint-probe.ts`, which does not need to exist):
    - `import { isUuid } from "./uuid";` -> contains `no-restricted-imports`.
    - `import { KbForm } from "../../kb-form";` -> contains `no-restricted-imports`.
    - `export { isUuid } from "./uuid";` -> contains `no-restricted-imports`.
    - `export async function f() { return import("./uuid"); }` -> contains `no-restricted-syntax`.
    - `import { isUuid } from "@/lib/uuid";` -> contains neither rule id.
  - One scope case: `import { x } from "./sibling";` linted as `tests/integration/probe.ts`
    -> does not contain `no-restricted-imports` (proves the rule stays scoped to `src/`).
  - Use a generous per-file timeout if needed (the config's `testTimeout` is already 30000 ms).
    Write code that uses the sample values, so `no-unused-vars` noise does not matter; the
    assertions only check for the two rule ids.
- Confirm the test fails before step 4 is applied, or reason it through: without the rule, no
  message has those rule ids.

### 6. Document the rule

- Add one bullet to `apps/web/AGENTS.md`: "Import from `src` with the `@/` alias only (`@/lib/...`,
  `@/app/...`), never `./` or `../`. Lint enforces it under `src/` (`apps/web/eslint.config.mjs`).
  This also applies to `vi.mock` and `await import` specifiers in unit tests, which lint does not
  check." No em-dashes.
- Do not add a feature doc or a `docs/conditional-docs.md` entry: this chore adds no feature, and
  the always-read `apps/web/AGENTS.md` entry already covers the rule.

### 7. Run the validation commands

- Run every command in `Validation Commands` from the worktree root. All must pass. Fix any
  prettier diff with `yarn prettier --write .` and any lint autofix with
  `yarn turbo run lint:fix --filter=./apps/web`. Never weaken the rule or a test to make it pass.

## Test Coverage

- `apps/web/tests/lint/absolute-imports.unit.test.ts` (Vitest unit layer, `*.unit.test.ts`): runs
  the real `apps/web` ESLint config against sample code. It fails without this change, because no
  rule currently rejects `./` or `../` imports. From now on it catches anyone removing or
  loosening the rule, or widening it beyond `src/`.
- The import rewrites themselves need no new test: they do not change behavior, and the existing
  unit tests, typecheck and `next build` prove every rewritten specifier still resolves.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `grep -rnE "from ['\"]\.\.?/" apps/web/src; test $? -eq 1` - acceptance grep from the issue;
  must print nothing (grep exit 1 means no matches).
- `grep -rnE "['\"]\.\.?/" apps/web/src; test $? -eq 1` - stricter check that no dynamic import
  or `vi.mock` relative specifier remains either.
- `yarn turbo run typecheck --filter=./apps/web` - every `@/` path resolves under `tsc`.
- `yarn turbo run lint --filter=./apps/web` - the new rule passes on the rewritten code.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused file, export or dependency, including the new test file.
- `yarn turbo run test --filter=./apps/web` - all unit tests pass, including the new lint test
  (integration tests skip when local Supabase is not running).
- `yarn turbo run build --filter=./apps/web` - `next build` resolves every rewritten import.

## Notes

- No E2E or browser review: no user-visible behavior changes, and the profile's Tests section says
  E2E: none.
- No `supabase/` change, so the database test steps do not apply.
- `apps/web/scripts/admin-set-plan-args.ts` imports `../src/lib/uuid`. It is outside the
  issue's scope (`src` and `tests`) and outside the lint rule's `files` glob. It is left as is so
  the `tsx`-run local script keeps resolving without depending on tsconfig `paths` support. A
  follow-up can switch it to `@/lib/uuid` if wanted.
- For the PR description: paste the lint output for a sample relative import (for example
  temporarily adding `import { isUuid } from "./uuid";` to a `src/lib` file and running
  `yarn turbo run lint --filter=./apps/web`), then revert that sample. The unit test already proves
  the same thing permanently.
- Commit scope: `web` changes only, so use the workspace name as scope, for example
  `chore(web): enforce absolute @/ imports in src`.
- No em-dashes in any edited file.
