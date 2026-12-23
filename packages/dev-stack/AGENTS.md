# Agent instructions

- Never print an env value, a key or a `kid`. Messages name files and variables only;
  `src/preflight.unit.test.ts` checks it.
- The only Supabase commands allowed here are `status`, `start` and `migration up --local`.
  Never `db reset`, `link`, `db push`, `--linked` or `--db-url` (a hint string may mention
  `db reset`; never spawn it). Never stop Supabase on exit.
- Spawn with argument arrays (never a shell string) and `detached: true`, and stop children by
  process group, so the grandchildren `yarn` and `next` spawn go too.
- Keep the preflight logic pure (inputs are file contents and payloads) in `src/preflight.ts`,
  with unit tests. I/O belongs in `src/main.ts`.
- A new service is one entry in `SERVICES` in `src/services.ts`; do not special-case it elsewhere.
- No `lint` script, like the other packages: the shared ESLint base config needs the
  `eslint-config-next` import plugin (`import/no-cycle`), which a non-Next package does not load.
- ADW never runs `yarn dev` (it starts dev servers).
