import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Reads the local Supabase stack from `yarn supabase status -o env`, so neither the integration
// test nor the admin script needs an env file. Never logs a value.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const STATUS_TIMEOUT_MS = 20_000;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const ENV_LINE = /^([A-Z][A-Z0-9_]*)=(.*)$/;

// Lines `KEY="value"` or `KEY=value`; anything else (blank lines, CLI notices) is ignored.
export function parseSupabaseStatusEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = ENV_LINE.exec(line.trim());
    if (!match) {
      continue;
    }
    const [, key, rawValue] = match as unknown as [string, string, string];
    const quoted = rawValue.length >= 2 && rawValue.startsWith('"') && rawValue.endsWith('"');
    env[key] = quoted ? rawValue.slice(1, -1) : rawValue;
  }
  return env;
}

// True only for a URL on this machine (127.0.0.1 or localhost); false for anything unparsable.
export function isLocalUrl(raw: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(raw).hostname);
  } catch {
    return false;
  }
}

// The status of the local stack, or null when it is not running or the CLI fails.
export function readSupabaseStatusEnv(): Promise<Record<string, string> | null> {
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
        const env = parseSupabaseStatusEnv(stdout);
        resolve(env.API_URL ? env : null);
      },
    );
  });
}
