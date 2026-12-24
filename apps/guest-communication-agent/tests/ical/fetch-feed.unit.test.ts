import { describe, expect, it, vi } from "vitest";
import type { ResolvedAddress } from "@/ical/address-guard";
import {
  FETCH_MESSAGES,
  fetchFeed,
  MAX_BODY_BYTES,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from "@/ical/fetch-feed";

const URL_WITH_TOKEN = "https://calendar.test/ical/feed.ics?s=secret-token";
const PROD = { NODE_ENV: "production" };

interface FakeReply {
  status: number;
  headers?: TransportResponse["headers"];
  body?: string | Uint8Array[];
}

// Simulates node's connect: the guard's lookup runs first (unless the request has none), then
// the reply for that URL is returned.
function fakeTransport(replies: Record<string, FakeReply>) {
  const requests: TransportRequest[] = [];
  const transport: Transport = async (request) => {
    requests.push(request);
    if (request.lookup) {
      await new Promise<void>((resolve, reject) => {
        request.lookup?.(request.url.hostname, {}, (error) => (error ? reject(error) : resolve()));
      });
    }
    const reply = replies[request.url.href];
    if (!reply) {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    }
    const body = reply.body ?? "";
    const chunks = typeof body === "string" ? [new TextEncoder().encode(body)] : body;
    return {
      status: reply.status,
      headers: reply.headers ?? {},
      body: (async function* () {
        yield* chunks;
      })(),
      close: vi.fn(),
    };
  };
  return { transport, requests };
}

const publicDns = async (hostname: string): Promise<ResolvedAddress[]> =>
  hostname === "internal.test"
    ? [{ address: "10.0.0.1", family: 4 }]
    : [{ address: "93.184.216.34", family: 4 }];

function run(url: string, replies: Record<string, FakeReply>, etag: string | null = null) {
  const fake = fakeTransport(replies);
  const result = fetchFeed(url, { etag, env: PROD, transport: fake.transport, resolve: publicDns });
  return { result, requests: fake.requests };
}

describe("fetchFeed", () => {
  it("returns the body and ETag of a 200", async () => {
    const { result, requests } = run(URL_WITH_TOKEN, {
      [URL_WITH_TOKEN]: { status: 200, headers: { etag: '"v1"' }, body: "BEGIN:VCALENDAR" },
    });
    await expect(result).resolves.toEqual({ kind: "ok", body: "BEGIN:VCALENDAR", etag: '"v1"' });
    expect(requests[0]?.headers).toMatchObject({
      "Accept-Encoding": "identity",
      "User-Agent": "host-issebya-ical-sync",
    });
    expect(requests[0]?.headers["If-None-Match"]).toBeUndefined();
  });

  it("sends If-None-Match and reads 304 as not modified", async () => {
    const { result, requests } = run(URL_WITH_TOKEN, { [URL_WITH_TOKEN]: { status: 304 } }, '"v1"');
    await expect(result).resolves.toEqual({ kind: "not_modified" });
    expect(requests[0]?.headers["If-None-Match"]).toBe('"v1"');
  });

  it.each([404, 500])("reports HTTP %i in plain words", async (status) => {
    const { result } = run(URL_WITH_TOKEN, { [URL_WITH_TOKEN]: { status } });
    await expect(result).resolves.toEqual({
      kind: "error",
      message: `The calendar answered with HTTP ${status}.`,
    });
  });

  it("follows 3 redirects, relative ones included, and refuses the 4th", async () => {
    const hops = {
      [URL_WITH_TOKEN]: { status: 301, headers: { location: "/r1" } },
      "https://calendar.test/r1": { status: 302, headers: { location: "https://other.test/r2" } },
      "https://other.test/r2": { status: 307, headers: { location: "https://other.test/r3" } },
    };
    const three = run(URL_WITH_TOKEN, {
      ...hops,
      "https://other.test/r3": { status: 200, body: "ok" },
    });
    await expect(three.result).resolves.toMatchObject({ kind: "ok", body: "ok" });

    const four = run(URL_WITH_TOKEN, {
      ...hops,
      "https://other.test/r3": { status: 308, headers: { location: "https://other.test/r4" } },
      "https://other.test/r4": { status: 200, body: "ok" },
    });
    await expect(four.result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.tooManyRedirects,
    });
  });

  it("refuses a redirect to a host resolving to a private address", async () => {
    const { result } = run(URL_WITH_TOKEN, {
      [URL_WITH_TOKEN]: { status: 302, headers: { location: "https://internal.test/x" } },
      "https://internal.test/x": { status: 200, body: "secret" },
    });
    await expect(result).resolves.toEqual({ kind: "error", message: FETCH_MESSAGES.forbidden });
  });

  it("refuses a redirect to http or to a private IP literal", async () => {
    for (const location of ["http://calendar.test/x", "https://169.254.169.254/latest"]) {
      const { result } = run(URL_WITH_TOKEN, {
        [URL_WITH_TOKEN]: { status: 302, headers: { location } },
      });
      await expect(result).resolves.toEqual({ kind: "error", message: FETCH_MESSAGES.forbidden });
    }
  });

  it("refuses non-https links, credentials and private IP literals up front", async () => {
    await expect(run("http://calendar.test/a.ics", {}).result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.httpsOnly,
    });
    await expect(run("https://user:pass@calendar.test/a.ics", {}).result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.credentials,
    });
    await expect(run("https://127.0.0.1/a.ics", {}).result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.forbidden,
    });
  });

  it("refuses a body above 2 MB, by Content-Length or while streaming", async () => {
    const declared = run(URL_WITH_TOKEN, {
      [URL_WITH_TOKEN]: { status: 200, headers: { "content-length": String(MAX_BODY_BYTES + 1) } },
    });
    await expect(declared.result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.tooLarge,
    });

    const half = new Uint8Array(MAX_BODY_BYTES / 2);
    const streamed = run(URL_WITH_TOKEN, {
      [URL_WITH_TOKEN]: { status: 200, body: [half, half, new Uint8Array(1)] },
    });
    await expect(streamed.result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.tooLarge,
    });

    const exact = run(URL_WITH_TOKEN, { [URL_WITH_TOKEN]: { status: 200, body: [half, half] } });
    await expect(exact.result).resolves.toMatchObject({ kind: "ok" });
  });

  it("refuses a compressed body", async () => {
    const { result } = run(URL_WITH_TOKEN, {
      [URL_WITH_TOKEN]: { status: 200, headers: { "content-encoding": "gzip" }, body: "x" },
    });
    await expect(result).resolves.toEqual({ kind: "error", message: FETCH_MESSAGES.encoding });
  });

  it("reports a timeout", async () => {
    const hanging: Transport = (request) =>
      new Promise((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason));
      });
    await expect(
      fetchFeed(URL_WITH_TOKEN, { etag: null, env: PROD, transport: hanging, timeoutMs: 20 }),
    ).resolves.toEqual({ kind: "error", message: FETCH_MESSAGES.timeout });
  });

  it("reports a connection error", async () => {
    await expect(run(URL_WITH_TOKEN, {}).result).resolves.toEqual({
      kind: "error",
      message: FETCH_MESSAGES.unreachable,
    });
  });

  it("allows http://localhost only in development, without the guard", async () => {
    const local = "http://localhost:3011/dev/ical/airbnb-sample.ics";
    for (const NODE_ENV of ["production", "test"]) {
      const fake = fakeTransport({ [local]: { status: 200, body: "x" } });
      await expect(
        fetchFeed(local, { etag: null, env: { NODE_ENV }, transport: fake.transport }),
      ).resolves.toEqual({ kind: "error", message: FETCH_MESSAGES.httpsOnly });
    }
    const fake = fakeTransport({ [local]: { status: 200, body: "x" } });
    await expect(
      fetchFeed(local, { etag: null, env: { NODE_ENV: "development" }, transport: fake.transport }),
    ).resolves.toMatchObject({ kind: "ok", body: "x" });
    expect(fake.requests[0]?.lookup).toBeUndefined();
  });

  it("never puts the URL or its token in an error message", async () => {
    const messages = [
      ...Object.values(FETCH_MESSAGES),
      (
        (await run(URL_WITH_TOKEN, { [URL_WITH_TOKEN]: { status: 500 } }).result) as {
          message: string;
        }
      ).message,
    ];
    for (const message of messages) {
      expect(message).not.toContain("calendar.test");
      expect(message).not.toContain("secret-token");
    }
  });
});
