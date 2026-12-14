// Classifying Supabase failures that mean "this session is unusable" rather than an application
// fault. PostgREST answers a rejected JWT (expired, bad signature, issued at future) with HTTP 401
// and a PGRST30x code.

const AUTH_ERROR_CODES: readonly string[] = ["PGRST301", "PGRST302", "PGRST303"];

// True for HTTP 401 or a PGRST30x code: sign the user out instead of throwing.
export function isAuthError(result: { status?: number; error: { code?: string } | null }): boolean {
  if (result.status === 401) {
    return true;
  }
  const code = result.error?.code;
  return code !== undefined && AUTH_ERROR_CODES.includes(code);
}

// True only for PostgREST's "JWT issued at future" (401, PGRST303): a token used in the second it
// was minted, which a later retry accepts (see app_docs/login.md).
export function isIssuedAtFuture(status: number, body: unknown): boolean {
  if (status !== 401 || typeof body !== "object" || body === null) {
    return false;
  }
  const { code, message } = body as { code?: unknown; message?: unknown };
  return code === "PGRST303" && typeof message === "string" && /issued at future/i.test(message);
}
