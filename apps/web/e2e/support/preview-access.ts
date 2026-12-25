import { request, type APIRequestContext } from "@playwright/test";
import type { E2eTarget } from "./target";

// Vercel's Deployment Protection hides a preview from the browser. One request exchanges the
// project's bypass secret for a cookie, and every browser context starts with that cookie. The secret
// is never set as a browser header: a page would send it to every origin it calls.

type StorageState = Awaited<ReturnType<APIRequestContext["storageState"]>>;

export async function previewStorageState(baseUrl: string, secret: string): Promise<StorageState> {
  const context = await request.newContext();
  try {
    const response = await context
      .get(`${baseUrl}/`, {
        headers: {
          "x-vercel-protection-bypass": secret,
          "x-vercel-set-bypass-cookie": "true",
        },
        // The cookie comes with a redirect. A redirect must not carry the headers to another host.
        maxRedirects: 0,
      })
      .catch(() => null);
    if (!response) {
      // Playwright's own error lists the request headers, so it is dropped, not wrapped.
      throw new Error("[e2e] the preview did not answer: check E2E_BASE_URL");
    }
    const location = response.headers().location;
    const leaves =
      location !== undefined && new URL(location, baseUrl).host !== new URL(baseUrl).host;
    // Checked whatever cookies came back: Vercel's own login page sets one too.
    if (response.status() >= 400 || leaves) {
      throw new Error(
        `[e2e] the preview refused VERCEL_AUTOMATION_BYPASS_SECRET (status ${response.status()})`,
      );
    }
    // Without a cookie the protection is off, and the empty state is fine.
    return await context.storageState();
  } finally {
    await context.dispose();
  }
}

// The state every browser context starts with, or undefined for a local app, which never gets the
// secret. Kept in process.env, as loadTarget does, so the workers do not ask again.
export async function loadPreviewState(
  target: Pick<E2eTarget, "baseUrl" | "local">,
): Promise<StorageState | undefined> {
  if (target.local) {
    return undefined;
  }
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (!process.env.E2E_PREVIEW_STATE && secret) {
    process.env.E2E_PREVIEW_STATE = JSON.stringify(
      await previewStorageState(target.baseUrl, secret),
    );
  }
  const saved = process.env.E2E_PREVIEW_STATE;
  return saved ? (JSON.parse(saved) as StorageState) : undefined;
}
