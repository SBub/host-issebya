import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/dev/ical/[file]/route";

function get(file: string, headers: Record<string, string> = {}) {
  return GET(new Request(`http://localhost:3011/dev/ical/${file}`, { headers }), {
    params: Promise.resolve({ file }),
  });
}

describe("/dev/ical/[file]", () => {
  beforeEach(() => {
    vi.spyOn(process, "cwd").mockReturnValue(path.resolve(__dirname, "../../../../.."));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(["production", "test"])("is a 404 when NODE_ENV is %s", async (env) => {
    vi.stubEnv("NODE_ENV", env);
    expect((await get("airbnb-sample.ics")).status).toBe(404);
  });

  it("serves a fixture as text/calendar with an ETag in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const response = await get("airbnb-sample.ics");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(response.headers.get("etag")).toMatch(/^"[0-9a-f]{64}"$/);
    expect(await response.text()).toContain("BEGIN:VCALENDAR");
  });

  it("answers 304 to a matching If-None-Match", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const etag = (await get("airbnb-sample.ics")).headers.get("etag") ?? "";
    const response = await get("airbnb-sample.ics", { "If-None-Match": etag });
    expect(response.status).toBe(304);
  });

  it.each(["..%2F.env", "../package.json", ".env", "README.md", "missing.ics", "Airbnb.ics"])(
    "is a 404 for %s",
    async (file) => {
      vi.stubEnv("NODE_ENV", "development");
      expect((await get(file)).status).toBe(404);
    },
  );
});
