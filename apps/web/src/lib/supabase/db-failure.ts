import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAuthError } from "@/lib/auth-errors";
import type { DbError } from "@/lib/db-errors";
import { CURRENT_PATH_HEADER, sessionExpiredPath } from "@/lib/routes";

// The single way a loader, page or server action fails on a Supabase error. An auth error (the
// session is unusable) signs the user out through the proxy and sends them to login, back to the
// current path; any other error throws, as before.
export async function failOnDbError(
  result: { status?: number; error: DbError },
  what: string,
): Promise<never> {
  if (isAuthError(result)) {
    const current = (await headers()).get(CURRENT_PATH_HEADER);
    redirect(sessionExpiredPath(current));
  }
  throw new Error(`${what}: ${result.error.message}`);
}
