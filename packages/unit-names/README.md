# unit-names

The unit-name normalisation shared by the web knowledge base warnings and the agent's other-unit
secret check, so both agree on what a unit name is.

It exports:

- `normalize(text)` - lower case without diacritics (NFD, combining marks stripped), so "Código"
  and "codigo" compare equal.
- `isWordChar(char)` - whether a character is a letter or a digit (used for whole-word matches).
- `nameWords(name)` - the normalized words of a unit name (`"Sea View 2-B"` gives
  `["sea", "view", "2", "b"]`).

There is no build step: `package.json` points `main`/`types` straight at `src/index.ts`, and
consumers import the TypeScript source through the workspace (both Next apps list it in
`transpilePackages`).

## Who consumes this

- **`apps/web`** - `src/lib/kb-warnings.ts` (codes detection, named units, split drafts).
- **`apps/guest-communication-agent`** - `src/tenant-agent/unit-secrets.ts` (the output check for
  other units' codes).

## Tests

`yarn workspace unit-names test` runs the unit tests in `src/**/*.unit.test.ts` (Vitest).
