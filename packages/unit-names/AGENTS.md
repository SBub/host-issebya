# Agent instructions

- Pure functions only: no I/O, no logging. Never log a body, a unit name or a code.
- Both `apps/web/src/lib/kb-warnings.ts` (the host's knowledge base warnings) and
  `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts` (the agent's other-unit secret
  check) depend on this package, so a change here changes both. Run both apps' tests after any
  change.
- Never copy these helpers back into an app; import them from `unit-names`.
- No build step: keep `main`/`types` pointing at `src/index.ts` and export everything public from
  there. Both Next apps list `unit-names` in `transpilePackages`.
