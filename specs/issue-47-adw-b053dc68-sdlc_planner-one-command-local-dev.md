# Chore: One command to run the whole app locally (yarn dev)

## Metadata

issue_number: `47`
adw_id: `b053dc68`
issue_json: `{"number":47,"title":"One command to run the whole app locally (yarn dev)"}`

## Chore Description

Running the multi-tenant app locally today takes several terminals: `yarn workspace web dev`
(3011), the agent app (`next dev --port 3005` with `INNGEST_DEV=1`), the Inngest Dev Server
(`yarn inngest dev -u http://localhost:3005/api/inngest`, UI on 8288), and a running local
Supabase. Root `yarn dev` runs `turbo run dev`, and the agent's `dev` script
(`apps/guest-communication-agent/scripts/dev.ts`) also starts the old WhatsApp tooling (webhook
gateway on 3010, ngrok). This chore makes root `yarn dev` the one command for the multi-tenant
app:

1. Preflight checks, before anything starts, each failing with a clear message and a non-zero
   exit, never printing a value:
   - `apps/web/.env.development` and `apps/guest-communication-agent/.env.development` exist.
   - each holds its required variables (names only in messages).
   - `supabase/signing_keys.json` exists, is a JSON array with at least one key.
   - `SUPABASE_AGENT_JWT_PRIVATE_JWK` parses as a JWK with a `kid`, and that `kid` equals the
     `kid` of a key in `supabase/signing_keys.json` (compare the `kid` only).
   - `OPENROUTER_API_KEY` is set (part of the agent's required variables).
   - ports 3011, 3005 and 8288 are free (otherwise "another `yarn dev` is probably running").
2. Supabase: `yarn supabase status`; if not running, `yarn supabase start`. Then
   `yarn supabase migration up --local` (applies pending local migrations, never a reset). When
   the stack is running, fetch `http://127.0.0.1:54531/auth/v1/.well-known/jwks.json` and check
   that one published key has the `kid` of `SUPABASE_AGENT_JWT_PRIVATE_JWK`; on a mismatch print
   `the stack was started with a different signing key; run supabase stop && supabase start` and
   exit non-zero. Never `db reset`, `--linked`, `--db-url`, `link` or `db push`.
3. Start web (3011), agent (3005, `INNGEST_DEV=1`) and the Inngest Dev Server (8288, pointed at
   `http://localhost:3005/api/inngest`) as one combined log stream with a colored prefix per
   service (`web`, `agent`, `inngest`, and `supabase` for the Supabase steps).
4. Ctrl+C (SIGINT/SIGTERM) stops every process this command started (whole process groups) and
   never stops Supabase. If any service exits on its own, the others are stopped too.
5. The WhatsApp tooling moves behind an explicit opt-in: root `yarn dev:whatsapp` runs the
   existing `scripts/dev.ts` unchanged in behaviour.
6. One place to add a future service (iCal sync worker, Stripe CLI forwarding): the `SERVICES`
   array in `packages/dev-stack/src/services.ts`. Documented in the README and the package
   README.
7. Single-app commands stay: `yarn dev:web`, `yarn dev:agent`.
8. Docs: root README gets a short "Run locally" section; app docs that describe starting the
   apps by hand point to `yarn dev`; `.adw/project.md` and `docs/conditional-docs.md` learn the
   new workspace and port 8288.

Design choice: the orchestrator lives in a new small workspace `packages/dev-stack` (not in root
`scripts/`), because the root has no test runner and the issue asks for tests on the preflight
logic; a workspace gets `typecheck` and `test` through Turborepo and lefthook like every other
one. It uses only Node built-ins (`node:child_process`, `node:util` `parseEnv` and `styleText`,
`node:net`, `fetch`), so no `concurrently` dependency: the existing `scripts/dev.ts` already
proves the detached-process-group kill pattern on this machine, and sequencing preflight, then
Supabase, then the services is simpler in one script.

## Relevant Files

Use these files to resolve the chore:

- `README.md` - gets the "Run locally" section (`yarn dev`, `yarn dev:web`, `yarn dev:agent`,
  `yarn dev:whatsapp`, how to stop Supabase, where to add a service).
- `AGENTS.md` - repo rules (yarn only, four-file doc convention per workspace, ports section;
  add 8288 and the note that `yarn dev` is the local entry point).
- `.adw/project.md` - ADW profile: add the `dev-stack` workspace row (ADW may start: never),
  add port 8288 under Ports, and under Protected say ADW never runs root `yarn dev` or
  `yarn dev:whatsapp` (they start dev servers). Keep the nine headings and their order.
- `docs/conditional-docs.md` - add a `packages/dev-stack` section and the new app doc entry;
  update the `feature-9e5b865a-dev-gateway-tunnel-adoption.md` condition text that says
  "`yarn dev`" to "`yarn dev:whatsapp`".
- `package.json` (root) - `dev` becomes the orchestrator; add `dev:web`, `dev:agent`,
  `dev:whatsapp`.
- `turbo.json` - the `dev` task stays (workspace `dev` scripts still exist); nothing else needed
  unless `dev-stack#test` needs settings (it does not: pure unit tests).
- `knip.json` - add a `packages/dev-stack` workspace with its entry (`src/main.ts`) and tests.
- `lefthook.yml` - read only: confirms the new workspace's typecheck and tests run on commit and
  push through turbo.
- `apps/guest-communication-agent/package.json` - `dev` becomes plain
  `next dev --port 3005` (Next loads `.env.development` itself); the old
  `tsx --env-file=.env.development scripts/dev.ts` moves to `dev:whatsapp`.
- `apps/guest-communication-agent/scripts/dev.ts` - unchanged code; it is now only reached via
  `dev:whatsapp`. Read to reuse its `killGroup` / detached pattern.
- `apps/guest-communication-agent/scripts/dev-adoption.ts` - read for the `isPortListening`
  probe pattern to copy (not import: cross-workspace imports of scripts are not a thing here).
- `apps/guest-communication-agent/src/tenant-agent/agent-token.ts` - how
  `SUPABASE_AGENT_JWT_PRIVATE_JWK` is parsed (`kid` required); preflight mirrors only the `kid`
  extraction and never echoes the value.
- `apps/guest-communication-agent/tests/tenant-agent/local-stack.ts` - existing JWKS `kid`
  comparison against the running stack; the preflight does the same against a fixed local URL.
- `apps/guest-communication-agent/src/lib/supabase.ts` - shows `SUPABASE_URL`,
  `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are required by the agent (the sweepers use the
  service role client).
- `apps/guest-communication-agent/.env.example`, `apps/web/.env.example` - the variable names
  the preflight requires (read names only).
- `apps/web/package.json` - its `dev` script (`next dev --port ${PORT:-3011}`); the orchestrator
  passes `PORT=3011` explicitly so an inherited `PORT` (for example from `.ports.env`) cannot
  move it.
- `apps/web/src/lib/env.ts`, `apps/web/src/lib/agent-events.ts` - web needs
  `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `INNGEST_DEV=1` locally (the
  orchestrator sets `INNGEST_DEV=1` in the process env of web and agent, which Next gives
  priority over `.env.development`).
- `apps/guest-communication-agent/README.md` - "Setup and running" points to root `yarn dev`.
- `apps/web/README.md` - step 3 (`yarn workspace web dev`) mentions `yarn dev` for the whole app
  and `yarn dev:web` for this app alone.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` - "Local setup": step 4
  (`INNGEST_DEV=1` in web env) is now done by `yarn dev`; add a step 5 "run `yarn dev`" and
  mention the preflight `kid` checks.
- `apps/web/app_docs/guest-messages.md` - "Configuration": note that `yarn dev` sets
  `INNGEST_DEV=1` for web and agent.
- `apps/guest-communication-agent/app_docs/feature-9e5b865a-dev-gateway-tunnel-adoption.md` -
  add a dated note at the top: the WhatsApp stack now starts with `yarn dev:whatsapp`; where the
  doc says `yarn dev`, read `yarn dev:whatsapp`.
- `supabase/config.toml` - read only: API port 54531 (JWKS URL), `signing_keys_path`.
- `packages/pricing/package.json`, `packages/pricing/AGENTS.md` - model for a minimal
  `packages/*` workspace.
- `apps/guest-communication-agent/vitest.config.ts`, `apps/web/vitest.config.ts` - model for the
  new package's vitest config.
- `docs/design/multi-tenant.md` - build plan context (M1.2 to M1.4, M3, M4); no decision changes.

### New Files

- `packages/dev-stack/package.json` - name `dev-stack`, private, `type: module`; scripts
  `dev` (`tsx src/main.ts`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`); devDependencies
  added with `yarn workspace dev-stack add -D typescript vitest tsx @types/node` (same majors as
  the apps).
- `packages/dev-stack/tsconfig.json` - extends `../../tsconfig.base.json`, `types: ["node"]`,
  `include: ["src"]`.
- `packages/dev-stack/vitest.config.ts` - `environment: "node"`, `include: ["src/**/*.unit.test.ts"]`.
- `packages/dev-stack/src/services.ts` - THE one place to add a service: the `ServiceSpec` type
  and the `SERVICES` array, plus `ENV_FILES` (the env file path and required variable names per
  app). Also the constants `SUPABASE_JWKS_URL = "http://127.0.0.1:54531/auth/v1/.well-known/jwks.json"`
  and `SIGNING_KEYS_FILE = "supabase/signing_keys.json"`.
- `packages/dev-stack/src/preflight.ts` - pure checks returning `Problem[]` (`{ message, fix }`),
  no I/O of its own: inputs are file contents (or `null` when missing) and payloads.
- `packages/dev-stack/src/preflight.unit.test.ts` - Vitest tests for every preflight failure and
  the happy path, and that no message ever contains a value.
- `packages/dev-stack/src/supervisor.ts` - spawns the services (detached, own process group),
  prefixes each output line with a colored `[name]`, stops all groups on SIGINT/SIGTERM or on the
  first child exit.
- `packages/dev-stack/src/prefix.ts` - pure line splitter/prefixer (`createLinePrefixer`) used by
  the supervisor, so partial chunks never interleave mid-line.
- `packages/dev-stack/src/prefix.unit.test.ts` - Vitest tests for the line prefixer.
- `packages/dev-stack/src/main.ts` - entry: read files, run preflight, Supabase steps, JWKS
  check, port checks, start the supervisor, print the URLs.
- `packages/dev-stack/README.md`, `packages/dev-stack/AGENTS.md`, `packages/dev-stack/CLAUDE.md`
  (just `@AGENTS.md`) - the four-file convention (no `ENGINEERING.md`, not enough depth).
- `packages/dev-stack/app_docs/one-command-local-dev.md` - feature doc (written in the document
  phase, but list it here so the index entry has a target).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the `packages/dev-stack` workspace skeleton

- Write `packages/dev-stack/package.json`:
  ```json
  {
    "name": "dev-stack",
    "version": "0.1.0",
    "description": "Root `yarn dev`: preflight checks, local Supabase, and every dev service in one log stream.",
    "private": true,
    "type": "module",
    "scripts": {
      "dev": "tsx src/main.ts",
      "typecheck": "tsc --noEmit",
      "test": "vitest run"
    }
  }
  ```
- Run `yarn workspace dev-stack add -D typescript@^5.9.3 vitest@^4.1.10 tsx@^4.23.1 @types/node@^26.1.1`
  (never npm/npx). This updates `yarn.lock`.
- `tsconfig.json`: `{ "extends": "../../tsconfig.base.json", "compilerOptions": { "types": ["node"], "lib": ["ES2023"] }, "include": ["src", "vitest.config.ts"] }`.
- `vitest.config.ts`: `defineConfig({ test: { environment: "node", include: ["src/**/*.unit.test.ts"] } })`.
- No `lint` script, like `packages/pricing`: the shared base config needs the
  `eslint-config-next` import plugin (`import/no-cycle`), which a non-Next package does not
  load. Say so in `packages/dev-stack/AGENTS.md`.

### 2. Write the service registry `packages/dev-stack/src/services.ts`

- Types:
  ```ts
  export type ServiceSpec = {
    name: string; // log prefix: "web" | "agent" | "inngest" | ...
    color: "cyan" | "magenta" | "yellow" | "green" | "blue";
    cwd: string; // repo-relative directory to run in
    command: string; // "yarn"
    args: string[];
    env?: Record<string, string>;
    port: number; // checked free before start, printed as a URL after
    url?: string; // printed once started
  };
  export type EnvFileSpec = { path: string; required: string[] };
  ```
- `SERVICES` (order is start order):
  - `web`: cwd `apps/web`, `yarn next dev --port 3011`, env `{ PORT: "3011", INNGEST_DEV: "1" }`,
    port 3011, url `http://localhost:3011`.
  - `agent`: cwd `apps/guest-communication-agent`, `yarn next dev --port 3005`, env
    `{ INNGEST_DEV: "1" }`, port 3005.
  - `inngest`: cwd `apps/guest-communication-agent` (where `inngest-cli` is installed),
    `yarn inngest dev -u http://localhost:3005/api/inngest --port 8288`, port 8288, url
    `http://localhost:8288`.
  - A top-of-file comment: "Add a new local service (iCal sync worker, Stripe CLI webhook
    forwarding) as one more entry here. Nothing else needs to change." Plain style, no
    em-dashes.
- `ENV_FILES`:
  - `apps/web/.env.development`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
  - `apps/guest-communication-agent/.env.development`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
    `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_AGENT_JWT_PRIVATE_JWK`, `OPENROUTER_API_KEY`.
  - A new service with its own env file adds its `EnvFileSpec` here too (same file, same place).
- Constants: `AGENT_ENV_FILE`, `AGENT_KEY_VAR = "SUPABASE_AGENT_JWT_PRIVATE_JWK"`,
  `SIGNING_KEYS_FILE = "supabase/signing_keys.json"`,
  `SUPABASE_JWKS_URL = "http://127.0.0.1:54531/auth/v1/.well-known/jwks.json"`.

### 3. Write the pure preflight `packages/dev-stack/src/preflight.ts`

- `export type Problem = { message: string; fix: string }`. Messages name files and variable
  names only. Never interpolate a value, a key or a `kid`.
- `parseEnvFile(content: string): Record<string, string>` using `util.parseEnv` from `node:util`
  (Node 24). Must handle a single-quoted JSON value (the JWK line).
- `checkEnvFile(spec: EnvFileSpec, content: string | null): Problem[]`:
  - `null` -> `{ message: "<path> is missing", fix: "copy <dir>/.env.example to <path> and fill it in (see the app README)" }`.
  - each required name absent or empty (after trim) -> one problem
    `"<name> is not set in <path>"`, fix pointing to `.env.example`; for `OPENROUTER_API_KEY`
    the fix says to get a key from OpenRouter; for `SUPABASE_*` the fix says
    `yarn supabase status` prints the local values.
- `kidOfJwk(raw: string): string | null`: JSON object with a non-empty string `kid`, else `null`.
- `checkSigningKeys(signingKeysContent: string | null, agentJwk: string | undefined): Problem[]`:
  - `null` -> `supabase/signing_keys.json is missing`, fix:
    `echo '[]' > supabase/signing_keys.json && yarn supabase gen signing-key --algorithm ES256`,
    then `yarn supabase stop && yarn supabase start` and copy the key object into the agent env.
  - not JSON / not an array / empty array -> `supabase/signing_keys.json holds no key`, same fix.
  - `agentJwk` undefined or empty: return no extra problem (already reported by `checkEnvFile`).
  - `kidOfJwk(agentJwk)` is `null` -> `SUPABASE_AGENT_JWT_PRIVATE_JWK is not a JWK with a "kid"`.
  - no array entry whose `kid` equals it -> `SUPABASE_AGENT_JWT_PRIVATE_JWK does not match any key in supabase/signing_keys.json (kid differs)`,
    fix: copy the key object from `supabase/signing_keys.json` into
    `apps/guest-communication-agent/.env.development`.
- `checkRunningStackKid(agentKid: string, jwks: unknown): Problem[]`: if `jwks.keys` is not an
  array or no entry has `kid === agentKid` -> message exactly
  `the stack was started with a different signing key; run supabase stop && supabase start`
  (fix: `yarn supabase stop && yarn supabase start`; this drops local sessions, not data).
- `checkPortsFree(busy: number[]): Problem[]`: one problem per busy port naming the service,
  fix: "stop the other `yarn dev` (or whatever holds the port) and try again".
- `formatProblems(problems: Problem[]): string` - one block, each line `- message` then
  `  fix: ...`, preceded by `yarn dev preflight failed:`.

### 4. Write `packages/dev-stack/src/prefix.ts`

- `createLinePrefixer(prefix: string, write: (line: string) => void)` returning
  `{ push(chunk: string): void; flush(): void }`: buffers partial lines, writes each complete
  line as `${prefix} ${line}`, `flush` writes a trailing partial line.
- `colorPrefix(name, color, width)`: pads names to the widest service name, colors with
  `styleText` from `node:util` (`styleText` honours `NO_COLOR` and non-TTY output).

### 5. Write `packages/dev-stack/src/supervisor.ts`

- `startServices(specs: ServiceSpec[], repoRoot: string): void`:
  - For each spec: `spawn(command, args, { cwd: path.join(repoRoot, spec.cwd), env: { ...process.env, ...spec.env, FORCE_COLOR: "1" }, detached: true, stdio: ["ignore", "pipe", "pipe"] })`.
    `detached: true` puts each child in its own process group so `process.kill(-pid, signal)`
    reaches the grandchildren `yarn` and `next` spawn (same pattern as
    `apps/guest-communication-agent/scripts/dev.ts`).
  - Pipe stdout and stderr through `createLinePrefixer` with the colored prefix.
  - `killGroup(child, signal)` swallowing ESRCH.
  - SIGINT/SIGTERM handler: set `shuttingDown`, signal every group with SIGINT then, after 5
    seconds, SIGKILL any group still alive; exit 0 once every child has exited. A second Ctrl+C
    sends SIGKILL right away.
  - First child `exit` while not shutting down: print `[name] exited (code N); stopping the
others`, stop the rest the same way, exit with that code (non-zero if it was null).
  - Never touches Supabase.
- Add a `// eslint-disable` comment is not needed (no lint script), but keep spawn args as
  arrays, never a shell string.

### 6. Write the entry `packages/dev-stack/src/main.ts`

- `repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")`.
- Step A, static preflight: read each `ENV_FILES` file (missing -> `null`), read
  `supabase/signing_keys.json`; collect problems from `checkEnvFile` and `checkSigningKeys`;
  check ports with a local `isPortListening(port)` (TCP connect to 127.0.0.1, 500 ms, copied
  from `dev-adoption.ts`) and `checkPortsFree`. Any problem -> `console.error(formatProblems(...))`,
  `process.exit(1)`.
- Step B, Supabase (output through a `supabase` prefixer, run from `repoRoot`):
  - `yarn supabase status` (output discarded, exit code only). 0 -> "local Supabase already
    running". Otherwise `yarn supabase start` (streamed); non-zero -> print "yarn supabase start
    failed (is Docker running?)" and exit with its code.
  - `yarn supabase migration up --local` (streamed); non-zero -> print the hint "pending
    migrations failed to apply; read the output above. `yarn supabase db reset` rebuilds the
    local database if you accept losing local data" (a hint only; the script never runs it)
    and exit non-zero.
  - Fetch `SUPABASE_JWKS_URL` (3 s timeout). Unreachable -> problem "the local Supabase auth
    service is not reachable on 54531". Else `checkRunningStackKid(kid, payload)`; a problem ->
    print and exit 1.
- Step C: `startServices(SERVICES, repoRoot)`, then print one line per service with a `url`,
  plus "Ctrl+C stops web, agent and inngest; Supabase keeps running (`yarn supabase stop` to stop
  it)".
- Only the commands listed above touch Supabase. No `db reset`, `--linked`, `--db-url`, `link`
  or `db push` anywhere in the package (the review greps for them).

### 7. Write the tests (see Test Coverage)

- `packages/dev-stack/src/preflight.unit.test.ts` and `packages/dev-stack/src/prefix.unit.test.ts`.
- Generate a throwaway ES256 JWK in the test with `generateKeyPairSync("ec", { namedCurve: "P-256" })`
  and `export({ format: "jwk" })`, adding a `kid`, so no key material is committed.

### 8. Rewire the root and agent scripts

- Root `package.json` scripts:
  - `"dev": "yarn workspace dev-stack dev"` (replaces `turbo run dev`).
  - `"dev:web": "yarn workspace web dev"`.
  - `"dev:agent": "yarn workspace guest-communication-agent dev"`.
  - `"dev:whatsapp": "yarn workspace guest-communication-agent dev:whatsapp"`.
  - Keep `dev:webhook-gateway` as is (`dev.ts` spawns it).
- `apps/guest-communication-agent/package.json`:
  - `"dev": "INNGEST_DEV=1 next dev --port 3005"` (agent alone; Next loads `.env.development`).
  - `"dev:whatsapp": "tsx --env-file=.env.development scripts/dev.ts"` (the old `dev`, unchanged
    behaviour: Supabase, next, inngest, gateway, ngrok).
- `knip.json`: add
  ```json
  "packages/dev-stack": {
    "entry": ["src/main.ts", "src/**/*.unit.test.ts"],
    "project": ["src/**/*.ts"]
  }
  ```
  Keep `"ignoreBinaries": ["ngrok"]`; add `"inngest"` only if knip reports it as an unlisted
  binary (it is a devDependency of the agent, run with that cwd, so it should not).

### 9. Workspace docs for `packages/dev-stack`

- `README.md`: what `yarn dev` does (preflight list, Supabase steps, services and ports, Ctrl+C
  behaviour), and "Adding a service: add one entry to `SERVICES` in `src/services.ts` (and its
  `EnvFileSpec` in `ENV_FILES` if it has its own env file)".
- `AGENTS.md` (rules only): never print an env value, a key or a `kid`; the only Supabase
  commands allowed are `status`, `start` and `migration up --local`; never stop Supabase on
  exit; spawn with argument arrays and `detached: true`; keep preflight logic pure and tested in
  `preflight.ts`; no lint script (reason above); ADW never runs `yarn dev`.
- `CLAUDE.md`: exactly `@AGENTS.md`.

### 10. Update the repo docs

- Root `README.md`: add "## Run locally" after "Setup":
  - prerequisites: Docker running, `supabase/signing_keys.json`, the two app
    `.env.development` files (from each `.env.example`).
  - `yarn dev`: preflight, then local Supabase (started if needed, pending migrations applied),
    web http://localhost:3011, agent on 3005, Inngest Dev Server http://localhost:8288; one log
    stream; Ctrl+C stops all of it except Supabase; `yarn supabase stop` stops the database.
  - one app alone: `yarn dev:web`, `yarn dev:agent`.
  - WhatsApp tooling (ngrok, webhook gateway, Twilio): `yarn dev:whatsapp`.
  - "Adding a service": one entry in `packages/dev-stack/src/services.ts`.
  - Add `packages/dev-stack` to "Layout".
- `AGENTS.md` "Ports": add "8288 is the Inngest Dev Server that `yarn dev` starts"; one line
  that root `yarn dev` is the local entry point and `yarn dev:whatsapp` the WhatsApp opt-in.
- `.adw/project.md`:
  - Workspaces table: row `dev-stack | packages/dev-stack | none (it is root yarn dev) | - | - | - | never`
    and a bullet: root `yarn dev` starts web, agent and Inngest; ADW never runs it.
  - Ports: add 8288 (Inngest Dev Server, started by `yarn dev`; ADW never starts it).
  - Protected: "Never run root `yarn dev`, `yarn dev:agent` or `yarn dev:whatsapp` (they start
    dev servers)".
  - Do not rename or reorder the nine headings.
- `docs/conditional-docs.md`:
  - New section `## packages/dev-stack` (before `## packages/pricing` or after it, consistent
    with the file): `packages/dev-stack/AGENTS.md` always; `packages/dev-stack/app_docs/one-command-local-dev.md`
    with conditions: when changing root `yarn dev`, its preflight or Supabase steps; when adding
    a local service (iCal worker, Stripe CLI); when `yarn dev` refuses to start with a signing
    key or port message.
  - In the `feature-9e5b865a-dev-gateway-tunnel-adoption.md` entry, replace "`yarn dev`" with
    "`yarn dev:whatsapp`".
- `apps/web/README.md`: step 3 says `yarn dev` (whole app, from the root) or `yarn dev:web`
  (this app alone).
- `apps/guest-communication-agent/README.md` "Setup and running": "`yarn dev` at the root
  runs this app with the web app, Inngest and Supabase; `yarn dev:whatsapp` adds the WhatsApp
  tooling".
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` "Local setup": step 4
  becomes "`yarn dev` sets `INNGEST_DEV=1` for web and agent"; add step 5 "`yarn dev` from the
  root; its preflight checks the `kid` against `signing_keys.json` and the running stack".
- `apps/web/app_docs/guest-messages.md` "Configuration": `yarn dev` sets `INNGEST_DEV=1`;
  `apps/web/.env.development` needs it only when running `yarn dev:web` with a hand-started
  Inngest.
- `apps/guest-communication-agent/app_docs/feature-9e5b865a-dev-gateway-tunnel-adoption.md`:
  add a dated note under the existing one: "2026-12-16 (issue 47): this stack now starts with
  `yarn dev:whatsapp`; root `yarn dev` no longer starts the gateway or ngrok. Where this doc
  says `yarn dev`, read `yarn dev:whatsapp`."
- No em-dashes in any added line (checked by the last validation command).

### 11. Manual check (owner, not ADW)

- ADW must not run `yarn dev` (Protected: no dev servers). Record in the PR body the owner's
  acceptance steps: from a fresh terminal with Docker running, `yarn dev`; open
  http://localhost:3011 and http://localhost:8288 (Apps lists `guest-communication-agent` with
  its functions); Ctrl+C; `lsof -iTCP:3011 -iTCP:3005 -iTCP:8288 -sTCP:LISTEN` prints nothing;
  `yarn supabase status` still reports running. Then each failure: rename an env file, blank a
  variable, `echo '[]' > supabase/signing_keys.json` (restore after), and edit the `kid` in the
  agent env; each must print a clear message and exit non-zero.

### 12. Run the Validation Commands

- Run every command below; all must pass.

## Test Coverage

- `packages/dev-stack/src/preflight.unit.test.ts` (Vitest unit, `*.unit.test.ts` layer). Fails
  without this change because the module does not exist; catches regressions in the preflight
  that nothing covers today:
  - missing web env file and missing agent env file -> one problem each, naming the path.
  - each required variable missing or empty (including `OPENROUTER_API_KEY` and
    `SUPABASE_AGENT_JWT_PRIVATE_JWK`) -> one problem naming the variable.
  - `parseEnvFile` reads a single-quoted JSON JWK line correctly.
  - `signing_keys.json` missing, not JSON, not an array, and `[]` -> "holds no key" / "missing".
  - agent JWK without `kid` -> problem; `kid` not in the file -> mismatch problem; `kid` in the
    file (second entry) -> no problem.
  - `checkRunningStackKid`: matching JWKS -> no problem; JWKS without the `kid`, empty `keys`,
    malformed payload -> the exact message
    `the stack was started with a different signing key; run supabase stop && supabase start`.
  - `checkPortsFree([3005])` -> a problem naming `agent` and 3005.
  - secrecy: across all failing cases, `formatProblems` output contains neither the JWK `d`, the
    whole JWK string, the `kid`, nor the fake `OPENROUTER_API_KEY` value.
  - a happy path with every input valid returns `[]`.
  - `main.ts` exits non-zero on any problem; that wiring is a two-line `if`, covered by the
    owner's manual check in step 11 rather than a spawned-process test (which would need the
    real ports and Supabase).
- `packages/dev-stack/src/prefix.unit.test.ts` (Vitest unit): chunks split mid-line produce
  whole prefixed lines only; `flush` emits the trailing partial line; catches interleaved,
  half-prefixed log lines in the combined stream.
- No pgTAP or integration test: no schema change, and starting real dev servers is outside what
  ADW may run. No E2E (none exists, and no UI changes).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn install --immutable` - the lockfile matches the new workspace and its devDependencies.
- `yarn turbo run typecheck --filter=./packages/dev-stack --filter=./apps/guest-communication-agent --filter=./apps/web` - the new package and the two touched apps typecheck.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint of the apps whose `package.json` changed (`dev-stack` has no lint script, by design).
- `yarn prettier --check .` - formatting of every new and changed file, docs included.
- `yarn knip` - the new workspace's entries are declared, nothing unused (no stray exports, no unused devDependency).
- `yarn turbo run test --filter=./packages/dev-stack` - the new preflight and prefixer unit tests pass.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - the apps' tests still pass after the script changes (integration tests skip if Supabase is not running).
- `yarn turbo run build` - unfiltered build (root `package.json` changed), proves nothing in the pipeline depended on root `dev` being `turbo run dev`.
- `grep -rnE "db reset|--linked|--db-url|supabase link|db push" packages/dev-stack/src` - must print nothing (the orchestrator never runs a forbidden Supabase command; a hint string mentioning `db reset` is in the message text, so if the grep hits only that message line, confirm by eye that it is a printed hint and not a spawned command).
- `! git diff origin/develop -- . | grep '^+' | grep "$(printf '\342\200\224')"` - succeeds only when no added line contains an em-dash (U+2014); older lines outside this change are not judged.

## Notes

- Never run `yarn dev`, `yarn dev:agent`, `yarn dev:web` or `yarn dev:whatsapp` during the ADW
  run: the profile forbids dev servers. The end-to-end acceptance (ports respond, Inngest lists
  functions, ports free after Ctrl+C) is the owner's manual check in step 11.
- `supabase migration up --local` runs on every `yarn dev`, not only after a fresh start: it is
  idempotent and picks up migrations pulled since the stack started. It never resets data.
- The JWKS check runs whenever the stack is up when step B ends (already running or just
  started); after a fresh start it passes unless `signing_keys.json` and the agent env disagree,
  which step A already caught.
- `INNGEST_DEV=1` is injected into the web and agent process env; Next.js gives the process env
  priority over `.env.development`, so existing env files need no edit.
- `web` gets `PORT=3011` explicitly so an inherited `PORT` (ADW's `.ports.env`, a shell export)
  cannot move it; `yarn dev:web` keeps honouring `PORT`.
- Stripe CLI and iCal entries are not added now; the README shows where they go.
- Commit scopes: this is a multi-workspace change (root, new package, apps, docs), so
  Conventional Commits without a scope, for example `chore: one command to run the app locally`.
  No `Co-Authored-By` line.
