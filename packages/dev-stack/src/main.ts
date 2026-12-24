// Root `yarn dev`: preflight, then local Supabase (status, start if needed, the running stack's
// signing key check, then pending migrations), then every service in SERVICES in one prefixed
// log stream. The only Supabase commands run here are `status`, `start` and
// `migration up --local`; Supabase is never stopped on exit.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { colorPrefix, createLinePrefixer } from "./prefix";
import {
  checkEnvFile,
  checkPortsFree,
  checkRunningStackKid,
  checkSigningKeys,
  formatProblems,
  kidOfJwk,
  MIGRATION_FAILED_HINT,
  parseEnvFile,
  type Problem,
  supabaseSteps,
} from "./preflight";
import {
  AGENT_ENV_FILE,
  AGENT_KEY_VAR,
  ENV_FILES,
  SERVICES,
  SIGNING_KEYS_FILE,
  SUPABASE_JWKS_URL,
} from "./services";
import { startServices } from "./supervisor";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const prefixWidth = Math.max("supabase".length, ...SERVICES.map((s) => s.name.length));
const supabasePrefix = colorPrefix("supabase", "green", prefixWidth);

function log(message: string): void {
  process.stdout.write(`${supabasePrefix} ${message}\n`);
}

function fail(problems: Problem[]): never {
  console.error(formatProblems(problems));
  process.exit(1);
}

function readOrNull(relativePath: string): string | null {
  try {
    return readFileSync(path.join(repoRoot, relativePath), "utf8");
  } catch {
    return null;
  }
}

function isPortListening(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (listening: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => finish(true));
    socket.on("timeout", () => finish(false));
    socket.on("error", () => finish(false));
  });
}

/** Runs `yarn supabase <args>` from the repo root with its output under the supabase prefix. */
function runSupabase(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("yarn", ["supabase", ...args], {
      cwd: repoRoot,
      env: { ...process.env, FORCE_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = createLinePrefixer(supabasePrefix, (line) => process.stdout.write(`${line}\n`));
    const err = createLinePrefixer(supabasePrefix, (line) => process.stderr.write(`${line}\n`));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => out.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => err.push(chunk));
    child.on("error", () => resolve(1));
    child.on("close", (code) => {
      out.flush();
      err.flush();
      resolve(code ?? 1);
    });
  });
}

async function staticPreflight(): Promise<string> {
  const problems: Problem[] = [];
  let agentJwk: string | undefined;
  for (const spec of ENV_FILES) {
    const content = readOrNull(spec.path);
    problems.push(...checkEnvFile(spec, content));
    if (spec.path === AGENT_ENV_FILE && content !== null) {
      agentJwk = parseEnvFile(content)[AGENT_KEY_VAR];
    }
  }
  problems.push(...checkSigningKeys(readOrNull(SIGNING_KEYS_FILE), agentJwk));

  const busy: number[] = [];
  for (const service of SERVICES) {
    if (await isPortListening(service.port)) busy.push(service.port);
  }
  problems.push(...checkPortsFree(busy));

  if (problems.length > 0) fail(problems);
  // Every check passed, so the agent JWK is set and has a kid.
  return kidOfJwk(agentJwk ?? "") ?? "";
}

async function startSupabase(): Promise<void> {
  log("starting local Supabase");
  const startCode = await runSupabase(["start"]);
  if (startCode !== 0) {
    log("yarn supabase start failed (is Docker running?)");
    process.exit(startCode);
  }
}

/** The running stack must publish the agent key's kid before anything is applied to it. */
async function checkStackSigningKey(agentKid: string): Promise<void> {
  let jwks: unknown;
  try {
    const response = await fetch(SUPABASE_JWKS_URL, { signal: AbortSignal.timeout(3000) });
    jwks = (await response.json()) as unknown;
  } catch {
    fail([
      {
        message: "the local Supabase auth service is not reachable on 54531",
        fix: "check `yarn supabase status` and the Docker containers, then try again",
      },
    ]);
  }
  const problems = checkRunningStackKid(agentKid, jwks);
  if (problems.length > 0) fail(problems);
}

async function migrateSupabase(): Promise<void> {
  log("applying pending local migrations");
  const migrateCode = await runSupabase(["migration", "up", "--local"]);
  if (migrateCode !== 0) {
    log(MIGRATION_FAILED_HINT);
    process.exit(migrateCode);
  }
}

async function ensureSupabase(agentKid: string): Promise<void> {
  const status = spawnSync("yarn", ["supabase", "status"], { cwd: repoRoot, stdio: "ignore" });
  const alreadyRunning = status.status === 0;
  if (alreadyRunning) log("local Supabase already running");

  for (const step of supabaseSteps(alreadyRunning)) {
    switch (step) {
      case "start":
        await startSupabase();
        break;
      case "check-signing-key":
        await checkStackSigningKey(agentKid);
        break;
      case "migrate":
        await migrateSupabase();
        break;
    }
  }
}

async function main(): Promise<void> {
  const agentKid = await staticPreflight();
  await ensureSupabase(agentKid);

  startServices(SERVICES, repoRoot);

  for (const service of SERVICES) {
    if (service.url) console.log(`${service.name}: ${service.url}`);
  }
  const names = SERVICES.map((s) => s.name).join(", ");
  console.log(`Ctrl+C stops ${names}; Supabase keeps running (\`yarn supabase stop\` to stop it)`);
}

void main();
