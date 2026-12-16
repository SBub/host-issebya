// CI sets REQUIRE_LOCAL_STACK=1 so a missing or unusable local stack fails the run with its reason
// instead of silently skipping the integration tests.

export function requireReadyWhenFlagged<
  T extends { ready: true } | { ready: false; reason: string },
>(stack: T, label: string, env: Record<string, string | undefined> = process.env): T {
  if (env.REQUIRE_LOCAL_STACK === "1" && !stack.ready) {
    throw new Error(`[${label}] REQUIRE_LOCAL_STACK=1 but ${stack.reason}`);
  }
  return stack;
}
