import { afterEach, describe, expect, it, vi } from "vitest";
import { probeFetch, readOtp, skipOrFail } from "./local-supabase";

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

describe("probeFetch", () => {
  const probeUrl = "http://127.0.0.1:54531/auth/v1/health";
  const timeoutError = () =>
    new DOMException("The operation was aborted due to timeout", "TimeoutError");

  it("returns the first ok response without retrying", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok", { status: 200 }));
    const response = await probeFetch(probeUrl, {}, { delayMs: 0, fetchImpl });
    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a thrown fetch and returns the next ok response", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(timeoutError())
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const response = await probeFetch(probeUrl, {}, { delayMs: 0, fetchImpl });
    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries a non-ok response", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const response = await probeFetch(probeUrl, {}, { delayMs: 0, fetchImpl });
    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws after the last attempt", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(timeoutError());
    await expect(
      probeFetch(probeUrl, {}, { attempts: 3, delayMs: 0, fetchImpl }),
    ).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("passes the init through with an abort signal", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok", { status: 200 }));
    await probeFetch(probeUrl, { headers: { apikey: "anon" } }, { delayMs: 0, fetchImpl });
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ apikey: "anon" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});
