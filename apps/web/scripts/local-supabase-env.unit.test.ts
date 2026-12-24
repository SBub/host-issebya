import { describe, expect, it } from "vitest";
import { parseSupabaseStatusEnv } from "./local-supabase-env";

describe("parseSupabaseStatusEnv", () => {
  it("reads quoted and unquoted values and ignores noise", () => {
    const output = [
      "A new version of Supabase CLI is available",
      "",
      'API_URL="http://127.0.0.1:54531"',
      "ANON_KEY=plain-anon-value",
      'MAILPIT_URL="http://127.0.0.1:54534"',
      'EMPTY=""',
      "lowercase=ignored",
      "  ",
    ].join("\n");

    expect(parseSupabaseStatusEnv(output)).toEqual({
      API_URL: "http://127.0.0.1:54531",
      ANON_KEY: "plain-anon-value",
      MAILPIT_URL: "http://127.0.0.1:54534",
      EMPTY: "",
    });
  });

  it("handles Windows line endings", () => {
    expect(parseSupabaseStatusEnv('API_URL="http://localhost:54531"\r\n')).toEqual({
      API_URL: "http://localhost:54531",
    });
  });

  it("returns nothing for empty output", () => {
    expect(parseSupabaseStatusEnv("")).toEqual({});
  });
});
