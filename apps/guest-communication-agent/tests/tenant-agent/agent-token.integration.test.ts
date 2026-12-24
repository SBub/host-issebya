import { generateKeyPairSync, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type AgentSigningKey,
  mintAgentToken,
  readAgentSigningKey,
} from "@/tenant-agent/agent-token";
import { localAgentStack } from "./local-stack";

// Proves the local stack verifies our ES256 agent token for real: accepted when signed with the
// trusted key, refused for a wrong key, an unknown kid and an expired token. Skips when the stack
// is down, the key file is missing, or the running stack does not trust the key yet.

const stack = await localAgentStack();
if (!stack.ready) {
  console.warn(`[agent-token.integration] skipped: ${stack.reason}`);
}

const ids = {
  tenantId: "00000000-0000-0000-0000-00000000000a",
  conversationId: "00000000-0000-0000-0004-00000000000a",
};

function freshKey(kid: string): AgentSigningKey {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return readAgentSigningKey({
    SUPABASE_AGENT_JWT_PRIVATE_JWK: JSON.stringify({
      ...privateKey.export({ format: "jwk" }),
      kid,
    }),
  });
}

describe.skipIf(!stack.ready)("agent token against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;

  async function statusWith(token: string): Promise<number> {
    const response = await fetch(`${ready.url}/rest/v1/property_unit?select=id&limit=1`, {
      headers: { apikey: ready.anonKey, Authorization: `Bearer ${token}` },
    });
    await response.body?.cancel();
    return response.status;
  }

  it("accepts a token signed with the trusted local key", async () => {
    expect(await statusWith(mintAgentToken(ids, ready.key))).toBe(200);
  });

  it("refuses a token signed with another key under the same kid", async () => {
    expect(await statusWith(mintAgentToken(ids, freshKey(ready.key.kid)))).toBe(401);
  });

  it("refuses a token with an unknown kid", async () => {
    expect(await statusWith(mintAgentToken(ids, freshKey(randomUUID())))).toBe(401);
  });

  it("refuses an expired token", async () => {
    const issuedSixMinutesAgo = Date.now() - 360_000;
    expect(await statusWith(mintAgentToken(ids, ready.key, issuedSixMinutesAgo))).toBe(401);
  });
});
