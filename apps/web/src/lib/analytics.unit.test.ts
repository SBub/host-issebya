import type { CaptureResult } from "posthog-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The typed helper and the SDK's life (issue #270), with posthog-js mocked. The module keeps state,
// so every test loads it fresh. The @ts-expect-error lines are checked by the typecheck.

const sdk = vi.hoisted(() => ({
  loads: 0,
  blocked: false,
  identified: false,
  distinctId: "anon",
  calls: [] as [string, ...unknown[]][],
}));

vi.mock("posthog-js", () => {
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      sdk.calls.push([name, ...args]);
    };
  return {
    get default() {
      sdk.loads += 1;
      if (sdk.blocked) throw new Error("blocked");
      return {
        init: record("init"),
        capture: record("capture"),
        identify: record("identify"),
        reset: record("reset"),
        set_config: record("set_config"),
        _isIdentified: () => sdk.identified,
        get_distinct_id: () => sdk.distinctId,
      };
    },
  };
});

const CONFIG = { key: "phc_test", host: "https://eu.i.posthog.com" };
const UNIT = "00000000-0000-0000-0002-00000000000a";
const USER = "00000000-0000-0000-0000-0000000000d1";

type Analytics = typeof import("@/lib/analytics");
let analytics: Analytics;

const names = () => sdk.calls.map(([name]) => name);
const callsOf = (name: string) => sdk.calls.filter((call) => call[0] === name);
const initOptions = () => callsOf("init")[0]?.[2] as Record<string, unknown>;
const loaded = () => vi.waitFor(() => expect(callsOf("init")).toHaveLength(1));

beforeEach(async () => {
  vi.resetModules();
  Object.assign(sdk, { loads: 0, blocked: false, identified: false, distinctId: "anon" });
  sdk.calls = [];
  // The node project has no DOM: just enough for the leftovers cleanup.
  const storage = { ph_phc_test_posthog: "{}", ph_phc_test_window_id: "w", other: "keep" };
  const stub = Object.defineProperty({ ...storage }, "removeItem", {
    value(this: Record<string, unknown>, key: string) {
      delete this[key];
    },
  });
  vi.stubGlobal("window", { localStorage: stub, sessionStorage: stub });
  vi.stubGlobal("document", { cookie: "" });
  analytics = await import("@/lib/analytics");
});

describe("configureAnalytics", () => {
  it("never loads the SDK without a key, and drops every event", async () => {
    analytics.capture("unit_created");
    analytics.configureAnalytics({ config: null, consent: "granted", userId: USER });
    analytics.capture("unit_created");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sdk.loads).toBe(0);
    expect(sdk.calls).toEqual([]);
  });

  it.each([null, "denied"] as const)("is cookieless with consent %s", async (consent) => {
    analytics.configureAnalytics({ config: CONFIG, consent, userId: USER });
    await loaded();
    expect(callsOf("init")[0]?.[1]).toBe("phc_test");
    expect(initOptions()).toMatchObject({
      api_host: CONFIG.host,
      persistence: "memory",
      person_profiles: "identified_only",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      advanced_disable_flags: true,
    });
    expect(names()).toEqual(["init"]);
    // What an earlier consent left is gone; nothing else is touched.
    expect(Object.keys(window.localStorage)).toEqual(["other"]);
    expect(document.cookie).toContain("ph_phc_test_posthog=; Max-Age=0");
  });

  it("persists and identifies by the internal id only after Accept", async () => {
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    await loaded();
    expect(initOptions().persistence).toBe("localStorage+cookie");
    expect(callsOf("identify")).toEqual([["identify", USER]]);
    expect(callsOf("reset")).toEqual([]);
    expect(Object.keys(window.localStorage)).toHaveLength(3);
  });

  it("forgets a stored login that is no longer the current one", async () => {
    sdk.identified = true;
    sdk.distinctId = "someone-else";
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: null });
    await loaded();
    expect(names()).toEqual(["init", "reset"]);
  });

  it("keeps the identity of the same login on a page load", async () => {
    sdk.identified = true;
    sdk.distinctId = USER;
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    await loaded();
    expect(callsOf("reset")).toEqual([]);
  });

  it("starts a new identity on Accept, and again on Decline", async () => {
    analytics.configureAnalytics({ config: CONFIG, consent: null, userId: USER });
    await loaded();
    sdk.calls = [];
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    expect(sdk.calls).toEqual([
      ["reset", true],
      ["set_config", { persistence: "localStorage+cookie" }],
      ["identify", USER],
    ]);
    sdk.calls = [];
    analytics.configureAnalytics({ config: CONFIG, consent: "denied", userId: USER });
    expect(sdk.calls).toEqual([
      ["reset", true],
      ["set_config", { persistence: "memory" }],
    ]);
  });

  it("starts a new identity when the login changes, and does nothing when nothing changed", async () => {
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    await loaded();
    sdk.calls = [];
    analytics.configureAnalytics({ config: { ...CONFIG }, consent: "granted", userId: USER });
    expect(sdk.calls).toEqual([]);
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: null });
    expect(names()).toEqual(["reset", "set_config"]);
  });

  it("applies the latest choice when it changes during the import", async () => {
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    analytics.configureAnalytics({ config: CONFIG, consent: "denied", userId: USER });
    await loaded();
    expect(initOptions().persistence).toBe("memory");
    expect(callsOf("identify")).toEqual([]);
    expect(sdk.loads).toBe(1);
  });

  it("stays quiet when the SDK is blocked", async () => {
    sdk.blocked = true;
    analytics.capture("unit_created");
    analytics.configureAnalytics({ config: CONFIG, consent: "granted", userId: USER });
    await vi.waitFor(() => expect(sdk.loads).toBe(1));
    analytics.capture("unit_created");
    expect(sdk.calls).toEqual([]);
  });
});

describe("capture", () => {
  it("sends events from before the SDK was ready once, in order", async () => {
    analytics.capture("unit_viewed", { unit_id: UNIT });
    analytics.configureAnalytics({ config: CONFIG, consent: null, userId: null });
    analytics.capture("dates_selected", { unit_id: UNIT, nights: 3 });
    await loaded();
    analytics.capture("unit_created");
    expect(callsOf("capture")).toEqual([
      ["capture", "unit_viewed", { unit_id: UNIT }],
      ["capture", "dates_selected", { unit_id: UNIT, nights: 3 }],
      ["capture", "unit_created", undefined],
    ]);
  });

  it("keeps a bounded queue", async () => {
    for (let index = 0; index < 80; index += 1) analytics.capture("unit_created");
    analytics.configureAnalytics({ config: CONFIG, consent: null, userId: null });
    await loaded();
    expect(callsOf("capture")).toHaveLength(50);
  });

  it("accepts only the listed events and properties (types)", () => {
    const { capture } = analytics;
    // @ts-expect-error an unknown property
    capture("unit_viewed", { unit_id: UNIT, email: "a@test.local" });
    const withPrice = { unit_id: UNIT, price: 100 };
    // @ts-expect-error an extra key in a variable
    capture("unit_viewed", withPrice);
    // @ts-expect-error an unknown event
    capture("page_viewed", { unit_id: UNIT });
    // @ts-expect-error a missing property
    capture("dates_selected", { unit_id: UNIT });
    // @ts-expect-error no properties at all
    capture("unit_viewed");
    // @ts-expect-error a wrong type
    capture("dates_selected", { unit_id: UNIT, nights: "3" });
    // @ts-expect-error an event without properties takes none
    capture("price_preview_used", { amount: 100 });
    // @ts-expect-error only the server sends booking_paid
    capture("booking_paid", { unit_id: UNIT, nights: 3 });
    expect(sdk.calls).toEqual([]);
  });
});

describe("before_send", () => {
  it("cuts the query and the hash from every URL, and keeps the rest", async () => {
    analytics.configureAnalytics({ config: CONFIG, consent: null, userId: null });
    await loaded();
    const beforeSend = initOptions().before_send as (event: CaptureResult) => CaptureResult;
    const sent = beforeSend({
      uuid: "u",
      event: "unit_viewed",
      properties: {
        $current_url: "https://app.test/login?next=%2Fbook#x",
        $pathname: "/book/1?from=2027-01-05",
        nested: { url: "https://app.test/#a" },
        unit_id: UNIT,
        nights: 3,
        note: "why? because",
      },
      $set: { $current_url: "https://app.test/?a=1" },
      $set_once: { $initial_current_url: "https://app.test/b?c=1" },
    });
    expect(sent).toEqual({
      uuid: "u",
      event: "unit_viewed",
      properties: {
        $current_url: "https://app.test/login",
        $pathname: "/book/1",
        nested: { url: "https://app.test/" },
        unit_id: UNIT,
        nights: 3,
        note: "why? because",
      },
      $set: { $current_url: "https://app.test/" },
      $set_once: { $initial_current_url: "https://app.test/b" },
    });
  });
});
