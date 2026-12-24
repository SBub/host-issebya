// Both apps' local stack probes run while other suites load the same local Supabase, so one
// short timeout skips (or, under REQUIRE_LOCAL_STACK=1, fails) on a stack that is up. Retry first.

export const PROBE_ATTEMPTS = 3;
export const PROBE_TIMEOUT_MS = 5_000;
const PROBE_RETRY_DELAY_MS = 1_000;

type ProbeOptions = {
  attempts?: number;
  timeoutMs?: number;
  delayMs?: number;
  fetchImpl?: typeof fetch;
};

export async function probeFetch(
  url: string,
  init: RequestInit = {},
  options: ProbeOptions = {},
): Promise<Response> {
  const {
    attempts = PROBE_ATTEMPTS,
    timeoutMs = PROBE_TIMEOUT_MS,
    delayMs = PROBE_RETRY_DELAY_MS,
    fetchImpl = fetch,
  } = options;
  let failure: Error = new Error("the probe made no attempt");
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) {
        return response;
      }
      failure = new Error(`HTTP ${response.status}`);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw failure;
}
