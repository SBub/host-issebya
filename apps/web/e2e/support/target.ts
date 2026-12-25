import { isLocalUrl, readSupabaseStatusEnv } from "../../scripts/local-supabase-env";

// What the suite runs against: the app (E2E_BASE_URL) and its Supabase. The service role key is used
// only by accounts.ts (users, login codes, a bookable e2e tenant) and by the cleanup script. No value is
// ever logged, and nothing under src/ imports this folder.

const DEFAULT_BASE_URL = "http://localhost:3000";

type Env = Record<string, string | undefined>;

export type E2eTarget = {
  // The origin of the app under test, without a trailing slash.
  baseUrl: string;
  // True when the app runs on this machine: only then does the suite build and start it.
  local: boolean;
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
};

function readBaseUrl(env: Env): string {
  const raw = env.E2E_BASE_URL || DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("E2E_BASE_URL is not a URL (example: http://localhost:3000)");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("E2E_BASE_URL must start with http:// or https://");
  }
  return url.origin;
}

// Whether a value is missing that the local stack may supply: never for a remote app or a hosted
// Supabase URL.
export function needsLocalStatus(env: Env): boolean {
  const complete =
    env.NEXT_PUBLIC_SUPABASE_URL &&
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY &&
    env.E2E_SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  return !complete && isLocalUrl(readBaseUrl(env)) && (!supabaseUrl || isLocalUrl(supabaseUrl));
}

// The target from the environment, completed from `yarn supabase status -o env` for a local run.
// `status` is null when the stack is not running.
export function resolveTarget(env: Env, status: Env | null): E2eTarget {
  const baseUrl = readBaseUrl(env);
  const local = isLocalUrl(baseUrl);
  const fallback = needsLocalStatus(env) ? status : null;
  if (needsLocalStatus(env) && !fallback) {
    throw new Error("local Supabase is not running: run `yarn supabase start` first");
  }

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL || fallback?.API_URL;
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || fallback?.ANON_KEY;
  const serviceRoleKey = env.E2E_SUPABASE_SERVICE_ROLE_KEY || fallback?.SERVICE_ROLE_KEY;
  if (supabaseUrl && isLocalUrl(supabaseUrl) !== local) {
    throw new Error(
      "refusing to mix a local app with a hosted Supabase, or the reverse: check E2E_BASE_URL and NEXT_PUBLIC_SUPABASE_URL",
    );
  }
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    throw new Error(
      "set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and E2E_SUPABASE_SERVICE_ROLE_KEY",
    );
  }
  return { baseUrl, local, supabaseUrl, anonKey, serviceRoleKey };
}

// Resolves the target once and keeps the values in process.env: Playwright's workers inherit them,
// so only the first process runs the status command.
export async function loadTarget(): Promise<E2eTarget> {
  const status = needsLocalStatus(process.env) ? await readSupabaseStatusEnv() : null;
  const target = resolveTarget(process.env, status);
  process.env.NEXT_PUBLIC_SUPABASE_URL = target.supabaseUrl;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = target.anonKey;
  process.env.E2E_SUPABASE_SERVICE_ROLE_KEY = target.serviceRoleKey;
  return target;
}
