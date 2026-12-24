import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AGENT_TOKEN_TTL_SECONDS,
  type AgentSigningKey,
  mintAgentToken,
  mintTenantToken,
  readAgentSigningKey,
} from "@/tenant-agent/agent-token";

function makeKey(kid = "test-kid") {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...privateKey.export({ format: "jwk" }), kid, alg: "ES256" };
  return { jwk, publicKey };
}

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

const ids = {
  tenantId: "00000000-0000-0000-0000-00000000000a",
  conversationId: "00000000-0000-0000-0004-00000000000a",
};

describe("mintAgentToken", () => {
  const { jwk, publicKey } = makeKey();
  const key: AgentSigningKey = readAgentSigningKey({
    SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify(jwk),
  });
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  const token = mintAgentToken(ids, key, now);
  const [header, claims, signature] = token.split(".");

  it("is a three-part JWS with an ES256 header and the key id", () => {
    expect(token.split(".")).toHaveLength(3);
    expect(decode(header)).toEqual({ alg: "ES256", typ: "JWT", kid: "test-kid" });
  });

  it("carries the agent claims and no sub", () => {
    const payload = decode(claims);
    expect(payload).toMatchObject({
      role: "authenticated",
      aud: "authenticated",
      tenant_id: ids.tenantId,
      conversation_id: ids.conversationId,
      iat: now / 1000,
    });
    expect(payload).not.toHaveProperty("sub");
    expect((payload.exp as number) - (payload.iat as number)).toBeLessThanOrEqual(300);
    expect(payload.exp).toBe(now / 1000 + AGENT_TOKEN_TTL_SECONDS);
  });

  it("is signed in the raw r||s form the public key verifies", () => {
    const raw = Buffer.from(signature, "base64url");
    expect(raw).toHaveLength(64);
    const ok = verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      {
        key: createPublicKey(publicKey.export({ format: "pem", type: "spki" })),
        dsaEncoding: "ieee-p1363",
      },
      raw,
    );
    expect(ok).toBe(true);
  });
});

describe("mintTenantToken", () => {
  const { jwk, publicKey } = makeKey("tenant-kid");
  const key = readAgentSigningKey({ SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify(jwk) });
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const token = mintTenantToken(ids.tenantId, key, now);
  const [header, claims, signature] = token.split(".");

  it("has the ES256 header with the key id", () => {
    expect(decode(header)).toEqual({ alg: "ES256", typ: "JWT", kid: "tenant-kid" });
  });

  it("carries tenant_id and no conversation_id key and no sub", () => {
    const payload = decode(claims);
    expect(payload).toEqual({
      role: "authenticated",
      aud: "authenticated",
      tenant_id: ids.tenantId,
      iat: now / 1000,
      exp: now / 1000 + AGENT_TOKEN_TTL_SECONDS,
    });
    expect(payload).not.toHaveProperty("conversation_id");
    expect(payload).not.toHaveProperty("sub");
  });

  it("verifies with the public key", () => {
    expect(
      verify(
        "sha256",
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });
});

describe("readAgentSigningKey", () => {
  it("rejects a missing variable", () => {
    expect(() => readAgentSigningKey({})).toThrow(/SUPABASE_AGENT_JWT_PRIVATE_JWK/);
  });

  it("rejects an RSA key without echoing it", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const value = JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: "rsa" });
    let message = "";
    try {
      readAgentSigningKey({ SUPABASE_AGENT_JWT_PRIVATE_JWK: value });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/EC P-256/);
    expect(message).not.toContain(value);
    expect(message).not.toContain("rsa");
  });

  it("rejects a key without kid without echoing its private part", () => {
    const { jwk } = makeKey();
    const { kid: _kid, ...noKid } = jwk;
    let message = "";
    try {
      readAgentSigningKey({ SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify(noKid) });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/kid/);
    expect(message).not.toContain(jwk.d as string);
  });

  it("rejects a public key", () => {
    const { jwk } = makeKey();
    const { d: _d, ...publicOnly } = jwk;
    expect(() =>
      readAgentSigningKey({ SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify(publicOnly) }),
    ).toThrow(/private key/);
  });

  it("rejects invalid JSON without echoing it", () => {
    let message = "";
    try {
      readAgentSigningKey({ SUPABASE_AGENT_JWT_PRIVATE_JWK: "secret{" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/not valid JSON/);
    expect(message).not.toContain("secret");
  });
});
