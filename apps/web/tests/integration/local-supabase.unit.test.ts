import { afterEach, describe, expect, it, vi } from "vitest";
import { readOtp, skipOrFail } from "./local-supabase";

const EMAIL = "host@example.com";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("skipOrFail", () => {
  it("warns without the flag", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    skipOrFail("Skipping: local Supabase is not running", {});
    expect(warn).toHaveBeenCalledWith("Skipping: local Supabase is not running");
  });

  it("throws with REQUIRE_LOCAL_STACK=1", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      skipOrFail("Skipping: local Supabase is not running", { REQUIRE_LOCAL_STACK: "1" }),
    ).toThrow("REQUIRE_LOCAL_STACK=1: Skipping: local Supabase is not running");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("readOtp", () => {
  const codeMail = { Text: "Your code is 123456", HTML: "<p>123456</p>" };
  const hashMail = {
    Text: "token=aaaaaa",
    HTML: "",
  };

  it("returns the 6-digit code", () => {
    expect(readOtp(codeMail, EMAIL, { REQUIRE_OTP_CODE: "1" })).toEqual({ code: "123456" });
  });

  it("returns the token hash without the flag", () => {
    expect(readOtp(hashMail, EMAIL, {})).toEqual({ tokenHash: "aaaaaa" });
  });

  it("throws with REQUIRE_OTP_CODE=1 when only a token hash is present", () => {
    expect(() => readOtp(hashMail, EMAIL, { REQUIRE_OTP_CODE: "1" })).toThrow(
      "6-digit template is not loaded",
    );
  });

  it("throws when the email carries neither a code nor a token", () => {
    expect(() => readOtp({ Text: "Hello", HTML: "" }, EMAIL, {})).toThrow(
      "carries neither a code nor a token",
    );
  });
});
