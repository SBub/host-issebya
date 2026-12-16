// Pure preflight checks for root `yarn dev`. No I/O here: callers pass file contents (null when
// the file is missing) and payloads. Messages name files and variables only; they never contain
// a value, a key or a kid.
import path from "node:path";
import { parseEnv } from "node:util";

import {
  AGENT_ENV_FILE,
  AGENT_KEY_VAR,
  type EnvFileSpec,
  SERVICES,
  SIGNING_KEYS_FILE,
} from "./services";

export type Problem = { message: string; fix: string };

export const STACK_KEY_MISMATCH =
  "the stack was started with a different signing key; run supabase stop && supabase start";

/**
 * Logged when `migration up --local` fails. The local database is shared with ADW runs (worktrees
 * under trees/), so the hint warns about them before it names the destructive reset. It names
 * commands only; `yarn dev` never spawns `db reset`.
 */
export const MIGRATION_FAILED_HINT =
  "pending migrations failed to apply; read the output above. " +
  "A migration from an unmerged branch (an ADW run under trees/) can cause this. " +
  "Before `yarn supabase db reset`, check that no ADW run is active: a reset wipes the local " +
  "database that run is using. Reset only then, and only if you accept losing local data";

export type SupabaseStep = "start" | "check-signing-key" | "migrate";

/**
 * The local Supabase steps after `status`, in order: the running stack's signing key is checked
 * before any migration is applied, whether the stack was already running or just started.
 */
export function supabaseSteps(alreadyRunning: boolean): SupabaseStep[] {
  return alreadyRunning
    ? ["check-signing-key", "migrate"]
    : ["start", "check-signing-key", "migrate"];
}

export function parseEnvFile(content: string): Record<string, string> {
  // Node 24's parseEnv reads `NAME=   ` (blanks only) as the whole next line, so trailing blanks
  // are stripped first.
  const parsed = parseEnv(content.replace(/[ \t]+$/gm, "")) as Record<string, string | undefined>;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === "string") out[name] = value;
  }
  return out;
}

function fixForVariable(name: string, examplePath: string): string {
  if (name === "OPENROUTER_API_KEY") {
    return `get an API key from OpenRouter (https://openrouter.ai/keys) and set it (see ${examplePath})`;
  }
  if (name === AGENT_KEY_VAR) {
    return `copy the key object from ${SIGNING_KEYS_FILE} into it, single-quoted (see ${examplePath})`;
  }
  if (name.startsWith("SUPABASE_") || name.startsWith("NEXT_PUBLIC_SUPABASE_")) {
    return `\`yarn supabase status\` prints the local values (see ${examplePath})`;
  }
  return `set it (see ${examplePath})`;
}

export function checkEnvFile(spec: EnvFileSpec, content: string | null): Problem[] {
  const dir = path.posix.dirname(spec.path);
  const examplePath = `${dir}/.env.example`;
  if (content === null) {
    return [
      {
        message: `${spec.path} is missing`,
        fix: `copy ${examplePath} to ${spec.path} and fill it in (see the app README)`,
      },
    ];
  }
  const env = parseEnvFile(content);
  const problems: Problem[] = [];
  for (const name of spec.required) {
    const value = env[name];
    if (value === undefined || value.trim() === "") {
      problems.push({
        message: `${name} is not set in ${spec.path}`,
        fix: fixForVariable(name, examplePath),
      });
    }
  }
  return problems;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function kidOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const kid = (value as { kid?: unknown }).kid;
  return typeof kid === "string" && kid !== "" ? kid : null;
}

export function kidOfJwk(raw: string): string | null {
  return kidOf(parseJson(raw));
}

const SIGNING_KEYS_FIX =
  `echo '[]' > ${SIGNING_KEYS_FILE} && yarn supabase gen signing-key --algorithm ES256, ` +
  `then yarn supabase stop && yarn supabase start, and copy the key object into ${AGENT_ENV_FILE} (${AGENT_KEY_VAR})`;

export function checkSigningKeys(
  signingKeysContent: string | null,
  agentJwk: string | undefined,
): Problem[] {
  if (signingKeysContent === null) {
    return [{ message: `${SIGNING_KEYS_FILE} is missing`, fix: SIGNING_KEYS_FIX }];
  }
  const keys = parseJson(signingKeysContent);
  if (!Array.isArray(keys) || keys.length === 0) {
    return [{ message: `${SIGNING_KEYS_FILE} holds no key`, fix: SIGNING_KEYS_FIX }];
  }
  if (agentJwk === undefined || agentJwk.trim() === "") return [];

  const agentKid = kidOfJwk(agentJwk);
  if (agentKid === null) {
    return [
      {
        message: `${AGENT_KEY_VAR} is not a JWK with a "kid"`,
        fix: `copy the key object from ${SIGNING_KEYS_FILE} into ${AGENT_ENV_FILE}, single-quoted`,
      },
    ];
  }
  if (!keys.some((key) => kidOf(key) === agentKid)) {
    return [
      {
        message: `${AGENT_KEY_VAR} does not match any key in ${SIGNING_KEYS_FILE} (kid differs)`,
        fix: `copy the key object from ${SIGNING_KEYS_FILE} into ${AGENT_ENV_FILE}`,
      },
    ];
  }
  return [];
}

export function checkRunningStackKid(agentKid: string, jwks: unknown): Problem[] {
  const keys =
    typeof jwks === "object" && jwks !== null ? (jwks as { keys?: unknown }).keys : undefined;
  if (Array.isArray(keys) && keys.some((key) => kidOf(key) === agentKid)) return [];
  return [
    {
      message: STACK_KEY_MISMATCH,
      fix: "yarn supabase stop && yarn supabase start (this drops local sessions, not data)",
    },
  ];
}

export function checkPortsFree(busy: number[]): Problem[] {
  return busy.map((port) => {
    const service = SERVICES.find((s) => s.port === port);
    const owner = service ? `${service.name} ` : "";
    return {
      message: `port ${port} (${owner}service) is already in use; another \`yarn dev\` is probably running`,
      fix: "stop the other `yarn dev` (or whatever holds the port) and try again",
    };
  });
}

export function formatProblems(problems: Problem[]): string {
  const lines = ["yarn dev preflight failed:"];
  for (const problem of problems) {
    lines.push(`- ${problem.message}`, `  fix: ${problem.fix}`);
  }
  return lines.join("\n");
}
