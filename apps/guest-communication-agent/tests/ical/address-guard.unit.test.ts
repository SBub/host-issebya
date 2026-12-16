import { describe, expect, it } from "vitest";
import {
  allowsDevLocalhost,
  ForbiddenAddressError,
  guardedLookup,
  isForbiddenAddress,
  type ResolvedAddress,
} from "@/ical/address-guard";

describe("isForbiddenAddress", () => {
  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.5.4",
    "172.31.255.255",
    "192.0.0.8",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "::ffff:127.0.0.1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b::7f00:1",
    // 6to4, Teredo and local-use NAT64 tunnel to IPv4 addresses.
    "2002:7f00:1::",
    "2002:a9fe:a9fe::1",
    "2002:808:808::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "64:ff9b:1::a00:1",
    "[::1]",
    "not-an-ip",
    "",
    "1.2.3",
  ])("refuses %s", (ip) => {
    expect(isForbiddenAddress(ip)).toBe(true);
  });

  it.each([
    "93.184.216.34",
    "8.8.8.8",
    "172.32.0.1",
    "2606:2800:220:1:248:1893:25c8:1946",
    "::ffff:93.184.216.34",
    "2001:4860:4860::8888",
    "64:ff9b::808:808",
  ])("allows %s", (ip) => {
    expect(isForbiddenAddress(ip)).toBe(false);
  });
});

function lookupWith(addresses: ResolvedAddress[], all = false) {
  const lookup = guardedLookup(async () => addresses);
  return new Promise<{ error: Error | null; address: unknown; family?: number }>((resolve) => {
    lookup("calendar.test", { all }, (error, address, family) =>
      resolve({ error, address, family }),
    );
  });
}

describe("guardedLookup", () => {
  it("returns the first address when every address is public", async () => {
    const result = await lookupWith([
      { address: "93.184.216.34", family: 4 },
      { address: "8.8.8.8", family: 4 },
    ]);
    expect(result).toEqual({ error: null, address: "93.184.216.34", family: 4 });
  });

  it("returns every address when asked for all", async () => {
    const addresses = [{ address: "93.184.216.34", family: 4 }];
    const result = await lookupWith(addresses, true);
    expect(result.error).toBeNull();
    expect(result.address).toEqual(addresses);
  });

  it("refuses when any resolved address is private", async () => {
    const result = await lookupWith([
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    expect(result.error).toBeInstanceOf(ForbiddenAddressError);
  });

  it("refuses an empty answer and passes DNS errors through", async () => {
    expect((await lookupWith([])).error).toBeInstanceOf(ForbiddenAddressError);
    const failing = guardedLookup(async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    });
    const error = await new Promise((resolve) => failing("x.test", {}, (e) => resolve(e)));
    expect(error).toMatchObject({ code: "ENOTFOUND" });
  });
});

describe("allowsDevLocalhost", () => {
  it("allows http localhost and 127.0.0.1 only in development", () => {
    const dev = { NODE_ENV: "development" };
    expect(allowsDevLocalhost(new URL("http://localhost:3011/dev/ical/a.ics"), dev)).toBe(true);
    expect(allowsDevLocalhost(new URL("http://127.0.0.1:3011/dev/ical/a.ics"), dev)).toBe(true);
    expect(allowsDevLocalhost(new URL("http://example.com/a.ics"), dev)).toBe(false);
    for (const NODE_ENV of ["production", "test", undefined]) {
      expect(allowsDevLocalhost(new URL("http://localhost:3011/a.ics"), { NODE_ENV })).toBe(false);
    }
  });
});
