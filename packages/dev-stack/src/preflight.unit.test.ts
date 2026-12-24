import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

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
  STACK_KEY_MISMATCH,
  supabaseSteps,
} from "./preflight";
import { AGENT_ENV_FILE, ENV_FILES, SIGNING_KEYS_FILE, WEB_ENV_FILE } from "./services";

function makeJwk(kid: string): Record<string, unknown> {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { ...privateKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" };
}

const KID = "test-kid-4f1c2a";
const AGENT_JWK = makeJwk(KID);
const AGENT_JWK_RAW = JSON.stringify(AGENT_JWK);
const OTHER_JWK = makeJwk("other-kid-77aa");
const FAKE_OPENROUTER = "sk-or-v1-fake-value-0123456789";

const webSpec = ENV_FILES.find((s) => s.path === WEB_ENV_FILE)!;
const agentSpec = ENV_FILES.find((s) => s.path === AGENT_ENV_FILE)!;

const WEB_ENV = [
  "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54531",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY=anon-fake-value",
].join("\n");

function agentEnv(overrides: Record<string, string | null> = {}): string {
  const base: Record<string, string> = {
    SUPABASE_URL: "http://127.0.0.1:54531",
    SUPABASE_ANON_KEY: "anon-fake-value",
    SUPABASE_SERVICE_ROLE_KEY: "service-fake-value",
    SUPABASE_AGENT_JWT_PRIVATE_JWK: `'${AGENT_JWK_RAW}'`,
    OPENROUTER_API_KEY: FAKE_OPENROUTER,
  };
  const lines: string[] = [];
  for (const [name, value] of Object.entries({ ...base, ...overrides })) {
    if (value !== null) lines.push(`${name}=${value}`);
  }
  return lines.join("\n");
}

const SIGNING_KEYS = JSON.stringify([OTHER_JWK, AGENT_JWK]);

const collected: Problem[] = [];
function track(problems: Problem[]): Problem[] {
  collected.push(...problems);
  return problems;
}

describe("parseEnvFile", () => {
  it("reads a single-quoted JSON JWK line as the raw JSON", () => {
    const env = parseEnvFile(agentEnv());
    expect(env.SUPABASE_AGENT_JWT_PRIVATE_JWK).toBe(AGENT_JWK_RAW);
    expect(kidOfJwk(env.SUPABASE_AGENT_JWT_PRIVATE_JWK!)).toBe(KID);
  });
});

describe("checkEnvFile", () => {
  it("does not let a blank value swallow the next line", () => {
    const content = agentEnv({ SUPABASE_URL: "   " });
    expect(parseEnvFile(content).SUPABASE_ANON_KEY).toBe("anon-fake-value");
  });

  it("reports a missing web env file by path", () => {
    const problems = track(checkEnvFile(webSpec, null));
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toBe(`${WEB_ENV_FILE} is missing`);
  });

  it("reports a missing agent env file by path", () => {
    const problems = track(checkEnvFile(agentSpec, null));
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toBe(`${AGENT_ENV_FILE} is missing`);
  });

  it.each(agentSpec.required)("reports %s when it is absent", (name) => {
    const problems = track(checkEnvFile(agentSpec, agentEnv({ [name]: null })));
    expect(problems).toEqual([
      expect.objectContaining({ message: `${name} is not set in ${AGENT_ENV_FILE}` }),
    ]);
  });

  it.each(agentSpec.required)("reports %s when it is empty", (name) => {
    const problems = track(checkEnvFile(agentSpec, agentEnv({ [name]: "   " })));
    expect(problems).toEqual([
      expect.objectContaining({ message: `${name} is not set in ${AGENT_ENV_FILE}` }),
    ]);
  });

  it.each(webSpec.required)("reports web variable %s when it is absent", (name) => {
    const content = WEB_ENV.split("\n")
      .filter((line) => !line.startsWith(`${name}=`))
      .join("\n");
    const problems = track(checkEnvFile(webSpec, content));
    expect(problems.map((p) => p.message)).toEqual([`${name} is not set in ${WEB_ENV_FILE}`]);
  });

  it("points OPENROUTER_API_KEY at OpenRouter", () => {
    const [problem] = checkEnvFile(agentSpec, agentEnv({ OPENROUTER_API_KEY: null }));
    expect(problem!.fix).toContain("OpenRouter");
  });

  it("points SUPABASE_* variables at yarn supabase status", () => {
    const [problem] = checkEnvFile(agentSpec, agentEnv({ SUPABASE_ANON_KEY: null }));
    expect(problem!.fix).toContain("yarn supabase status");
  });
});

describe("checkSigningKeys", () => {
  it("reports a missing file", () => {
    const problems = track(checkSigningKeys(null, AGENT_JWK_RAW));
    expect(problems.map((p) => p.message)).toEqual([`${SIGNING_KEYS_FILE} is missing`]);
  });

  it.each([
    ["not JSON", "not json {"],
    ["not an array", JSON.stringify({ keys: [AGENT_JWK] })],
    ["an empty array", "[]"],
  ])("reports a file that is %s as holding no key", (_label, content) => {
    const problems = track(checkSigningKeys(content, AGENT_JWK_RAW));
    expect(problems.map((p) => p.message)).toEqual([`${SIGNING_KEYS_FILE} holds no key`]);
  });

  it("adds nothing when the agent key is unset (checkEnvFile reports it)", () => {
    expect(checkSigningKeys(SIGNING_KEYS, undefined)).toEqual([]);
    expect(checkSigningKeys(SIGNING_KEYS, "")).toEqual([]);
  });

  it("reports an agent JWK without a kid", () => {
    const { kid: _kid, ...noKid } = AGENT_JWK;
    const problems = track(checkSigningKeys(SIGNING_KEYS, JSON.stringify(noKid)));
    expect(problems.map((p) => p.message)).toEqual([
      'SUPABASE_AGENT_JWT_PRIVATE_JWK is not a JWK with a "kid"',
    ]);
  });

  it("reports an agent JWK that is not JSON", () => {
    const problems = track(checkSigningKeys(SIGNING_KEYS, "garbage"));
    expect(problems).toHaveLength(1);
  });

  it("reports a kid that is not in the file", () => {
    const problems = track(checkSigningKeys(JSON.stringify([OTHER_JWK]), AGENT_JWK_RAW));
    expect(problems.map((p) => p.message)).toEqual([
      `SUPABASE_AGENT_JWT_PRIVATE_JWK does not match any key in ${SIGNING_KEYS_FILE} (kid differs)`,
    ]);
  });

  it("accepts a kid that matches the second entry", () => {
    expect(checkSigningKeys(SIGNING_KEYS, AGENT_JWK_RAW)).toEqual([]);
  });
});

describe("checkRunningStackKid", () => {
  it("accepts a JWKS that publishes the kid", () => {
    expect(checkRunningStackKid(KID, { keys: [{ kid: "x" }, { kid: KID }] })).toEqual([]);
  });

  it.each([
    ["without the kid", { keys: [{ kid: "other" }] }],
    ["with empty keys", { keys: [] }],
    ["malformed", "not an object"],
    ["without keys", {}],
    ["null", null],
  ])("reports the exact mismatch message for a JWKS %s", (_label, jwks) => {
    const problems = track(checkRunningStackKid(KID, jwks));
    expect(problems.map((p) => p.message)).toEqual([STACK_KEY_MISMATCH]);
    expect(STACK_KEY_MISMATCH).toBe(
      "the stack was started with a different signing key; run supabase stop && supabase start",
    );
  });
});

describe("checkPortsFree", () => {
  it("names the service holding a busy port", () => {
    const problems = track(checkPortsFree([3005]));
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toContain("3005");
    expect(problems[0]!.message).toContain("agent");
    expect(problems[0]!.message).toContain("another `yarn dev` is probably running");
  });

  it("reports nothing when every port is free", () => {
    expect(checkPortsFree([])).toEqual([]);
  });
});

describe("happy path", () => {
  it("returns no problem when every input is valid", () => {
    const env = parseEnvFile(agentEnv());
    const kid = kidOfJwk(env.SUPABASE_AGENT_JWT_PRIVATE_JWK!)!;
    expect([
      ...checkEnvFile(webSpec, WEB_ENV),
      ...checkEnvFile(agentSpec, agentEnv()),
      ...checkSigningKeys(SIGNING_KEYS, env.SUPABASE_AGENT_JWT_PRIVATE_JWK),
      ...checkRunningStackKid(kid, { keys: [AGENT_JWK] }),
      ...checkPortsFree([]),
    ]).toEqual([]);
  });
});

describe("formatProblems", () => {
  it("lists each problem with its fix under one heading", () => {
    const text = formatProblems([{ message: "a is wrong", fix: "do b" }]);
    expect(text).toBe("yarn dev preflight failed:\n- a is wrong\n  fix: do b");
  });

  it("never prints a value, a key or a kid", () => {
    // Every failing case above plus the mismatch cases fed a real key and a fake secret.
    const all = [
      ...collected,
      ...checkSigningKeys(JSON.stringify([OTHER_JWK]), AGENT_JWK_RAW),
      ...checkRunningStackKid(KID, { keys: [OTHER_JWK] }),
      ...checkEnvFile(agentSpec, agentEnv({ SUPABASE_URL: null })),
    ];
    expect(all.length).toBeGreaterThan(10);
    const text = formatProblems(all);
    expect(text).not.toContain(String(AGENT_JWK.d));
    expect(text).not.toContain(AGENT_JWK_RAW);
    expect(text).not.toContain(KID);
    expect(text).not.toContain(String(OTHER_JWK.kid));
    expect(text).not.toContain(FAKE_OPENROUTER);
    expect(text).not.toContain("service-fake-value");
  });
});

describe("MIGRATION_FAILED_HINT", () => {
  it("warns about an active ADW run before it names db reset", () => {
    expect(MIGRATION_FAILED_HINT).toContain("ADW run");
    expect(MIGRATION_FAILED_HINT.indexOf("ADW")).toBeLessThan(
      MIGRATION_FAILED_HINT.indexOf("db reset"),
    );
  });

  it("contains no em-dash", () => {
    expect(MIGRATION_FAILED_HINT).not.toContain("\u2014");
  });
});

describe("supabaseSteps", () => {
  it("checks the signing key before migrating a running stack", () => {
    expect(supabaseSteps(true)).toEqual(["check-signing-key", "migrate"]);
  });

  it("starts, then checks the signing key before migrating a stopped stack", () => {
    expect(supabaseSteps(false)).toEqual(["start", "check-signing-key", "migrate"]);
  });
});
