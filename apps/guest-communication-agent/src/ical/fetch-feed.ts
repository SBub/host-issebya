import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import {
  allowsDevLocalhost,
  ForbiddenAddressError,
  guardedLookup,
  isForbiddenAddress,
  type Resolver,
} from "@/ical/address-guard";

// The hardened fetcher of a host-supplied calendar URL: https only, SSRF guard on every hop at
// connect time, manual redirects (at most 3), one 10 second deadline over all hops, 2 MB body
// limit, no compression. Every error message is a plain sentence for the host and never contains
// the URL (it may carry a private token).

const FETCH_TIMEOUT_MS = 10_000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export const FETCH_MESSAGES = {
  httpsOnly: "Only https calendar links are supported.",
  credentials: "Calendar links with a user name or password are not supported.",
  timeout: "The calendar did not answer within 10 seconds.",
  tooLarge: "The calendar file is larger than 2 MB.",
  encoding: "The calendar answered in an unsupported compressed format.",
  tooManyRedirects: "The calendar link redirects too many times.",
  forbidden: "The calendar link points to a private or unsupported address.",
  unreachable: "The calendar could not be reached.",
} as const;

export type FetchResult =
  | { kind: "not_modified" }
  | { kind: "ok"; body: string; etag: string | null }
  | { kind: "error"; message: string };

export interface TransportRequest {
  url: URL;
  headers: Record<string, string>;
  signal: AbortSignal;
  // Undefined only for the development localhost exception.
  lookup: LookupFunction | undefined;
}

export interface TransportResponse {
  status: number;
  headers: {
    etag?: string;
    location?: string;
    "content-length"?: string;
    "content-encoding"?: string;
  };
  body: AsyncIterable<Uint8Array>;
  close: () => void;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const nodeTransport: Transport = (request) =>
  new Promise((resolve, reject) => {
    const client = request.url.protocol === "http:" ? http : https;
    const req = client.request(
      request.url,
      {
        method: "GET",
        headers: request.headers,
        signal: request.signal,
        ...(request.lookup ? { lookup: request.lookup } : {}),
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: {
            etag: firstHeader(res.headers.etag),
            location: firstHeader(res.headers.location),
            "content-length": firstHeader(res.headers["content-length"]),
            "content-encoding": firstHeader(res.headers["content-encoding"]),
          },
          body: res,
          close: () => res.destroy(),
        });
      },
    );
    req.on("error", reject);
    req.end();
  });

class BodyTooLargeError extends Error {}

class RefusedError extends Error {}

// null when the URL may be fetched, else the message why not.
function refusal(url: URL, env: { NODE_ENV?: string }): string | null {
  if (url.username || url.password) {
    return FETCH_MESSAGES.credentials;
  }
  if (allowsDevLocalhost(url, env)) {
    return null;
  }
  if (url.protocol !== "https:") {
    return FETCH_MESSAGES.httpsOnly;
  }
  // An IP literal never goes through lookup, so it is checked here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0 && isForbiddenAddress(host)) {
    return FETCH_MESSAGES.forbidden;
  }
  return null;
}

async function readBody(response: TransportResponse): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > MAX_BODY_BYTES) {
      response.close();
      throw new BodyTooLargeError();
    }
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export interface FetchFeedOptions {
  etag: string | null;
  env?: { NODE_ENV?: string };
  transport?: Transport;
  resolve?: Resolver;
  timeoutMs?: number;
}

export async function fetchFeed(rawUrl: string, options: FetchFeedOptions): Promise<FetchResult> {
  const env = options.env ?? process.env;
  const transport = options.transport ?? nodeTransport;
  const lookup = guardedLookup(options.resolve);
  const signal = AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS);

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { kind: "error", message: FETCH_MESSAGES.httpsOnly };
  }
  const first = refusal(url, env);
  if (first) {
    return { kind: "error", message: first };
  }

  try {
    for (let redirects = 0; ; redirects += 1) {
      const headers: Record<string, string> = {
        Accept: "text/calendar, */*;q=0.5",
        "Accept-Encoding": "identity",
        "User-Agent": "host-issebya-ical-sync",
      };
      if (options.etag) {
        headers["If-None-Match"] = options.etag;
      }
      const response = await transport({
        url,
        headers,
        signal,
        lookup: allowsDevLocalhost(url, env) ? undefined : lookup,
      });

      if (REDIRECTS.has(response.status) && response.headers.location) {
        response.close();
        if (redirects >= MAX_REDIRECTS) {
          return { kind: "error", message: FETCH_MESSAGES.tooManyRedirects };
        }
        let next: URL;
        try {
          next = new URL(response.headers.location, url);
        } catch {
          return { kind: "error", message: FETCH_MESSAGES.forbidden };
        }
        if (refusal(next, env)) {
          throw new RefusedError();
        }
        url = next;
        continue;
      }

      if (response.status === 304 && options.etag) {
        response.close();
        return { kind: "not_modified" };
      }
      if (response.status < 200 || response.status >= 300) {
        response.close();
        return { kind: "error", message: `The calendar answered with HTTP ${response.status}.` };
      }
      const encoding = response.headers["content-encoding"]?.trim().toLowerCase();
      if (encoding && encoding !== "identity") {
        response.close();
        return { kind: "error", message: FETCH_MESSAGES.encoding };
      }
      const length = Number(response.headers["content-length"]);
      if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
        response.close();
        return { kind: "error", message: FETCH_MESSAGES.tooLarge };
      }
      const body = await readBody(response);
      return { kind: "ok", body, etag: response.headers.etag ?? null };
    }
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return { kind: "error", message: FETCH_MESSAGES.tooLarge };
    }
    if (error instanceof RefusedError || error instanceof ForbiddenAddressError) {
      return { kind: "error", message: FETCH_MESSAGES.forbidden };
    }
    if (signal.aborted) {
      return { kind: "error", message: FETCH_MESSAGES.timeout };
    }
    return { kind: "error", message: FETCH_MESSAGES.unreachable };
  }
}
