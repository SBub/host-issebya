import { promises as dns } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

// SSRF guard for host-supplied calendar URLs: never connect to a private, loopback, link-local
// (cloud metadata), shared, multicast or reserved address.

const IPV4_FORBIDDEN: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const IPV6_FORBIDDEN: [string, number][] = [
  // Unspecified, loopback and the deprecated IPv4-compatible range.
  ["::", 96],
  // Teredo: tunnels to an IPv4 address the IPv4 list may refuse.
  ["2001::", 32],
  // 6to4 (deprecated by RFC 7526): embeds an IPv4 address, refused as a whole range.
  ["2002::", 16],
  // Local-use NAT64 (RFC 8215): translates to any IPv4 address the operator chooses.
  ["64:ff9b:1::", 48],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];

const ipv4Blocked = new BlockList();
for (const [network, prefix] of IPV4_FORBIDDEN) {
  ipv4Blocked.addSubnet(network, prefix, "ipv4");
}
const ipv6Blocked = new BlockList();
for (const [network, prefix] of IPV6_FORBIDDEN) {
  ipv6Blocked.addSubnet(network, prefix, "ipv6");
}

export class ForbiddenAddressError extends Error {
  constructor() {
    super("The calendar link points to a private or unsupported address.");
    this.name = "ForbiddenAddressError";
  }
}

// The 16 bytes of an IPv6 address (no zone id), or null when it does not parse.
function ipv6Bytes(ip: string): number[] | null {
  let text = ip;
  const tail: number[] = [];
  const lastColon = text.lastIndexOf(":");
  const maybeV4 = text.slice(lastColon + 1);
  if (isIP(maybeV4) === 4) {
    tail.push(...maybeV4.split(".").map(Number));
    text = `${text.slice(0, lastColon + 1)}0:0`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return null;
  }
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0] ?? "");
  const rest = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const missing = 8 - head.length - rest.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) {
    return null;
  }
  const groups = [...head, ...Array<string>(missing).fill("0"), ...rest];
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null;
    }
    const value = Number.parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  if (tail.length === 4) {
    bytes.splice(12, 4, ...tail);
  }
  return bytes;
}

// The embedded IPv4 address of an IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96) address.
function embeddedIpv4(bytes: number[]): string | null {
  const mapped =
    bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  const nat64 =
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((b) => b === 0);
  return mapped || nat64 ? bytes.slice(12).join(".") : null;
}

// Anything that does not parse as an IP address is forbidden.
export function isForbiddenAddress(ip: string): boolean {
  const address = ip.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const family = isIP(address);
  if (family === 4) {
    return ipv4Blocked.check(address, "ipv4");
  }
  if (family !== 6) {
    return true;
  }
  const bytes = ipv6Bytes(address);
  if (!bytes) {
    return true;
  }
  const v4 = embeddedIpv4(bytes);
  if (v4) {
    return ipv4Blocked.check(v4, "ipv4");
  }
  return ipv6Blocked.check(address, "ipv6");
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

const defaultResolver: Resolver = (hostname) => dns.lookup(hostname, { all: true });

// A `lookup` for http(s).request. It runs at connect time for every hop, so the address checked
// is the address connected to (no DNS rebinding between check and connect). Every resolved
// address must be allowed, not just the first.
export function guardedLookup(resolve: Resolver = defaultResolver): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => isForbiddenAddress(a.address))) {
          callback(new ForbiddenAddressError(), "", 0);
          return;
        }
        if (options.all) {
          (callback as unknown as (err: null, all: ResolvedAddress[]) => void)(null, addresses);
          return;
        }
        const first = addresses[0] as ResolvedAddress;
        callback(null, first.address, first.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, "", 0),
    );
  };
}

// The development fixture route: http://localhost or 127.0.0.1, only when NODE_ENV is
// development.
export function allowsDevLocalhost(url: URL, env: { NODE_ENV?: string }): boolean {
  return (
    env.NODE_ENV === "development" &&
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
}
