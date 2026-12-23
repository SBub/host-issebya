import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PostHog } from "posthog-node";
import { createAdminClient } from "@/lib/supabase";

// The booking_paid product analytics event (issue #270), sent once a payment confirms a booking.
// Analytics is for learning only: sendBookingPaid never throws and gives up within TIME_LIMIT_MS, so
// the payment job never depends on PostHog. The browser cannot send this event.

const DEFAULT_HOST = "https://eu.i.posthog.com";
const REQUEST_TIMEOUT_MS = 3_000;
// The database read plus both attempts of the request.
const TIME_LIMIT_MS = 8_000;

// Fixed forever: a new namespace would give a resent event a new id.
const EVENT_ID_NAMESPACE = "6f0b1a52-3c0e-4d7b-9a55-0d6d1f6f2c70";

// RFC 9562 UUIDv5: the first 16 bytes of SHA-1(namespace bytes + name), with version and variant.
export function uuidV5(namespace: string, name: string): string {
  const bytes = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name, "utf8")
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

// The same id for every send of one booking, so PostHog can drop a resent event.
export function bookingPaidEventId(bookingId: string): string {
  return uuidV5(EVENT_ID_NAMESPACE, `booking_paid:${bookingId}`);
}

export interface PaidBooking {
  unitId: string;
  nights: number;
  // The guest's login, only when its stored analytics choice is "granted".
  consentedUserId: string | null;
}

function nightsBetween(startDate: string, endDate: string): number {
  return Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000);
}

export async function loadPaidBooking(
  client: SupabaseClient,
  bookingId: string,
): Promise<PaidBooking> {
  const booking = await client
    .from("booking")
    .select("property_unit_id, start_date, end_date, guest_id")
    .eq("id", bookingId)
    .single();
  if (booking.error) {
    throw new Error("could not read the booking");
  }
  const guest = await client
    .from("guest")
    .select("user_id")
    .eq("id", booking.data.guest_id)
    .maybeSingle();
  if (guest.error) {
    throw new Error("could not read the guest");
  }
  const userId = (guest.data?.user_id as string | undefined) ?? null;
  let consented = false;
  if (userId) {
    const profile = await client
      .from("user_profile")
      .select("analytics_consent")
      .eq("user_id", userId)
      .maybeSingle();
    if (profile.error) {
      throw new Error("could not read the analytics choice");
    }
    consented = profile.data?.analytics_consent === "granted";
  }
  return {
    unitId: booking.data.property_unit_id as string,
    nights: nightsBetween(booking.data.start_date as string, booking.data.end_date as string),
    consentedUserId: consented ? userId : null,
  };
}

type AnalyticsClient = Pick<PostHog, "captureImmediate" | "on" | "shutdown">;

function createPosthog(key: string): AnalyticsClient {
  return new PostHog(key, {
    host: process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_HOST,
    requestTimeout: REQUEST_TIMEOUT_MS,
    fetchRetryCount: 1,
  });
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

async function withinLimit(work: Promise<void>, limitMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error("time limit reached");
      error.name = "TimeoutError";
      reject(error);
    }, limitMs);
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

// paidAt is the Stripe event's time, so a late send still counts at the right moment. Without the
// guest's consent the event carries its own id as distinct id: no user, guest or booking id.
export async function sendBookingPaid(
  { bookingId, paidAt }: { bookingId: string; paidAt: string },
  {
    load = (id) => loadPaidBooking(createAdminClient(), id),
    createClient = createPosthog,
    warn = (message, fields) => console.warn(message, fields),
    limitMs = TIME_LIMIT_MS,
  }: {
    load?: (bookingId: string) => Promise<PaidBooking>;
    createClient?: (key: string) => AnalyticsClient;
    warn?: (message: string, fields: Record<string, unknown>) => void;
    limitMs?: number;
  } = {},
): Promise<void> {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key) {
    return;
  }
  const logFailure = (error: unknown) =>
    warn("[analytics] booking_paid was not sent", {
      booking_id: bookingId,
      error: errorName(error),
    });

  let client: AnalyticsClient | undefined;
  const send = async () => {
    const { unitId, nights, consentedUserId } = await load(bookingId);
    client = createClient(key);
    // The SDK reports a failed request here instead of rejecting.
    client.on("error", logFailure);
    const uuid = bookingPaidEventId(bookingId);
    await client.captureImmediate({
      event: "booking_paid",
      distinctId: consentedUserId ?? uuid,
      properties: { unit_id: unitId, nights },
      uuid,
      timestamp: new Date(paidAt),
      ...(consentedUserId ? {} : { options: { process_person_profile: false } }),
    });
  };

  try {
    await withinLimit(send(), limitMs);
  } catch (error) {
    logFailure(error);
  }
  // Releases the client; nothing is queued, so there is nothing to wait for.
  client?.shutdown(REQUEST_TIMEOUT_MS).catch(() => undefined);
}
