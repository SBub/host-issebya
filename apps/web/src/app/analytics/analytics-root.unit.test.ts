import { Theme } from "@radix-ui/themes";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsState } from "@/lib/analytics-consent-store";

// The layout's analytics and the privacy page: without a key nothing is read, asked or offered.

const { client, createClient, state } = vi.hoisted(() => ({
  client: vi.fn((_props: unknown) => null),
  createClient: vi.fn(async () => ({})),
  state: { current: null as unknown },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/analytics/analytics-client", () => ({ AnalyticsClient: client }));
vi.mock("@/app/analytics/actions", () => ({ setAnalyticsConsent: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/analytics-consent-store", () => ({ loadAnalyticsState: async () => state.current }));

const { AnalyticsRoot } = await import("@/app/analytics/analytics-root");
const { default: PrivacyPage } = await import("@/app/privacy/page");

async function render(page: () => Promise<React.ReactNode>, stored: AnalyticsState) {
  state.current = stored;
  return renderToStaticMarkup(createElement(Theme, null, await page()));
}

const UNDECIDED: AnalyticsState = { consent: null, userId: "u1", askable: true };

beforeEach(() => {
  client.mockClear();
  createClient.mockClear();
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AnalyticsRoot", () => {
  it("reads nothing and asks nothing without a key", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", " ");
    expect(await render(AnalyticsRoot, UNDECIDED)).not.toContain("Analytics consent");
    expect(createClient).not.toHaveBeenCalled();
    expect(client.mock.calls[0]?.[0]).toMatchObject({ posthogKey: null });
  });

  it("asks while there is no choice, on the EU host by default", async () => {
    expect(await render(AnalyticsRoot, UNDECIDED)).toContain("Analytics consent");
    expect(client.mock.calls[0]?.[0]).toEqual({
      posthogKey: "phc_test",
      posthogHost: "https://eu.i.posthog.com",
      consent: null,
      userId: "u1",
    });
  });

  it.each([
    { ...UNDECIDED, consent: "granted" },
    { ...UNDECIDED, consent: "denied" },
    { ...UNDECIDED, askable: false },
  ] as AnalyticsState[])("does not ask with %o", async (stored) => {
    expect(await render(AnalyticsRoot, stored)).not.toContain("Analytics consent");
  });
});

describe("/privacy", () => {
  it("shows the current choice and marks its button", async () => {
    const html = await render(PrivacyPage, { ...UNDECIDED, consent: "denied" });
    expect(html).toContain("You declined analytics.");
    expect(html).toMatch(/<button(?![^>]* disabled="")[^>]*>Accept</);
    expect(html).toMatch(/<button(?=[^>]* disabled="")[^>]*>Decline</);
  });

  it("opens without a key, with no choice to make", async () => {
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
    const html = await render(PrivacyPage, UNDECIDED);
    expect(html).toContain("How we use analytics on this site.");
    expect(html).not.toContain("Your choice");
  });
});
