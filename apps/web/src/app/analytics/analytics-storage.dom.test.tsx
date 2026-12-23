import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capture, configureAnalytics } from "@/lib/analytics";

// The real posthog-js with the network stubbed: an SDK upgrade that stores something on the device
// without consent fails here.

const CONFIG = { key: "phc_storage_test", host: "https://eu.i.posthog.com" };
const USER = "00000000-0000-0000-0000-0000000000d1";
const UNIT = "00000000-0000-0000-0002-00000000000a";

const network = vi.fn(async () => new Response("{}", { status: 200 }));

function stored(): string[] {
  return [
    ...document.cookie.split("; ").filter(Boolean),
    ...Object.keys(localStorage),
    ...Object.keys(sessionStorage),
  ];
}

beforeEach(() => {
  vi.stubGlobal("fetch", network);
  window.fetch = network as unknown as typeof fetch;
  navigator.sendBeacon = () => true;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what analytics stores on the device", () => {
  it("nothing without consent, ids after Accept, nothing again after Decline", async () => {
    // Left by an earlier consent that was withdrawn on another device.
    localStorage.setItem("ph_phc_storage_test_posthog", "{}");
    sessionStorage.setItem("ph_phc_storage_test_window_id", '"w"');
    document.cookie = "ph_phc_storage_test_posthog=old; path=/";

    const { default: posthog } = await import("posthog-js");
    const events: string[] = [];

    configureAnalytics({ config: CONFIG, consent: null, userId: USER });
    await vi.waitFor(() => expect(posthog.__loaded).toBe(true));
    posthog.on("eventCaptured", (event: { event: string }) => events.push(event.event));
    capture("unit_viewed", { unit_id: UNIT });
    expect(events).toEqual(["unit_viewed"]);
    expect(posthog.get_distinct_id()).not.toBe(USER);
    expect(stored()).toEqual([]);
    const anonymousDevice = posthog.get_property("$device_id");

    configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    capture("unit_viewed", { unit_id: UNIT });
    expect(posthog.get_distinct_id()).toBe(USER);
    expect(posthog.get_property("$device_id")).not.toBe(anonymousDevice);
    await vi.waitFor(() =>
      expect(stored().some((item) => item.startsWith("ph_phc_storage_test_posthog"))).toBe(true),
    );

    configureAnalytics({ config: CONFIG, consent: "denied", userId: USER });
    capture("unit_viewed", { unit_id: UNIT });
    expect(posthog.get_distinct_id()).not.toBe(USER);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(stored()).toEqual([]);
  });
});
