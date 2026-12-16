import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAuthError } from "@/lib/auth-errors";
import { CURRENT_PATH_HEADER, SESSION_EXPIRED_PATH, sessionExpiredPath } from "@/lib/routes";
import { updateSession } from "@/lib/supabase/proxy";
import { DEMO_SEED } from "./demo-seed";
import { cleanupFixture, localServiceClient, userIdsByEmail } from "./fixture-tenant";
import { localSupabase, loginWithOtp, type LocalSupabase, skipOrFail } from "./local-supabase";
import { createClient, type Session } from "@supabase/supabase-js";

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping auth errors integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping auth errors integration test: no local service role key in yarn supabase status -o env",
  );
}

const APP_ORIGIN = "http://localhost:3011";

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

// Flips one character of the signature: the token no longer verifies.
function tamperedToken(token: string): string {
  const [header, payload, signature] = token.split(".");
  const flipped = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
  return `${header}.${payload}.${flipped}`;
}

// The payload re-encoded with `exp` in the past, without re-signing.
function expiredToken(token: string): string {
  const [header, payload, signature] = token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
    exp: number;
  };
  const expired = { ...claims, exp: Math.floor(Date.now() / 1000) - 3600 };
  return `${header}.${base64url(JSON.stringify(expired))}.${signature}`;
}

function clientWithToken(stack: LocalSupabase, token: string) {
  return createClient(stack.url, stack.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

// The @supabase/ssr session cookie carrying the given access token and a bogus refresh token.
function sessionCookie(stack: LocalSupabase, session: Session, accessToken: string): string {
  const ref = new URL(stack.url).hostname.split(".")[0];
  const value = JSON.stringify({
    access_token: accessToken,
    refresh_token: "bogus-refresh-token",
    token_type: "bearer",
    expires_in: session.expires_in,
    expires_at: session.expires_at,
    user: { id: session.user.id, aud: session.user.aud, email: session.user.email },
  });
  return `sb-${ref}-auth-token=base64-${base64url(value)}`;
}

function isCleared(setCookie: string): boolean {
  return /sb-[^=]+-auth-token=(;|$)/.test(setCookie) || /max-age=0/i.test(setCookie);
}

describe.skipIf(!env || !service)("auth errors against local Supabase", () => {
  // Every user this file creates is deleted in afterAll, found by the email recorded before its
  // login, so a login that fails midway leaves no user behind.
  const createdEmails: string[] = [];
  let session: Session;

  beforeAll(async () => {
    if (!env || !service) return;
    // updateSession reads the env through supabaseEnv().
    process.env.NEXT_PUBLIC_SUPABASE_URL ||= env.url;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= env.anonKey;
    const email = `auth-errors-${randomUUID()}@test.local`;
    createdEmails.push(email);
    const client = await loginWithOtp(env, email);
    const { data } = await client.auth.getSession();
    if (!data.session) {
      throw new Error("The OTP login returned no session");
    }
    session = data.session;
  });

  afterAll(async () => {
    if (!service) return;
    const leftovers = await cleanupFixture(service, {
      tenantIds: [],
      userIds: [],
      emails: createdEmails,
    });
    expect(leftovers).toEqual({
      guest: 0,
      conversation: 0,
      message: 0,
      tenant: 0,
    });
    expect(await userIdsByEmail(service, createdEmails)).toEqual([]);
  });

  it("finds a user whose OTP was never verified by its email, for cleanup", async () => {
    if (!env || !service) return;
    const email = `auth-errors-unverified-${randomUUID()}@test.local`;
    createdEmails.push(email);
    const anon = createClient(env.url, env.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await anon.auth.signInWithOtp({ email });
    expect(error).toBeNull();
    // The user exists without a verified code; afterAll deletes it by its email.
    expect(await userIdsByEmail(service, [email])).toHaveLength(1);
  });

  it("classifies the real PostgREST answer to a broken token as an auth error", async () => {
    if (!env) return;
    for (const token of [tamperedToken(session.access_token), expiredToken(session.access_token)]) {
      const { error, status } = await clientWithToken(env, token).from("tenant").select("id");
      expect(error).not.toBeNull();
      expect(isAuthError({ status, error })).toBe(true);
    }
    // The genuine token is not one.
    const ok = await clientWithToken(env, session.access_token).from("tenant").select("id");
    expect(isAuthError(ok)).toBe(false);
  });

  it("signs a broken session out and sends it to login with a safe next", async () => {
    if (!env) return;
    const cookie = sessionCookie(env, session, tamperedToken(session.access_token));
    const cases: [string, string][] = [
      [sessionExpiredPath("/dashboard"), "/dashboard"],
      [`${SESSION_EXPIRED_PATH}?next=${encodeURIComponent("//evil.com")}`, "/dashboard"],
    ];
    for (const [path, next] of cases) {
      const response = await updateSession(
        new NextRequest(`${APP_ORIGIN}${path}`, { headers: { cookie } }),
      );
      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location") ?? "", APP_ORIGIN);
      expect(location.origin).toBe(APP_ORIGIN);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBe(next);
      const setCookies = response.headers.getSetCookie();
      expect(setCookies.some((value) => isCleared(value))).toBe(true);
    }
  });

  it("forwards the current path to the app", async () => {
    if (!env) return;
    const cookie = sessionCookie(env, session, tamperedToken(session.access_token));
    const path = `/stay/${DEMO_SEED.chatUnitId}?a=1`;
    const response = await updateSession(
      new NextRequest(`${APP_ORIGIN}${path}`, {
        headers: { cookie, [CURRENT_PATH_HEADER]: "/spoofed" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get(`x-middleware-request-${CURRENT_PATH_HEADER}`)).toBe(path);
  });
});
