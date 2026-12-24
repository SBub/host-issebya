import path from "node:path";
import type { NextConfig } from "next";

type RemotePattern = Exclude<
  NonNullable<NonNullable<NextConfig["images"]>["remotePatterns"]>[number],
  URL
>;

// Unit photos (issue #256) are served from the public unit-photos bucket only.
const UNIT_PHOTOS_PATH = "/storage/v1/object/public/unit-photos/**";

// The host of NEXT_PUBLIC_SUPABASE_URL, when it is set and parses. Never throws, so `next build`
// passes without env.
function configuredSupabaseHost(): RemotePattern[] {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) {
    return [];
  }
  try {
    const url = new URL(raw);
    const protocol = url.protocol.replace(":", "");
    if (protocol !== "http" && protocol !== "https") {
      return [];
    }
    return [{ protocol, hostname: url.hostname, port: url.port, pathname: UNIT_PHOTOS_PATH }];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  // Same Turbopack workspace-root fix as the other apps in this monorepo.
  turbopack: {
    root: path.join(__dirname, "..", ".."),
  },
  transpilePackages: ["unit-names"],
  // The iCal export token is in the /ical/ path and must never reach a log.
  logging: { incomingRequests: { ignore: [/^\/ical\//] } },
  // The local stack (supabase/config.toml API port) and hosted Supabase. Loopback URLs are passed
  // to next/image unoptimized (src/lib/unit-photos.ts), since the optimizer refuses them.
  images: {
    remotePatterns: [
      { protocol: "http", hostname: "127.0.0.1", port: "54531", pathname: UNIT_PHOTOS_PATH },
      { protocol: "http", hostname: "localhost", port: "54531", pathname: UNIT_PHOTOS_PATH },
      { protocol: "https", hostname: "*.supabase.co", pathname: UNIT_PHOTOS_PATH },
      ...configuredSupabaseHost(),
    ],
  },
};

export default nextConfig;
