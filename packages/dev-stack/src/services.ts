// Add a new local service (iCal sync worker, Stripe CLI webhook forwarding) as one more entry in
// SERVICES here. Nothing else needs to change. If it reads its own env file, add an EnvFileSpec
// for it to ENV_FILES too, in this same file.

export type ServiceColor = "cyan" | "magenta" | "yellow" | "green" | "blue";

export type ServiceSpec = {
  /** Log prefix, for example "web", "agent", "inngest". */
  name: string;
  color: ServiceColor;
  /** Repo-relative directory the command runs in. */
  cwd: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Checked free before anything starts. */
  port: number;
  /** Printed once the services are started. */
  url?: string;
};

export type EnvFileSpec = {
  /** Repo-relative path of the env file. */
  path: string;
  /** Variable names that must be set and non-empty. */
  required: string[];
};

/** Start order. */
export const SERVICES: ServiceSpec[] = [
  {
    name: "web",
    color: "cyan",
    cwd: "apps/web",
    command: "yarn",
    args: ["next", "dev", "--port", "3011"],
    // PORT is pinned so an inherited PORT (a shell export, ADW's .ports.env) cannot move it.
    env: { PORT: "3011", INNGEST_DEV: "1" },
    port: 3011,
    url: "http://localhost:3011",
  },
  {
    name: "agent",
    color: "magenta",
    cwd: "apps/guest-communication-agent",
    command: "yarn",
    args: ["next", "dev", "--port", "3005"],
    env: { INNGEST_DEV: "1" },
    port: 3005,
  },
  {
    name: "inngest",
    color: "yellow",
    // inngest-cli is a devDependency of the agent, so it runs from there.
    cwd: "apps/guest-communication-agent",
    command: "yarn",
    args: ["inngest", "dev", "-u", "http://localhost:3005/api/inngest", "--port", "8288"],
    port: 8288,
    url: "http://localhost:8288",
  },
];

export const WEB_ENV_FILE = "apps/web/.env.development";
export const AGENT_ENV_FILE = "apps/guest-communication-agent/.env.development";
export const AGENT_KEY_VAR = "SUPABASE_AGENT_JWT_PRIVATE_JWK";

export const ENV_FILES: EnvFileSpec[] = [
  {
    path: WEB_ENV_FILE,
    required: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
  },
  {
    path: AGENT_ENV_FILE,
    required: [
      "SUPABASE_URL",
      "SUPABASE_ANON_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
      AGENT_KEY_VAR,
      "OPENROUTER_API_KEY",
    ],
  },
];

export const SIGNING_KEYS_FILE = "supabase/signing_keys.json";
export const SUPABASE_JWKS_URL = "http://127.0.0.1:54531/auth/v1/.well-known/jwks.json";
