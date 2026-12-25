import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPreviewState, previewStorageState } from "../e2e/support/preview-access";

const SECRET = "made-up-bypass-value";

type Answer = { status: number; headers?: Record<string, string> };

let server: Server | undefined;
let requests: IncomingHttpHeaders[] = [];

async function serve({ status, headers }: Answer): Promise<string> {
  requests = [];
  server = createServer((request, response) => {
    requests.push(request.headers);
    response.writeHead(status, headers).end(`body ${SECRET}`);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function failure(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (reason: Error) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  return `${error!.message}\n${error!.stack}\n${String(error!.cause)}`;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

describe("previewStorageState", () => {
  it("sends both headers once and returns the cookie of the redirect", async () => {
    const url = await serve({
      status: 307,
      headers: { location: "/", "set-cookie": "_vercel_jwt=granted; Path=/; HttpOnly" },
    });
    const state = await previewStorageState(url, SECRET);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      "x-vercel-protection-bypass": SECRET,
      "x-vercel-set-bypass-cookie": "true",
    });
    expect(state.cookies).toMatchObject([
      { name: "_vercel_jwt", value: "granted", domain: "127.0.0.1" },
    ]);
  });

  it("continues without a cookie when the preview is not protected", async () => {
    const url = await serve({ status: 200 });
    expect((await previewStorageState(url, SECRET)).cookies).toEqual([]);
  });

  it.each<[string, Answer]>([
    ["a 401", { status: 401 }],
    ["a 401 with a cookie of the login page", { status: 401, headers: { "set-cookie": "n=1" } }],
    [
      "a redirect to another host",
      { status: 302, headers: { location: "https://vercel.example/sso" } },
    ],
  ])("throws on %s, without the secret", async (_, answer) => {
    const message = await failure(previewStorageState(await serve(answer), SECRET));
    expect(message).toContain("refused VERCEL_AUTOMATION_BYPASS_SECRET");
    expect(message).not.toContain(SECRET);
  });

  it("does not show the secret when the preview does not answer", async () => {
    const message = await failure(previewStorageState("http://127.0.0.1:9", SECRET));
    expect(message).toContain("did not answer");
    expect(message).not.toContain(SECRET);
  });
});

describe("loadPreviewState", () => {
  it("never sends the secret to a local app", async () => {
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", SECRET);
    vi.stubEnv("E2E_PREVIEW_STATE", undefined);
    const baseUrl = await serve({ status: 200 });
    expect(await loadPreviewState({ baseUrl, local: true })).toBeUndefined();
    expect(requests).toHaveLength(0);
  });

  it("asks a remote app once and reuses the answer", async () => {
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", SECRET);
    vi.stubEnv("E2E_PREVIEW_STATE", undefined);
    const baseUrl = await serve({ status: 200, headers: { "set-cookie": "a=b; Path=/" } });
    const first = await loadPreviewState({ baseUrl, local: false });
    expect(first?.cookies).toHaveLength(1);
    expect(await loadPreviewState({ baseUrl, local: false })).toEqual(first);
    expect(requests).toHaveLength(1);
  });
});
