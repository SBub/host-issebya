# Agent instructions

- Test code only. Never import `test-utils` from an app's `src/`; only test files and test
  helpers under `tests/` use it.
- A helper both apps' tests need lives here, never as a copy in one app. When you find a
  duplicate, move it here with its unit tests.
- Never probe the local stack with a bare short-timeout `fetch`; use `probeFetch`, which retries.
- No build step: keep `main`/`types` pointing at `src/index.ts` and export everything public from
  there.
