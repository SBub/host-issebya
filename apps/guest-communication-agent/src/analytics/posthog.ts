import { createHash } from "node:crypto";

// What the server-side PostHog senders share: booking_paid (booking-paid.ts) and the LLM traces of
// the guest replies (ai-capture.ts). Both read NEXT_PUBLIC_POSTHOG_KEY and NEXT_PUBLIC_POSTHOG_HOST;
// no key means nothing is sent.

const DEFAULT_HOST = "https://eu.i.posthog.com";

type Env = Record<string, string | undefined>;

export function posthogKey(env: Env = process.env): string | null {
  return env.NEXT_PUBLIC_POSTHOG_KEY?.trim() || null;
}

export function posthogHost(env: Env = process.env): string {
  return env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || DEFAULT_HOST;
}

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

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

// Rejects with a TimeoutError after limitMs; the work itself is not cancelled.
export async function withinLimit(work: Promise<unknown>, limitMs: number): Promise<void> {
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
