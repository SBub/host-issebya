import { createAdminClient } from "@/lib/supabase";

// Shared by the online eval CLIs. Exit 2: bad usage or setup. They read SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY from the app's env file, like the app itself: operator tools, never
// run from an ADW run against a hosted project.

export function usageError(message: string, usage: string): never {
  console.error(message);
  console.error(usage);
  process.exit(2);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function serviceClient(usage: string): ReturnType<typeof createAdminClient> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    usageError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set", usage);
  }
  return createAdminClient();
}

export function runMain(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
