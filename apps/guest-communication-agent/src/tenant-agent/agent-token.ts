import { createPrivateKey, sign, type webcrypto } from "node:crypto";

type JsonWebKey = webcrypto.JsonWebKey;

// The agent tokens (docs/design/multi-tenant.md D4): ES256 JWTs with role = authenticated, a
// tenant_id and no sub, signed with a key Supabase Auth trusts. Two shapes:
// - the conversation token (issue #32): also conversation_id; the guest-reply agent of one chat.
// - the tenant token (issue #40): no conversation_id claim at all; tenant-wide reads and the
//   kb_document embedding write path, never a guest's thread.
// Never log one, put it on a span or return it from an Inngest step (step results are persisted).

export const AGENT_TOKEN_TTL_SECONDS = 300;

export interface AgentSigningKey {
  kid: string;
  jwk: JsonWebKey;
}

export interface AgentTokenIds {
  tenantId: string;
  conversationId: string;
}

const ENV_VAR = "SUPABASE_AGENT_JWT_PRIVATE_JWK";

export function readAgentSigningKey(
  env: Record<string, string | undefined> = process.env,
): AgentSigningKey {
  const raw = env[ENV_VAR];
  if (!raw) {
    throw new Error(`Missing environment variable: ${ENV_VAR}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${ENV_VAR} is not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${ENV_VAR} must be one JWK object`);
  }
  const jwk = parsed as Record<string, unknown>;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") {
    throw new Error(`${ENV_VAR} must be an EC P-256 key (ES256)`);
  }
  if (typeof jwk.d !== "string" || jwk.d.length === 0) {
    throw new Error(`${ENV_VAR} must be a private key (with "d")`);
  }
  if (typeof jwk.kid !== "string" || jwk.kid.length === 0) {
    throw new Error(`${ENV_VAR} must have a "kid"`);
  }
  return {
    kid: jwk.kid,
    jwk: { kty: "EC", crv: "P-256", d: jwk.d, x: jwk.x as string, y: jwk.y as string },
  };
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function signToken(extraClaims: Record<string, string>, key: AgentSigningKey, now: number): string {
  const iat = Math.floor(now / 1000);
  const header = { alg: "ES256", typ: "JWT", kid: key.kid };
  const claims = {
    role: "authenticated",
    aud: "authenticated",
    ...extraClaims,
    iat,
    exp: iat + AGENT_TOKEN_TTL_SECONDS,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  // LANDMINE: JWS ES256 needs the raw r||s signature (ieee-p1363); node's DER default is rejected
  // by every verifier.
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: createPrivateKey({ key: key.jwk, format: "jwk" }),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64url(signature)}`;
}

export function mintAgentToken(
  ids: AgentTokenIds,
  key: AgentSigningKey,
  now: number = Date.now(),
): string {
  return signToken({ tenant_id: ids.tenantId, conversation_id: ids.conversationId }, key, now);
}

export function mintTenantToken(
  tenantId: string,
  key: AgentSigningKey,
  now: number = Date.now(),
): string {
  return signToken({ tenant_id: tenantId }, key, now);
}
