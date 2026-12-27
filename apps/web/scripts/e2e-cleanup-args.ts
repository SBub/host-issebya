import { isLocalUrl } from "./local-supabase-env";

export const CLEANUP_USAGE = "usage: yarn workspace web e2e:cleanup --older-than-days <n>";

const WHOLE_NUMBER = /^\d{1,5}$/;

// Parses `--older-than-days <n>`, a whole number of days; 0 means all e2e data, also of a run in
// progress. Throws a usage error otherwise.
export function parseCleanupArgs(argv: readonly string[]): { olderThanDays: number } {
  const [flag, value] = argv;
  if (argv.length !== 2 || flag !== "--older-than-days" || !WHOLE_NUMBER.test(value ?? "")) {
    throw new Error(`--older-than-days must be a whole number, 0 or more\n${CLEANUP_USAGE}`);
  }
  return { olderThanDays: Number(value) };
}

// Throws unless the Supabase URL is on this machine or E2E_ALLOW_CLEANUP is exactly "staging".
export function assertCleanupAllowed(supabaseUrl: string, allow: string | undefined): void {
  if (!URL.canParse(supabaseUrl)) {
    throw new Error("refusing: NEXT_PUBLIC_SUPABASE_URL is not a URL");
  }
  if (!isLocalUrl(supabaseUrl) && allow !== "staging") {
    throw new Error("refusing a non-local Supabase: set E2E_ALLOW_CLEANUP to staging to allow it");
  }
}
