import { isIssuedAtFuture } from "@/lib/auth-errors";

const MAX_WAIT_MS = 1000;

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bearerToken(input: RequestInfo | URL, init: RequestInit | undefined): string | null {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const match = /^Bearer\s+(.+)$/i.exec(headers.get("Authorization") ?? "");
  return match?.[1] ?? null;
}

// The token's iat, decoded without verification (only used to time the retry), or null.
function issuedAt(token: string | null): number | null {
  const payload = token?.split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    const json: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const iat = (json as { iat?: unknown } | null)?.iat;
    return typeof iat === "number" ? iat : null;
  } catch {
    return null;
  }
}

// How long to wait until the second after iat has started, within [0, MAX_WAIT_MS].
function retryDelay(token: string | null): number {
  const iat = issuedAt(token);
  if (iat === null) {
    return 0;
  }
  return Math.min(MAX_WAIT_MS, Math.max(0, (iat + 1) * 1000 - Date.now()));
}

// PostgREST can reject a freshly minted token as "JWT issued at future" (401 PGRST303) during the
// second it was issued (see app_docs/login.md). This sends such a request once more, after that
// second. It is not a general retry: any other response, including a second PGRST303, is returned
// untouched.
export function retryIssuedAtFuture(
  fetchImpl: typeof fetch,
  wait: (ms: number) => Promise<void> = defaultWait,
): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    if (response.status !== 401 || init?.body instanceof ReadableStream) {
      return response;
    }
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    if (!isIssuedAtFuture(response.status, body)) {
      return response;
    }
    await wait(retryDelay(bearerToken(input, init)));
    return fetchImpl(input, init);
  };
}
