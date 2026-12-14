import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retryIssuedAtFuture } from "@/lib/supabase/retry-fetch";

const NOW_MS = 1_800_000_000_500;

function jwt(payload: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part(payload)}.signature`;
}

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const OK = () => json(200, []);
const FUTURE = () => json(401, { code: "PGRST303", message: "JWT issued at future" });

function scripted(...responses: (() => Response)[]) {
  const fetchImpl = vi.fn(async () => {
    const next = responses.shift();
    if (!next) {
      throw new Error("unexpected call");
    }
    return next();
  });
  const waits: number[] = [];
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  return {
    fetch: retryIssuedAtFuture(fetchImpl as unknown as typeof fetch, wait),
    fetchImpl,
    waits,
  };
}

function withToken(iat: number): RequestInit {
  return { headers: { Authorization: `Bearer ${jwt({ iat })}` } };
}

describe("retryIssuedAtFuture", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const iatNow = Math.floor(NOW_MS / 1000);

  it("returns a 200 after one call, without waiting", async () => {
    const { fetch, fetchImpl, waits } = scripted(OK);
    expect((await fetch("http://x/rest", withToken(iatNow))).status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });

  it("retries an issued-at-future 401 once and returns the retry", async () => {
    const { fetch, fetchImpl, waits } = scripted(FUTURE, OK);
    expect((await fetch("http://x/rest", withToken(iatNow))).status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([500]);
  });

  it("never retries more than once", async () => {
    const { fetch, fetchImpl } = scripted(FUTURE, FUTURE);
    const response = await fetch("http://x/rest", withToken(iatNow));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "PGRST303" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an expired token", () => json(401, { code: "PGRST303", message: "JWT expired" })],
    ["a bad signature", () => json(401, { code: "PGRST301", message: "JWSError" })],
    ["a server error", () => json(500, { code: "XX000", message: "boom" })],
    ["a 401 without JSON", () => new Response("nope", { status: 401 })],
  ])("returns %s untouched after one call", async (_label, response) => {
    const { fetch, fetchImpl, waits } = scripted(response);
    await fetch("http://x/rest", withToken(iatNow));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });

  it("waits at most one second", async () => {
    const { fetch, waits } = scripted(FUTURE, OK);
    await fetch("http://x/rest", withToken(iatNow + 5));
    expect(waits).toEqual([1000]);
  });

  it("does not wait when iat is in the past", async () => {
    const { fetch, waits } = scripted(FUTURE, OK);
    await fetch("http://x/rest", withToken(iatNow - 3));
    expect(waits).toEqual([0]);
  });

  it("does not wait without an Authorization header", async () => {
    const { fetch, fetchImpl, waits } = scripted(FUTURE, OK);
    await fetch("http://x/rest");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([0]);
  });

  it("does not wait for a token it cannot decode", async () => {
    const { fetch, waits } = scripted(FUTURE, OK);
    await fetch("http://x/rest", { headers: { Authorization: "Bearer not-a-jwt" } });
    expect(waits).toEqual([0]);
  });
});
