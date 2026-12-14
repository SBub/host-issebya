import { describe, expect, it } from "vitest";
import { isAuthError, isIssuedAtFuture } from "@/lib/auth-errors";

describe("isAuthError", () => {
  it("treats any 401 as an auth error", () => {
    expect(isAuthError({ status: 401, error: { code: "XX000" } })).toBe(true);
    expect(isAuthError({ status: 401, error: {} })).toBe(true);
  });

  it.each(["PGRST301", "PGRST302", "PGRST303"])("treats %s without a status as one", (code) => {
    expect(isAuthError({ error: { code } })).toBe(true);
  });

  it("leaves a server error alone", () => {
    expect(isAuthError({ status: 500, error: { code: "XX000" } })).toBe(false);
  });

  it("leaves a permission error alone", () => {
    expect(isAuthError({ status: 403, error: { code: "42501" } })).toBe(false);
  });

  it("leaves an RLS empty result alone", () => {
    expect(isAuthError({ status: 200, error: null })).toBe(false);
  });

  it("leaves another code without a status alone", () => {
    expect(isAuthError({ error: { code: "23505" } })).toBe(false);
    expect(isAuthError({ error: {} })).toBe(false);
  });
});

describe("isIssuedAtFuture", () => {
  const body = { code: "PGRST303", message: "JWT issued at future" };

  it("matches 401 PGRST303 issued at future", () => {
    expect(isIssuedAtFuture(401, body)).toBe(true);
    expect(isIssuedAtFuture(401, { ...body, message: "jwt ISSUED AT FUTURE" })).toBe(true);
  });

  it("rejects an expired token", () => {
    expect(isIssuedAtFuture(401, { code: "PGRST303", message: "JWT expired" })).toBe(false);
  });

  it("rejects another code", () => {
    expect(isIssuedAtFuture(401, { code: "PGRST301", message: "JWT issued at future" })).toBe(
      false,
    );
  });

  it("rejects another status", () => {
    expect(isIssuedAtFuture(200, body)).toBe(false);
  });

  it.each([null, "JWT issued at future", 42])("rejects the non-object body %s", (raw) => {
    expect(isIssuedAtFuture(401, raw)).toBe(false);
  });
});
