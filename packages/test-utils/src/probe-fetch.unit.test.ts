import { describe, expect, it, vi } from "vitest";
import { PROBE_ATTEMPTS, PROBE_TIMEOUT_MS, probeFetch } from "./probe-fetch";

const PROBE_URL = "http://127.0.0.1:54531/auth/v1/health";

function timeoutError(): DOMException {
  return new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

describe("probeFetch", () => {
  it("returns the first ok response without retrying", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok", { status: 200 }));
    const response = await probeFetch(PROBE_URL, {}, { delayMs: 0, fetchImpl });
    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a thrown fetch and returns the next ok response", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(timeoutError())
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const response = await probeFetch(PROBE_URL, {}, { delayMs: 0, fetchImpl });
    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries a non-ok response", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const response = await probeFetch(PROBE_URL, {}, { delayMs: 0, fetchImpl });
    expect(response.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws after the last attempt", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(timeoutError());
    await expect(
      probeFetch(PROBE_URL, {}, { attempts: 3, delayMs: 0, fetchImpl }),
    ).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("passes the init through with an abort signal", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("ok", { status: 200 }));
    await probeFetch(PROBE_URL, { headers: { apikey: "anon" } }, { delayMs: 0, fetchImpl });
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ apikey: "anon" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("defaults to at least 3 attempts and a timeout of at least 5000 ms", () => {
    expect(PROBE_ATTEMPTS).toBeGreaterThanOrEqual(3);
    expect(PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(5000);
  });
});
