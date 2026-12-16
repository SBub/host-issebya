import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentSigningKey, readAgentSigningKey } from "@/tenant-agent/agent-token";
import { probeFetch } from "./probe-fetch";
import { requireReadyWhenFlagged } from "./require-local-stack";

// The local Supabase stack and the local agent signing key, for the integration test. Reads the
// API URL and anon key from `yarn supabase status -o env`, never the service role key, and only
// ever a local URL. Never logs a value.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SIGNING_KEYS_FILE = path.join(REPO_ROOT, "supabase", "signing_keys.json");
const STATUS_TIMEOUT_MS = 20_000;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const ENV_LINE = /^([A-Z][A-Z0-9_]*)="?([^"]*)"?$/;

export type LocalAgentStack =
  | { ready: true; url: string; anonKey: string; key: AgentSigningKey }
  | { ready: false; reason: string };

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

async function readLocalSigningKey(): Promise<AgentSigningKey | null> {
  try {
    const keys = JSON.parse(await readFile(SIGNING_KEYS_FILE, "utf8")) as unknown[];
    const first = Array.isArray(keys) ? keys[0] : undefined;
    if (!first) {
      return null;
    }
    return readAgentSigningKey({ SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify(first) });
  } catch {
    return null;
  }
}

async function probeLocalAgentStack(): Promise<LocalAgentStack> {
  const key = await readLocalSigningKey();
  if (!key) {
    return { ready: false, reason: "supabase/signing_keys.json is missing or holds no ES256 key" };
  }
  const status = await readStatusEnv();
  if (!status?.API_URL || !status.ANON_KEY) {
    return { ready: false, reason: "local Supabase is not running" };
  }
  if (!isLocalUrl(status.API_URL)) {
    return { ready: false, reason: "the Supabase API URL is not local" };
  }
  let jwks: { keys?: { kid?: string }[] };
  try {
    const response = await probeFetch(`${status.API_URL}/auth/v1/.well-known/jwks.json`);
    jwks = (await response.json()) as { keys?: { kid?: string }[] };
  } catch {
    return { ready: false, reason: "the local JWKS is not reachable" };
  }
  if (!(jwks.keys ?? []).some((published) => published.kid === key.kid)) {
    return {
      ready: false,
      reason:
        "the running stack does not publish the local key's kid; restart it (yarn supabase stop && yarn supabase start)",
    };
  }
  return { ready: true, url: status.API_URL, anonKey: status.ANON_KEY, key };
}

export async function localAgentStack(): Promise<LocalAgentStack> {
  return requireReadyWhenFlagged(await probeLocalAgentStack(), "local-stack");
}
