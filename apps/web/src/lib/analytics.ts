import type { BeforeSendFn, PostHog, PostHogConfig } from "posthog-js";
import type { AnalyticsConsent } from "@/lib/analytics-consent";
import type { PosthogConfig } from "@/lib/env";

// Product analytics in the browser (issue #270). The only place that loads posthog-js, and only with
// a project key. Every event goes through capture(), which takes the listed events with the listed
// properties and nothing else. Analytics is for learning only: nothing may depend on it, so nothing
// here ever throws.

type NoProperties = null;

// Ids, counts and booleans only. Never an email, a name, a phone number, message text or a price.
// booking_paid is missing on purpose: only the server sends it.
export type AnalyticsEvents = {
  unit_viewed: { unit_id: string };
  dates_selected: { unit_id: string; nights: number };
  availability_checked: { unit_id: string; available: boolean };
  booking_page_opened: { unit_id: string };
  question_asked: { unit_id: string; conversation_id: string };
  chat_limit_hit: { unit_id: string };
  unit_created: NoProperties;
  price_preview_used: NoProperties;
  kb_entry_saved: NoProperties;
  inbox_answered: { question_age_minutes: number };
  plan_upgrade_started: NoProperties;
};

type BareEvent = {
  [E in keyof AnalyticsEvents]: AnalyticsEvents[E] extends NoProperties ? E : never;
}[keyof AnalyticsEvents];
type DetailedEvent = Exclude<keyof AnalyticsEvents, BareEvent>;

// One event with its properties, for a component that takes them as props.
export type AnalyticsCapture =
  | { [E in DetailedEvent]: { event: E; properties: AnalyticsEvents[E] } }[DetailedEvent]
  | { event: BareEvent; properties?: undefined };

// A key that is not allowed gets the type never, so a variable with an extra key fails as well (the
// compiler checks extra keys by itself only in object literals).
type Exact<P, Allowed> = P & Record<Exclude<keyof P, keyof Allowed>, never>;

export type AnalyticsSettings = {
  config: PosthogConfig | null;
  consent: AnalyticsConsent | null;
  userId: string | null;
};

type QueuedEvent = { event: string; properties?: Record<string, unknown> };

// Events wait here until the SDK is ready: effects of child components run before the root's.
const MAX_QUEUED_EVENTS = 50;

let status: "waiting" | "loading" | "ready" | "off" = "waiting";
let client: PostHog | null = null;
let wanted: AnalyticsSettings | null = null;
let applied: AnalyticsSettings | null = null;
let queue: QueuedEvent[] = [];

export function capture(event: BareEvent): void;
export function capture<E extends DetailedEvent, P extends AnalyticsEvents[E]>(
  event: E,
  properties: Exact<P, AnalyticsEvents[E]>,
): void;
export function capture(event: string, properties?: Record<string, unknown>): void {
  if (status === "off") {
    return;
  }
  if (status === "ready" && client) {
    send(client, { event, properties });
  } else if (queue.length < MAX_QUEUED_EVENTS) {
    queue.push({ event, properties });
  }
}

function send(posthog: PostHog, { event, properties }: QueuedEvent): void {
  try {
    posthog.capture(event, properties);
  } catch {
    // Analytics never breaks the page.
  }
}

// Applies the key, the choice and the login. Called by AnalyticsClient on every change of them.
export function configureAnalytics(settings: AnalyticsSettings): void {
  if (!settings.config) {
    turnOff();
    return;
  }
  wanted = settings;
  if (status === "waiting") {
    status = "loading";
    void load(settings.config);
  } else if (status === "ready" && client) {
    applyChange(client, settings);
  }
}

function turnOff(): void {
  status = "off";
  queue = [];
}

async function load(config: PosthogConfig): Promise<void> {
  try {
    const { default: posthog } = await import("posthog-js");
    // The choice or the login may have changed during the import: the latest one counts.
    if (!wanted) {
      return;
    }
    start(posthog, config, wanted);
    client = posthog;
    status = "ready";
    const waiting = queue;
    queue = [];
    for (const item of waiting) {
      send(posthog, item);
    }
  } catch {
    // Usually an ad blocker. Stay off for the rest of this page's life.
    turnOff();
  }
}

function persistenceFor(consent: AnalyticsConsent | null): PostHogConfig["persistence"] {
  return consent === "granted" ? "localStorage+cookie" : "memory";
}

function start(posthog: PostHog, config: PosthogConfig, settings: AnalyticsSettings): void {
  const granted = settings.consent === "granted";
  if (!granted) {
    // The choice may have been withdrawn on another device while this browser still holds ids.
    removeStoredData(config.key);
  }
  posthog.init(config.key, {
    api_host: config.host,
    person_profiles: "identified_only",
    persistence: persistenceFor(settings.consent),
    cross_subdomain_cookie: false,
    before_send: withoutUrlQueries,
    // Only our own events: everything PostHog could collect by itself is off.
    autocapture: false,
    rageclick: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_conversations: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
  });
  if (granted) {
    const identified = posthog._isIdentified();
    if (identified && posthog.get_distinct_id() !== settings.userId) {
      // The stored ids belong to a login that is no longer here.
      posthog.reset(true);
    }
    if (settings.userId) {
      posthog.identify(settings.userId);
    }
  }
  applied = settings;
}

// Every change of the choice or the login starts a new identity. reset() comes before set_config,
// which moves the current ids into the new store; true also replaces the device id, which would
// otherwise tie the events before and after the change together.
function applyChange(posthog: PostHog, settings: AnalyticsSettings): void {
  if (
    applied &&
    (applied.consent === "granted") === (settings.consent === "granted") &&
    applied.userId === settings.userId
  ) {
    return;
  }
  try {
    posthog.reset(true);
    posthog.set_config({ persistence: persistenceFor(settings.consent) });
    if (settings.consent !== "granted" && settings.config) {
      // The SDK leaves its window id in session storage when it moves to memory.
      removeStoredData(settings.config.key);
    }
    if (settings.consent === "granted" && settings.userId) {
      posthog.identify(settings.userId);
    }
    applied = settings;
  } catch {
    // Analytics never breaks the page.
  }
}

// What posthog-js leaves on the device under this key: ph_<key>_posthog and its session entries.
function removeStoredData(key: string): void {
  const prefix = `ph_${key}_`;
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[name];
      for (const item of Object.keys(storage)) {
        if (item.startsWith(prefix)) {
          storage.removeItem(item);
        }
      }
    } catch {
      // Storage is blocked: nothing is stored there.
    }
  }
  document.cookie = `${prefix}posthog=; Max-Age=0; path=/`;
}

function cutUrls(value: unknown): unknown {
  if (typeof value === "string") {
    return /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i.test(value)
      ? value.replace(/[?#][\s\S]*$/, "")
      : value;
  }
  if (Array.isArray(value)) {
    return value.map(cutUrls);
  }
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    return cutUrlsIn(value as Record<string, unknown>);
  }
  return value;
}

function cutUrlsIn(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, cutUrls(value)]));
}

// /login?next=... and /book?from=... must not leave the browser with their query.
const withoutUrlQueries: BeforeSendFn = (event) =>
  event && {
    ...event,
    properties: cutUrlsIn(event.properties),
    ...(event.$set ? { $set: cutUrlsIn(event.$set) } : {}),
    ...(event.$set_once ? { $set_once: cutUrlsIn(event.$set_once) } : {}),
  };
