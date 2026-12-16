import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probeFetch } from "../tenant-agent/probe-fetch";
import { requireReadyWhenFlagged } from "../tenant-agent/require-local-stack";

// Test-only, local-only service role access for outbox.integration.test.ts (the outbox and
// claim_outbox are for the service role alone). Reads the API URL and the service role key from
// `yarn supabase status -o env`, never from an env file, and refuses any non-local URL, like
// apps/web/scripts/admin-set-plan.ts. Never logs a value.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const STATUS_TIMEOUT_MS = 20_000;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const ENV_LINE = /^([A-Z][A-Z0-9_]*)="?([^"]*)"?$/;

export type LocalServiceStack =
  { ready: true; url: string; serviceRoleKey: string } | { ready: false; reason: string };

function readStatusEnv(): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    execFile(
      "yarn",
      ["supabase", "status", "-o", "env"],
      { cwd: REPO_ROOT, timeout: STATUS_TIMEOUT_MS },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const env: Record<string, string> = {};
        for (const line of stdout.split(/\r?\n/)) {
          const match = ENV_LINE.exec(line.trim());
          if (match) {
            env[match[1] as string] = match[2] as string;
          }
        }
        resolve(env);
      },
    );
  });
}

function isLocalUrl(raw: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(raw).hostname);
  } catch {
    return false;
  }
}

async function probeLocalServiceStack(): Promise<LocalServiceStack> {
  const status = await readStatusEnv();
  if (!status?.API_URL || !status.SERVICE_ROLE_KEY) {
    return { ready: false, reason: "local Supabase is not running" };
  }
  if (!isLocalUrl(status.API_URL)) {
    return { ready: false, reason: "the Supabase API URL is not local" };
  }
  try {
    await probeFetch(`${status.API_URL}/auth/v1/health`);
  } catch {
    return { ready: false, reason: "the local Supabase API is not reachable" };
  }
  return { ready: true, url: status.API_URL, serviceRoleKey: status.SERVICE_ROLE_KEY };
}

export async function localServiceStack(): Promise<LocalServiceStack> {
  return requireReadyWhenFlagged(await probeLocalServiceStack(), "local-service-stack");
}
