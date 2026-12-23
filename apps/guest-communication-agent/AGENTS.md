# GCA engineering conventions

## Tracing/durability plumbing

- Never hand-nest `step.run(id, () => withTurnSpan(...))`. Use `steppedSpan(step, id, traceAnchor, name, attrs, fn)` from `src/lib/tracing.ts`, collapses Inngest's step and this app's OTel span into one call.
- Tool tiers: every tool in `src/tenant-agent/*-tool.ts` owns its `gen_ai.tool.<name>` span inside its own `run<ToolName>`, and `guest-reply.ts`'s `runTool` only dispatches, with no span-wrapping of its own. All of them are in the first tier today:
  - One `steppedSpan` around the whole tool: read-only tools (`search-tool.ts`, `quote-tool.ts`), and a write that is idempotent in the database (`escalate-tool.ts`: the UNIQUE `message_id` makes a retry harmless).
  - A side effect that must not double-fire and is not idempotent, or a real wait: finer-grained `step.run` / `waitForEvent` calls inside `run<ToolName>`, never nested in a `steppedSpan`. Prefer making the write idempotent.
  - Adding a new tool: ask which tier it's in before writing its dispatch.
- A tool declares its `tool()` without `execute`, validates the model's input inside its step, and returns a fixed text for invalid input instead of throwing. Tenant, property, unit and message ids come from the run, never from the model.
- Inside a `steppedSpan` call, pass a named function for any real logic, not a trivial one-liner, declared just above the call, closing over the same locals. Keeps the wrapper call itself scannable as pure plumbing, separate from the logic.

## Comments

- Only comment genuine landmines: a non-obvious constraint that breaks something if the reader doesn't know it (Inngest's step-nesting rule, its required-bounded-timeout rule, Braintrust's attribute-to-UI mapping). State each such fact once, at its canonical definition (e.g. `steppedSpan`'s doc comment), reference it tersely from other call sites instead of re-explaining it each time.
- Don't write narrative/changelog-shaped comments ("as of DATE, X replaced Y because Z", "previously this did A, now it does B"). That belongs in the commit message. If a narrative comment contains a real fact worth keeping, state the fact plainly and drop the history wrapped around it.

## Integration tests

- `*.integration.test.ts` run against the local Supabase stack and skip when it is down or when the
  running stack does not publish the `kid` of this checkout's `supabase/signing_keys.json`.
- On a stack shared by several checkouts (worktrees), run `yarn supabase stop && yarn supabase start`
  from the checkout whose signing key should be trusted; otherwise these tests skip.
- CI sets `REQUIRE_LOCAL_STACK=1`, so there `localAgentStack()` and `localServiceStack()` throw the
  reason instead of skipping (`tests/tenant-agent/require-local-stack.ts`).
- The stack probes (`localAgentStack()`, `localServiceStack()`) go through `probeFetch`
  (`test-utils`, `packages/test-utils`, 3 attempts of 5 s). Never call a bare `fetch` with a short
  timeout in a new probe, or a loaded machine fails CI under `REQUIRE_LOCAL_STACK=1`.
