import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Development only: serves apps/web/dev-fixtures/ical/<file>.ics so a developer can link a local
// calendar to a unit and watch the agent's iCal sync (see dev-fixtures/ical/README.md). 404 in
// every other environment.
export const dynamic = "force-dynamic";

const FIXTURE_NAME = /^[a-z0-9-]+\.ics$/;

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ file: string }> },
): Promise<Response> {
  if (process.env.NODE_ENV !== "development") {
    return notFound();
  }
  const { file } = await params;
  if (!FIXTURE_NAME.test(file)) {
    return notFound();
  }
  let body: Buffer;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a name checked against FIXTURE_NAME, inside the fixtures directory
    body = await readFile(path.join(process.cwd(), "dev-fixtures", "ical", file));
  } catch {
    return notFound();
  }
  const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: { "Content-Type": "text/calendar; charset=utf-8", ETag: etag },
  });
}
